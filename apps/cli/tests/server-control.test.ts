/* eslint-disable @typescript-eslint/require-await -- injected fakes intentionally use synchronous bodies */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runCli } from '../src/lib/run-cli.js';
import { CliError, UsageError } from '../src/lib/errors.js';
import {
  DEFAULT_SERVER_START_TIMEOUT_MS,
  ensureBackgroundServer,
  exitCodeForExit,
  isProcessAlive,
  readPidFile,
  serverStartTimeoutMs,
  stopServer,
  type BackgroundServerOptions,
} from '../src/lib/server-control.js';
import { getDevdockPaths, resolveServerLaunch, serverModePreference } from '../src/lib/runtime.js';
import { isDevdockRunning } from '../src/lib/api-client.js';
import {
  openInBrowser,
  isOpenDisabled,
  resolveOpenCommand,
  type OpenerChild,
} from '../src/lib/open-url.js';
import { parseRestartTarget } from '../src/commands/restart.js';
import { parseLogsArgs } from '../src/commands/logs.js';
import { parseOpenTarget, resolveOpenUrl } from '../src/commands/open.js';
import { createMemoryIO } from '../src/ui/io.js';
import type { CliDeps } from '../src/lib/context.js';
import {
  cleanupDir,
  getFreePort,
  makeTempDir,
  makeTestConfig,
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

const FAKE_SERVER = [
  "const http = require('node:http');",
  "if (process.env.FAKE_FAIL === '1') { process.stderr.write('fake server failing on purpose\\n'); process.exit(3); }",
  'const port = Number(process.env.FAKE_PORT);',
  "const host = '127.0.0.1';",
  'const server = http.createServer((req, res) => {',
  "  if (req.url === '/api/v1/health') {",
  "    res.writeHead(200, { 'content-type': 'application/json' });",
  "    res.end(JSON.stringify({ status: 'ok', name: 'devdock', version: '0.1.0', uptimeSeconds: 1, timestamp: Date.now() }));",
  '    return;',
  '  }',
  "  res.writeHead(404, { 'content-type': 'application/json' });",
  '  res.end(\'{"error":{"code":"NOT_FOUND","message":"no"}}\');',
  '});',
  "server.listen(port, host, () => { process.stdout.write('fake server listening on ' + port + '\\n'); });",
  'const shutdown = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500).unref(); };',
  "process.on('SIGTERM', shutdown);",
  "process.on('SIGINT', shutdown);",
].join('\n');

function writeFakeRepo(dir: string): string {
  const repo = join(dir, 'repo');
  const serverDir = join(repo, 'apps', 'server', 'dist');
  mkdirSync(serverDir, { recursive: true });
  writeFileSync(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  writeFileSync(join(serverDir, 'server.js'), FAKE_SERVER);
  return repo;
}

function serveDeps(dir: string, extra: Partial<CliDeps> = {}): CliDeps {
  return {
    io: createMemoryIO({ color: false, columns: 160 }),
    env: { HOME: join(dir, 'home') },
    cwd: dir,
    ...extra,
  };
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return true;
    }
    await new Promise((resolvePromise) => {
      setTimeout(resolvePromise, 30);
    });
  }
  return check();
}

