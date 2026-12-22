/* eslint-disable @typescript-eslint/require-await -- injected hooks intentionally use synchronous bodies */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase } from '@devdock/core/db';
import { ProxyRouteRepository } from '@devdock/core/proxy';
import { loadConfig } from '@devdock/core/config';
import type { DevdockConfig, DockerStatus } from '@devdock/shared';
import { runCli } from '../src/lib/run-cli.js';
import { deriveEndpoints } from '../src/prompts/wizard.js';
import { getDevdockPaths } from '../src/lib/runtime.js';
import { createMemoryIO } from '../src/ui/io.js';
import type { BackgroundServerOptions } from '../src/lib/server-control.js';
import type { CliDeps } from '../src/lib/context.js';
import type { GiteaConnectivityResult } from '../src/lib/gateway.js';
import {
  cleanupDir,
  createFakeDocker,
  getFreePort,
  makeDockerEnvironment,
  makeDockerStatus,
  makeTestConfig,
  makeTempDir,
  unreachableFetch,
  writeTestConfig,
} from './helpers.js';

const tempDirs: string[] = [];
function newDir(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) {
    cleanupDir(dir);
  }
});

interface InitHarnessOptions {
  dockerEnv?: ReturnType<typeof makeDockerEnvironment>;
  alreadyRunning?: boolean;
  daemonCalls?: BackgroundServerOptions[];
  verifyCalls?: DevdockConfig[];
  upShouldFail?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

function makeInitHarness(options: InitHarnessOptions = {}): {
  deps: Partial<CliDeps>;
  calls: { docker: string[]; daemon: number; verify: number };
} {
  const calls = { docker: [] as string[], daemon: 0, verify: 0 };
  const status: DockerStatus = makeDockerStatus();
  const fake = createFakeDocker({
    environment: options.dockerEnv ?? makeDockerEnvironment(),
    status,
    up: async () => {
      if (options.upShouldFail === true) {
        const { DockerError } = await import('@devdock/core/errors');
        throw new DockerError('模拟 Docker 启动失败', { hint: '检查 Docker 服务' });
      }
      return { status, notes: ['Gitea 已就绪（mock）'] };
    },
  });
  // Track docker calls through a proxy around the fake methods.
  const tracked = {
    ...fake.docker,
    up: async (): Promise<Awaited<ReturnType<typeof fake.docker.up>>> => {
      calls.docker.push('up');
      return fake.docker.up();
    },
    down: async (downOptions?: { removeVolumes?: boolean }): Promise<void> => {
      calls.docker.push('down');
      return fake.docker.down(downOptions);
    },
  } satisfies typeof fake.docker;

  return {
    calls,
    deps: {
      dockerFactory: () => tracked,
      daemon: async (daemonOptions: BackgroundServerOptions) => {
        calls.daemon += 1;
        options.daemonCalls?.push(daemonOptions);
        const endpoints = deriveEndpoints(daemonOptions.config);
        const paths = getDevdockPaths(daemonOptions.config);
        const already = options.alreadyRunning === true;
        return {
          status: already ? 'already-running' : 'started',
          pid: already ? 1234 : 4321,
          controlUrl: endpoints.controlUrl,
          gatewayUrl: endpoints.gatewayUrl,
          logFile: paths.serverLogFile,
          pidFile: paths.pidFile,
          reused: already,
        };
      },
      verifyGateway: async (config: DevdockConfig): Promise<GiteaConnectivityResult> => {
        calls.verify += 1;
        options.verifyCalls?.push(config);
        const endpoints = deriveEndpoints(config);
        return {
          ok: true,
          mode: config.gitea.exposure.mode,
          url: endpoints.giteaUrl ?? endpoints.giteaHealthUrl,
          status: 200,
          attempts: 1,
        };
      },
    },
  };
}

function initEnv(dir: string, controlPort: number, gatewayPort: number): NodeJS.ProcessEnv {
  return {
    HOME: join(dir, 'home'),
    DEVDOCK_SKIP_WEB_BUILD: '1',
    DEVDOCK_PORT: String(controlPort),
    DEVDOCK_GATEWAY_PORT: String(gatewayPort),
  };
}

function readRoutesFromConfig(config: DevdockConfig) {
  const handle = openDatabase({ path: getDevdockPaths(config).dbPath });
  try {
    return new ProxyRouteRepository(handle.db).list();
  } finally {
    handle.close();
  }
}

describe('init --yes (mocked Docker/daemon/verification)', () => {
  it('writes 0600 config, inits DB, runs Docker up, creates the Gitea path route, starts daemon, verifies and prints the password once', async () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs', 'sample'), { recursive: true });
    const controlPort = await getFreePort();
    const gatewayPort = await getFreePort();
    const env = initEnv(dir, controlPort, gatewayPort);
    const configPath = join(dir, 'config.yaml');
    const harness = makeInitHarness({ env });
    const daemonCalls: BackgroundServerOptions[] = [];
    const verifyCalls: DevdockConfig[] = [];
    harness.deps.daemon = async (daemonOptions: BackgroundServerOptions) => {
      daemonCalls.push(daemonOptions);
      const endpoints = deriveEndpoints(daemonOptions.config);
      const paths = getDevdockPaths(daemonOptions.config);
      return {
        status: 'started' as const,
        pid: 4321,
        controlUrl: endpoints.controlUrl,
        gatewayUrl: endpoints.gatewayUrl,
        logFile: paths.serverLogFile,
        pidFile: paths.pidFile,
        reused: false,
      };
    };
    harness.deps.verifyGateway = async (config: DevdockConfig) => {
      verifyCalls.push(config);
      const endpoints = deriveEndpoints(config);
      return {
        ok: true,
        mode: config.gitea.exposure.mode,
        url: endpoints.giteaUrl ?? endpoints.giteaHealthUrl,
        status: 200,
        attempts: 2,
      };
    };

    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code, io.errText).toBe(0);

    // config: 0600, validated, default answers
    expect(existsSync(configPath)).toBe(true);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    const config = loadConfig({ configPath, env });
    expect(config.dataDir).toBe(join(dir, 'home', '.devdock'));
    expect(config.docs.roots).toEqual([{ name: 'sample', path: join(dir, 'docs', 'sample') }]);
    expect(config.server.port).toBe(controlPort);
    expect(config.server.gatewayPort).toBe(gatewayPort);
    expect(config.gitea.deploy).toBe(true);
    expect(config.gitea.exposure).toEqual({ mode: 'path', pathPrefix: '/gitea' });
    expect(config.gitea.database).toEqual({ type: 'sqlite' });
    expect(config.gitea.admin?.password).toHaveLength(24);
    expect(config.gitea.admin).toMatchObject({
      username: 'devdock',
      email: 'devdock@devdock.local',
    });
    expect(config.runner).toMatchObject({
      deploy: true,
      dockerJobs: false,
      autoGenerateToken: true,
    });
    expect(config.runner.registrationToken).toBeUndefined();
    expect(config.runner.labels).toEqual(['ubuntu-latest:host']);

    // DB initialized + Gitea route with stripPrefix=true and correct upstream
    const paths = getDevdockPaths(config);
    expect(existsSync(paths.dbPath)).toBe(true);
    const routes = readRoutesFromConfig(config);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({
      name: 'gitea',
      host: null,
      prefix: '/gitea',
      stripPrefix: true,
      upstreams: [`http://127.0.0.1:${config.gitea.webPort}`],
      enabled: true,
    });
    expect(routes[0]?.healthCheck).toMatchObject({ enabled: true, path: '/api/healthz' });

    // docker/daemon/verification wiring
    expect(harness.calls.docker).toContain('up');
    expect(daemonCalls).toHaveLength(1);
    expect(daemonCalls[0]?.configPath).toBe(configPath);
    expect(daemonCalls[0]?.config.server.port).toBe(controlPort);
    expect(verifyCalls).toHaveLength(1);
    expect(verifyCalls[0]?.server.port).toBe(controlPort);

    // output: URLs, credentials shown exactly once, no secrets in stderr
    const password = config.gitea.admin?.password ?? '';
    expect(password.length).toBe(24);
    expect(io.outText.split(password).length - 1).toBe(1);
    expect(io.errText).not.toContain(password);
    expect(io.outText).toContain(`http://127.0.0.1:${controlPort}/`);
    expect(io.outText).toContain(`http://localhost:${gatewayPort}/gitea/`);
    expect(io.outText).toContain('仅显示一次');
    expect(io.outText).toContain('devdock 初始化完成');
    expect(io.outText).toContain('devdock serve --stop');
    expect(io.outText).toContain(paths.serverLogFile);
    expect(io.outText).not.toContain('registrationToken');
  });

