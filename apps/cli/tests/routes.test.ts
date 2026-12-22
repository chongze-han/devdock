import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  proxyRouteCreateSchema,
  type DevdockConfig,
  type ProxyRoute,
  type ProxyRouteCreate,
  type ProxyRoutesResponse,
} from '@devdock/shared';
import { openDatabase } from '@devdock/core/db';
import { ProxyRouteRepository } from '@devdock/core/proxy';
import {
  addRoute,
  ensureGiteaRoute,
  listRoutes,
  removeRoute,
  sameRouteShape,
} from '../src/lib/routes-service.js';
import {
  buildRouteInputFromOptions,
  formatRoutesTable,
  parseHeaderValues,
  runRoutesList,
} from '../src/commands/routes.js';
import { runCli } from '../src/lib/run-cli.js';
import { createRuntime } from '../src/lib/context.js';
import { CliError } from '../src/lib/errors.js';
import { getDevdockPaths } from '../src/lib/runtime.js';
import { createMemoryIO } from '../src/ui/io.js';
import {
  cleanupDir,
  fetchFromHandler,
  healthBody,
  jsonResponse,
  makeRouteView,
  makeTempDir,
  makeTestConfig,
  makeTestAnswers,
  unreachableFetch,
  writeTestConfig,
} from './helpers.js';
import { deriveGiteaRoute } from '../src/prompts/wizard.js';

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

function readRoutes(config: DevdockConfig): ProxyRoute[] {
  const handle = openDatabase({ path: getDevdockPaths(config).dbPath });
  try {
    return new ProxyRouteRepository(handle.db).list();
  } finally {
    handle.close();
  }
}

function giteaInput(prefix = '/gitea'): ProxyRouteCreate {
  return proxyRouteCreateSchema.parse({
    name: 'gitea',
    host: null,
    prefix,
    upstreams: ['http://127.0.0.1:3000'],
    stripPrefix: true,
    healthCheck: { enabled: true, path: '/api/healthz' },
    enabled: true,
  });
}

function routesResponse(items: ProxyRoutesResponse['items']): ProxyRoutesResponse {
  return { items, gateway: { host: 'localhost', port: 8080, baseUrl: 'http://localhost:8080/' } };
}

