/* eslint-disable @typescript-eslint/require-await -- injected fakes intentionally use synchronous bodies */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DockerError } from '@devdock/core/errors';
import { runCli } from '../src/lib/run-cli.js';
import { CliError } from '../src/lib/errors.js';
import { createMemoryIO } from '../src/ui/io.js';
import type { CliDeps } from '../src/lib/context.js';
import {
  cleanupDir,
  createFakeDocker,
  fetchFromHandler,
  healthBody,
  jsonResponse,
  makeDockerEnvironment,
  makeDockerStatus,
  makeTempDir,
  makeTestConfig,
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

function argv(...args: string[]): string[] {
  return ['node', 'devdock', ...args];
}

function depsFor(dir: string, extra: Partial<CliDeps> = {}): CliDeps {
  return {
    io: createMemoryIO({ color: false, columns: 160 }),
    env: { HOME: join(dir, 'home'), TERM: 'xterm-256color' },
    cwd: dir,
    ...extra,
  };
}

describe('help and argument parsing', () => {
  it('prints global help and exits 0', async () => {
    const dir = newDir();
    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('--help'), depsFor(dir, { io }));
    expect(code).toBe(0);
    expect(io.errText).toBe('');
    for (const word of [
      'init',
      'serve',
      'up',
      'down',
      'restart',
      'status',
      'logs',
      'routes',
      'index',
      'open',
      'doctor',
      '--config',
      '--version',
    ]) {
      expect(io.outText).toContain(word);
    }
  });

  it('shows --help for init, routes, routes add and serve', async () => {
    const dir = newDir();
    for (const args of [
      ['init', '--help'],
      ['routes', '--help'],
      ['routes', 'add', '--help'],
      ['serve', '--help'],
      ['index', '--help'],
    ]) {
      const io = createMemoryIO({ color: false });
      const code = await runCli(argv(...args), depsFor(dir, { io }));
      expect(code, args.join(' ')).toBe(0);
      expect(io.outText.length, args.join(' ')).toBeGreaterThan(20);
    }
    const initHelp = createMemoryIO({ color: false });
    await runCli(argv('init', '--help'), depsFor(dir, { io: initHelp }));
    expect(initHelp.outText).toContain('--yes');
    expect(initHelp.outText).toContain('非 TTY');

    const routesHelp = createMemoryIO({ color: false });
    await runCli(argv('routes', '--help'), depsFor(dir, { io: routesHelp }));
    for (const word of ['list', 'add', 'remove']) {
      expect(routesHelp.outText).toContain(word);
    }

    const addHelp = createMemoryIO({ color: false });
    await runCli(argv('routes', 'add', '--help'), depsFor(dir, { io: addHelp }));
    for (const word of [
      '--name',
      '--prefix',
      '--host',
      '--upstream',
      '--strip-prefix',
      '--no-health-check',
      '--no-remove-unhealthy',
      '--health-path',
      '--header',
      '--json',
    ]) {
      expect(addHelp.outText).toContain(word);
    }

    const serveHelp = createMemoryIO({ color: false });
    await runCli(argv('serve', '--help'), depsFor(dir, { io: serveHelp }));
    for (const word of ['--daemon', '--stop', 'DEVDOCK_SERVER_MODE', 'server.log']) {
      expect(serveHelp.outText).toContain(word);
    }
  });

  it('prints the version with --version and -V', async () => {
    const dir = newDir();
    for (const flag of ['--version', '-V']) {
      const io = createMemoryIO({ color: false });
      const code = await runCli(argv(flag), depsFor(dir, { io }));
      expect(code).toBe(0);
      expect(io.outText.trim()).toBe('0.2.0');
    }
  });

  it('returns non-zero for unknown commands/options and missing args', async () => {
    const dir = newDir();
    const unknownCommand = createMemoryIO({ color: false });
    expect(await runCli(argv('bogus'), depsFor(dir, { io: unknownCommand }))).not.toBe(0);
    expect(unknownCommand.errText).toContain('bogus');

    const unknownOption = createMemoryIO({ color: false });
    expect(await runCli(argv('init', '--bogus'), depsFor(dir, { io: unknownOption }))).not.toBe(0);
    expect(unknownOption.errText).toContain('unknown option');

    const routesRoot = createMemoryIO({ color: false });
    const routesCode = await runCli(argv('routes'), depsFor(dir, { io: routesRoot }));
    expect(routesCode).toBe(1);
    expect(routesRoot.errText.length).toBeGreaterThan(20);

    const missingTarget = createMemoryIO({ color: false });
    expect(await runCli(argv('routes', 'remove'), depsFor(dir, { io: missingTarget }))).not.toBe(0);
  });

  it('rejects non-TTY init without --yes with a clear Chinese error (exit 2) and writes nothing', async () => {
    const dir = newDir();
    const configPath = join(dir, 'nested', 'config.yaml');
    const io = createMemoryIO({ interactive: false });
    const code = await runCli(argv('init', '--config', configPath), depsFor(dir, { io }));
    expect(code).toBe(2);
    expect(io.errText).toContain('--yes');
    expect(io.errText).toMatch(/TTY|交互式终端/);
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(join(dir, 'nested'))).toBe(false);
  });

  it('validates logs/restart/open arguments with exit code 2', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const cases: Array<{ args: string[]; pattern: RegExp }> = [
      { args: ['logs', 'bogus', '--config', configPath], pattern: /无效的服务/ },
      { args: ['logs', 'gitea', '--tail', '0', '--config', configPath], pattern: /--tail/ },
      { args: ['logs', 'gitea', '--tail', '3000', '--config', configPath], pattern: /--tail/ },
      { args: ['logs', 'gitea', '--tail', 'abc', '--config', configPath], pattern: /--tail/ },
      { args: ['restart', 'bogus', '--config', configPath], pattern: /无效的服务/ },
      { args: ['open', 'bogus', '--config', configPath], pattern: /无效的打开目标/ },
    ];
    for (const testCase of cases) {
      const io = createMemoryIO({ color: false });
      const code = await runCli(argv(...testCase.args), depsFor(dir, { io }));
      expect(code, testCase.args.join(' ')).toBe(2);
      expect(io.errText, testCase.args.join(' ')).toMatch(testCase.pattern);
    }
  });

  it('reports a missing config with an actionable hint and exit 1', async () => {
    const dir = newDir();
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv('routes', 'list', '--config', join(dir, 'missing.yaml')),
      depsFor(dir, { io }),
    );
    expect(code).toBe(1);
    expect(io.errText).toContain('找不到配置文件');
    expect(io.errText).toContain('devdock init');
    expect(io.errText).not.toContain('at Object.');
  });

  it('reads DEVDOCK_CONFIG and shows debug stacks only when DEVDOCK_DEBUG=1', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const okIo = createMemoryIO({ color: false });
    const okCode = await runCli(argv('routes', 'list'), {
      ...depsFor(dir, { io: okIo, fetch: unreachableFetch }),
      env: { HOME: join(dir, 'home'), DEVDOCK_CONFIG: configPath },
    });
    expect(okCode).toBe(0);

    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('status', '--config', configPath), {
      ...depsFor(dir, { io }),
      env: { HOME: join(dir, 'home'), DEVDOCK_DEBUG: '1' },
      dockerFactory: () => {
        throw new Error('factory exploded');
      },
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('factory exploded');
    expect(io.errText).toContain('at ');

    const ioNoDebug = createMemoryIO({ color: false });
    const codeNoDebug = await runCli(argv('status', '--config', configPath), {
      ...depsFor(dir, { io: ioNoDebug }),
      dockerFactory: () => {
        throw new Error('factory exploded');
      },
    });
    expect(codeNoDebug).toBe(1);
    expect(ioNoDebug.errText).toContain('factory exploded');
    expect(ioNoDebug.errText).not.toContain('at ');
  });
});