describe('server launch resolution', () => {
  const repo = join('/', 'repo');
  const src = join(repo, 'apps', 'server', 'src', 'server.ts');
  const dist = join(repo, 'apps', 'server', 'dist', 'server.js');
  const tsx = join('/', 'tsx', 'dist', 'cli.mjs');

  it('prefers source with tsx when running from source, dist otherwise', () => {
    const both = (path: string): boolean => path === src || path === dist;
    const source = resolveServerLaunch({
      repoRoot: repo,
      prefer: 'source',
      exists: both,
      tsxCli: tsx,
      execPath: '/node',
    });
    expect(source).toMatchObject({
      mode: 'source',
      entry: src,
      command: '/node',
      args: [tsx, src],
    });
    const distLaunch = resolveServerLaunch({
      repoRoot: repo,
      prefer: 'dist',
      exists: both,
      tsxCli: tsx,
      execPath: '/node',
    });
    expect(distLaunch).toMatchObject({ mode: 'dist', entry: dist, command: '/node', args: [dist] });
  });

  it('falls back to the other mode when the preferred one is missing', () => {
    const source = resolveServerLaunch({
      repoRoot: repo,
      prefer: 'source',
      exists: (p) => p === src,
      tsxCli: tsx,
    });
    expect(source.mode).toBe('source');
    const fromDist = resolveServerLaunch({
      repoRoot: repo,
      prefer: 'dist',
      exists: (p) => p === src,
      tsxCli: tsx,
    });
    expect(fromDist.mode).toBe('source');
    const fromSource = resolveServerLaunch({
      repoRoot: repo,
      prefer: 'source',
      exists: (p) => p === dist,
      tsxCli: null,
    });
    expect(fromSource.mode).toBe('dist');
  });

  it('throws actionable CliErrors when nothing can be launched', () => {
    expect(() =>
      resolveServerLaunch({ repoRoot: null, prefer: 'source', exists: () => false }),
    ).toThrow(CliError);
    expect(() =>
      resolveServerLaunch({ repoRoot: repo, prefer: 'source', exists: () => false }),
    ).toThrow(/找不到 server 入口/);
    try {
      resolveServerLaunch({
        repoRoot: repo,
        prefer: 'source',
        exists: (p) => p === src,
        tsxCli: null,
      });
      expect.unreachable('should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).hint).toContain('pnpm install');
      expect((error as CliError).hint).toContain('DEVDOCK_SERVER_MODE=dist');
    }
  });

  it('serverModePreference honours the env override and default runtime', () => {
    expect(serverModePreference({}, true)).toBe('source');
    expect(serverModePreference({}, false)).toBe('dist');
    expect(serverModePreference({ DEVDOCK_SERVER_MODE: 'dist' }, true)).toBe('dist');
    expect(serverModePreference({ DEVDOCK_SERVER_MODE: 'source' }, false)).toBe('source');
    expect(serverModePreference({ DEVDOCK_SERVER_MODE: 'auto' }, false)).toBe('dist');
    expect(() => serverModePreference({ DEVDOCK_SERVER_MODE: 'weird' }, true)).toThrow(UsageError);
  });

  it('derives dataDir paths and child exit codes', () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const paths = getDevdockPaths(config);
    expect(paths.dbPath).toBe(join(config.dataDir, 'devdock.db'));
    expect(paths.serverLogFile).toBe(join(config.dataDir, 'logs', 'server.log'));
    expect(paths.pidFile).toBe(join(config.dataDir, 'devdock.pid'));
    expect(exitCodeForExit(0, null)).toBe(0);
    expect(exitCodeForExit(7, null)).toBe(7);
    expect(exitCodeForExit(null, 'SIGTERM')).toBe(143);
    expect(exitCodeForExit(null, 'SIGINT')).toBe(130);
    expect(exitCodeForExit(null, null)).toBe(1);
  });

  it('uses a generous default daemon start timeout configurable through DEVDOCK_SERVE_TIMEOUT_MS', () => {
    expect(DEFAULT_SERVER_START_TIMEOUT_MS).toBe(120_000);
    expect(serverStartTimeoutMs({})).toBe(120_000);
    expect(serverStartTimeoutMs({ DEVDOCK_SERVE_TIMEOUT_MS: '180000' })).toBe(180_000);
    expect(serverStartTimeoutMs({ DEVDOCK_SERVE_TIMEOUT_MS: '180000' }, 5000)).toBe(5000);
    expect(() => serverStartTimeoutMs({ DEVDOCK_SERVE_TIMEOUT_MS: 'abc' })).toThrow(UsageError);
    expect(() => serverStartTimeoutMs({ DEVDOCK_SERVE_TIMEOUT_MS: '100' })).toThrow(UsageError);
    expect(() => serverStartTimeoutMs({ DEVDOCK_SERVE_TIMEOUT_MS: '700000' })).toThrow(UsageError);
  });
});

