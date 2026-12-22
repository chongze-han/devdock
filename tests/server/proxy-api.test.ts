import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, errorOf, json, type TestApp } from './helpers.js';

const UPSTREAM_A = 'http://127.0.0.1:3000';
const UPSTREAM_B = 'http://127.0.0.1:3001';

let current: TestApp | undefined;

afterEach(async () => {
  if (current !== undefined) {
    const app = current;
    current = undefined;
    await app.close();
  }
});

async function setup(options: Parameters<typeof createTestApp>[0] = {}): Promise<TestApp> {
  current = await createTestApp(options);
  return current;
}

interface RouteInput {
  name: string;
  host?: string | null;
  prefix?: string;
  upstreams: string[];
  stripPrefix?: boolean;
  headers?: Record<string, string>;
  healthCheck?: Record<string, unknown>;
  enabled?: boolean;
}

function routeBody(
  overrides: Partial<RouteInput> & { name: string; upstreams: string[] },
): RouteInput {
  return {
    prefix: '/',
    stripPrefix: false,
    headers: {},
    enabled: true,
    ...overrides,
  };
}

async function createRoute(
  t: TestApp,
  body: RouteInput,
): Promise<{ statusCode: number; body: string; headers: Record<string, unknown> }> {
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/v1/proxy/routes',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify(body),
  });
  return { statusCode: response.statusCode, body: response.body, headers: response.headers };
}

interface RouteView {
  id: string;
  name: string;
  host: string | null;
  prefix: string;
  upstreams: string[];
  stripPrefix: boolean;
  headers: Record<string, string>;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  health: {
    upstreams: Array<{
      upstream: string;
      status: string;
      consecutiveFailures: number;
      consecutiveSuccesses: number;
      lastCheckedAt: number | null;
      lastLatencyMs: number | null;
      lastError: string | null;
    }>;
  };
}

interface RoutesResponse {
  items: RouteView[];
  gateway: { host: string; port: number; baseUrl: string };
}