describe('buildRouteInputFromOptions', () => {
  it('builds a full route input from repeated flags', () => {
    const input = buildRouteInputFromOptions({
      name: ' docs ',
      prefix: '/docs/',
      host: '',
      upstream: ['http://127.0.0.1:4000', 'http://127.0.0.1:4001'],
      stripPrefix: true,
      header: ['X-Demo: 1', 'X-Other: two words'],
    });
    expect(input).toMatchObject({
      name: 'docs',
      host: null,
      prefix: '/docs',
      upstreams: ['http://127.0.0.1:4000', 'http://127.0.0.1:4001'],
      stripPrefix: true,
      headers: { 'x-demo': '1', 'x-other': 'two words' },
      enabled: true,
    });
    expect(input.healthCheck).toMatchObject({ enabled: true, path: '/', removeUnhealthy: true });
  });

  it('honours --no-health-check, --no-remove-unhealthy and --health-path', () => {
    const input = buildRouteInputFromOptions({
      name: 'api',
      upstream: ['http://127.0.0.1:5000'],
      healthCheck: false,
      removeUnhealthy: false,
      healthPath: '/healthz',
      host: 'API.Localhost',
    });
    expect(input.host).toBe('api.localhost');
    expect(input.prefix).toBe('/');
    expect(input.healthCheck).toMatchObject({
      enabled: false,
      path: '/healthz',
      removeUnhealthy: false,
    });
  });

  it('rejects missing name/upstream and malformed headers', () => {
    expect(() => buildRouteInputFromOptions({ upstream: ['http://127.0.0.1:1'] })).toThrow(
      /--name/,
    );
    expect(() => buildRouteInputFromOptions({ name: 'docs', upstream: [] })).toThrow(/--upstream/);
    expect(() => buildRouteInputFromOptions({ name: 'docs', upstream: ['  '] })).toThrow(
      /--upstream/,
    );
    expect(() => parseHeaderValues(['NoColon'])).toThrow(/--header/);
    expect(() => parseHeaderValues([': value'])).toThrow(/--header/);
    expect(() => parseHeaderValues(['X-A: 1', 'x-a: 2'])).toThrow(/重复/);
    expect(() => parseHeaderValues(['X-A: line1\nline2'])).toThrow(/换行/);
    expect(() =>
      buildRouteInputFromOptions({ name: 'bad name', upstream: ['http://127.0.0.1:1'] }),
    ).toThrow(/路由参数无效/);
    expect(() =>
      buildRouteInputFromOptions({ name: 'docs', upstream: ['ftp://127.0.0.1:1'] }),
    ).toThrow(/路由参数无效/);
    expect(() =>
      buildRouteInputFromOptions({
        name: 'docs',
        upstream: ['http://127.0.0.1:1'],
        prefix: 'docs',
      }),
    ).toThrow(/路由参数无效/);
    expect(() =>
      buildRouteInputFromOptions({
        name: 'docs',
        upstream: ['http://127.0.0.1:1'],
        header: ['Host: evil'],
      }),
    ).toThrow(/路由参数无效/);
  });

  it('formats routes tables with health and without health', () => {
    const view = makeRouteView();
    const text = formatRoutesTable([view]);
    expect(text).toContain('ID');
    expect(text).toContain(view.id);
    expect(text).toContain('gitea');
    expect(text).toContain('正常');
    expect(text).not.toContain('undefined');
    const localText = formatRoutesTable([
      {
        id: 'local-id',
        name: 'local',
        host: null,
        prefix: '/',
        upstreams: ['http://127.0.0.1:4000'],
        stripPrefix: false,
        headers: {},
        healthCheck: {
          enabled: true,
          path: '/',
          intervalMs: 15000,
          timeoutMs: 3000,
          failThreshold: 3,
          recoverThreshold: 2,
          removeUnhealthy: true,
        },
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    expect(localText).toContain('local-id');
    expect(localText).toContain('服务未运行');
  });
});

describe('routes API-first behaviour', () => {
  it('lists routes through the API (including apiToken header)', async () => {
    const dir = newDir();
    const config = makeTestConfig({
      dir,
      server: { port: 45001 },
      apiToken: 'token-0123456789abcdef',
    });
    const view = makeRouteView();
    let seenUrl = '';
    let seenToken: string | null = null;
    let seenMethod = '';
    const fetchImpl = fetchFromHandler((url, init) => {
      if (url.endsWith('/api/v1/health')) {
        return jsonResponse(healthBody());
      }
      seenUrl = url;
      seenMethod = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      seenToken = headers.get('x-api-token');
      return jsonResponse(routesResponse([view]));
    });
    const snapshot = await listRoutes(config, { fetch: fetchImpl });
    expect(seenUrl).toBe('http://127.0.0.1:45001/api/v1/proxy/routes');
    expect(seenMethod).toBe('GET');
    expect(seenToken).toBe('token-0123456789abcdef');
    expect(snapshot.source).toBe('api');
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.gateway.baseUrl).toBe('http://localhost:8080/');
  });

  it('adds a route via POST and returns the API view', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45002 } });
    const view = makeRouteView({
      name: 'docs',
      prefix: '/docs',
      upstreams: ['http://127.0.0.1:4000'],
      stripPrefix: true,
    });
    let received: unknown = null;
    let seenMethod = '';
    const fetchImpl = fetchFromHandler((url, init) => {
      if (url.endsWith('/api/v1/health')) {
        return jsonResponse(healthBody());
      }
      seenMethod = init?.method ?? '';
      if (url.endsWith('/proxy/routes') && seenMethod === 'POST') {
        received = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
        return jsonResponse(view, 201);
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'unexpected' } }, 404);
    });
    const input = buildRouteInputFromOptions({
      name: 'docs',
      prefix: '/docs',
      upstream: ['http://127.0.0.1:4000'],
      stripPrefix: true,
    });
    const result = await addRoute(config, input, { fetch: fetchImpl });
    expect(result.source).toBe('api');
    expect(result.route).toEqual(view);
    expect(received).toMatchObject({
      name: 'docs',
      prefix: '/docs',
      upstreams: ['http://127.0.0.1:4000'],
      stripPrefix: true,
    });
  });

  it('surfaces API errors (403 SSRF / 409 conflict) without falling back to the DB', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45003 } });
    const ssrfFetch = fetchFromHandler(() =>
      jsonResponse(
        {
          error: {
            code: 'UPSTREAM_NOT_ALLOWED',
            message: 'upstream 不被允许',
            details: { hint: '仅允许内网地址' },
          },
        },
        403,
      ),
    );
    const input = buildRouteInputFromOptions({ name: 'docs', upstream: ['http://127.0.0.1:4000'] });
    await expect(addRoute(config, input, { fetch: ssrfFetch })).rejects.toMatchObject({
      message: 'upstream 不被允许',
    });
    try {
      await addRoute(config, input, { fetch: ssrfFetch });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).hint).toBe('仅允许内网地址');
      expect((error as CliError).exitCode).toBe(1);
    }
    expect(readRoutes(config)).toEqual([]);

    const conflictFetch = fetchFromHandler(() =>
      jsonResponse({ error: { code: 'CONFLICT', message: '路由名称已存在: docs' } }, 409),
    );
    await expect(addRoute(config, input, { fetch: conflictFetch })).rejects.toThrow(
      /路由名称已存在/,
    );
    await expect(listRoutes(config, { fetch: conflictFetch })).rejects.toThrow(
      /路由名称已存在|unexpected/,
    );
  });

  it('maps 401 to an auth hint', async () => {
    const dir = newDir();
    const config = makeTestConfig({
      dir,
      server: { port: 45004 },
      apiToken: 'token-0123456789abcdef',
    });
    const fetchImpl = fetchFromHandler(() =>
      jsonResponse({ error: { code: 'UNAUTHORIZED', message: '未授权访问' } }, 401),
    );
    try {
      await listRoutes(config, { fetch: fetchImpl });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).message).toContain('未授权访问');
      expect((error as CliError).hint).toContain('鉴权');
    }
  });

  it('removes a route by name: resolves the id via list, then DELETE', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45005 } });
    const view = makeRouteView({ id: 'route-id-1', name: 'docs' });
    const calls: string[] = [];
    const fetchImpl = fetchFromHandler((url, init) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if ((init?.method ?? 'GET') === 'GET' && url.endsWith('/proxy/routes')) {
        return jsonResponse(routesResponse([view]));
      }
      if (init?.method === 'DELETE' && url.endsWith('/proxy/routes/route-id-1')) {
        return jsonResponse({ id: 'route-id-1', deleted: true });
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
    });
    const result = await removeRoute(config, 'docs', { fetch: fetchImpl });
    expect(result).toEqual({ source: 'api', id: 'route-id-1', name: 'docs' });
    expect(calls).toEqual([
      'GET http://127.0.0.1:45005/api/v1/health',
      'GET http://127.0.0.1:45005/api/v1/proxy/routes',
      'DELETE http://127.0.0.1:45005/api/v1/proxy/routes/route-id-1',
    ]);

    await expect(removeRoute(config, 'missing', { fetch: fetchImpl })).rejects.toThrow(
      /未找到路由/,
    );
  });
});