describe('open command', () => {
  it('DEVDOCK_NO_OPEN=1 prints only the URL for web (default) and gitea', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, gitea: { exposureMode: 'path' } });
    const configPath = writeTestConfig(dir, config);
    const webIO = createMemoryIO({ color: false });
    const webCode = await runCli(argv('open', '--config', configPath), {
      ...depsFor(dir, { io: webIO }),
      env: { HOME: join(dir, 'home'), DEVDOCK_NO_OPEN: '1' },
    });
    expect(webCode).toBe(0);
    expect(webIO.outText).toBe('http://127.0.0.1:3001/\n');
    expect(webIO.errText).toBe('');

    const giteaIO = createMemoryIO({ color: false });
    const giteaCode = await runCli(argv('open', 'gitea', '--config', configPath), {
      ...depsFor(dir, { io: giteaIO }),
      env: { HOME: join(dir, 'home'), DEVDOCK_NO_OPEN: '1' },
    });
    expect(giteaCode).toBe(0);
    expect(giteaIO.outText).toBe('http://localhost:8080/gitea/\n');

    const subDir = newDir();
    const subConfig = makeTestConfig({ dir: subDir, gitea: { exposureMode: 'subdomain' } });
    const subIO = createMemoryIO({ color: false });
    await runCli(argv('open', 'gitea', '--config', writeTestConfig(subDir, subConfig)), {
      ...depsFor(subDir, { io: subIO }),
      env: { HOME: join(subDir, 'home'), DEVDOCK_NO_OPEN: '1' },
    });
    expect(subIO.outText).toBe('http://gitea.localhost:8080/\n');

    const directDir = newDir();
    const directConfig = makeTestConfig({
      dir: directDir,
      gitea: { exposureMode: 'direct', webPort: 13000 },
    });
    const directIO = createMemoryIO({ color: false });
    await runCli(argv('open', 'gitea', '--config', writeTestConfig(directDir, directConfig)), {
      ...depsFor(directDir, { io: directIO }),
      env: { HOME: join(directDir, 'home'), DEVDOCK_NO_OPEN: '1' },
    });
    expect(directIO.outText).toBe('http://localhost:13000/\n');
  });

  it('calls the injected opener; failed opens give a manual hint and exit 1', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const opened: Array<{ url: string; platform: string }> = [];
    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('open', '--config', configPath), {
      ...depsFor(dir, { io }),
      platform: 'linux',
      open: async (url, platform) => {
        opened.push({ url, platform });
      },
    });
    expect(code).toBe(0);
    expect(opened).toEqual([{ url: 'http://127.0.0.1:3001/', platform: 'linux' }]);
    expect(io.outText).toContain('正在打开控制台');

    const failIo = createMemoryIO({ color: false });
    const failCode = await runCli(argv('open', '--config', configPath), {
      ...depsFor(dir, { io: failIo }),
      platform: 'linux',
      open: async () => {
        throw new CliError('未找到系统打开命令 xdg-open', {
          hint: '手动打开: http://127.0.0.1:3001/',
        });
      },
    });
    expect(failCode).toBe(1);
    expect(failIo.errText).toContain('xdg-open');
    expect(failIo.errText).toContain('http://127.0.0.1:3001/');
  });

  it('open gitea fails with a hint when Gitea is not deployed', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, gitea: { deploy: false } });
    const configPath = writeTestConfig(dir, config);
    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('open', 'gitea', '--config', configPath), {
      ...depsFor(dir, { io }),
      env: { HOME: join(dir, 'home'), DEVDOCK_NO_OPEN: '1' },
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('未部署 Gitea');
    expect(io.errText).toContain('devdock init');
  });
});