describe('proxy route CRUD + hot reload', () => {
  it('starts empty and reports gateway information', async () => {
    const t = await setup();
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/proxy/routes' });
    expect(response.statusCode).toBe(200);
    const body = json(response) as unknown as RoutesResponse;
    expect(body.items).toEqual([]);
    expect(body.gateway).toEqual({
      host: '127.0.0.1',
      port: 39002,
      baseUrl: 'http://127.0.0.1:39002',
    });
  });

  it('omits the default port from gateway.baseUrl (default 0.0.0.0:80 → http://localhost), keeping non-default ports explicit', async () => {
    const t = await setup({ gatewayHost: '0.0.0.0', gatewayPort: 80 });
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/proxy/routes' });
    expect(response.statusCode).toBe(200);
    expect((json(response) as unknown as RoutesResponse).gateway).toEqual({
      host: '0.0.0.0',
      port: 80,
      baseUrl: 'http://localhost',
    });
  });

  it('creates (201 bare view), reads, updates (200) and deletes (200) with immediate registry hot reload', async () => {
    const t = await setup();
    const created = await createRoute(
      t,
      routeBody({
        name: 'myapp',
        prefix: '/myapp',
        upstreams: [`${UPSTREAM_A}/`],
        stripPrefix: true,
        headers: { 'X-Custom': 'yes' },
      }),
    );
    expect(created.statusCode).toBe(201);
    const view = json(created) as unknown as RouteView;
    expect(view.id).toEqual(expect.any(String));
    expect(view.name).toBe('myapp');
    expect(view.host).toBeNull();
    expect(view.prefix).toBe('/myapp');
    // trailing slash normalised by shared schema
    expect(view.upstreams).toEqual([UPSTREAM_A]);
    expect(view.stripPrefix).toBe(true);
    expect(view.headers).toEqual({ 'x-custom': 'yes' });
    expect(view.enabled).toBe(true);
    expect(view.createdAt).toEqual(expect.any(Number));
    expect(view.updatedAt).toEqual(expect.any(Number));
    expect(view.health.upstreams).toHaveLength(1);
    expect(view.health.upstreams[0]).toMatchObject({
      upstream: UPSTREAM_A,
      status: 'unknown',
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      lastCheckedAt: null,
      lastLatencyMs: null,
      lastError: null,
    });

    // Hot reload: the registry (used by the gateway) sees the route immediately.
    expect(t.registry.match({ path: '/myapp/api/healthz' })?.id).toBe(view.id);
    const resolved = await t.registry.resolve({
      path: '/myapp/api/healthz',
      search: '?x=1',
    });
    expect(resolved?.route.id).toBe(view.id);
    expect(resolved?.upstream).toBe(UPSTREAM_A);
    expect(resolved?.targetUrl).toBe(`${UPSTREAM_A}/api/healthz?x=1`);

    const list = await t.app.inject({ method: 'GET', url: '/api/v1/proxy/routes' });
    expect(list.statusCode).toBe(200);
    const listed = json(list) as unknown as RoutesResponse;
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.id).toBe(view.id);

    const get = await t.app.inject({ method: 'GET', url: `/api/v1/proxy/routes/${view.id}` });
    expect(get.statusCode).toBe(200);
    expect((json(get) as unknown as RouteView).id).toBe(view.id);

    // Update: new prefix/upstream/stripPrefix takes effect without restarting.
    const updatedResponse = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/proxy/routes/${view.id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(
        routeBody({
          name: 'myapp',
          prefix: '/git',
          upstreams: [UPSTREAM_B],
          stripPrefix: false,
          enabled: true,
        }),
      ),
    });
    expect(updatedResponse.statusCode).toBe(200);
    const updated = json(updatedResponse) as unknown as RouteView;
    expect(updated.id).toBe(view.id);
    expect(updated.prefix).toBe('/git');
    expect(updated.upstreams).toEqual([UPSTREAM_B]);
    expect(updated.stripPrefix).toBe(false);
    expect(updated.createdAt).toBe(view.createdAt);
    expect(updated.headers).toEqual({});
    expect(t.registry.match({ path: '/myapp/api/healthz' })).toBeUndefined();
    const resolvedUpdated = await t.registry.resolve({ path: '/git/api/healthz', search: '' });
    expect(resolvedUpdated?.targetUrl).toBe(`${UPSTREAM_B}/git/api/healthz`);

    // Delete: 200 with {id, deleted:true}; registry forgets it immediately.
    const deleted = await t.app.inject({
      method: 'DELETE',
      url: `/api/v1/proxy/routes/${view.id}`,
    });
    expect(deleted.statusCode).toBe(200);
    expect(json(deleted)).toEqual({ id: view.id, deleted: true });
    expect(t.registry.match({ path: '/git/api/healthz' })).toBeUndefined();
    await expect(t.registry.resolve({ path: '/git/x' })).resolves.toBeNull();
    expect(t.repo.list()).toEqual([]);

    const gone = await t.app.inject({ method: 'GET', url: `/api/v1/proxy/routes/${view.id}` });
    expect(gone.statusCode).toBe(404);
    expect(errorOf(gone).code).toBe('ROUTE_NOT_FOUND');

    const secondDelete = await t.app.inject({
      method: 'DELETE',
      url: `/api/v1/proxy/routes/${view.id}`,
    });
    expect(secondDelete.statusCode).toBe(404);
    expect(errorOf(secondDelete).code).toBe('ROUTE_NOT_FOUND');
  });

  it('supports host routes and reports 404 for unknown ids', async () => {
    const t = await setup();
    const created = await createRoute(
      t,
      routeBody({ name: 'sub', host: 'MyApp.Localhost', prefix: '/', upstreams: [UPSTREAM_A] }),
    );
    expect(created.statusCode).toBe(201);
    const view = json(created) as unknown as RouteView;
    expect(view.host).toBe('myapp.localhost');
    expect(t.registry.match({ host: 'myapp.localhost:8080', path: '/x' })?.id).toBe(view.id);
    expect(t.registry.match({ host: 'other.localhost', path: '/x' })).toBeUndefined();

    const missing = await t.app.inject({ method: 'GET', url: '/api/v1/proxy/routes/nope' });
    expect(missing.statusCode).toBe(404);
    expect(errorOf(missing).code).toBe('ROUTE_NOT_FOUND');

    const missingUpdate = await t.app.inject({
      method: 'PUT',
      url: '/api/v1/proxy/routes/nope',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(routeBody({ name: 'x', upstreams: [UPSTREAM_A] })),
    });
    expect(missingUpdate.statusCode).toBe(404);
    expect(errorOf(missingUpdate).code).toBe('ROUTE_NOT_FOUND');
  });

  it('maps duplicate names to 409 CONFLICT on create and update', async () => {
    const t = await setup();
    const first = await createRoute(
      t,
      routeBody({ name: 'alpha', prefix: '/a', upstreams: [UPSTREAM_A] }),
    );
    expect(first.statusCode).toBe(201);

    const duplicate = await createRoute(
      t,
      routeBody({ name: 'alpha', prefix: '/b', upstreams: [UPSTREAM_B] }),
    );
    expect(duplicate.statusCode).toBe(409);
    const conflict = errorOf(duplicate);
    expect(conflict.code).toBe('CONFLICT');
    expect(t.repo.list()).toHaveLength(1);

    const second = await createRoute(
      t,
      routeBody({ name: 'beta', prefix: '/b', upstreams: [UPSTREAM_B] }),
    );
    expect(second.statusCode).toBe(201);
    const betaId = (json(second) as unknown as RouteView).id;

    const rename = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/proxy/routes/${betaId}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(routeBody({ name: 'alpha', prefix: '/b', upstreams: [UPSTREAM_B] })),
    });
    expect(rename.statusCode).toBe(409);
    expect(errorOf(rename).code).toBe('CONFLICT');

    // Updating with its own name is not a conflict.
    const self = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/proxy/routes/${betaId}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(routeBody({ name: 'beta', prefix: '/b2', upstreams: [UPSTREAM_B] })),
    });
    expect(self.statusCode).toBe(200);
  });
});

