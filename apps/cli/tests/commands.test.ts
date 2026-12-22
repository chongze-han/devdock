/* eslint-disable @typescript-eslint/require-await -- injected fakes intentionally use synchronous bodies */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import cliPackage from '../package.json';
import { openDatabase } from '@devdock/core/db';
import { runCli } from '../src/lib/run-cli.js';
import { createMemoryIO } from '../src/ui/io.js';
import type { CliDeps } from '../src/lib/context.js';
import { locateRepoRoot } from '../src/lib/runtime.js';
import {
  cleanupDir,
  fakeGit,
  fetchFromHandler,
  healthBody,
  jsonResponse,
  makeDocStats,
  makeRouteView,
  makeTempDir,
  makeTestConfig,
  missingGit,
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

function routesResponse(items = [makeRouteView()]): Record<string, unknown> {
  return {
    items,
    gateway: { host: '127.0.0.1', port: 8080, baseUrl: 'http://127.0.0.1:8080' },
  };
}

interface ApiHandlers {
  stats?: () => Response;
  routes?: () => Response;
}

/** Fake control API: health + docs stats + proxy routes. Records API tokens seen. */
function apiFetch(handlers: ApiHandlers = {}, seenTokens: string[] = []): typeof fetch {
  return fetchFromHandler((url, init) => {
    const headers = new Headers(init?.headers);
    if (url.endsWith('/api/v1/health')) {
      return jsonResponse(healthBody());
    }
    if (url.endsWith('/api/v1/docs/stats')) {
      seenTokens.push(headers.get('x-api-token') ?? '');
      return handlers.stats !== undefined ? handlers.stats() : jsonResponse(makeDocStats());
    }
    if (url.endsWith('/api/v1/proxy/routes')) {
      seenTokens.push(headers.get('x-api-token') ?? '');
      return handlers.routes !== undefined ? handlers.routes() : jsonResponse(routesResponse());
    }
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'unexpected' } }, 404);
  });
}