describe('routes local fallback (server unreachable)', () => {
  it('adds, lists and removes routes via the local SQLite DB with notice semantics', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45006 } });
    const input = buildRouteInputFromOptions({
      name: 'docs',
      prefix: '/docs',
      upstream: ['http://127.0.0.1:4400'],
      header: ['X-Demo: 1'],
    });

    const added = await addRoute(config, input, { fetch: unreachableFetch });
    expect(added.source).toBe('local');
    expect('health' in added.route).toBe(false);
    expect(added.route).toMatchObject({
      name: 'docs',
      prefix: '/docs',
      upstreams: ['http://127.0.0.1:4400'],
      headers: { 'x-demo': '1' },
      stripPrefix: false,
    });

    const snapshot = await listRoutes(config, { fetch: unreachableFetch });
    expect(snapshot.source).toBe('local');
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0]?.name).toBe('docs');
    expect(snapshot.gateway).toEqual({
      host: '127.0.0.1',
      port: 8080,
      baseUrl: 'http://127.0.0.1:8080/',
    });

    const duplicate = await addRoute(config, input, { fetch: unreachableFetch }).catch(
      (error: unknown) => error,
    );
    expect(duplicate).toBeInstanceOf(CliError);
    expect((duplicate as CliError).message).toContain('路由名称已存在');
    expect((duplicate as CliError).hint).toContain('routes remove');

    const removed = await removeRoute(config, 'docs', { fetch: unreachableFetch });
    expect(removed).toEqual({ source: 'local', id: added.route.id, name: 'docs' });
    expect(await listRoutes(config, { fetch: unreachableFetch })).toMatchObject({
      source: 'local',
      items: [],
    });

    const byIdMissing = await removeRoute(config, 'nope', { fetch: unreachableFetch }).catch(
      (error: unknown) => error,
    );
    expect(byIdMissing).toBeInstanceOf(CliError);
    expect((byIdMissing as CliError).message).toContain('未找到路由');
  });

  it('rejects SSRF upstreams in local fallback and writes nothing', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45007 } });
    const input = buildRouteInputFromOptions({
      name: 'metadata',
      upstream: ['http://169.254.169.254/latest/meta-data'],
    });
    try {
      await addRoute(config, input, { fetch: unreachableFetch });
      expect.unreachable('SSRF upstream should be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).message).toMatch(/upstream|SSRF|允许/);
      expect((error as CliError).hint).toMatch(/SSRF/);
    }
    expect(readRoutes(config)).toEqual([]);
  });

  it('allows public upstream hosts explicitly whitelisted in security.allowedUpstreamHosts', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45008 } });
    config.security.allowedUpstreamHosts = ['example.com'];
    const input = buildRouteInputFromOptions({ name: 'public', upstream: ['https://example.com'] });
    const result = await addRoute(config, input, { fetch: unreachableFetch });
    expect(result.source).toBe('local');
    expect(result.route.upstreams).toEqual(['https://example.com']);
  });
});