describe('proxy route request validation', () => {
  it('rejects malformed bodies with 400 VALIDATION_ERROR + issues', async () => {
    const t = await setup();
    const invalidBodies: unknown[] = [
      {},
      { name: 'no-upstreams' },
      { name: 'x', upstreams: [] },
      { name: 'x', upstreams: ['not-a-url'] },
      { name: 'x', upstreams: ['ftp://127.0.0.1:21'] },
      { name: 'x', upstreams: ['http://user:pass@127.0.0.1:3000'] },
      { name: 'x', upstreams: ['http://127.0.0.1:3000', 'http://127.0.0.1:3000'] },
      { name: 'bad name!', upstreams: [UPSTREAM_A] },
      { name: 'x', prefix: 'no-slash', upstreams: [UPSTREAM_A] },
      { name: 'x', prefix: '/a/../b', upstreams: [UPSTREAM_A] },
      { name: 'x', upstreams: [UPSTREAM_A], headers: { host: 'evil.example' } },
      { name: 'x', upstreams: [UPSTREAM_A], headers: { 'x-bad': 'line\nbreak' } },
      { name: 'x', upstreams: [UPSTREAM_A], unexpected: true },
      {
        name: 'x',
        upstreams: [UPSTREAM_A],
        healthCheck: { enabled: true, intervalMs: 1000, timeoutMs: 1000 },
      },
      { name: 'x', upstreams: [UPSTREAM_A], stripPrefix: 'yes' },
    ];
    for (const body of invalidBodies) {
      const response = await t.app.inject({
        method: 'POST',
        url: '/api/v1/proxy/routes',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify(body),
      });
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      const error = errorOf(response);
      expect(error.code, JSON.stringify(body)).toBe('VALIDATION_ERROR');
      expect((error.details as { issues: unknown[] }).issues.length).toBeGreaterThan(0);
    }
    expect(t.repo.list()).toEqual([]);

    const noBody = await t.app.inject({ method: 'POST', url: '/api/v1/proxy/routes' });
    expect(noBody.statusCode).toBe(400);
    expect(errorOf(noBody).code).toBe('VALIDATION_ERROR');

    const badJson = await t.app.inject({
      method: 'POST',
      url: '/api/v1/proxy/routes',
      headers: { 'content-type': 'application/json' },
      payload: '{oops',
    });
    expect(badJson.statusCode).toBe(400);
    expect(errorOf(badJson).code).toBe('INVALID_JSON');
  });
});