describe('argument/command helpers', () => {
  it('parses restart/logs/open arguments', () => {
    expect(parseRestartTarget(undefined)).toEqual({ target: 'all', services: undefined });
    expect(parseRestartTarget('all')).toEqual({ target: 'all', services: undefined });
    expect(parseRestartTarget('gitea')).toEqual({ target: 'gitea', services: ['gitea'] });
    expect(parseRestartTarget('RUNNER')).toEqual({ target: 'runner', services: ['runner'] });
    expect(() => parseRestartTarget('bad')).toThrow(UsageError);

    expect(parseLogsArgs(undefined, undefined)).toEqual({ service: 'gitea', tail: 100 });
    expect(parseLogsArgs('runner', '25')).toEqual({ service: 'runner', tail: 25 });
    expect(parseLogsArgs('GITEA', 2000)).toEqual({ service: 'gitea', tail: 2000 });
    expect(() => parseLogsArgs('bad', '1')).toThrow(UsageError);
    expect(() => parseLogsArgs('gitea', '0')).toThrow(UsageError);
    expect(() => parseLogsArgs('gitea', '2001')).toThrow(UsageError);
    expect(() => parseLogsArgs('gitea', 'abc')).toThrow(UsageError);

    expect(parseOpenTarget(undefined)).toBe('web');
    expect(parseOpenTarget('web')).toBe('web');
    expect(parseOpenTarget('GITEA')).toBe('gitea');
    expect(() => parseOpenTarget('docs')).toThrow(UsageError);
  });

  it('resolves open URLs and platform commands', () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    expect(resolveOpenUrl(config, 'web')).toBe('http://127.0.0.1:3001/');
    expect(resolveOpenUrl(config, 'gitea')).toBe('http://localhost:8080/gitea/');
    expect(resolveOpenCommand('http://x', 'win32')).toEqual({
      command: 'cmd',
      args: ['/c', 'start', '', 'http://x'],
    });
    expect(resolveOpenCommand('http://x', 'darwin')).toEqual({
      command: 'open',
      args: ['http://x'],
    });
    expect(resolveOpenCommand('http://x', 'linux')).toEqual({
      command: 'xdg-open',
      args: ['http://x'],
    });
    expect(resolveOpenCommand('http://x', 'freebsd')).toBeNull();
    expect(isOpenDisabled({ DEVDOCK_NO_OPEN: '1' })).toBe(true);
    expect(isOpenDisabled({ DEVDOCK_NO_OPEN: 'true' })).toBe(true);
    expect(isOpenDisabled({ DEVDOCK_NO_OPEN: '0' })).toBe(false);
    expect(isOpenDisabled({})).toBe(false);
  });

  it('openInBrowser invokes the expected opener and maps failures to CliError', async () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    interface FakeHandlers {
      error?: (error: Error) => void;
      exit?: (code: number | null) => void;
    }
    const makeFake = (handlers: FakeHandlers) => {
      const child = {
        on(
          event: 'error' | 'exit',
          listener: ((error: Error) => void) | ((code: number | null) => void),
        ): unknown {
          if (event === 'error') {
            handlers.error = listener as (error: Error) => void;
          } else {
            handlers.exit = listener as (code: number | null) => void;
          }
          return child;
        },
        unref: (): void => undefined,
      };
      return child as unknown as OpenerChild;
    };

    await openInBrowser('http://localhost:3001/', {
      platform: 'linux',
      timeoutMs: 200,
      spawn: (command, args) => {
        calls.push({ command, args });
        const handlers: FakeHandlers = {};
        const child = makeFake(handlers);
        setTimeout(() => handlers.exit?.(0), 0);
        return child;
      },
    });
    expect(calls).toEqual([{ command: 'xdg-open', args: ['http://localhost:3001/'] }]);

    await expect(
      openInBrowser('http://localhost:3001/', {
        platform: 'win32',
        timeoutMs: 200,
        spawn: (command, args) => {
          calls.push({ command, args });
          const handlers: FakeHandlers = {};
          const child = makeFake(handlers);
          setTimeout(() => handlers.exit?.(0), 0);
          return child;
        },
      }),
    ).resolves.toBeUndefined();
    expect(calls[1]).toEqual({
      command: 'cmd',
      args: ['/c', 'start', '', 'http://localhost:3001/'],
    });

    await expect(
      openInBrowser('http://localhost:3001/', {
        platform: 'linux',
        timeoutMs: 200,
        spawn: () => {
          const handlers: FakeHandlers = {};
          const child = makeFake(handlers);
          setTimeout(() => {
            const error = Object.assign(new Error('spawn xdg-open ENOENT'), { code: 'ENOENT' });
            handlers.error?.(error);
          }, 0);
          return child;
        },
      }),
    ).rejects.toMatchObject({ hint: expect.stringContaining('http://localhost:3001/') as unknown });

    await expect(
      openInBrowser('http://localhost:3001/', {
        platform: 'linux',
        timeoutMs: 200,
        spawn: () => {
          const handlers: FakeHandlers = {};
          const child = makeFake(handlers);
          setTimeout(() => handlers.exit?.(3), 0);
          return child;
        },
      }),
    ).rejects.toThrow(/退出码 3/);
  });
});