describe('help, version and removed commands', () => {
  it('prints global help with the v0.4.0 command set (no up/down/restart/logs) and no Docker', async () => {
    const dir = newDir();
    const io = createMemoryIO({ color: false, columns: 200 });
    const code = await runCli(argv('--help'), depsFor(dir, { io }));
    expect(code).toBe(0);
    expect(io.errText).toBe('');
    for (const command of [
      'init',
      'serve',
      'status',
      'routes',
      'docs',
      'index',
      'open',
      'doctor',
    ]) {
      expect(io.outText).toMatch(new RegExp(`^\\s{2}${command}\\b`, 'm'));
    }
    for (const removed of ['up', 'down', 'restart', 'logs']) {
      expect(io.outText).not.toMatch(new RegExp(`^\\s{2}${removed}\\b`, 'm'));
    }
    expect(io.outText).toContain('--config');
    expect(io.outText).not.toContain('Docker');
    expect(io.outText).toContain('GitHub / Gitea 仓库文档库');
  });

  it('removed Docker commands are rejected as unknown commands', async () => {
    const dir = newDir();
    for (const removed of ['up', 'down', 'restart', 'logs']) {
      const io = createMemoryIO({ color: false });
      const code = await runCli(argv(removed), depsFor(dir, { io }));
      expect(code, removed).not.toBe(0);
      expect(io.errText, removed).toMatch(/unknown command/i);
    }
    const withArgs = createMemoryIO({ color: false });
    expect(await runCli(argv('down', '--volumes'), depsFor(dir, { io: withArgs }))).not.toBe(0);
    expect(withArgs.errText).toMatch(/unknown command/i);
  });

  it('--version / -V print the package version', async () => {
    const dir = newDir();
    for (const flag of ['--version', '-V']) {
      const io = createMemoryIO({ color: false });
      const code = await runCli(argv(flag), depsFor(dir, { io }));
      expect(code).toBe(0);
      expect(io.outText.trim()).toBe(cliPackage.version);
    }
  });

  it('--help works for each command and reflects the no-Docker behaviour', async () => {
    const dir = newDir();
    const help = async (args: string[]): Promise<{ code: number; text: string }> => {
      const io = createMemoryIO({ color: false, columns: 200 });
      const code = await runCli(argv(...args), depsFor(dir, { io }));
      return { code, text: io.outText + io.errText };
    };

    const initHelp = await help(['init', '--help']);
    expect(initHelp.code).toBe(0);
    for (const word of [
      '--yes',
      '不会阻止初始化',
      '不需要 Docker',
      'DEVDOCK_DATA_DIR',
      'DEVDOCK_SERVE_TIMEOUT_MS',
      'v0.2',
      'v0.3',
      'gitea/runner',
      'docs.roots / docs.watch',
      'GitHub/Gitea 仓库',
      '0.0.0.0:80',
      '/devdock',
      'DEVDOCK_WORKBENCH_PATH',
      'DEVDOCK_API_TOKEN',
      'API 令牌',
      '仅打印一次',
      '请保存',
      '不会自动创建任何路由',
      '--prefix /gitea',
    ]) {
      expect(initHelp.text).toContain(word);
    }
    expect(initHelp.text).not.toContain('Docker 环境不可用');
    expect(initHelp.text).not.toContain('文档目录/根名');
    expect(initHelp.text).not.toContain('选择文档目录');
    expect(initHelp.text).not.toContain('8080');

    const serveHelp = await help(['serve', '--help']);
    expect(serveHelp.code).toBe(0);
    for (const word of ['--daemon', '--stop', '120 秒', 'DEVDOCK_SERVER_MODE', 'server.log']) {
      expect(serveHelp.text).toContain(word);
    }
    expect(serveHelp.text).not.toContain('Docker 容器');

    const statusHelp = await help(['status', '--help']);
    expect(statusHelp.code).toBe(0);
    for (const word of [
      '/api/v1/docs/stats',
      '/api/v1/proxy/routes',
      '--json',
      '离',
      'apiTokenConfigured',
      'portalUrl',
      'workbenchUrl',
      '网关门户',
      'API 令牌',
      '不输出令牌值',
    ]) {
      expect(statusHelp.text).toContain(word);
    }
    expect(statusHelp.text).not.toContain('8080');

    const routesHelp = await help(['routes', '--help']);
    expect(routesHelp.code).toBe(0);
    for (const word of [
      'list',
      'add',
      'remove',
      'app.localhost',
      'gitea',
      '/devdock',
      '工作台保留路径',
      '不会自动创建任何路由',
    ]) {
      expect(routesHelp.text).toContain(word);
    }
    expect(routesHelp.text).not.toContain('自动 Gitea 路由');

    const addHelp = await help(['routes', 'add', '--help']);
    expect(addHelp.code).toBe(0);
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
      '/gitea',
      '/devdock',
      'server.workbenchPath',
    ]) {
      expect(addHelp.text).toContain(word);
    }
    expect(addHelp.text).not.toContain('gitea.localhost');

    const docsHelp = await help(['docs', '--help']);
    expect(docsHelp.code).toBe(0);
    for (const word of ['discover', 'add', 'sync', 'list', 'remove']) {
      expect(docsHelp.text).toContain(word);
    }
    expect(docsHelp.text).not.toContain('--no-index');
    expect(docsHelp.text).toContain('控制 API');

    const openHelp = await help(['open', '--help']);
    expect(openHelp.code).toBe(0);
    expect(openHelp.text).toContain('仅支持 web');
    expect(openHelp.text).not.toContain('devdock open gitea');
    expect(openHelp.text).not.toContain('open gitea');
    for (const word of ['网关工作台', '/devdock/', 'workbenchPath', '本机控制台直连', 'API 令牌']) {
      expect(openHelp.text).toContain(word);
    }

    const doctorHelp = await help(['doctor', '--help']);
    expect(doctorHelp.code).toBe(0);
    for (const word of [
      'Node',
      'SQLite',
      'git',
      'Web 静态资源',
      '服务端入口',
      '控制 API',
      'API 令牌',
      '--json',
    ]) {
      expect(doctorHelp.text).toContain(word);
    }
    expect(doctorHelp.text).not.toContain('Docker');

    const indexHelp = await help(['index', '--help']);
    expect(indexHelp.code).toBe(0);
    for (const word of ['--json', 'POST /api/v1/docs/reindex', 'doc_repos']) {
      expect(indexHelp.text).toContain(word);
    }
    expect(indexHelp.text).not.toContain('--watch');
  });

  it('returns non-zero for unknown commands/options and missing args; bare routes prints help to stderr', async () => {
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

    const docsRoot = createMemoryIO({ color: false });
    const docsCode = await runCli(argv('docs'), depsFor(dir, { io: docsRoot }));
    expect(docsCode).toBe(1);
    expect(docsRoot.errText).toContain('add');

    const missingTarget = createMemoryIO({ color: false });
    expect(await runCli(argv('routes', 'remove'), depsFor(dir, { io: missingTarget }))).not.toBe(0);
    const missingUrl = createMemoryIO({ color: false });
    expect(await runCli(argv('docs', 'add'), depsFor(dir, { io: missingUrl }))).not.toBe(0);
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

  it('validates open target and logs/restart are gone (usage errors exit 2)', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    for (const target of ['gitea', 'bogus']) {
      const io = createMemoryIO({ color: false });
      const code = await runCli(argv('open', target, '--config', configPath), depsFor(dir, { io }));
      expect(code, target).toBe(2);
      expect(io.errText).toContain('无效的打开目标');
      expect(io.errText).toContain('仅支持 web');
    }
    for (const removed of [
      ['logs', 'gitea'],
      ['restart', 'gitea'],
    ]) {
      const io = createMemoryIO({ color: false });
      const code = await runCli(argv(...removed, '--config', configPath), depsFor(dir, { io }));
      expect(code, removed.join(' ')).not.toBe(0);
      expect(io.errText).toMatch(/unknown command/i);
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

  it('reads DEVDOCK_CONFIG; debug stacks appear only with DEVDOCK_DEBUG=1', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45061, gatewayPort: 45062 } });
    const configPath = writeTestConfig(dir, config);
    const okIo = createMemoryIO({ color: false });
    const okCode = await runCli(argv('routes', 'list', '--json'), {
      ...depsFor(dir, { io: okIo, fetch: unreachableFetch }),
      env: { HOME: join(dir, 'home'), DEVDOCK_CONFIG: configPath },
    });
    expect(okCode).toBe(0);
    expect(JSON.parse(okIo.outText)).toMatchObject({ source: 'local', items: [] });

    const explode = async (): Promise<void> => {
      throw new Error('opener exploded');
    };
    const plainIO = createMemoryIO({ color: false });
    const plainCode = await runCli(argv('open', '--config', configPath), {
      ...depsFor(dir, { io: plainIO }),
      open: explode,
    });
    expect(plainCode).toBe(1);
    expect(plainIO.errText).toContain('opener exploded');
    expect(plainIO.errText).not.toMatch(/\n\s+at /);

    const debugIO = createMemoryIO({ color: false });
    const debugCode = await runCli(argv('open', '--config', configPath), {
      ...depsFor(dir, { io: debugIO }),
      env: { HOME: join(dir, 'home'), DEVDOCK_DEBUG: '1' },
      open: explode,
    });
    expect(debugCode).toBe(1);
    expect(debugIO.errText).toContain('opener exploded');
    expect(debugIO.errText).toMatch(/\n\s+at /);
  });
});