describe('SSRF policy on route create/update', () => {
  it('refuses metadata/link-local and public IP upstreams with 403 UPSTREAM_NOT_ALLOWED (nothing persisted)', async () => {
    const t = await setup();
    for (const upstream of [
      'http://169.254.169.254/latest/meta-data',
      'http://8.8.8.8:80',
      'http://[2001:4860:4860::8888]:80',
    ]) {
      const response = await createRoute(
        t,
        routeBody({ name: 'blocked', prefix: '/blocked', upstreams: [upstream] }),
      );
      expect(response.statusCode, upstream).toBe(403);
      const error = errorOf(response);
      expect(error.code, upstream).toBe('UPSTREAM_NOT_ALLOWED');
      expect(error.message, upstream).toContain('不在允许');
      expect(t.repo.list(), upstream).toEqual([]);
      expect(t.registry.match({ path: '/blocked/x' }), upstream).toBeUndefined();
    }

    // A rejection is logged at warn level without a stack trace.
    const warn = t.logs
      .lines()
      .find((line) => line.code === 'UPSTREAM_NOT_ALLOWED' && line.level === 40);
    expect(warn).toBeDefined();
    expect(warn?.err).toBeUndefined();
    expect(JSON.stringify(warn)).not.toContain('stack');
  });

  it('also applies the policy on update and leaves the existing route intact', async () => {
    const t = await setup();
    const created = await createRoute(
      t,
      routeBody({ name: 'safe', prefix: '/safe', upstreams: [UPSTREAM_A] }),
    );
    expect(created.statusCode).toBe(201);
    const id = (json(created) as unknown as RouteView).id;

    const update = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/proxy/routes/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(
        routeBody({ name: 'safe', prefix: '/safe', upstreams: ['http://169.254.169.254'] }),
      ),
    });
    expect(update.statusCode).toBe(403);
    expect(errorOf(update).code).toBe('UPSTREAM_NOT_ALLOWED');
    expect(t.repo.get(id)?.upstreams).toEqual([UPSTREAM_A]);
    expect(await t.registry.resolve({ path: '/safe/x' })).toMatchObject({
      upstream: UPSTREAM_A,
      targetUrl: `${UPSTREAM_A}/safe/x`,
    });
  });

  it('allows loopback and private upstreams by default and exposes the whitelist', async () => {
    const t = await setup();
    const loopback = await createRoute(
      t,
      routeBody({ name: 'loopback', prefix: '/l', upstreams: ['http://127.0.0.1:4567'] }),
    );
    expect(loopback.statusCode).toBe(201);
    const lan = await createRoute(
      t,
      routeBody({ name: 'lan', prefix: '/lan', upstreams: ['http://192.168.1.50:8080'] }),
    );
    expect(lan.statusCode).toBe(201);
    const localhost = await createRoute(
      t,
      routeBody({ name: 'localhost', prefix: '/lh', upstreams: ['http://localhost:4567'] }),
    );
    expect(localhost.statusCode).toBe(201);

    const whitelist = await t.app.inject({ method: 'GET', url: '/api/v1/proxy/whitelist' });
    expect(whitelist.statusCode).toBe(200);
    const body = json(whitelist) as { allowedUpstreamHosts: string[]; defaults: string[] };
    expect(body.allowedUpstreamHosts).toEqual([]);
    expect(body.defaults.length).toBeGreaterThan(0);
    expect(body.defaults.every((entry) => typeof entry === 'string')).toBe(true);
  });

  it('lets configured allowedUpstreamHosts permit public hostnames (exact and wildcard)', async () => {
    const t = await setup({ allowedUpstreamHosts: ['example.com', '*.example.org'] });
    const whitelist = await t.app.inject({ method: 'GET', url: '/api/v1/proxy/whitelist' });
    expect((json(whitelist) as { allowedUpstreamHosts: string[] }).allowedUpstreamHosts).toEqual([
      'example.com',
      '*.example.org',
    ]);

    const exact = await createRoute(
      t,
      routeBody({ name: 'exact', prefix: '/exact', upstreams: ['http://example.com:8080'] }),
    );
    expect(exact.statusCode).toBe(201);
    const wildcard = await createRoute(
      t,
      routeBody({ name: 'wildcard', prefix: '/wild', upstreams: ['http://api.example.org:9000'] }),
    );
    expect(wildcard.statusCode).toBe(201);

    // Whitelisting example.com does not open other public hosts.
    const other = await createRoute(
      t,
      routeBody({ name: 'other', prefix: '/other', upstreams: ['http://8.8.8.8:80'] }),
    );
    expect(other.statusCode).toBe(403);
    expect(errorOf(other).code).toBe('UPSTREAM_NOT_ALLOWED');

    const resolved = await t.registry.resolve({ path: '/exact/x' });
    expect(resolved?.targetUrl).toBe('http://example.com:8080/exact/x');
  });
});