describe('serve command with injected server hooks', () => {
  function daemonResult(
    config: ReturnType<typeof makeTestConfig>,
    status: 'started' | 'already-running',
    pid: number | null,
  ) {
    const paths = getDevdockPaths(config);
    return {
      status,
      pid,
      controlUrl: `http://127.0.0.1:${config.server.port}/`,
      gatewayUrl: `http://127.0.0.1:${config.server.gatewayPort}/`,
      logFile: paths.serverLogFile,
      pidFile: paths.pidFile,
      reused: status === 'already-running',
    };
  }

  it('serve --daemon starts through the injected daemon hook and prints URLs/log/stop hint', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45031, gatewayPort: 45032 } });
    const configPath = writeTestConfig(dir, config);
    const received: BackgroundServerOptions[] = [];
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(['node', 'devdock', 'serve', '--daemon', '--config', configPath], {
      ...serveDeps(dir, { io }),
      daemon: async (options) => {
        received.push(options);
        return daemonResult(config, 'started', 4321);
      },
    });
    expect(code).toBe(0);
    expect(received).toHaveLength(1);
    expect(received[0]?.configPath).toBe(configPath);
    expect(received[0]?.config.server.port).toBe(45031);
    expect(io.outText).toContain('后台启动');
    expect(io.outText).toContain('http://127.0.0.1:45031/');
    expect(io.outText).toContain('http://127.0.0.1:45032/');
    expect(io.outText).toContain('server.log');
    expect(io.outText).toContain('devdock serve --stop');
  });

  it('serve --daemon reports already-running and exits 0', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(['node', 'devdock', 'serve', '--daemon', '--config', configPath], {
      ...serveDeps(dir, { io }),
      daemon: async () => daemonResult(config, 'already-running', 777),
    });
    expect(code).toBe(0);
    expect(io.outText).toContain('已在运行');
    expect(io.outText).toContain('777');
  });

  it('serve --stop handles stopped / not-running / stale / unmanaged-online', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const cases: Array<{
      result: Awaited<ReturnType<typeof stopServer>>;
      exitCode: number;
      out: RegExp;
    }> = [
      { result: { status: 'stopped', pid: 888 }, exitCode: 0, out: /已停止.*888/ },
      { result: { status: 'not-running', pid: null }, exitCode: 0, out: /没有正在运行/ },
      { result: { status: 'stale-cleaned', pid: 999 }, exitCode: 0, out: /过期/ },
      { result: { status: 'unmanaged-online', pid: null }, exitCode: 1, out: /未找到 pid 文件/ },
    ];
    for (const testCase of cases) {
      const io = createMemoryIO({ color: false, columns: 160 });
      const code = await runCli(['node', 'devdock', 'serve', '--stop', '--config', configPath], {
        ...serveDeps(dir, { io }),
        stop: async () => testCase.result,
      });
      expect(code, testCase.result.status).toBe(testCase.exitCode);
      const text = io.outText + io.errText;
      expect(text).toMatch(testCase.out);
    }
  });

  it('serve --daemon --stop is rejected as a usage error', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      ['node', 'devdock', 'serve', '--daemon', '--stop', '--config', configPath],
      serveDeps(dir, { io }),
    );
    expect(code).toBe(2);
    expect(io.errText).toContain('不能同时使用');
  });

  it('foreground serve returns the child exit code and reports already-running', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const exitedIO = createMemoryIO({ color: false, columns: 160 });
    const exitedCode = await runCli(['node', 'devdock', 'serve', '--config', configPath], {
      ...serveDeps(dir, { io: exitedIO }),
      foreground: async () => ({ status: 'exited', exitCode: 3 }),
    });
    expect(exitedCode).toBe(3);
    expect(exitedIO.outText).toContain('前台');
    expect(exitedIO.errText).toContain('退出码 3');

    const runningIO = createMemoryIO({ color: false, columns: 160 });
    const runningCode = await runCli(['node', 'devdock', 'serve', '--config', configPath], {
      ...serveDeps(dir, { io: runningIO }),
      foreground: async () => ({ status: 'already-running', pid: 555 }),
    });
    expect(runningCode).toBe(0);
    expect(runningIO.outText).toContain('已在运行');
  });

  it('serve without a config fails with an init hint', async () => {
    const dir = newDir();
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      ['node', 'devdock', 'serve', '--daemon', '--config', join(dir, 'nope.yaml')],
      serveDeps(dir, { io }),
    );
    expect(code).toBe(1);
    expect(io.errText).toContain('devdock init');
  });
});