describe('open command (web only)', () => {
  it('DEVDOCK_NO_OPEN=1 prints only the gateway workbench URL for `open` and `open web`', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45063, gatewayPort: 45064 } });
    const configPath = writeTestConfig(dir, config);
    for (const args of [['open'], ['open', 'web']]) {
      const io = createMemoryIO({ color: false });
      const code = await runCli(argv(...args, '--config', configPath), {
        ...depsFor(dir, { io }),
        env: { HOME: join(dir, 'home'), DEVDOCK_NO_OPEN: '1' },
      });
      expect(code, args.join(' ')).toBe(0);
      expect(io.outText).toBe('http://localhost:45064/devdock/\n');
      expect(io.errText).toBe('');
    }
  });

  it('calls the injected opener with the gateway workbench URL; failures give a manual hint and exit 1', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45065, gatewayPort: 45066 } });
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
    expect(opened).toEqual([{ url: 'http://localhost:45066/devdock/', platform: 'linux' }]);
    expect(io.outText).toContain('正在打开网关工作台');
    expect(io.outText).toContain('http://localhost:45066/devdock/');
    expect(io.outText).toContain('本机控制台直连');
    expect(io.outText).toContain('http://127.0.0.1:45065/');

    const failIo = createMemoryIO({ color: false });
    const failCode = await runCli(argv('open', '--config', configPath), {
      ...depsFor(dir, { io: failIo }),
      platform: 'linux',
      open: async () => {
        throw new (await import('../src/lib/errors.js')).CliError('未找到系统打开命令 xdg-open', {
          hint: '手动打开: http://localhost:45066/devdock/',
        });
      },
    });
    expect(failCode).toBe(1);
    expect(failIo.errText).toContain('xdg-open');
    expect(failIo.errText).toContain('http://localhost:45066/devdock/');
  });

  it('omits :80, maps 0.0.0.0 → localhost and honours custom workbenchPath/gatewayHost', async () => {
    const dir = newDir();
    const defaults = makeTestConfig({ dir });
    const defaultsPath = writeTestConfig(dir, defaults, 'defaults.yaml');
    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('open', '--config', defaultsPath), {
      ...depsFor(dir, { io }),
      env: { HOME: join(dir, 'home'), DEVDOCK_NO_OPEN: '1' },
    });
    expect(code, io.errText).toBe(0);
    expect(io.outText).toBe('http://localhost/devdock/\n');

    const custom = makeTestConfig({
      dir: newDir(),
      server: {
        port: 45067,
        gatewayPort: 8080,
        gatewayHost: '127.0.0.1',
        workbenchPath: '/console',
      },
    });
    const customPath = writeTestConfig(dir, custom, 'custom.yaml');
    const customIO = createMemoryIO({ color: false });
    const customCode = await runCli(argv('open', '--config', customPath), {
      ...depsFor(dir, { io: customIO }),
      env: { HOME: join(dir, 'home'), DEVDOCK_NO_OPEN: '1' },
    });
    expect(customCode, customIO.errText).toBe(0);
    expect(customIO.outText).toBe('http://127.0.0.1:8080/console/\n');
  });
});