describe('proxy health views via registry.checkNow()', () => {
  function healthBody(name: string): RouteInput {
    return routeBody({
      name,
      prefix: '/h',
      upstreams: ['http://127.0.0.1:9', 'http://127.0.0.1:10'],
      healthCheck: {
        enabled: true,
        path: '/healthz',
        intervalMs: 5000,
        timeoutMs: 500,
        failThreshold: 1,
        recoverThreshold: 1,
        removeUnhealthy: true,
      },
    });
  }

  it('shows unknown -> unhealthy -> healthy transitions and excludes unhealthy upstreams in resolve', async () => {
    let mode: 'down' | 'up' | 'mixed' = 'down';
    const t = await setup({
      probe: (url) => {
        if (mode === 'down') {
          return Promise.resolve({
            ok: false,
            latencyMs: 3,
            error: 'connect ECONNREFUSED 127.0.0.1',
          });
        }
        if (mode === 'mixed' && url.includes(':9/')) {
          return Promise.resolve({ ok: false, latencyMs: 2, error: 'timeout' });
        }
        return Promise.resolve({ ok: true, latencyMs: 4 });
      },
    });
    const created = await createRoute(t, healthBody('healthy-check'));
    expect(created.statusCode).toBe(201);
    const id = (json(created) as unknown as RouteView).id;

    // Before any probe: unknown -> eligible.
    let view = json(
      await t.app.inject({ method: 'GET', url: `/api/v1/proxy/routes/${id}` }),
    ) as unknown as RouteView;
    expect(view.health.upstreams.map((u) => u.status)).toEqual(['unknown', 'unknown']);

    // All failing: marked unhealthy (failThreshold 1) and resolve throws 503.
    await t.registry.checkNow();
    view = json(
      await t.app.inject({ method: 'GET', url: `/api/v1/proxy/routes/${id}` }),
    ) as unknown as RouteView;
    expect(view.health.upstreams.map((u) => u.status)).toEqual(['unhealthy', 'unhealthy']);
    for (const upstream of view.health.upstreams) {
      expect(upstream.consecutiveFailures).toBe(1);
      expect(upstream.lastCheckedAt).toEqual(expect.any(Number));
      expect(upstream.lastError).toContain('ECONNREFUSED');
      expect(upstream.lastLatencyMs).toEqual(expect.any(Number));
    }
    await expect(t.registry.resolve({ path: '/h/x' })).rejects.toMatchObject({
      status: 503,
      code: 'NO_HEALTHY_UPSTREAM',
    });

    // All recovering: healthy again (recoverThreshold 1), round robin across both.
    mode = 'up';
    await t.registry.checkNow();
    view = json(
      await t.app.inject({ method: 'GET', url: `/api/v1/proxy/routes/${id}` }),
    ) as unknown as RouteView;
    expect(view.health.upstreams.map((u) => u.status)).toEqual(['healthy', 'healthy']);
    for (const upstream of view.health.upstreams) {
      expect(upstream.consecutiveSuccesses).toBe(1);
      expect(upstream.consecutiveFailures).toBe(0);
      expect(upstream.lastError).toBeNull();
      expect(upstream.lastLatencyMs).toBe(4);
    }
    const first = await t.registry.resolve({ path: '/h/x', search: '?q=1' });
    const second = await t.registry.resolve({ path: '/h/x', search: '?q=1' });
    expect(first?.upstream).toBe('http://127.0.0.1:9');
    expect(first?.targetUrl).toBe('http://127.0.0.1:9/h/x?q=1');
    expect(second?.upstream).toBe('http://127.0.0.1:10');

    // One failing is skipped; the healthy one keeps serving.
    mode = 'mixed';
    await t.registry.checkNow();
    view = json(
      await t.app.inject({ method: 'GET', url: `/api/v1/proxy/routes/${id}` }),
    ) as unknown as RouteView;
    expect(view.health.upstreams.map((u) => u.status)).toEqual(['unhealthy', 'healthy']);
    const onlyHealthy = await t.registry.resolve({ path: '/h/y' });
    expect(onlyHealthy?.upstream).toBe('http://127.0.0.1:10');

    // The list endpoint reflects the same health snapshot.
    const list = json(
      await t.app.inject({ method: 'GET', url: '/api/v1/proxy/routes' }),
    ) as unknown as RoutesResponse;
    expect(list.items[0]?.health.upstreams.map((u) => u.status)).toEqual(['unhealthy', 'healthy']);
  });
});