describe('docker-backed commands with an injected DockerLike', () => {
  it('up calls DockerService.up and prints notes/endpoints', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const { docker, calls } = createFakeDocker({
      status: makeDockerStatus(config),
      up: async () => ({
        status: makeDockerStatus(config),
        notes: ['Gitea 已就绪', 'runner 已注册'],
      }),
    });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(
      argv('up', '--config', configPath),
      depsFor(dir, { io, dockerFactory: () => docker }),
    );
    expect(code).toBe(0);
    expect(calls).toEqual(['up']);
    expect(io.outText).toContain('Gitea 已就绪');
    expect(io.outText).toContain('runner 已注册');
    expect(io.outText).toContain('Docker 服务已启动');
    expect(io.outText).toContain('http://localhost:8080/gitea/');

    const failIo = createMemoryIO({ color: false });
    const failing = createFakeDocker({
      up: async () => {
        throw new DockerError('Gitea 镜像拉取失败', {
          hint: '检查网络或镜像 tag',
          code: 'DOCKER_PULL_FAILED',
        });
      },
    });
    const failCode = await runCli(
      argv('up', '--config', configPath),
      depsFor(dir, { io: failIo, dockerFactory: () => failing.docker }),
    );
    expect(failCode).toBe(1);
    expect(failIo.errText).toContain('启动 Docker 服务失败');
    expect(failIo.errText).toContain('Gitea 镜像拉取失败');
    expect(failIo.errText).toContain('检查网络或镜像 tag');
  });

  it('up is a no-op for docs-only configs', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, gitea: { deploy: false } });
    const configPath = writeTestConfig(dir, config);
    const { docker, calls } = createFakeDocker();
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv('up', '--config', configPath),
      depsFor(dir, { io, dockerFactory: () => docker }),
    );
    expect(code).toBe(0);
    expect(calls).toEqual([]);
    expect(io.outText).toContain('未启用 Docker 服务');
  });

  it('down keeps volumes by default and warns loudly with --volumes', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const first = createFakeDocker();
    const io1 = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv('down', '--config', configPath),
        depsFor(dir, { io: io1, dockerFactory: () => first.docker }),
      ),
    ).toBe(0);
    expect(first.calls).toEqual(['down:false']);
    expect(io1.outText).toContain('数据卷已保留');
    expect(io1.errText).not.toContain('--volumes');

    const second = createFakeDocker();
    const io2 = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv('down', '--volumes', '--config', configPath),
        depsFor(dir, { io: io2, dockerFactory: () => second.docker }),
      ),
    ).toBe(0);
    expect(second.calls).toEqual(['down:true']);
    expect(io2.errText).toContain('--volumes');
    expect(io2.errText).toContain('不可恢复');
    expect(io2.outText).toContain('数据卷');
    expect(io2.outText).toContain('已删除');
  });

  it('restart defaults to all and accepts gitea/runner', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    for (const [arg, expected] of [
      [undefined, 'restart:all'],
      ['gitea', 'restart:gitea'],
      ['runner', 'restart:runner'],
      ['ALL', 'restart:all'],
    ] as const) {
      const fake = createFakeDocker({ status: makeDockerStatus(config) });
      const io = createMemoryIO({ color: false });
      const args =
        arg === undefined
          ? ['restart', '--config', configPath]
          : ['restart', arg, '--config', configPath];
      const code = await runCli(
        argv(...args),
        depsFor(dir, { io, dockerFactory: () => fake.docker }),
      );
      expect(code, String(arg)).toBe(0);
      expect(fake.calls, String(arg)).toContain(expected);
      expect(io.outText).toContain('已重启');
    }
  });

  it('logs defaults to gitea/100, honours service and --tail, and prints raw logs to stdout', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const fake = createFakeDocker({
      logs: async (service, tail) => `line-1 ${service} ${String(tail)}\nline-2\n`,
    });
    const io = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv('logs', '--config', configPath),
        depsFor(dir, { io, dockerFactory: () => fake.docker }),
      ),
    ).toBe(0);
    expect(fake.calls).toEqual(['logs:gitea:100']);
    expect(io.outText).toBe('line-1 gitea 100\nline-2\n');

    const io2 = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv('logs', 'runner', '--tail', '25', '--config', configPath),
        depsFor(dir, { io: io2, dockerFactory: () => fake.docker }),
      ),
    ).toBe(0);
    expect(fake.calls).toContain('logs:runner:25');

    const emptyIO = createMemoryIO({ color: false });
    const empty = createFakeDocker({ logs: async () => '   \n' });
    expect(
      await runCli(
        argv('logs', '--config', configPath),
        depsFor(dir, { io: emptyIO, dockerFactory: () => empty.docker }),
      ),
    ).toBe(0);
    expect(emptyIO.outText).toContain('暂无日志');

    const failIO = createMemoryIO({ color: false });
    const failing = createFakeDocker({
      logs: async () => {
        throw new DockerError('容器不存在', { hint: '先运行 devdock up' });
      },
    });
    expect(
      await runCli(
        argv('logs', '--config', configPath),
        depsFor(dir, { io: failIO, dockerFactory: () => failing.docker }),
      ),
    ).toBe(1);
    expect(failIO.errText).toContain('容器不存在');
    expect(failIO.errText).toContain('先运行 devdock up');
  });

  it('logs for a service that is not deployed fails with a hint', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, runner: { deploy: false } });
    const configPath = writeTestConfig(dir, config);
    const fake = createFakeDocker();
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv('logs', 'runner', '--config', configPath),
      depsFor(dir, { io, dockerFactory: () => fake.docker }),
    );
    expect(code).toBe(1);
    expect(io.errText).toContain('未部署 runner');
    expect(fake.calls).toEqual([]);
  });

  it('status shows a clear table and exits 1 when Docker is unavailable (no stack)', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const unavailable = createFakeDocker({
      status: makeDockerStatus(config, {
        environment: makeDockerEnvironment({
          daemonRunning: false,
          composeAvailable: false,
          dockerVersion: null,
          composeVersion: null,
          message: 'Docker daemon 未运行',
        }),
        gitea: { ...makeDockerStatus(config).gitea, state: 'missing', health: 'unknown' },
        runner: { ...makeDockerStatus(config).runner, state: 'missing', health: 'unknown' },
      }),
    });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(
      argv('status', '--config', configPath),
      depsFor(dir, { io, dockerFactory: () => unavailable.docker }),
    );
    expect(code).toBe(1);
    expect(io.outText).toContain('Docker daemon');
    expect(io.outText).toContain('未运行');
    expect(io.outText).toContain('gitea');
    expect(io.outText).toContain('控制 API');
    expect(io.errText).toContain('Docker daemon 未运行');
    expect(io.errText).toContain('启动 Docker');
    expect(io.errText).not.toContain('at ');
  });

  it('status exits 0 when Docker is ready and reports API online; --json is machine-readable', async () => {
    const dir = newDir();
    const config = makeTestConfig({
      dir,
      server: { port: 45021 },
      apiToken: 'token-0123456789abcdef',
    });
    const configPath = writeTestConfig(dir, config);
    const ready = createFakeDocker({ status: makeDockerStatus(config) });
    const healthFetch = fetchFromHandler((url) => {
      if (url.endsWith('/api/v1/health')) {
        return jsonResponse(healthBody());
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'no' } }, 404);
    });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(
      argv('status', '--config', configPath),
      depsFor(dir, { io, dockerFactory: () => ready.docker, fetch: healthFetch }),
    );
    expect(code).toBe(0);
    expect(io.outText).toContain('在线');
    expect(io.outText).toContain('容器');
    expect(io.outText).toContain('http://localhost:8080/gitea/');

    const jsonIO = createMemoryIO({ color: false });
    const jsonCode = await runCli(
      argv('status', '--json', '--config', configPath),
      depsFor(dir, { io: jsonIO, dockerFactory: () => ready.docker, fetch: healthFetch }),
    );
    expect(jsonCode).toBe(0);
    const payload = JSON.parse(jsonIO.outText) as {
      docker: { environment: { daemonRunning: boolean }; gitea: { state: string } };
      control: { online: boolean; url: string };
      configPath: string;
    };
    expect(payload.docker.environment.daemonRunning).toBe(true);
    expect(payload.docker.gitea.state).toBe('running');
    expect(payload.control.online).toBe(true);
    expect(payload.control.url).toContain('45021');
    expect(payload.configPath).toBe(configPath);
    expect(jsonIO.errText).toBe('');

    const offlineIO = createMemoryIO({ color: false });
    const offlineCode = await runCli(
      argv('status', '--json', '--config', configPath),
      depsFor(dir, { io: offlineIO, dockerFactory: () => ready.docker }),
    );
    expect(offlineCode).toBe(0);
    expect((JSON.parse(offlineIO.outText) as { control: { online: boolean } }).control.online).toBe(
      false,
    );
  });
});

