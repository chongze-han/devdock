/* eslint-disable @typescript-eslint/require-await -- injected hooks intentionally use synchronous bodies */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import { loadConfig } from '@devdock/core/config';
import { openDatabase } from '@devdock/core/db';
import { CliError } from '../src/lib/errors.js';
import { detectLegacyConfigKeys } from '../src/lib/config.js';
import { runCli } from '../src/lib/run-cli.js';
import { getDevdockPaths } from '../src/lib/runtime.js';
import { createMemoryIO } from '../src/ui/io.js';
import type { CliDeps } from '../src/lib/context.js';
import type { BackgroundServerOptions } from '../src/lib/server-control.js';
import {
  cleanupDir,
  daemonResultFor,
  fakeGit,
  getFreePort,
  makeTempDir,
  makeTestConfig,
  missingGit,
  unreachableFetch,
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

interface HarnessOptions {
  alreadyRunning?: boolean;
  daemonError?: CliError;
}

function makeHarness(options: HarnessOptions = {}): {
  deps: Partial<CliDeps>;
  calls: { daemon: BackgroundServerOptions[] };
} {
  const calls: { daemon: BackgroundServerOptions[] } = { daemon: [] };
  return {
    calls,
    deps: {
      git: fakeGit(),
      daemon: async (daemonOptions: BackgroundServerOptions) => {
        calls.daemon.push(daemonOptions);
        if (options.daemonError !== undefined) {
          throw options.daemonError;
        }
        return daemonResultFor(
          daemonOptions.config,
          options.alreadyRunning === true ? 'already-running' : 'started',
          options.alreadyRunning === true ? 1234 : 4321,
        );
      },
    },
  };
}

function initEnv(
  dir: string,
  controlPort: number,
  gatewayPort: number,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return {
    HOME: join(dir, 'home'),
    DEVDOCK_DATA_DIR: join(dir, 'data'),
    DEVDOCK_PORT: String(controlPort),
    DEVDOCK_GATEWAY_PORT: String(gatewayPort),
    DEVDOCK_SKIP_WEB_BUILD: '1',
    ...extra,
  };
}

function readYaml(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('init --yes (v0.7.0: no Docker, gateway 0.0.0.0:80 defaults, API token, mocked daemon)', () => {
  it('writes 0600 config + DB, starts the daemon via the hook, and prints addresses/next commands', async () => {
    const dir = newDir();
    const controlPort = await getFreePort();
    const gatewayPort = await getFreePort();
    const env = initEnv(dir, controlPort, gatewayPort);
    const harness = makeHarness();
    const io = createMemoryIO({ color: false, columns: 160 });

    const code = await runCli(['node', 'devdock', 'init', '--yes'], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code, io.errText).toBe(0);

    // Config is written at $HOME/.config/devdock/config.yaml by default.
    const configPath = join(dir, 'home', '.config', 'devdock', 'config.yaml');
    expect(existsSync(configPath)).toBe(true);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    const config = loadConfig({ configPath, env });
    expect(Object.keys(config).sort()).toEqual(
      ['dataDir', 'docs', 'gateway', 'security', 'server', 'version'].sort(),
    );
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
    expect('admin' in config).toBe(false);
    expect(JSON.stringify(config)).not.toMatch(/gitea|runner|admin|password|legacy-/i);
    expect(config.dataDir).toBe(join(dir, 'data'));
    expect(Object.keys(config.docs).sort()).toEqual(['ignore', 'maxFileBytes']);
    expect('roots' in config.docs).toBe(false);
    expect('watch' in config.docs).toBe(false);
    expect(config.docs.ignore).toContain('.git');
    expect(config.docs.maxFileBytes).toBe(2 * 1024 * 1024);
    expect(config.server.port).toBe(controlPort);
    expect(config.server.gatewayPort).toBe(gatewayPort);
    expect(config.server.host).toBe('127.0.0.1');
    expect(config.server.gatewayHost).toBe('0.0.0.0');
    expect(config.server.workbenchPath).toBe('/devdock');
    const token = config.server.apiToken;
    expect(token).toBeDefined();
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(config.gateway).toEqual({ upstreamTimeoutMs: 30000, maxBodyBytes: 10 * 1024 * 1024 });
    expect(config.security).toEqual({ allowedUpstreamHosts: [] });

    const paths = getDevdockPaths(config);
    expect(existsSync(paths.dbPath)).toBe(true);
    const handle = openDatabase({ path: paths.dbPath });
    expect(handle.sqlite.prepare('SELECT name FROM proxy_routes').all()).toEqual([]);
    handle.close();

    expect(harness.calls.daemon).toHaveLength(1);
    expect(harness.calls.daemon[0]?.configPath).toBe(configPath);
    expect(harness.calls.daemon[0]?.config.server.port).toBe(controlPort);
    expect(harness.calls.daemon[0]?.config.server.gatewayHost).toBe('0.0.0.0');
    expect(harness.calls.daemon[0]?.config.server.workbenchPath).toBe('/devdock');
    expect(harness.calls.daemon[0]?.config.server.apiToken).toBe(token);

    expect(io.outText).toContain('本机控制台直连');
    expect(io.outText).toContain(`http://127.0.0.1:${controlPort}/`);
    expect(io.outText).toContain('门户 / 导航');
    expect(io.outText).toContain(`http://localhost:${gatewayPort}/`);
    expect(io.outText).toContain('网关工作台');
    expect(io.outText).toContain(`http://localhost:${gatewayPort}/devdock/`);
    expect(io.outText).toContain('0.0.0.0');
    expect(io.outText).toContain('根路径 / 为网关导航门户');
    expect(io.outText).toContain('不会自动创建任何路由');
    expect(io.outText).toContain(
      'devdock routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000',
    );
    // New token is printed exactly once, with save + Web "API 令牌" guidance.
    expect(io.outText).toContain('已生成新的 API 令牌（仅显示这一次，请立即保存）');
    expect(io.outText).toContain('右上角「API 令牌」');
    expect(io.outText).toContain('请立即保存');
    expect(io.outText.split(token ?? '\u0000').length - 1).toBe(1);
    expect(io.errText).not.toContain(token ?? '\u0000');
    expect(io.outText).toContain('已配置 API 令牌');
    expect(io.outText).toContain(configPath);
    expect(io.outText).toContain(paths.serverLogFile);
    expect(io.outText).toContain('devdock 初始化完成');
    expect(io.outText).toContain('devdock status');
    expect(io.outText).toContain('devdock open');
    expect(io.outText).toContain('devdock routes add');
    expect(io.outText).toContain('devdock docs add');
    expect(io.outText).toContain('devdock docs discover');
    expect(io.outText).toContain('devdock serve --stop');
    expect(io.outText).toContain('git 2.43.0');
    // No Docker/Gitea deployment output or secrets.
    expect(io.outText).not.toMatch(/Docker|Gitea \/ runner|管理员密码|registrationToken/);
    expect(io.errText).not.toMatch(/Docker|管理员密码|registrationToken/);
    expect(io.outText).not.toContain('文档目录');
    expect(io.outText).toContain('GitHub / Gitea 仓库');
  });

  it('succeeds without Docker or a real server and is idempotent on re-run (reuses config, no duplicate daemon)', async () => {
    const dir = newDir();
    const controlPort = await getFreePort();
    const gatewayPort = await getFreePort();
    const env = initEnv(dir, controlPort, gatewayPort);
    // A deliberately minimal PATH proves init never shells out to docker/compose.
    const minimalEnv = { ...env, PATH: '/nonexistent-bin' };

    const first = makeHarness();
    const firstIO = createMemoryIO({ color: false, columns: 160 });
    const firstCode = await runCli(
      ['node', 'devdock', 'init', '--yes', '--config', join(dir, 'config.yaml')],
      {
        ...first.deps,
        io: firstIO,
        env: minimalEnv,
        cwd: dir,
        fetch: unreachableFetch,
      },
    );
    expect(firstCode, firstIO.errText).toBe(0);
    expect(first.calls.daemon).toHaveLength(1);

    const configPath = join(dir, 'config.yaml');
    const before = loadConfig({ configPath, env });
    expect(before.server.apiToken).toBeDefined();
    const second = makeHarness({ alreadyRunning: true });
    const secondIO = createMemoryIO({ color: false, columns: 160 });
    const secondCode = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...second.deps,
      io: secondIO,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(secondCode, secondIO.errText).toBe(0);
    const after = loadConfig({ configPath, env });
    expect(after).toEqual(before);
    expect(after.server.port).toBe(controlPort);
    expect(after.server.apiToken).toBe(before.server.apiToken);
    expect(after.docs).toEqual(before.docs);
    expect(Object.keys(after.docs).sort()).toEqual(['ignore', 'maxFileBytes']);
    expect('roots' in after.docs).toBe(false);
    expect('watch' in after.docs).toBe(false);
    expect(secondIO.outText).toContain('未重复启动');
    expect(secondIO.outText).toContain('已保留现有配置中的 server.apiToken');
    expect(secondIO.outText.split(before.server.apiToken ?? '\u0000').length - 1).toBe(0);
    expect(secondIO.errText).not.toContain(before.server.apiToken ?? '\u0000');
    expect(secondIO.outText).toContain('devdock 初始化完成');
    expect(secondIO.outText).not.toMatch(/Docker|管理员密码|registrationToken/);
  });

  it('DEVDOCK_API_TOKEN + DEVDOCK_WORKBENCH_PATH override defaults and the env token is never printed', async () => {
    const dir = newDir();
    const controlPort = await getFreePort();
    const gatewayPort = await getFreePort();
    const envToken = 'env-token-0123456789abcdef';
    const env = initEnv(dir, controlPort, gatewayPort, {
      DEVDOCK_GATEWAY_HOST: '127.0.0.1',
      DEVDOCK_WORKBENCH_PATH: '/console',
      DEVDOCK_API_TOKEN: envToken,
    });
    const harness = makeHarness();
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(
      ['node', 'devdock', 'init', '--yes', '--config', join(dir, 'config.yaml')],
      { ...harness.deps, io, env, cwd: dir, fetch: unreachableFetch },
    );
    expect(code, io.errText).toBe(0);
    const configPath = join(dir, 'config.yaml');
    const config = loadConfig({ configPath, env });
    expect(config.server.apiToken).toBe(envToken);
    expect(config.server.gatewayHost).toBe('127.0.0.1');
    expect(config.server.gatewayPort).toBe(gatewayPort);
    expect(config.server.workbenchPath).toBe('/console');
    expect(io.outText).toContain(`http://127.0.0.1:${gatewayPort}/`);
    expect(io.outText).toContain(`http://127.0.0.1:${gatewayPort}/console/`);
    expect(io.outText).toContain('使用 DEVDOCK_API_TOKEN');
    expect(io.outText).not.toContain(envToken);
    expect(io.errText).not.toContain(envToken);
    expect(io.outText.split(envToken).length - 1).toBe(0);
  });

  it('invalid DEVDOCK_WORKBENCH_PATH fails clearly before writing config or starting anything', async () => {
    const dir = newDir();
    const env = initEnv(dir, await getFreePort(), await getFreePort(), {
      DEVDOCK_WORKBENCH_PATH: '/devdock/',
    });
    const harness = makeHarness();
    const io = createMemoryIO({ color: false, columns: 160 });
    const configPath = join(dir, 'config.yaml');
    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('DEVDOCK_WORKBENCH_PATH');
    expect(io.errText).toContain('工作台路径');
    expect(io.errText).toContain('非根路径');
    expect(existsSync(configPath)).toBe(false);
    expect(harness.calls.daemon).toEqual([]);

    const slashEnv = initEnv(dir, await getFreePort(), await getFreePort(), {
      DEVDOCK_WORKBENCH_PATH: '/',
    });
    const slashIO = createMemoryIO({ color: false, columns: 160 });
    expect(
      await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
        ...harness.deps,
        io: slashIO,
        env: slashEnv,
        cwd: dir,
        fetch: unreachableFetch,
      }),
    ).toBe(1);
    expect(slashIO.errText).toContain('DEVDOCK_WORKBENCH_PATH');
    expect(existsSync(configPath)).toBe(false);
  });

  it('invalid DEVDOCK_API_TOKEN (too short) fails clearly before writing config', async () => {
    const dir = newDir();
    const env = initEnv(dir, await getFreePort(), await getFreePort(), {
      DEVDOCK_API_TOKEN: 'short-token',
    });
    const harness = makeHarness();
    const io = createMemoryIO({ color: false, columns: 160 });
    const configPath = join(dir, 'config.yaml');
    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('DEVDOCK_API_TOKEN');
    expect(io.errText).toContain('16-256');
    expect(existsSync(configPath)).toBe(false);
    expect(harness.calls.daemon).toEqual([]);
  });

  it('treats missing git as a non-blocking warning (docs add/sync only)', async () => {
    const dir = newDir();
    const env = initEnv(dir, await getFreePort(), await getFreePort());
    const harness = makeHarness();
    harness.deps.git = missingGit();
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(
      ['node', 'devdock', 'init', '--yes', '--config', join(dir, 'config.yaml')],
      {
        ...harness.deps,
        io,
        env,
        cwd: dir,
        fetch: unreachableFetch,
      },
    );
    expect(code, io.errText).toBe(0);
    expect(harness.calls.daemon).toHaveLength(1);
    expect(io.errText).toContain('未检测到 git');
    expect(io.outText).toContain('devdock 初始化完成');
    expect(existsSync(join(dir, 'config.yaml'))).toBe(true);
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
      const configPath = join(dir, 'nested', 'config.yaml');
      const harness = makeHarness();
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
      expect(existsSync(join(dir, 'nested'))).toBe(false);
      expect(harness.calls.daemon).toEqual([]);
    } finally {
      await new Promise<void>((resolvePromise) => {
        blocker.close(() => resolvePromise());
      });
    }
  });

  it('auto-suggests a free port when a non-env desired port is occupied', async () => {
    const { createServer } = await import('node:net');
    const dir = newDir();
    const occupiedGateway = await getFreePort();
    const blocker = createServer();
    await new Promise<void>((resolvePromise, rejectPromise) => {
      blocker.once('error', rejectPromise);
      blocker.listen({ port: occupiedGateway, host: '127.0.0.1' }, () => resolvePromise());
    });
    try {
      // No DEVDOCK_GATEWAY_PORT: the existing config requests the occupied port.
      const existing = makeTestConfig({
        dir,
        dataDir: join(dir, 'data'),
        server: { port: await getFreePort(), gatewayPort: occupiedGateway },
      });
      const configPath = join(dir, 'config.yaml');
      writeFileSync(configPath, stringifyYaml(existing));
      const env = {
        HOME: join(dir, 'home'),
        DEVDOCK_SKIP_WEB_BUILD: '1',
      };
      const harness = makeHarness();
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
      expect(config.server.gatewayPort).not.toBe(occupiedGateway);
      expect(config.server.gatewayPort).toBeGreaterThan(occupiedGateway);
      expect(io.outText).toContain('端口冲突');
      expect(io.outText).toContain('自动改用空闲端口');
      expect(config.server.port).toBe(existing.server.port);
      expect(config.server.gatewayHost).toBe('0.0.0.0');
      expect(config.server.workbenchPath).toBe('/devdock');
      expect(config.server.apiToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(harness.calls.daemon[0]?.config.server.gatewayPort).toBe(config.server.gatewayPort);
    } finally {
      await new Promise<void>((resolvePromise) => {
        blocker.close(() => resolvePromise());
      });
    }
  });

  it('reports daemon start failure with state/cleanup hints and leaves config+DB in place', async () => {
    const dir = newDir();
    const env = initEnv(dir, await getFreePort(), await getFreePort());
    const configPath = join(dir, 'config.yaml');
    const harness = makeHarness({
      daemonError: new CliError('server 进程启动后退出（退出码 3）', {
        hint: '查看日志 /tmp/x/server.log',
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
    expect(io.errText).toContain('server 进程启动后退出');
    expect(io.errText).toContain('查看日志 /tmp/x/server.log');
    expect(io.errText).toContain('devdock init --yes');
    expect(io.errText).toContain('devdock serve --stop');
    expect(io.errText).toContain('rm -f');
    expect(existsSync(configPath)).toBe(true);
    expect(existsSync(join(dir, 'data', 'devdock.db'))).toBe(true);
    expect(io.outText).not.toContain('devdock 初始化完成');
  });

  it('rewrites an unreadable existing config as a fresh initialization with a warning', async () => {
    const dir = newDir();
    const env = initEnv(dir, await getFreePort(), await getFreePort());
    const configPath = join(dir, 'config.yaml');
    writeFileSync(configPath, 'dataDir: [unterminated\n  bad yaml');
    const harness = makeHarness();
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code, io.errText).toBe(0);
    expect(io.errText).toContain('现有配置无法读取');
    const config = loadConfig({ configPath, env });
    expect(config.server.port).toBe(Number(env.DEVDOCK_PORT));
    expect(config.dataDir).toBe(join(dir, 'data'));
  });
});

describe('legacy v0.2 + v0.3 config migration through init --yes', () => {
  function makeLegacy(
    dir: string,
    controlPort: number,
    gatewayPort: number,
  ): Record<string, unknown> {
    const base = makeTestConfig({
      dir,
      dataDir: join(dir, 'legacy-data'),
      server: { port: controlPort, gatewayPort },
      apiToken: '0123456789abcdef0123456789abcdef',
    });
    base.gateway.upstreamTimeoutMs = 12345;
    base.gateway.maxBodyBytes = 4096;
    base.security.allowedUpstreamHosts = ['internal.example'];
    return {
      ...base,
      docs: {
        roots: [
          { name: 'notes', path: join(dir, 'notes') },
          { name: 'sample', path: join(dir, 'sample') },
        ],
        watch: false,
        ignore: ['.git', 'custom-ignore'],
        maxFileBytes: 8192,
      },
      gitea: {
        deploy: true,
        image: 'gitea/gitea:1.26',
        webPort: 3000,
        sshPort: 2222,
        bindHost: '127.0.0.1',
        domain: 'localhost',
        admin: {
          username: 'devdock',
          email: 'devdock@devdock.local',
          password: 'legacy-password-123',
        },
        exposure: { mode: 'path', pathPrefix: '/gitea' },
      },
      runner: {
        deploy: true,
        image: 'gitea/act_runner:latest',
        name: 'devdock-runner',
        labels: ['ubuntu-latest:host'],
        dockerJobs: false,
        registrationToken: 'legacy-runner-token-123',
        autoGenerateToken: false,
      },
    };
  }

  it('loads the old config, starts fine, and saves a new config with gitea/runner and docs.roots/watch removed', async () => {
    const dir = newDir();
    const controlPort = await getFreePort();
    const gatewayPort = await getFreePort();
    const configPath = join(dir, 'config.yaml');
    writeFileSync(configPath, stringifyYaml(makeLegacy(dir, controlPort, gatewayPort)));
    const env = { HOME: join(dir, 'home'), DEVDOCK_SKIP_WEB_BUILD: '1' };
    const harness = makeHarness();
    const io = createMemoryIO({ color: false, columns: 160 });

    const code = await runCli(['node', 'devdock', 'init', '--yes', '--config', configPath], {
      ...harness.deps,
      io,
      env,
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code, io.errText).toBe(0);
    expect(io.outText + io.errText).toMatch(
      /检测到旧版配置中的 gitea、runner、docs\.roots、docs\.watch 配置/,
    );
    expect(io.outText + io.errText).toMatch(
      /旧版 gitea、runner、docs\.roots、docs\.watch 已从新配置中移除/,
    );

    const savedText = readYaml(configPath);
    expect(savedText).not.toMatch(/^gitea:/m);
    expect(savedText).not.toMatch(/^runner:/m);
    expect(savedText).not.toMatch(/^\s+roots:/m);
    expect(savedText).not.toMatch(/^\s+watch:/m);
    expect(savedText).not.toContain('notes');
    expect(savedText).not.toContain('legacy-password-123');
    expect(savedText).not.toContain('legacy-runner-token-123');
    expect(detectLegacyConfigKeys(configPath)).toEqual([]);

    const config = loadConfig({ configPath, env });
    expect(Object.keys(config).sort()).toEqual(
      ['dataDir', 'docs', 'gateway', 'security', 'server', 'version'].sort(),
    );
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
    expect(config.dataDir).toBe(join(dir, 'legacy-data'));
    expect(config.server.port).toBe(controlPort);
    expect(config.server.gatewayPort).toBe(gatewayPort);
    expect(config.server.gatewayHost).toBe('0.0.0.0');
    expect(config.server.workbenchPath).toBe('/devdock');
    expect(config.server.apiToken).toBe('0123456789abcdef0123456789abcdef');
    expect(io.outText).toContain('已保留现有配置中的 server.apiToken');
    expect(io.outText).not.toContain('0123456789abcdef0123456789abcdef');
    expect(io.errText).not.toContain('0123456789abcdef0123456789abcdef');
    expect(config.gateway).toEqual({ upstreamTimeoutMs: 12345, maxBodyBytes: 4096 });
    expect(config.security.allowedUpstreamHosts).toEqual(['internal.example']);
    expect(config.docs).toEqual({ ignore: ['.git', 'custom-ignore'], maxFileBytes: 8192 });
    expect(Object.keys(config.docs).sort()).toEqual(['ignore', 'maxFileBytes']);
    expect('roots' in config.docs).toBe(false);
    expect('watch' in config.docs).toBe(false);

    expect(harness.calls.daemon).toHaveLength(1);
    const daemonConfig = harness.calls.daemon[0]?.config;
    expect(daemonConfig).toBeDefined();
    expect('gitea' in (daemonConfig ?? {})).toBe(false);
    expect('runner' in (daemonConfig ?? {})).toBe(false);
    expect(daemonConfig?.server.port).toBe(controlPort);
    expect(io.outText).not.toContain('legacy-password-123');
    expect(io.outText).not.toContain('legacy-runner-token-123');
  });
});