  it('re-running init --yes is idempotent, keeps the admin password and does not print it again', async () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs'), { recursive: true });
    const controlPort = await getFreePort();
    const gatewayPort = await getFreePort();
    const env = initEnv(dir, controlPort, gatewayPort);
    const configPath = join(dir, 'config.yaml');

    const first = makeInitHarness();
    const firstIO = createMemoryIO({ color: false, columns: 160 });
    expect(
      await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
        ...first.deps,
        io: firstIO,
        env,
        cwd: dir,
        fetch: unreachableFetch,
      }),
    ).toBe(0);
    const config = loadConfig({ configPath, env });
    const password = config.gitea.admin?.password ?? '';
    const firstRoute = readRoutesFromConfig(config);
    expect(firstRoute).toHaveLength(1);

    const second = makeInitHarness({ alreadyRunning: true });
    const secondIO = createMemoryIO({ color: false, columns: 160 });
    const secondCode = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...second.deps,
      io: secondIO,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(secondCode, secondIO.errText).toBe(0);
    const configAfter = loadConfig({ configPath, env });
    expect(configAfter.gitea.admin?.password).toBe(password);
    expect(configAfter.server.port).toBe(controlPort);
    expect(secondIO.outText).not.toContain(password);
    expect(secondIO.outText).toContain('沿用现有配置');
    expect(secondIO.outText).toContain('未重复启动');
    expect(secondIO.outText).toContain('配置一致');
    expect(readRoutesFromConfig(configAfter)).toHaveLength(1);
    expect(secondIO.outText).toContain('devdock 初始化完成');
  });

  it('preserves an existing postgres database and its settings on re-running init --yes', async () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs'), { recursive: true });
    const controlPort = await getFreePort();
    const gatewayPort = await getFreePort();
    const webPort = await getFreePort();
    const sshPort = await getFreePort();
    const env = initEnv(dir, controlPort, gatewayPort);
    const configPath = join(dir, 'config.yaml');
    const database = {
      type: 'postgres' as const,
      image: 'registry.local/postgres:16.4',
      database: 'gitea_ci',
      username: 'gitea_ci_user',
      password: 'Pg-SuperSecret-Passw0rd!',
    };
    const existing = makeTestConfig({
      dir,
      dataDir: join(dir, 'home', '.devdock'),
      docs: [{ name: 'docs', path: join(dir, 'docs') }],
      server: { host: '127.0.0.1', port: controlPort, gatewayHost: '127.0.0.1', gatewayPort },
      gitea: { webPort, sshPort, database },
      runner: { deploy: true, dockerJobs: false },
      start: false,
    });
    writeTestConfig(dir, existing, 'config.yaml');
    expect(loadConfig({ configPath, env }).gitea.database).toEqual(database);

    const daemonCalls: BackgroundServerOptions[] = [];
    const harness = makeInitHarness({ daemonCalls });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code, io.errText).toBe(0);

    const config = loadConfig({ configPath, env });
    // The advanced Postgres choice is not prompted but survives the rebuild.
    expect(config.gitea.database).toEqual(database);
    expect(config.gitea.admin?.password).toBe(existing.gitea.admin?.password);
    // The runtime config handed to Docker/daemon keeps the same Postgres settings.
    expect(daemonCalls).toHaveLength(1);
    expect(daemonCalls[0]?.config.gitea.database).toEqual(database);
    // The postgres password is stored in the 0600 config only, never printed.
    expect(io.outText).not.toContain(database.password);
    expect(io.errText).not.toContain(database.password);
    expect(io.outText).not.toContain('registrationToken');
  });

  it('fails non-zero before writing anything when Docker is unavailable', async () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs'), { recursive: true });
    const controlPort = await getFreePort();
    const gatewayPort = await getFreePort();
    const env = initEnv(dir, controlPort, gatewayPort);
    const configPath = join(dir, 'nested', 'config.yaml');
    const harness = makeInitHarness({
      dockerEnv: makeDockerEnvironment({
        daemonRunning: false,
        composeAvailable: false,
        dockerVersion: null,
        composeVersion: null,
        message: 'Docker daemon 未运行：请启动 Docker',
      }),
    });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('Docker 环境不可用');
    expect(io.errText).toContain('Docker daemon 未运行');
    expect(io.errText).toContain('未写入任何文件');
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(join(dir, 'nested'))).toBe(false);
    expect(existsSync(join(dir, 'home', '.devdock'))).toBe(false);
    expect(harness.calls.docker).toEqual([]);
  });

  it('reports missing Docker as an actionable hint and writes nothing', async () => {
    const dir = newDir();
    const env = initEnv(dir, await getFreePort(), await getFreePort());
    const configPath = join(dir, 'config.yaml');
    const harness = makeInitHarness({
      dockerEnv: makeDockerEnvironment({
        dockerInstalled: false,
        daemonRunning: false,
        composeAvailable: false,
        dockerVersion: null,
        composeVersion: null,
        message: null,
      }),
    });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('未检测到 Docker');
    expect(io.errText).toContain('安装 Docker');
    expect(existsSync(configPath)).toBe(false);
  });

  it('fails clearly when an env-specified control port is occupied (no config written)', async () => {
    const { createServer } = await import('node:net');
    const occupiedPort = await getFreePort();
    const blocker = createServer();
    await new Promise<void>((resolvePromise, rejectPromise) => {
      blocker.once('error', rejectPromise);
      blocker.listen({ port: occupiedPort, host: '127.0.0.1' }, () => resolvePromise());
    });
    try {
      const dir = newDir();
      const env = initEnv(dir, occupiedPort, await getFreePort());
      const configPath = join(dir, 'config.yaml');
      const harness = makeInitHarness();
      const io = createMemoryIO({ color: false, columns: 160 });
      const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
        ...harness.deps,
        io,
        env,
        cwd: dir,
        fetch: unreachableFetch,
      });
      expect(code).toBe(1);
      expect(io.errText).toContain('DEVDOCK_PORT');
      expect(io.errText).toContain(String(occupiedPort));
      expect(io.errText).toContain('被占用');
      expect(existsSync(configPath)).toBe(false);
      expect(harness.calls.docker).toEqual([]);
    } finally {
      await new Promise<void>((resolvePromise) => {
        blocker.close(() => resolvePromise());
      });
    }
  });

  it('reports Docker up failure with state/cleanup hints and keeps the generated password out of stderr', async () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs'), { recursive: true });
    const env = initEnv(dir, await getFreePort(), await getFreePort());
    const configPath = join(dir, 'config.yaml');
    const harness = makeInitHarness({ upShouldFail: true });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('启动 Docker 服务失败');
    expect(io.errText).toContain('模拟 Docker 启动失败');
    expect(io.errText).toContain('devdock down --volumes');
    expect(io.errText).toContain('devdock init --yes');
    // Config was written before Docker up; the password is in it and must not leak to logs.
    expect(existsSync(configPath)).toBe(true);
    const config = loadConfig({ configPath, env });
    const password = config.gitea.admin?.password ?? '';
    expect(password).toHaveLength(24);
    expect(io.errText).not.toContain(password);
    expect(io.outText).not.toContain(password);
    expect(io.errText).not.toContain('registrationToken');
  });

  it('fails non-zero when gateway connectivity verification fails, after displaying credentials once', async () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs'), { recursive: true });
    const env = initEnv(dir, await getFreePort(), await getFreePort());
    const configPath = join(dir, 'config.yaml');
    const harness = makeInitHarness();
    harness.deps.verifyGateway = async (config: DevdockConfig) => ({
      ok: false,
      mode: config.gitea.exposure.mode,
      url: deriveEndpoints(config).giteaUrl ?? '—',
      status: 502,
      attempts: 3,
      error: 'HTTP 502',
    });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('Gitea 网关连通性验证失败');
    expect(io.errText).toContain('HTTP 502');
    expect(io.errText).toContain('devdock routes list');
    expect(io.errText).toContain('devdock serve --stop');
    const config = loadConfig({ configPath, env });
    const password = config.gitea.admin?.password ?? '';
    expect(io.outText.split(password).length - 1).toBe(1);
    expect(io.errText).not.toContain(password);
    expect(io.outText).toContain('http://localhost');
  });
});