describe('workbench reserved prefix validation (v0.7)', () => {
  it('rejects /devdock and paths beneath it on create with 400 ROUTE_PREFIX_RESERVED, allowing /, /gitea and /devdock-extra', async () => {
    const t = await setup();
    for (const prefix of ['/devdock', '/devdock/', '/devdock/admin', '/devdock/api/v1/docs']) {
      const response = await createRoute(
        t,
        routeBody({ name: 'reserved', prefix, upstreams: [UPSTREAM_A] }),
      );
      expect(response.statusCode, prefix).toBe(400);
      const error = errorOf(response);
      expect(error.code, prefix).toBe('ROUTE_PREFIX_RESERVED');
      expect(error.message, prefix).toContain('/devdock');
      expect(error.message, prefix).toContain('保留');
      // The shared prefix schema normalizes trailing slashes before the service check.
      const normalized = prefix.length > 1 ? prefix.replace(/\/+$/, '') : '/';
      expect(error.details, prefix).toEqual({ workbenchPath: '/devdock', prefix: normalized });
    }
    expect(t.repo.list()).toEqual([]);

    for (const [index, prefix] of [
      '/',
      '/gitea',
      '/devdock-extra',
      '/devdockx',
      '/dev',
    ].entries()) {
      const response = await createRoute(
        t,
        routeBody({ name: `allowed-${index}`, prefix, upstreams: [UPSTREAM_A] }),
      );
      expect(response.statusCode, prefix).toBe(201);
    }
    expect(
      t.repo
        .list()
        .map((route) => route.prefix)
        .sort(),
    ).toEqual(['/', '/dev', '/devdock-extra', '/devdockx', '/gitea'].sort());
  });

  it('applies the reservation on update (keeping the stored route intact) and allows moving to a free prefix', async () => {
    const t = await setup();
    const created = await createRoute(
      t,
      routeBody({ name: 'free', prefix: '/gitea', upstreams: [UPSTREAM_A] }),
    );
    expect(created.statusCode).toBe(201);
    const id = (json(created) as unknown as RouteView).id;

    const reserved = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/proxy/routes/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(
        routeBody({ name: 'free', prefix: '/devdock/app', upstreams: [UPSTREAM_A] }),
      ),
    });
    expect(reserved.statusCode).toBe(400);
    const error = errorOf(reserved);
    expect(error.code).toBe('ROUTE_PREFIX_RESERVED');
    expect(error.details).toEqual({ workbenchPath: '/devdock', prefix: '/devdock/app' });
    expect(t.repo.get(id)?.prefix).toBe('/gitea');

    // Root `/` and other free prefixes remain allowed on update.
    for (const prefix of ['/', '/gitea']) {
      const ok = await t.app.inject({
        method: 'PUT',
        url: `/api/v1/proxy/routes/${id}`,
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify(routeBody({ name: 'free', prefix, upstreams: [UPSTREAM_A] })),
      });
      expect(ok.statusCode, prefix).toBe(200);
      expect((json(ok) as unknown as RouteView).prefix, prefix).toBe(prefix);
    }
  });

  it('uses the configured custom workbenchPath: /devdock is free again, /workbench and /workbench/* are reserved', async () => {
    const t = await setup({ workbenchPath: '/workbench' });

    const freed = await createRoute(
      t,
      routeBody({ name: 'devdock-now-free', prefix: '/devdock', upstreams: [UPSTREAM_A] }),
    );
    expect(freed.statusCode).toBe(201);

    const reserved = await createRoute(
      t,
      routeBody({ name: 'reserved', prefix: '/workbench/admin', upstreams: [UPSTREAM_A] }),
    );
    expect(reserved.statusCode).toBe(400);
    const error = errorOf(reserved);
    expect(error.code).toBe('ROUTE_PREFIX_RESERVED');
    expect(error.details).toEqual({ workbenchPath: '/workbench', prefix: '/workbench/admin' });
    expect(error.message).toContain('/workbench');
  });
});