describe('doctor command', () => {
  it('reports failures as JSON and exits 1 when config is missing', async () => {
    const dir = newDir();
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv('doctor', '--json', '--config', join(dir, 'missing.yaml')),
      depsFor(dir, { io }),
    );
    expect(code).toBe(1);
    const report = JSON.parse(io.outText) as {
      ok: boolean;
      checks: Array<{ name: string; status: string }>;
    };
    expect(report.ok).toBe(false);
    expect(report.checks.some((check) => check.name === '配置' && check.status === 'fail')).toBe(
      true,
    );
    expect(report.checks.some((check) => check.name === 'Node.js' && check.status === 'ok')).toBe(
      true,
    );
  });

  it('passes with a valid config, ready Docker and online API (warnings allowed)', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45022 } });
    const configPath = writeTestConfig(dir, config);
    const fake = createFakeDocker({ status: makeDockerStatus(config) });
    const healthFetch = fetchFromHandler((url) => {
      if (url.endsWith('/api/v1/health')) {
        return jsonResponse(healthBody());
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'no' } }, 404);
    });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(
      argv('doctor', '--json', '--config', configPath),
      depsFor(dir, { io, dockerFactory: () => fake.docker, fetch: healthFetch }),
    );
    expect(code).toBe(0);
    const report = JSON.parse(io.outText) as {
      ok: boolean;
      configPath: string;
      checks: Array<{ name: string; status: string; detail: string }>;
    };
    expect(report.ok).toBe(true);
    expect(report.configPath).toBe(configPath);
    const names = report.checks.map((check) => check.name);
    for (const name of ['Node.js', '配置', 'Docker', '控制 API', 'Web 静态资源']) {
      expect(names).toContain(name);
    }
    expect(report.checks.find((check) => check.name === 'Docker')?.status).toBe('ok');
    expect(report.checks.find((check) => check.name === '控制 API')?.status).toBe('ok');

    const textIO = createMemoryIO({ color: false, columns: 160 });
    const textCode = await runCli(
      argv('doctor', '--config', configPath),
      depsFor(dir, { io: textIO, dockerFactory: () => fake.docker, fetch: healthFetch }),
    );
    expect(textCode).toBe(0);
    expect(textIO.outText).toContain('自检通过');
  });
});