describe('status command (no Docker)', () => {
  it('API offline: prints a clear Chinese message, JSON is structured, exit 1', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45071, gatewayPort: 45072 } });
    const configPath = writeTestConfig(dir, config);

    const jsonIO = createMemoryIO({ color: false });
    const jsonCode = await runCli(argv('status', '--json', '--config', configPath), {
      ...depsFor(dir, { io: jsonIO, fetch: unreachableFetch }),
    });
    expect(jsonCode).toBe(1);
    const payload = JSON.parse(jsonIO.outText) as {
      configPath: string;
      dataDir: string;
      dbPath: string;
      control: { online: boolean; url: string };
      gateway: { url: string; portalUrl: string; workbenchUrl: string };
      apiTokenConfigured: boolean;
      docs: unknown;
      routes: unknown;
      errors: string[];
    };
    expect(payload.configPath).toBe(configPath);
    expect(payload.dataDir).toBe(config.dataDir);
    expect(payload.dbPath).toBe(join(config.dataDir, 'devdock.db'));
    expect(payload.control).toEqual({ online: false, url: 'http://127.0.0.1:45071/' });
    expect(payload.gateway).toEqual({
      url: 'http://localhost:45072/',
      portalUrl: 'http://localhost:45072/',
      workbenchUrl: 'http://localhost:45072/devdock/',
    });
    expect(payload.apiTokenConfigured).toBe(false);
    expect(payload.docs).toBeNull();
    expect(payload.routes).toBeNull();
    expect(payload.errors.join('\n')).toContain('控制服务未运行');
    expect(jsonIO.errText).toBe('');

    const textIO = createMemoryIO({ color: false, columns: 160 });
    const textCode = await runCli(argv('status', '--config', configPath), {
      ...depsFor(dir, { io: textIO, fetch: unreachableFetch }),
    });
    expect(textCode).toBe(1);
    expect(textIO.outText).toContain('devdock 状态');
    expect(textIO.outText).toContain('未运行');
    expect(textIO.outText).toContain('控制 API');
    expect(textIO.outText).toContain('门户 / 导航');
    expect(textIO.outText).toContain('http://localhost:45072/');
    expect(textIO.outText).toContain('网关工作台');
    expect(textIO.outText).toContain('http://localhost:45072/devdock/');
    expect(textIO.outText).toContain('API 令牌');
    expect(textIO.outText).toContain('未配置');
    expect(textIO.outText).toContain('文档数据库');
    expect(textIO.errText).toContain('控制服务未运行');
    expect(textIO.outText + textIO.errText).not.toContain('Docker');
  });

  it('API online: reports docs stats + route count/health; --json structure; sends apiToken', async () => {
    const dir = newDir();
    const token = 'token-0123456789abcdef';
    const config = makeTestConfig({
      dir,
      server: { port: 45073, gatewayPort: 45074 },
      apiToken: token,
    });
    const configPath = writeTestConfig(dir, config);
    const seenTokens: string[] = [];
    const fetchImpl = apiFetch({}, seenTokens);

    const jsonIO = createMemoryIO({ color: false });
    const jsonCode = await runCli(argv('status', '--json', '--config', configPath), {
      ...depsFor(dir, { io: jsonIO, fetch: fetchImpl }),
    });
    expect(jsonCode, jsonIO.errText).toBe(0);
    const payload = JSON.parse(jsonIO.outText) as {
      control: { online: boolean; url: string };
      gateway: { url: string; portalUrl: string; workbenchUrl: string };
      apiTokenConfigured: boolean;
      docs: {
        totalDocs: number;
        totalTags: number;
        lastIndexedAt: number;
        errors: unknown[];
        fts: { tokenizer: string };
        repos: Array<{ name: string; title: string; docCount: number }>;
      };
      routes: {
        count: number;
        items: Array<{ name: string; health: { upstreams: Array<{ status: string }> } }>;
      };
      errors: string[];
    };
    expect(payload.control).toEqual({ online: true, url: 'http://127.0.0.1:45073/' });
    expect(payload.gateway).toEqual({
      url: 'http://localhost:45074/',
      portalUrl: 'http://localhost:45074/',
      workbenchUrl: 'http://localhost:45074/devdock/',
    });
    expect(payload.apiTokenConfigured).toBe(true);
    // The configured token is never exposed by status (JSON or text).
    expect(jsonIO.outText).not.toContain(token);
    expect(payload.docs.totalDocs).toBe(3);
    expect(payload.docs.totalTags).toBe(2);
    expect(payload.docs.repos).toHaveLength(2);
    expect(payload.docs.repos[0]).toEqual({ name: 'handbook', title: '团队手册', docCount: 3 });
    expect(payload.docs.fts.tokenizer).toBe('trigram');
    expect(payload.routes.count).toBe(1);
    expect(payload.routes.items[0]?.name).toBe('docs');
    expect(payload.routes.items[0]?.health.upstreams[0]?.status).toBe('healthy');
    expect(payload.errors).toEqual([]);
    expect(jsonIO.errText).toBe('');
    expect(seenTokens).toEqual([token, token]);

    const textIO = createMemoryIO({ color: false, columns: 160 });
    const textCode = await runCli(argv('status', '--config', configPath), {
      ...depsFor(dir, { io: textIO, fetch: fetchImpl }),
    });
    expect(textCode, textIO.errText).toBe(0);
    for (const word of [
      '文档索引',
      '门户 / 导航',
      '网关工作台',
      'http://localhost:45074/devdock/',
      'API 令牌',
      '已配置',
      '文档数',
      '3',
      '标签数',
      '文档仓库',
      'handbook',
      '2 个',
      '代理路由',
      '路由数量',
      '1',
      'docs',
      '正常',
      '服务在线',
    ]) {
      expect(textIO.outText).toContain(word);
    }
    expect(textIO.errText).toBe('');
    expect(textIO.outText).not.toContain(token);
    expect(textIO.outText).not.toContain('Docker');
    expect(textIO.outText).toContain('内置工作台：/devdock/');

    // empty route list still succeeds and shows the add hint
    const emptyTextIO = createMemoryIO({ color: false, columns: 160 });
    const emptyCode = await runCli(argv('status', '--config', configPath), {
      ...depsFor(dir, {
        io: emptyTextIO,
        fetch: apiFetch({ routes: () => jsonResponse(routesResponse([])) }),
      }),
    });
    expect(emptyCode).toBe(0);
    expect(emptyTextIO.outText).toContain('暂无代理路由');
    expect(emptyTextIO.outText).toContain('gitea --prefix /gitea --strip-prefix');
    expect(emptyTextIO.outText).toContain('内置工作台：/devdock/');
  });

  it('new defaults: gateway :80/0.0.0.0 → http://localhost/, workbench http://localhost/devdock/; preserves explicit 8080/custom path', async () => {
    const dir = newDir();
    const defaults = makeTestConfig({ dir });
    const defaultsPath = writeTestConfig(dir, defaults, 'defaults.yaml');
    const jsonIO = createMemoryIO({ color: false });
    const jsonCode = await runCli(argv('status', '--json', '--config', defaultsPath), {
      ...depsFor(dir, { io: jsonIO, fetch: unreachableFetch }),
    });
    expect(jsonCode).toBe(1);
    const payload = JSON.parse(jsonIO.outText) as {
      gateway: { url: string; portalUrl: string; workbenchUrl: string };
      apiTokenConfigured: boolean;
      errors: string[];
    };
    expect(payload.gateway).toEqual({
      url: 'http://localhost/',
      portalUrl: 'http://localhost/',
      workbenchUrl: 'http://localhost/devdock/',
    });
    expect(payload.apiTokenConfigured).toBe(false);
    expect(jsonIO.outText).not.toContain('8080');

    const custom = makeTestConfig({
      dir: newDir(),
      server: {
        port: 45077,
        gatewayPort: 8080,
        gatewayHost: '127.0.0.1',
        workbenchPath: '/console',
      },
      apiToken: 'status-token-0123456789abcdef',
    });
    const customPath = writeTestConfig(dir, custom, 'custom.yaml');
    const customIO = createMemoryIO({ color: false });
    const customCode = await runCli(argv('status', '--json', '--config', customPath), {
      ...depsFor(dir, { io: customIO, fetch: unreachableFetch }),
    });
    expect(customCode).toBe(1);
    const customPayload = JSON.parse(customIO.outText) as {
      gateway: { url: string; portalUrl: string; workbenchUrl: string };
      apiTokenConfigured: boolean;
    };
    expect(customPayload.gateway).toEqual({
      url: 'http://127.0.0.1:8080/',
      portalUrl: 'http://127.0.0.1:8080/',
      workbenchUrl: 'http://127.0.0.1:8080/console/',
    });
    expect(customPayload.apiTokenConfigured).toBe(true);
    expect(customIO.outText).not.toContain('status-token-0123456789abcdef');
  });

  it('API online but stats/routes query fails: reports errors and exits 1 (auth failure case)', async () => {
    const dir = newDir();
    const config = makeTestConfig({
      dir,
      server: { port: 45075, gatewayPort: 45076 },
      apiToken: 'wrong-token-0123456789',
    });
    const configPath = writeTestConfig(dir, config);
    const unauthorized = (): Response =>
      jsonResponse({ error: { code: 'UNAUTHORIZED', message: '未授权访问' } }, 401);
    const fetchImpl = apiFetch({ stats: unauthorized, routes: unauthorized });

    const jsonIO = createMemoryIO({ color: false });
    const jsonCode = await runCli(argv('status', '--json', '--config', configPath), {
      ...depsFor(dir, { io: jsonIO, fetch: fetchImpl }),
    });
    expect(jsonCode).toBe(1);
    const payload = JSON.parse(jsonIO.outText) as {
      control: { online: boolean };
      docs: unknown;
      routes: unknown;
      errors: string[];
    };
    expect(payload.control.online).toBe(true);
    expect(payload.docs).toBeNull();
    expect(payload.routes).toBeNull();
    expect(payload.errors).toHaveLength(2);
    expect(payload.errors.join('\n')).toContain('文档统计查询失败');
    expect(payload.errors.join('\n')).toContain('路由列表查询失败');
    expect(payload.errors.join('\n')).toContain('未授权访问');

    const textIO = createMemoryIO({ color: false, columns: 160 });
    const textCode = await runCli(argv('status', '--config', configPath), {
      ...depsFor(dir, { io: textIO, fetch: fetchImpl }),
    });
    expect(textCode).toBe(1);
    expect(textIO.errText).toContain('无法获取文档索引统计');
    expect(textIO.errText).toContain('无法获取代理路由列表');
    expect(textIO.outText).toContain('文档索引');
    expect(textIO.outText).toContain('代理路由');
    expect(textIO.errText).toContain('部分状态查询失败');
  });
});