describe('MCP reserved prefix validation (v0.9)', () => {
  it('rejects /mcp and paths beneath it on create (independent of the workbench path), allowing /mcp-extra, /mcp2 and /gitea', async () => {
    const t = await setup();
    for (const prefix of ['/mcp', '/mcp/', '/mcp/tools', '/mcp/tools/list']) {
      const response = await createRoute(
        t,
        routeBody({ name: 'reserved-mcp', prefix, upstreams: [UPSTREAM_A] }),
      );
      expect(response.statusCode, prefix).toBe(400);
      const error = errorOf(response);
      expect(error.code, prefix).toBe('ROUTE_PREFIX_RESERVED');
      expect(error.message, prefix).toContain('/mcp');
      expect(error.message, prefix).toContain('保留');
      const normalized = prefix.length > 1 ? prefix.replace(/\/+$/, '') : '/';
      expect(error.details, prefix).toEqual({
        workbenchPath: '/devdock',
        mcpPath: '/mcp',
        prefix: normalized,
      });
    }
    expect(t.repo.list()).toEqual([]);

    for (const [index, prefix] of ['/mcp-extra', '/mcp2', '/gitea', '/'].entries()) {
      const response = await createRoute(
        t,
        routeBody({ name: `allowed-mcp-${index}`, prefix, upstreams: [UPSTREAM_A] }),
      );
      expect(response.statusCode, prefix).toBe(201);
    }
  });

  it('applies the /mcp reservation on update without changing the stored route, and even with a custom workbenchPath', async () => {
    const t = await setup({ workbenchPath: '/workbench' });
    const created = await createRoute(
      t,
      routeBody({ name: 'free', prefix: '/gitea', upstreams: [UPSTREAM_A] }),
    );
    expect(created.statusCode).toBe(201);
    const id = (json(created) as unknown as RouteView).id;

    const reserved = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/proxy/routes/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(
        routeBody({ name: 'free', prefix: '/mcp/x', upstreams: [UPSTREAM_A] }),
      ),
    });
    expect(reserved.statusCode).toBe(400);
    const error = errorOf(reserved);
    expect(error.code).toBe('ROUTE_PREFIX_RESERVED');
    expect(error.message).toContain('/mcp');
    expect(error.details).toEqual({
      workbenchPath: '/workbench',
      mcpPath: '/mcp',
      prefix: '/mcp/x',
    });
    expect(t.repo.get(id)?.prefix).toBe('/gitea');

    // `/mcp-extra` is not reserved and can be used on update.
    const ok = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/proxy/routes/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(
        routeBody({ name: 'free', prefix: '/mcp-extra', upstreams: [UPSTREAM_A] }),
      ),
    });
    expect(ok.statusCode).toBe(200);
    expect((json(ok) as unknown as RouteView).prefix).toBe('/mcp-extra');
  });
});