describe('daemon lifecycle with a real fake server process', () => {
  it('starts, waits for health, writes pid/log, detects already-running, and stops', async () => {
    const dir = newDir();
    const repo = writeFakeRepo(dir);
    const port = await getFreePort();
    const gatewayPort = await getFreePort();
    const config = makeTestConfig({ dir, server: { port, gatewayPort } });
    const configPath = writeTestConfig(dir, config);
    const paths = getDevdockPaths(config);
    const options: BackgroundServerOptions = {
      config,
      configPath,
      env: { ...process.env, HOME: join(dir, 'home'), FAKE_PORT: String(port) },
      cwd: dir,
      repoRoot: repo,
      mode: 'dist',
      timeoutMs: 10000,
      healthIntervalMs: 100,
      graceAttempts: 2,
    };
    let pid: number | null = null;
    try {
      const started = await ensureBackgroundServer(options);
      const startedPid = started.pid;
      if (startedPid === null) {
        throw new Error('expected a pid from ensureBackgroundServer');
      }
      pid = startedPid;
      expect(started.status).toBe('started');
      expect(started.reused).toBe(false);
      expect(started.pid).toBeGreaterThan(0);
      expect(started.controlUrl).toBe(`http://127.0.0.1:${port}/`);
      expect(started.gatewayUrl).toBe(`http://127.0.0.1:${gatewayPort}/`);
      expect(started.logFile).toBe(paths.serverLogFile);
      expect(started.pidFile).toBe(paths.pidFile);
      expect(readPidFile(paths.pidFile)).toBe(startedPid);
      expect(await isDevdockRunning('127.0.0.1', port)).toBe(true);
      expect(
        await waitFor(
          () =>
            existsSync(paths.serverLogFile) &&
            readFileSync(paths.serverLogFile, 'utf8').includes('fake server listening'),
        ),
      ).toBe(true);

      const again = await ensureBackgroundServer(options);
      expect(again.status).toBe('already-running');
      expect(again.reused).toBe(true);
      expect(again.pid).toBe(startedPid);
      const log = readFileSync(paths.serverLogFile, 'utf8');
      expect(log.split('fake server listening').length - 1).toBe(1);

      const stopped = await stopServer({ config, graceAttempts: 80 });
      expect(stopped).toEqual({ status: 'stopped', pid: startedPid });
      expect(existsSync(paths.pidFile)).toBe(false);
      expect(await isDevdockRunning('127.0.0.1', port, { timeoutMs: 300 })).toBe(false);
      await waitFor(() => !isProcessAlive(startedPid), 2000);
      expect(isProcessAlive(startedPid)).toBe(false);
      pid = null;

      const stoppedAgain = await stopServer({ config });
      expect(stoppedAgain.status).toBe('not-running');
    } finally {
      if (pid !== null && isProcessAlive(pid)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // ignore
        }
      }
    }
  });

  it('reports a failed startup with the exit code and redacted log tail, and cleans the pid file', async () => {
    const dir = newDir();
    const repo = writeFakeRepo(dir);
    const port = await getFreePort();
    const gatewayPort = await getFreePort();
    const config = makeTestConfig({ dir, server: { port, gatewayPort } });
    const configPath = writeTestConfig(dir, config);
    const paths = getDevdockPaths(config);
    try {
      await ensureBackgroundServer({
        config,
        configPath,
        env: { ...process.env, HOME: join(dir, 'home'), FAKE_PORT: String(port), FAKE_FAIL: '1' },
        cwd: dir,
        repoRoot: repo,
        mode: 'dist',
        timeoutMs: 8000,
        healthIntervalMs: 100,
        graceAttempts: 1,
      });
      expect.unreachable('fake server should fail');
    } catch (error) {
      expect(error).toBeInstanceOf(CliError);
      const cliError = error as CliError;
      expect(cliError.message).toContain('server 进程启动后退出');
      expect(cliError.message).toContain('退出码 3');
      expect(cliError.hint).toContain(paths.serverLogFile);
      expect(cliError.hint).toContain('fake server failing on purpose');
    }
    expect(existsSync(paths.pidFile)).toBe(false);
    expect(await isDevdockRunning('127.0.0.1', port, { timeoutMs: 300 })).toBe(false);
  });

  it('detects an unresponsive pid-managed process and refuses to start a second one', async () => {
    const dir = newDir();
    const port = await getFreePort();
    const gatewayPort = await getFreePort();
    const config = makeTestConfig({ dir, server: { port, gatewayPort } });
    const paths = getDevdockPaths(config);
    mkdirSync(config.dataDir, { recursive: true });
    // The test runner's own pid is alive and its /proc cmdline contains "vitest" (not devdock),
    // so write a pid file pointing at a real node child running a harmless sleep-like script.
    const repo = writeFakeRepo(dir);
    const sleeper = join(repo, 'apps', 'server', 'dist', 'server.js');
    writeFileSync(sleeper, 'setInterval(() => {}, 1000);\n');
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, [sleeper], { stdio: 'ignore', detached: false });
    try {
      await waitFor(() => child.pid !== undefined, 1000);
      writeFileSync(paths.pidFile, `${child.pid}\n`);
      await expect(
        ensureBackgroundServer({
          config,
          configPath: writeTestConfig(dir, config),
          env: { ...process.env, HOME: join(dir, 'home') },
          cwd: dir,
          repoRoot: repo,
          mode: 'dist',
          graceAttempts: 2,
          timeoutMs: 1000,
          healthIntervalMs: 100,
        }),
      ).rejects.toThrow(/健康检查未通过/);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