describe('doctor command (no Docker)', () => {
  it('missing config: JSON report has failures, mentions git, and never mentions Docker', async () => {
    const dir = newDir();
    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('doctor', '--json', '--config', join(dir, 'missing.yaml')), {
      ...depsFor(dir, { io }),
      git: fakeGit(),
    });
    expect(code).toBe(1);
    const report = JSON.parse(io.outText) as {
      ok: boolean;
      configPath: string;
      checks: Array<{ name: string; status: string; detail: string }>;
    };
    expect(report.ok).toBe(false);
    const names = report.checks.map((check) => check.name);
    for (const name of ['Node.js', '配置', 'git', 'Web 静态资源', '服务端入口']) {
      expect(names).toContain(name);
    }
    expect(names).not.toContain('Docker');
    expect(report.checks.find((check) => check.name === 'Node.js')?.status).toBe('ok');
    expect(report.checks.find((check) => check.name === '配置')?.status).toBe('fail');
    expect(report.checks.find((check) => check.name === 'git')?.status).toBe('ok');
    // The repo root is located from the CLI module location even when cwd is a temp dir.
    expect(report.checks.find((check) => check.name === '服务端入口')?.status).toBe('ok');
  });

  it('passes with a valid config, writable dataDir, SQLite, git, server entry and online API', async () => {
    const repoRoot = locateRepoRoot({ cwd: process.cwd() });
    expect(repoRoot).not.toBeNull();
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45081, gatewayPort: 45082 } });
    mkdirSync(config.dataDir, { recursive: true });
    const handle = openDatabase({ path: join(config.dataDir, 'devdock.db') });
    handle.close();
    const configPath = writeTestConfig(dir, config);

    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(argv('doctor', '--json', '--config', configPath), {
      env: { HOME: join(dir, 'home') },
      cwd: repoRoot ?? dir,
      io,
      git: fakeGit('2.45.1'),
      fetch: apiFetch(),
    });
    expect(code, io.outText + io.errText).toBe(0);
    const report = JSON.parse(io.outText) as {
      ok: boolean;
      configPath: string;
      checks: Array<{ name: string; status: string; detail: string }>;
    };
    expect(report.ok).toBe(true);
    expect(report.configPath).toBe(configPath);
    const byName = new Map(report.checks.map((check) => [check.name, check]));
    for (const name of [
      'Node.js',
      '配置',
      '数据目录',
      'SQLite 数据库',
      'git',
      'Web 静态资源',
      '服务端入口',
      '控制 API',
      'API 令牌',
    ]) {
      expect(byName.has(name), name).toBe(true);
    }
    expect(byName.has('Docker')).toBe(false);
    expect(byName.get('Node.js')?.status).toBe('ok');
    expect(byName.get('配置')?.status).toBe('ok');
    expect(byName.get('数据目录')?.status).toBe('ok');
    expect(byName.get('SQLite 数据库')?.status).toBe('ok');
    expect(byName.get('git')?.detail).toContain('2.45.1');
    expect(byName.get('服务端入口')?.status).toBe('ok');
    expect(byName.get('控制 API')?.status).toBe('ok');
    expect(byName.get('控制 API')?.detail).toContain('在线');
    // v0.7: a missing API token is a warning only (gateway workbench API blocked, direct console still fine).
    expect(byName.get('API 令牌')?.status).toBe('warn');
    expect(byName.get('API 令牌')?.detail).toContain('未配置');
    expect(byName.get('API 令牌')?.detail).toContain('/devdock/');
    expect(byName.get('API 令牌')?.detail).toContain('仍可用');
    expect(report.ok).toBe(true);

    const textIO = createMemoryIO({ color: false, columns: 160 });
    const textCode = await runCli(argv('doctor', '--config', configPath), {
      env: { HOME: join(dir, 'home') },
      cwd: repoRoot ?? dir,
      io: textIO,
      git: fakeGit(),
      fetch: apiFetch(),
    });
    expect(textCode).toBe(0);
    expect(textIO.outText).toContain('devdock 自检');
    expect(textIO.outText).toContain('自检通过');
    expect(textIO.outText + textIO.errText).not.toContain('Docker');
  });

  it('missing git is only a warning (does not fail doctor)', async () => {
    const repoRoot = locateRepoRoot({ cwd: process.cwd() });
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45083, gatewayPort: 45084 } });
    mkdirSync(config.dataDir, { recursive: true });
    const handle = openDatabase({ path: join(config.dataDir, 'devdock.db') });
    handle.close();
    const configPath = writeTestConfig(dir, config);
    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('doctor', '--json', '--config', configPath), {
      env: { HOME: join(dir, 'home') },
      cwd: repoRoot ?? dir,
      io,
      git: missingGit(),
      fetch: unreachableFetch,
    });
    expect(code, io.outText + io.errText).toBe(0);
    const report = JSON.parse(io.outText) as {
      ok: boolean;
      checks: Array<{ name: string; status: string; detail: string }>;
    };
    expect(report.ok).toBe(true);
    const git = report.checks.find((check) => check.name === 'git');
    expect(git?.status).toBe('warn');
    expect(git?.detail).toContain('未检测到 git');
    expect(report.checks.find((check) => check.name === '控制 API')?.status).toBe('warn');
  });

  it('API 令牌 check: warns when unset without failing, is ok for config/env tokens, and never prints the token', async () => {
    const repoRoot = locateRepoRoot({ cwd: process.cwd() });
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45085, gatewayPort: 45086 } });
    mkdirSync(config.dataDir, { recursive: true });
    const handle = openDatabase({ path: join(config.dataDir, 'devdock.db') });
    handle.close();
    const noTokenPath = writeTestConfig(dir, config, 'no-token.yaml');

    const warnIO = createMemoryIO({ color: false });
    const warnCode = await runCli(argv('doctor', '--json', '--config', noTokenPath), {
      env: { HOME: join(dir, 'home') },
      cwd: repoRoot ?? dir,
      io: warnIO,
      git: fakeGit(),
      fetch: unreachableFetch,
    });
    expect(warnCode, warnIO.outText + warnIO.errText).toBe(0);
    const warnReport = JSON.parse(warnIO.outText) as {
      ok: boolean;
      checks: Array<{ name: string; status: string; detail: string; hint?: string }>;
    };
    expect(warnReport.ok).toBe(true);
    const warnCheck = warnReport.checks.find((check) => check.name === 'API 令牌');
    expect(warnCheck?.status).toBe('warn');
    expect(warnCheck?.detail).toContain('未配置');
    expect(warnCheck?.detail).toContain('经网关 /devdock/');
    expect(warnCheck?.detail).toContain('本机控制台直连');
    expect(warnCheck?.detail).toContain('仍可用');
    expect(warnCheck?.hint).toContain('devdock init --yes');

    // Text output includes the warning but still succeeds.
    const warnTextIO = createMemoryIO({ color: false, columns: 160 });
    const warnTextCode = await runCli(argv('doctor', '--config', noTokenPath), {
      env: { HOME: join(dir, 'home') },
      cwd: repoRoot ?? dir,
      io: warnTextIO,
      git: fakeGit(),
      fetch: unreachableFetch,
    });
    expect(warnTextCode, warnTextIO.errText).toBe(0);
    expect(warnTextIO.outText).toContain('API 令牌');
    expect(warnTextIO.outText).toContain('自检通过');

    const token = 'doctor-token-0123456789abcdef';
    const withToken = makeTestConfig({
      dir,
      server: { port: 45087, gatewayPort: 45088 },
      apiToken: token,
    });
    const withTokenPath = writeTestConfig(dir, withToken, 'with-token.yaml');
    const okIO = createMemoryIO({ color: false });
    const okCode = await runCli(argv('doctor', '--json', '--config', withTokenPath), {
      env: { HOME: join(dir, 'home') },
      cwd: repoRoot ?? dir,
      io: okIO,
      git: fakeGit(),
      fetch: unreachableFetch,
    });
    expect(okCode, okIO.outText + okIO.errText).toBe(0);
    const okReport = JSON.parse(okIO.outText) as {
      ok: boolean;
      checks: Array<{ name: string; status: string; detail: string }>;
    };
    expect(okReport.ok).toBe(true);
    const okCheck = okReport.checks.find((check) => check.name === 'API 令牌');
    expect(okCheck?.status).toBe('ok');
    expect(okCheck?.detail).toContain('已配置 server.apiToken（不显示）');
    expect(okCheck?.detail).toContain('右上角「API 令牌」');
    expect(okIO.outText).not.toContain(token);
    expect(okIO.errText).not.toContain(token);

    const envToken = 'doctor-env-token-0123456789abcdef';
    const envIO = createMemoryIO({ color: false });
    const envCode = await runCli(argv('doctor', '--json', '--config', noTokenPath), {
      env: { HOME: join(dir, 'home'), DEVDOCK_API_TOKEN: envToken },
      cwd: repoRoot ?? dir,
      io: envIO,
      git: fakeGit(),
      fetch: unreachableFetch,
    });
    expect(envCode, envIO.outText + envIO.errText).toBe(0);
    const envReport = JSON.parse(envIO.outText) as {
      checks: Array<{ name: string; status: string; detail: string }>;
    };
    const envCheck = envReport.checks.find((check) => check.name === 'API 令牌');
    expect(envCheck?.status).toBe('ok');
    expect(envCheck?.detail).toContain('DEVDOCK_API_TOKEN');
    expect(envIO.outText).not.toContain(envToken);
  });
});