describe('ensureGiteaRoute', () => {
  it('is idempotent locally: created → unchanged → updated', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45009 } });
    const desired = giteaInput();
    const first = await ensureGiteaRoute(config, desired, { fetch: unreachableFetch });
    expect(first).toMatchObject({ source: 'local', action: 'created' });
    expect(first.route).toMatchObject({ name: 'gitea', prefix: '/gitea', stripPrefix: true });

    const second = await ensureGiteaRoute(config, desired, { fetch: unreachableFetch });
    expect(second).toMatchObject({ source: 'local', action: 'unchanged' });

    const updated = await ensureGiteaRoute(config, giteaInput('/tools/gitea'), {
      fetch: unreachableFetch,
    });
    expect(updated).toMatchObject({ source: 'local', action: 'updated' });
    expect(updated.route.prefix).toBe('/tools/gitea');
    const rows = readRoutes(config);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.prefix).toBe('/tools/gitea');
  });

  it('uses the API when reachable: unchanged → PUT → POST', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45010 } });
    const desired = giteaInput();
    const existing = makeRouteView({
      id: 'gitea-id',
      name: 'gitea',
      prefix: '/gitea',
      upstreams: ['http://127.0.0.1:3000'],
      stripPrefix: true,
      healthCheck: desired.healthCheck,
    });
    expect(sameRouteShape(existing, desired)).toBe(true);

    let state: 'unchanged' | 'changed' | 'empty' = 'unchanged';
    const calls: string[] = [];
    const fetchImpl = fetchFromHandler((url, init) => {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${url}`);
      if (method === 'GET' && url.endsWith('/api/v1/health')) {
        return jsonResponse(healthBody());
      }
      if (method === 'GET') {
        return jsonResponse(routesResponse(state === 'empty' ? [] : [existing]));
      }
      if (method === 'PUT') {
        return jsonResponse({ ...existing, prefix: '/tools/gitea' });
      }
      if (method === 'POST') {
        return jsonResponse({ ...existing, id: 'new-id' }, 201);
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'unexpected' } }, 404);
    });

    const unchanged = await ensureGiteaRoute(config, desired, { fetch: fetchImpl });
    expect(unchanged).toMatchObject({ source: 'api', action: 'unchanged' });
    expect(calls).toEqual([
      'GET http://127.0.0.1:45010/api/v1/health',
      'GET http://127.0.0.1:45010/api/v1/proxy/routes',
    ]);

    state = 'changed';
    calls.length = 0;
    const changed = await ensureGiteaRoute(config, giteaInput('/tools/gitea'), {
      fetch: fetchImpl,
    });
    expect(changed).toMatchObject({ source: 'api', action: 'updated' });
    expect(calls).toEqual([
      'GET http://127.0.0.1:45010/api/v1/health',
      'GET http://127.0.0.1:45010/api/v1/proxy/routes',
      'PUT http://127.0.0.1:45010/api/v1/proxy/routes/gitea-id',
    ]);

    state = 'empty';
    calls.length = 0;
    const created = await ensureGiteaRoute(config, desired, { fetch: fetchImpl });
    expect(created).toMatchObject({ source: 'api', action: 'created' });
    expect(created.route.id).toBe('new-id');
    expect(calls).toContain('POST http://127.0.0.1:45010/api/v1/proxy/routes');
  });

  it('builds the desired route from wizard answers with stripPrefix=true for path mode', () => {
    const dir = newDir();
    const answers = makeTestAnswers({ dir });
    const route = deriveGiteaRoute(answers);
    expect(route).not.toBeNull();
    expect(route?.stripPrefix).toBe(true);
    expect(route?.prefix).toBe('/gitea');
    expect(route?.healthCheck?.path).toBe('/api/healthz');
  });
});

describe('routes command output & API-first CLI fallback', () => {
  it('runRoutesList --json outputs {source, gateway, items} to stdout and warns to stderr on local fallback', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45011 } });
    await addRoute(
      config,
      buildRouteInputFromOptions({
        name: 'docs',
        prefix: '/docs',
        upstream: ['http://127.0.0.1:4400'],
      }),
      { fetch: unreachableFetch },
    );
    const io = createMemoryIO({ color: false });
    const runtime = createRuntime({
      io,
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      fetch: unreachableFetch,
      configPath: writeTestConfig(dir, config),
    });
    const code = await runRoutesList(runtime, { json: true });
    expect(code).toBe(0);
    const payload = JSON.parse(io.outText) as {
      source: string;
      gateway: { baseUrl: string };
      items: Array<{ name: string }>;
    };
    expect(payload.source).toBe('local');
    expect(payload.items[0]?.name).toBe('docs');
    expect(payload.gateway.baseUrl).toBe('http://127.0.0.1:8080/');
    expect(io.errText).toContain('服务未运行');
  });

  it('routes list/add/remove work through the CLI with --config before or after the command', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45012 } });
    const configPath = writeTestConfig(dir, config);
    const commonDeps = {
      env: { HOME: join(dir, 'home') },
      cwd: dir,
      fetch: unreachableFetch,
    } as const;

    const io1 = createMemoryIO({ color: false });
    const listCode = await runCli(
      ['node', 'devdock', '--config', configPath, 'routes', 'list', '--json'],
      { ...commonDeps, io: io1 },
    );
    expect(listCode).toBe(0);
    expect(JSON.parse(io1.outText)).toMatchObject({ source: 'local', items: [] });

    const io2 = createMemoryIO({ color: false });
    const addCode = await runCli(
      [
        'node',
        'devdock',
        'routes',
        'add',
        '--name',
        'docs',
        '--prefix',
        '/docs',
        '--upstream',
        'http://127.0.0.1:4400',
        '--upstream',
        'http://127.0.0.1:4401',
        '--strip-prefix',
        '--header',
        'X-Demo: 1',
        '--config',
        configPath,
        '--json',
      ],
      { ...commonDeps, io: io2 },
    );
    expect(addCode).toBe(0);
    const added = JSON.parse(io2.outText) as {
      source: string;
      route: { name: string; upstreams: string[]; headers: Record<string, string> };
    };
    expect(added.source).toBe('local');
    expect(added.route.name).toBe('docs');
    expect(added.route.upstreams).toEqual(['http://127.0.0.1:4400', 'http://127.0.0.1:4401']);
    expect(added.route.headers).toEqual({ 'x-demo': '1' });
    expect(io2.errText).toContain('路由已保存到本地数据库');
    expect(readRoutes(config).map((route) => route.name)).toEqual(['docs']);

    const io3 = createMemoryIO({ color: false });
    const removeCode = await runCli(
      ['node', 'devdock', 'routes', 'remove', 'docs', '--config', configPath, '--json'],
      { ...commonDeps, io: io3 },
    );
    expect(removeCode).toBe(0);
    expect(JSON.parse(io3.outText)).toMatchObject({ source: 'local', name: 'docs', deleted: true });
    expect(readRoutes(config)).toEqual([]);
  });

  it('an invalid route add (missing upstream) exits 2 before touching config', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45013 } });
    const configPath = writeTestConfig(dir, config);
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      ['node', 'devdock', 'routes', 'add', '--name', 'docs', '--config', configPath],
      {
        io,
        env: { HOME: join(dir, 'home') },
        cwd: dir,
      },
    );
    expect(code).toBe(2);
    expect(io.errText).toContain('--upstream');
  });
});
