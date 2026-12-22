import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  defaultProxyHealthCheck,
  type ProxyHealthCheck,
  type ProxyRoute,
  type ProxyRouteView,
} from '@shared/index.js';
import {
  BadRequestError,
  ForbiddenError,
  ServiceUnavailableError,
  isAppError,
} from '@server/core/errors/index.js';
import {
  ProxyRegistry,
  buildProxyTargetUrl,
  buildUpstreamHealthUrl,
  type ProxyProbe,
  type ProxyProbeResult,
  type ProxyRegistryLogger,
} from '@server/core/proxy/index.js';

class MemoryStore {
  routes: ProxyRoute[];

  constructor(routes: ProxyRoute[]) {
    this.routes = routes;
  }

  list(): ProxyRoute[] {
    return this.routes;
  }

  set(routes: ProxyRoute[]): void {
    this.routes = routes;
  }
}

function makeRoute(overrides: Partial<ProxyRoute> = {}): ProxyRoute {
  return {
    id: 'route-1',
    name: 'route-1',
    host: null,
    prefix: '/',
    upstreams: ['http://127.0.0.1:3001'],
    stripPrefix: false,
    headers: {},
    healthCheck: { ...defaultProxyHealthCheck },
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

interface ScriptedProbe {
  probe: ProxyProbe;
  calls: Array<{ url: string; timeoutMs: number }>;
}

function scriptedProbe(
  script: (url: string, timeoutMs: number) => ProxyProbeResult,
): ScriptedProbe {
  const calls: Array<{ url: string; timeoutMs: number }> = [];
  const probe: ProxyProbe = (url, opts) => {
    calls.push({ url, timeoutMs: opts.timeoutMs });
    return Promise.resolve(script(url, opts.timeoutMs));
  };
  return { probe, calls };
}

const alwaysOk: ProxyProbe = () => Promise.resolve({ ok: true, latencyMs: 1 });

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected promise to reject');
}

function upstreamStatuses(view: ProxyRouteView | undefined): string[] {
  return (view?.health.upstreams ?? []).map((entry) => entry.status);
}

describe('proxy URL helpers', () => {
  it('builds health-check URLs from the upstream base and health path', () => {
    expect(buildUpstreamHealthUrl('http://127.0.0.1:3000', '/healthz')).toBe(
      'http://127.0.0.1:3000/healthz',
    );
    expect(buildUpstreamHealthUrl('http://127.0.0.1:3000/', '/api/healthz')).toBe(
      'http://127.0.0.1:3000/api/healthz',
    );
    expect(buildUpstreamHealthUrl('http://127.0.0.1:3000/base/', '/healthz')).toBe(
      'http://127.0.0.1:3000/base/healthz',
    );
    expect(buildUpstreamHealthUrl('http://127.0.0.1:3000', '/')).toBe('http://127.0.0.1:3000/');
  });

  it('builds forwarded target URLs, stripping only the matched prefix and keeping raw query', () => {
    expect(
      buildProxyTargetUrl(
        'http://127.0.0.1:3000/',
        '/gitea/api/healthz',
        '?a=1&b=%20',
        true,
        '/gitea',
      ),
    ).toBe('http://127.0.0.1:3000/api/healthz?a=1&b=%20');
    expect(buildProxyTargetUrl('http://127.0.0.1:3000', '/gitea', '', true, '/gitea')).toBe(
      'http://127.0.0.1:3000/',
    );
    expect(buildProxyTargetUrl('http://127.0.0.1:3000', '/gitea/', '', true, '/gitea')).toBe(
      'http://127.0.0.1:3000/',
    );
    expect(buildProxyTargetUrl('http://127.0.0.1:3000', '/gitea/x', '', false, '/gitea')).toBe(
      'http://127.0.0.1:3000/gitea/x',
    );
    expect(buildProxyTargetUrl('http://127.0.0.1:3000', '/x/y', '?q=1', true, '/')).toBe(
      'http://127.0.0.1:3000/x/y?q=1',
    );
    expect(buildProxyTargetUrl('http://127.0.0.1:3000/base', '/x', '', false, '/')).toBe(
      'http://127.0.0.1:3000/base/x',
    );
  });
});

describe('ProxyRegistry route matching', () => {
  function makeRegistry(): { registry: ProxyRegistry; store: MemoryStore } {
    const store = new MemoryStore([
      makeRoute({
        id: 'host-root',
        name: 'host-root',
        host: 'gitea.localhost',
        prefix: '/',
        upstreams: ['http://127.0.0.1:4100'],
        updatedAt: 100,
      }),
      makeRoute({
        id: 'root',
        name: 'root',
        prefix: '/',
        upstreams: ['http://127.0.0.1:4200'],
        updatedAt: 900,
      }),
      makeRoute({
        id: 'api',
        name: 'api',
        prefix: '/api',
        upstreams: ['http://127.0.0.1:4300'],
        updatedAt: 800,
      }),
      makeRoute({
        id: 'api-v2',
        name: 'api-v2',
        prefix: '/api/v2',
        upstreams: ['http://127.0.0.1:4400'],
        updatedAt: 700,
      }),
      makeRoute({
        id: 'apix',
        name: 'apix',
        prefix: '/apix',
        upstreams: ['http://127.0.0.1:4500'],
        updatedAt: 1000,
      }),
      makeRoute({
        id: 'other-host',
        name: 'other-host',
        host: 'other.localhost',
        prefix: '/',
        upstreams: ['http://127.0.0.1:4600'],
        updatedAt: 1100,
      }),
      makeRoute({
        id: 'disabled-host',
        name: 'disabled-host',
        host: 'gitea.localhost',
        prefix: '/',
        upstreams: ['http://127.0.0.1:4700'],
        updatedAt: 1200,
        enabled: false,
      }),
    ]);
    const registry = new ProxyRegistry({ store, probe: alwaysOk });
    return { registry, store };
  }

  it('prefers an exact host, then the longest prefix, and ignores disabled routes', () => {
    const { registry } = makeRegistry();
    // Host-specific routes beat host-less routes, even with a longer host-less prefix.
    expect(registry.match({ host: 'gitea.localhost:8080', path: '/anything' })?.id).toBe(
      'host-root',
    );
    expect(registry.match({ host: 'gitea.localhost:8080', path: '/api/users' })?.id).toBe(
      'host-root',
    );
    // Host matching is case-insensitive and tolerates a trailing dot / port.
    expect(registry.match({ host: 'GITEA.LOCALHOST:8080', path: '/x' })?.id).toBe('host-root');
    expect(registry.match({ host: 'gitea.localhost.', path: '/x' })?.id).toBe('host-root');
    // Other hosts fall through to host-less routes.
    expect(registry.match({ host: 'unknown.localhost:8080', path: '/' })?.id).toBe('root');
    expect(registry.match({ host: 'other.localhost', path: '/api/users' })?.id).toBe('other-host');
    expect(registry.match({ path: '/' })?.id).toBe('root');
    expect(registry.match({ path: '/api/users' })?.id).toBe('api');
    expect(registry.match({ path: '/api' })?.id).toBe('api');
    expect(registry.match({ path: '/api/' })?.id).toBe('api');
    expect(registry.match({ path: '/api/v2/users' })?.id).toBe('api-v2');
    expect(registry.match({ path: '/api/v2' })?.id).toBe('api-v2');
    expect(registry.match({ path: '/apix' })?.id).toBe('apix');
    expect(registry.match({ path: '/apix/more' })?.id).toBe('apix');
    // Prefix matching happens on segment boundaries.
    expect(registry.match({ path: '/apiary' })?.id).toBe('root');
    expect(registry.match({ path: '/api/v20' })?.id).toBe('api');
    expect(registry.match({ path: '/apiary/more' })?.id).toBe('root');
    // Query strings embedded in the path are ignored for matching.
    expect(registry.match({ path: '/api/users?x=1' })?.id).toBe('api');
  });

  it('breaks ties by updatedAt descending and then id ascending', () => {
    const store = new MemoryStore([
      makeRoute({ id: 'tie-b', name: 'tie-b', updatedAt: 50 }),
      makeRoute({ id: 'newest', name: 'newest', updatedAt: 60 }),
      makeRoute({ id: 'tie-a', name: 'tie-a', updatedAt: 50 }),
    ]);
    const registry = new ProxyRegistry({ store, probe: alwaysOk });
    expect(registry.match({ path: '/' })?.id).toBe('newest');
    store.set(
      store
        .list()
        .filter((route) => route.id !== 'newest')
        .reverse(),
    );
    registry.refresh();
    expect(registry.match({ path: '/' })?.id).toBe('tie-a');
    store.set(store.list().filter((route) => route.id !== 'tie-a'));
    registry.refresh();
    expect(registry.match({ path: '/' })?.id).toBe('tie-b');
  });

  it('returns undefined when no enabled route matches and null from resolve', async () => {
    const store = new MemoryStore([
      makeRoute({ id: 'off', enabled: false, prefix: '/' }),
      makeRoute({ id: 'only-api', prefix: '/api' }),
    ]);
    const registry = new ProxyRegistry({ store, probe: alwaysOk });
    expect(registry.match({ path: '/' })).toBeUndefined();
    expect(registry.match({ path: '/api' })?.id).toBe('only-api');
    await expect(registry.resolve({ path: '/' })).resolves.toBeNull();
    await expect(registry.resolve({ host: 'nope.localhost', path: '/other' })).resolves.toBeNull();
    await expect(registry.resolve({ path: '/api/items' })).resolves.toMatchObject({
      upstream: 'http://127.0.0.1:3001',
    });
  });

  it('rejects traversal and malformed request paths with BadRequestError INVALID_PATH', async () => {
    const { registry } = makeRegistry();
    const invalidPaths = [
      'relative',
      '',
      '/../etc/passwd',
      '/a/../b',
      '/./a',
      '/a/./b',
      '/api/..',
      '/..',
      '/.',
      '/a\\b',
      '/a%5cb',
      '/a%5Cb',
      '/a%00b',
      '/a\0b',
      '/%2e%2e/b',
      '/a/%2E%2E/b',
      '/%2e/b',
      '/api%2f..%2fadmin',
      '/%252e%252e/x',
      '/a%252f..%252fb',
      '/x?ignored=/../etc',
    ];
    for (const path of invalidPaths) {
      if (path === '/x?ignored=/../etc') {
        // Query strings are not part of the path and must not be rejected.
        expect(registry.match({ path })?.id).toBe('root');
        continue;
      }
      let threw = false;
      try {
        registry.match({ path });
      } catch (error) {
        threw = true;
        expect(error).toBeInstanceOf(BadRequestError);
        expect(isAppError(error)).toBe(true);
        expect((error as BadRequestError).status).toBe(400);
        expect((error as BadRequestError).code).toBe('INVALID_PATH');
        expect((error as BadRequestError).details).toMatchObject({ reason: expect.any(String) });
      }
      expect(threw, `expected ${JSON.stringify(path)} to be rejected`).toBe(true);

      const rejection = await captureRejection(registry.resolve({ path }));
      expect(rejection).toBeInstanceOf(BadRequestError);
      expect((rejection as BadRequestError).code).toBe('INVALID_PATH');
    }
    // Invalid paths are rejected even when no route would match.
    await expect(captureRejection(registry.resolve({ path: '/a/../b' }))).resolves.toBeInstanceOf(
      BadRequestError,
    );
  });

  it('accepts safe dot-like, percent-encoded and unicode path segments', () => {
    const { registry } = makeRegistry();
    const safePaths = [
      '/a/..b',
      '/a/.hidden',
      '/a/...',
      '/a/b.c',
      '/api/v1.2',
      '/files/100%25',
      '/a%20b',
      '/%E4%B8%AD%E6%96%87',
      '/a%2Fb',
      '/a%2Eb',
      '/api/x%20y?next=/../etc',
    ];
    for (const path of safePaths) {
      expect(() => registry.match({ path })).not.toThrow();
    }
    expect(registry.match({ path: '/files/100%25' })?.id).toBe('root');
    expect(registry.match({ path: '/api/x%20y?next=/../etc' })?.id).toBe('api');
  });
});

describe('ProxyRegistry.resolve targets', () => {
  function makeRegistry(): ProxyRegistry {
    const store = new MemoryStore([
      makeRoute({
        id: 'gitea',
        name: 'gitea',
        prefix: '/gitea',
        stripPrefix: true,
        upstreams: ['http://127.0.0.1:3000'],
        updatedAt: 10,
      }),
      makeRoute({
        id: 'keep',
        name: 'keep',
        prefix: '/keep',
        stripPrefix: false,
        upstreams: ['http://127.0.0.1:3001'],
        updatedAt: 20,
      }),
      makeRoute({
        id: 'root',
        name: 'root',
        prefix: '/',
        upstreams: ['http://127.0.0.1:3002/base/'],
        updatedAt: 30,
      }),
    ]);
    return new ProxyRegistry({ store, probe: alwaysOk });
  }

  it('strips the prefix only when configured and preserves the raw query', async () => {
    const registry = makeRegistry();
    await expect(
      registry.resolve({ path: '/gitea/api/healthz', search: '?a=1&b=%20' }),
    ).resolves.toMatchObject({
      route: { id: 'gitea' },
      upstream: 'http://127.0.0.1:3000',
      targetUrl: 'http://127.0.0.1:3000/api/healthz?a=1&b=%20',
    });
    await expect(registry.resolve({ path: '/gitea' })).resolves.toMatchObject({
      targetUrl: 'http://127.0.0.1:3000/',
    });
    await expect(registry.resolve({ path: '/gitea/' })).resolves.toMatchObject({
      targetUrl: 'http://127.0.0.1:3000/',
    });
    await expect(registry.resolve({ path: '/gitea/a%20b' })).resolves.toMatchObject({
      targetUrl: 'http://127.0.0.1:3000/a%20b',
    });
    await expect(registry.resolve({ path: '/gitea/x', search: 'a=1' })).resolves.toMatchObject({
      targetUrl: 'http://127.0.0.1:3000/x?a=1',
    });
    // An embedded query is split off and forwarded unchanged.
    await expect(registry.resolve({ path: '/gitea/x?a=1&b=%2F' })).resolves.toMatchObject({
      targetUrl: 'http://127.0.0.1:3000/x?a=1&b=%2F',
    });
    // Query data is never treated as a path (traversal-looking values are fine).
    await expect(registry.resolve({ path: '/gitea/x?next=/../etc' })).resolves.toMatchObject({
      targetUrl: 'http://127.0.0.1:3000/x?next=/../etc',
    });
  });

  it('keeps the full path without stripping and joins upstream base paths', async () => {
    const registry = makeRegistry();
    await expect(registry.resolve({ path: '/keep/api/items?q=1' })).resolves.toMatchObject({
      route: { id: 'keep' },
      targetUrl: 'http://127.0.0.1:3001/keep/api/items?q=1',
    });
    await expect(registry.resolve({ path: '/anything?q=%E4%B8%AD' })).resolves.toMatchObject({
      route: { id: 'root' },
      targetUrl: 'http://127.0.0.1:3002/base/anything?q=%E4%B8%AD',
    });
    await expect(registry.resolve({ path: '/' })).resolves.toMatchObject({
      targetUrl: 'http://127.0.0.1:3002/base/',
    });
  });
});

describe('ProxyRegistry policy enforcement', () => {
  it('re-checks SSRF policy on every resolve (DNS is resolved per connection)', async () => {
    let lookupResult: Array<{ address: string; family: number }> = [
      { address: '10.0.0.5', family: 4 },
    ];
    const lookup = vi.fn(() => Promise.resolve(lookupResult));
    const store = new MemoryStore([
      makeRoute({
        id: 'internal',
        upstreams: ['http://upstream.internal.test:3005'],
      }),
    ]);
    const registry = new ProxyRegistry({
      store,
      probe: alwaysOk,
      policy: { lookup },
    });
    await expect(registry.resolve({ path: '/x', search: '?a=1' })).resolves.toMatchObject({
      upstream: 'http://upstream.internal.test:3005',
      targetUrl: 'http://upstream.internal.test:3005/x?a=1',
    });
    await expect(registry.resolve({ path: '/y' })).resolves.toMatchObject({
      targetUrl: 'http://upstream.internal.test:3005/y',
    });
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledWith('upstream.internal.test');

    // The same hostname now resolves to a public address: the next connection is refused.
    lookupResult = [{ address: '93.184.216.34', family: 4 }];
    const error = await captureRejection(registry.resolve({ path: '/z' }));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect((error as ForbiddenError).status).toBe(403);
    expect((error as ForbiddenError).code).toBe('UPSTREAM_NOT_ALLOWED');
    expect((error as ForbiddenError).details).toMatchObject({
      routeId: 'internal',
      refusals: [
        { upstream: 'http://upstream.internal.test:3005', reason: 'resolved-address-not-allowed' },
      ],
    });
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it('skips disallowed upstreams and picks the next allowed candidate round-robin', async () => {
    const store = new MemoryStore([
      makeRoute({
        id: 'mixed',
        upstreams: ['http://8.8.8.8:81', 'http://127.0.0.1:3001', 'http://169.254.169.254:80'],
      }),
    ]);
    const registry = new ProxyRegistry({ store, probe: alwaysOk });
    await expect(registry.resolve({ path: '/a' })).resolves.toMatchObject({
      upstream: 'http://127.0.0.1:3001',
      targetUrl: 'http://127.0.0.1:3001/a',
    });
    await expect(registry.resolve({ path: '/b' })).resolves.toMatchObject({
      upstream: 'http://127.0.0.1:3001',
      targetUrl: 'http://127.0.0.1:3001/b',
    });
    await expect(registry.resolve({ path: '/c' })).resolves.toMatchObject({
      upstream: 'http://127.0.0.1:3001',
    });
  });

  it('throws ForbiddenError(403, UPSTREAM_NOT_ALLOWED) when no upstream is allowed', async () => {
    const store = new MemoryStore([
      makeRoute({
        id: 'blocked',
        name: 'blocked',
        upstreams: ['http://8.8.8.8:81', 'http://169.254.169.254:80'],
      }),
    ]);
    const registry = new ProxyRegistry({ store, probe: alwaysOk });
    const error = await captureRejection(registry.resolve({ path: '/x' }));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(isAppError(error)).toBe(true);
    const forbidden = error as ForbiddenError;
    expect(forbidden.status).toBe(403);
    expect(forbidden.code).toBe('UPSTREAM_NOT_ALLOWED');
    expect(forbidden.details).toMatchObject({
      routeId: 'blocked',
      upstreams: ['http://8.8.8.8:81', 'http://169.254.169.254:80'],
    });
    const refusals = (forbidden.details as { refusals: Array<{ reason: string }> }).refusals;
    expect(refusals.map((entry) => entry.reason)).toEqual([
      'address-not-allowed',
      'address-not-allowed',
    ]);
  });

  it('allows explicitly whitelisted public upstreams from registry policy', async () => {
    const store = new MemoryStore([
      makeRoute({ id: 'public-ok', upstreams: ['http://8.8.8.8:81'] }),
    ]);
    const registry = new ProxyRegistry({
      store,
      probe: alwaysOk,
      policy: { allowedHosts: ['8.8.8.8'] },
    });
    await expect(registry.resolve({ path: '/x' })).resolves.toMatchObject({
      upstream: 'http://8.8.8.8:81',
      targetUrl: 'http://8.8.8.8:81/x',
    });
  });
});

describe('ProxyRegistry round-robin', () => {
  const u1 = 'http://127.0.0.1:3001';
  const u2 = 'http://127.0.0.1:3002';
  const u3 = 'http://127.0.0.1:3003';

  it('cycles through upstreams per resolve while they are unknown/healthy', async () => {
    const store = new MemoryStore([makeRoute({ id: 'rr', upstreams: [u1, u2, u3] })]);
    const registry = new ProxyRegistry({ store, probe: alwaysOk });
    const picked: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      const resolved = await registry.resolve({ path: `/r${i}` });
      picked.push(resolved?.upstream ?? 'none');
    }
    expect(picked).toEqual([u1, u2, u3, u1, u2, u3, u1]);
  });

  it('keeps an independent cursor per route', async () => {
    const a1 = 'http://127.0.0.1:3101';
    const a2 = 'http://127.0.0.1:3102';
    const b1 = 'http://127.0.0.1:3201';
    const b2 = 'http://127.0.0.1:3202';
    const store = new MemoryStore([
      makeRoute({ id: 'a', prefix: '/a', upstreams: [a1, a2], updatedAt: 1 }),
      makeRoute({ id: 'b', prefix: '/b', upstreams: [b1, b2], updatedAt: 1 }),
    ]);
    const registry = new ProxyRegistry({ store, probe: alwaysOk });
    expect((await registry.resolve({ path: '/a/1' }))?.upstream).toBe(a1);
    expect((await registry.resolve({ path: '/b/1' }))?.upstream).toBe(b1);
    expect((await registry.resolve({ path: '/a/2' }))?.upstream).toBe(a2);
    expect((await registry.resolve({ path: '/b/2' }))?.upstream).toBe(b2);
    expect((await registry.resolve({ path: '/a/3' }))?.upstream).toBe(a1);
  });
});

describe('ProxyRegistry health state machine', () => {
  const upstream = 'http://127.0.0.1:3001';
  const healthCheck: ProxyHealthCheck = {
    enabled: true,
    path: '/healthz',
    intervalMs: 5000,
    timeoutMs: 500,
    failThreshold: 3,
    recoverThreshold: 2,
    removeUnhealthy: true,
  };

  it('starts unknown, needs failThreshold failures, and needs recoverThreshold successes to recover', async () => {
    let clock = 1000;
    let nextResult: ProxyProbeResult = { ok: false, latencyMs: 5, error: 'HTTP 500' };
    const { probe, calls } = scriptedProbe(() => nextResult);
    const store = new MemoryStore([makeRoute({ id: 'state', upstreams: [upstream], healthCheck })]);
    const registry = new ProxyRegistry({
      store,
      probe,
      now: () => clock,
      policy: {},
    });
    expect(registry.getView('state')?.health.upstreams[0]).toEqual({
      upstream,
      status: 'unknown',
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      lastCheckedAt: null,
      lastLatencyMs: null,
      lastError: null,
    });
    expect(registry.getView('does-not-exist')).toBeUndefined();

    // One failure: still unknown; probe URL and timeout are passed through.
    await registry.checkNow('state');
    expect(calls[0]).toEqual({ url: `${upstream}/healthz`, timeoutMs: 500 });
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'unknown',
      consecutiveFailures: 1,
      consecutiveSuccesses: 0,
      lastCheckedAt: 1000,
      lastLatencyMs: 5,
      lastError: 'HTTP 500',
    });

    clock = 2000;
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'unknown',
      consecutiveFailures: 2,
    });

    clock = 3000;
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'unhealthy',
      consecutiveFailures: 3,
      consecutiveSuccesses: 0,
      lastCheckedAt: 3000,
      lastError: 'HTTP 500',
    });
    expect(upstreamStatuses(registry.getView('state'))).toEqual(['unhealthy']);

    clock = 4000;
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'unhealthy',
      consecutiveFailures: 4,
    });

    // First success after unhealthy: counters reset but status needs two successes.
    clock = 5000;
    nextResult = { ok: true, latencyMs: 20 };
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'unhealthy',
      consecutiveFailures: 0,
      consecutiveSuccesses: 1,
      lastCheckedAt: 5000,
      lastLatencyMs: 20,
      lastError: null,
    });

    // A failure during recovery resets the success streak.
    clock = 6000;
    nextResult = { ok: false, latencyMs: 3, error: 'boom' };
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'unhealthy',
      consecutiveFailures: 1,
      consecutiveSuccesses: 0,
      lastLatencyMs: 3,
      lastError: 'boom',
    });

    clock = 7000;
    nextResult = { ok: true, latencyMs: 15 };
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'unhealthy',
      consecutiveSuccesses: 1,
      consecutiveFailures: 0,
      lastCheckedAt: 7000,
      lastLatencyMs: 15,
      lastError: null,
    });
    clock = 8000;
    nextResult = { ok: true, latencyMs: 11 };
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'healthy',
      consecutiveSuccesses: 2,
      consecutiveFailures: 0,
      lastCheckedAt: 8000,
      lastLatencyMs: 11,
      lastError: null,
    });

    // Healthy routes keep serving until failThreshold consecutive failures.
    clock = 9000;
    nextResult = { ok: false, latencyMs: 2, error: 'temporary' };
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'healthy',
      consecutiveFailures: 1,
      consecutiveSuccesses: 0,
      lastError: 'temporary',
    });
    clock = 10000;
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'healthy',
      consecutiveFailures: 2,
    });
    clock = 11000;
    await registry.checkNow('state');
    expect(registry.getView('state')?.health.upstreams[0]).toMatchObject({
      status: 'unhealthy',
      consecutiveFailures: 3,
      lastCheckedAt: 11000,
    });

    // Unknown route ids are a no-op; a full check probes all enabled routes.
    const before = calls.length;
    await registry.checkNow('missing-route');
    expect(calls.length).toBe(before);
    nextResult = { ok: true, latencyMs: 4 };
    await registry.checkNow();
    expect(calls.length).toBe(before + 1);
    expect(registry.getView('state')?.health.upstreams[0]?.status).toBe('unhealthy');
    expect(registry.getView('state')?.health.upstreams[0]?.consecutiveSuccesses).toBe(1);
  });

  it('treats a thrown probe as a failure and resolves checkNow without rejecting', async () => {
    const store = new MemoryStore([
      makeRoute({
        id: 'throws',
        upstreams: [upstream],
        healthCheck: { ...healthCheck, failThreshold: 1, recoverThreshold: 1 },
      }),
    ]);
    const registry = new ProxyRegistry({
      store,
      now: () => 1234,
      policy: {},
      probe: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:3001')),
    });
    await expect(registry.checkNow()).resolves.toBeUndefined();
    expect(registry.getView('throws')?.health.upstreams[0]).toMatchObject({
      status: 'unhealthy',
      consecutiveFailures: 1,
      consecutiveSuccesses: 0,
      lastCheckedAt: 1234,
      lastLatencyMs: 0,
      lastError: 'connect ECONNREFUSED 127.0.0.1:3001',
    });
  });

  it('collapses whitespace and truncates probe errors stored in lastError', async () => {
    const store = new MemoryStore([
      makeRoute({
        id: 'long-error',
        upstreams: [upstream],
        healthCheck: { ...healthCheck, failThreshold: 1 },
      }),
    ]);
    const registry = new ProxyRegistry({
      store,
      now: () => 42,
      policy: {},
      probe: () =>
        Promise.resolve({
          ok: false,
          latencyMs: 0,
          error: `   first line\nsecond\tline ${'x'.repeat(600)}  `,
        }),
    });
    await registry.checkNow();
    const stored = registry.getView('long-error')?.health.upstreams[0];
    expect(stored?.lastError).toBeTruthy();
    expect(stored?.lastError?.length).toBeLessThanOrEqual(400);
    expect(stored?.lastError).not.toContain('\n');
    expect(stored?.lastError?.startsWith('first line second line')).toBe(true);
  });

  it('uses a generic error when a failing probe omits its error message', async () => {
    const store = new MemoryStore([
      makeRoute({
        id: 'no-message',
        upstreams: [upstream],
        healthCheck: { ...healthCheck, failThreshold: 1 },
      }),
    ]);
    const registry = new ProxyRegistry({
      store,
      now: () => 7,
      policy: {},
      probe: () => Promise.resolve({ ok: false, latencyMs: 1.5 }),
    });
    await registry.checkNow();
    expect(registry.getView('no-message')?.health.upstreams[0]).toMatchObject({
      status: 'unhealthy',
      lastError: '健康检查失败',
      lastLatencyMs: 1.5,
    });
  });

  it('never probes a disallowed upstream and records the policy refusal as a failure', async () => {
    const { probe, calls } = scriptedProbe(() => ({ ok: true, latencyMs: 1 }));
    const store = new MemoryStore([
      makeRoute({
        id: 'ssrf-probe',
        upstreams: ['http://169.254.169.254:80'],
        healthCheck: { ...healthCheck, failThreshold: 1 },
      }),
    ]);
    const registry = new ProxyRegistry({ store, probe, now: () => 99, policy: {} });
    await registry.checkNow();
    expect(calls).toEqual([]);
    const health = registry.getView('ssrf-probe')?.health.upstreams[0];
    expect(health).toMatchObject({
      status: 'unhealthy',
      consecutiveFailures: 1,
      lastCheckedAt: 99,
      lastLatencyMs: 0,
    });
    expect(health?.lastError).toBeTruthy();
  });
});

describe('ProxyRegistry health-based upstream selection', () => {
  const u1 = 'http://127.0.0.1:3001';
  const u2 = 'http://127.0.0.1:3002';
  const u3 = 'http://127.0.0.1:3003';
  const fastCheck: ProxyHealthCheck = {
    enabled: true,
    path: '/health',
    intervalMs: 1000,
    timeoutMs: 100,
    failThreshold: 1,
    recoverThreshold: 1,
    removeUnhealthy: true,
  };

  it('skips unhealthy upstreams and throws 503 NO_HEALTHY_UPSTREAM when all are removed', async () => {
    let clock = 1000;
    const { probe } = scriptedProbe((url) =>
      url.startsWith(u2)
        ? { ok: false, latencyMs: 1, error: 'HTTP 503' }
        : { ok: true, latencyMs: 1 },
    );
    const store = new MemoryStore([
      makeRoute({ id: 'rr', upstreams: [u1, u2, u3], healthCheck: fastCheck }),
    ]);
    const registry = new ProxyRegistry({ store, probe, now: () => clock, policy: {} });
    await registry.checkNow();
    expect(upstreamStatuses(registry.getView('rr'))).toEqual(['healthy', 'unhealthy', 'healthy']);

    const picked: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const resolved = await registry.resolve({ path: `/x${i}` });
      picked.push(resolved?.upstream ?? 'none');
    }
    expect(picked).toEqual([u1, u3, u1, u3, u1]);

    // Make the remaining upstreams fail: nothing is eligible any more.
    clock = 2000;
    const store2 = new MemoryStore([
      makeRoute({ id: 'all-down', upstreams: [u1, u2], healthCheck: fastCheck }),
    ]);
    const registry2 = new ProxyRegistry({
      store: store2,
      probe: () => Promise.resolve({ ok: false, latencyMs: 2, error: 'down' }),
      now: () => 5000,
      policy: {},
    });
    await registry2.checkNow();
    expect(upstreamStatuses(registry2.getView('all-down'))).toEqual(['unhealthy', 'unhealthy']);
    const error = await captureRejection(registry2.resolve({ path: '/x' }));
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(isAppError(error)).toBe(true);
    expect((error as ServiceUnavailableError).status).toBe(503);
    expect((error as ServiceUnavailableError).code).toBe('NO_HEALTHY_UPSTREAM');
    expect((error as ServiceUnavailableError).details).toMatchObject({ routeId: 'all-down' });
  });

  it('keeps selecting unhealthy upstreams when removeUnhealthy is false', async () => {
    const { probe } = scriptedProbe((url) =>
      url.startsWith(u2)
        ? { ok: false, latencyMs: 1, error: 'HTTP 503' }
        : { ok: true, latencyMs: 1 },
    );
    const store = new MemoryStore([
      makeRoute({
        id: 'no-remove',
        upstreams: [u1, u2],
        healthCheck: { ...fastCheck, removeUnhealthy: false },
      }),
    ]);
    const registry = new ProxyRegistry({ store, probe, now: () => 1000, policy: {} });
    await registry.checkNow();
    expect(upstreamStatuses(registry.getView('no-remove'))).toEqual(['healthy', 'unhealthy']);
    const picked: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      picked.push((await registry.resolve({ path: `/x${i}` }))?.upstream ?? 'none');
    }
    expect(picked).toEqual([u1, u2, u1, u2]);
  });

  it('does not probe or exclude upstreams when the health check is disabled', async () => {
    const { probe, calls } = scriptedProbe(() => ({ ok: false, latencyMs: 1, error: 'down' }));
    const store = new MemoryStore([
      makeRoute({
        id: 'disabled-hc',
        upstreams: [u1, u2],
        healthCheck: { ...fastCheck, enabled: false },
      }),
    ]);
    const registry = new ProxyRegistry({ store, probe, now: () => 1000, policy: {} });
    await registry.checkNow();
    expect(calls).toEqual([]);
    expect(upstreamStatuses(registry.getView('disabled-hc'))).toEqual(['unknown', 'unknown']);
    expect((await registry.resolve({ path: '/a' }))?.upstream).toBe(u1);
    expect((await registry.resolve({ path: '/b' }))?.upstream).toBe(u2);
  });
});

describe('ProxyRegistry hot refresh', () => {
  const u1 = 'http://127.0.0.1:3001';
  const u2 = 'http://127.0.0.1:3002';
  const u3 = 'http://127.0.0.1:3003';
  const u4 = 'http://127.0.0.1:3004';
  const u5 = 'http://127.0.0.1:3005';
  const checkA: ProxyHealthCheck = {
    enabled: true,
    path: '/healthz',
    intervalMs: 5000,
    timeoutMs: 500,
    failThreshold: 1,
    recoverThreshold: 1,
    removeUnhealthy: true,
  };
  const checkB: ProxyHealthCheck = { ...checkA, path: '/ready' };

  it('applies route changes immediately without rebuilding the registry and reconciles health state', async () => {
    const { probe, calls } = scriptedProbe(() => ({ ok: true, latencyMs: 2 }));
    const store = new MemoryStore([
      makeRoute({ id: 'a', name: 'a', prefix: '/old', upstreams: [u1, u2], healthCheck: checkA }),
      makeRoute({ id: 'b', name: 'b', prefix: '/b', upstreams: [u3], healthCheck: checkB }),
    ]);
    const registry = new ProxyRegistry({ store, probe, now: () => 1000, policy: {} });
    await registry.checkNow();
    expect(calls.map((call) => call.url).sort()).toEqual(
      [`${u1}/healthz`, `${u2}/healthz`, `${u3}/ready`].sort(),
    );
    expect(upstreamStatuses(registry.getView('a'))).toEqual(['healthy', 'healthy']);
    expect(upstreamStatuses(registry.getView('b'))).toEqual(['healthy']);
    const before = registry
      .listViews()
      .map((view) => view.id)
      .sort();
    expect(before).toEqual(['a', 'b']);

    // Update a (new prefix + one new upstream), add c, remove b.
    store.set([
      makeRoute({
        id: 'a',
        name: 'a',
        prefix: '/new',
        upstreams: [u1, u4],
        healthCheck: checkA,
        updatedAt: 500,
      }),
      makeRoute({ id: 'c', name: 'c', prefix: '/c', upstreams: [u5], healthCheck: checkB }),
    ]);
    registry.refresh();

    // Same registry instance now serves the new routing table.
    expect(registry.match({ path: '/new/items' })?.id).toBe('a');
    expect(registry.match({ path: '/old/items' })).toBeUndefined();
    expect(registry.match({ path: '/c/items' })?.id).toBe('c');
    expect(registry.getView('b')).toBeUndefined();
    expect(
      registry
        .listViews()
        .map((view) => view.id)
        .sort(),
    ).toEqual(['a', 'c']);

    // Unchanged upstream u1 keeps its healthy state; new upstreams start unknown.
    expect(registry.getView('a')?.health.upstreams).toMatchObject([
      { upstream: u1, status: 'healthy', consecutiveSuccesses: 1 },
      { upstream: u4, status: 'unknown', consecutiveSuccesses: 0, lastCheckedAt: null },
    ]);
    expect(upstreamStatuses(registry.getView('c'))).toEqual(['unknown']);

    // Resolution immediately targets the new upstream table (cursor starts at u1).
    await expect(registry.resolve({ path: '/new/items' })).resolves.toMatchObject({
      route: { id: 'a' },
      upstream: u1,
      targetUrl: `${u1}/new/items`,
    });
    await expect(registry.resolve({ path: '/c/items' })).resolves.toMatchObject({
      route: { id: 'c' },
      upstream: u5,
      targetUrl: `${u5}/c/items`,
    });

    // checkNow probes only current upstreams.
    calls.length = 0;
    await registry.checkNow();
    expect(calls.map((call) => call.url).sort()).toEqual(
      [`${u1}/healthz`, `${u4}/healthz`, `${u5}/ready`].sort(),
    );
    expect(upstreamStatuses(registry.getView('a'))).toEqual(['healthy', 'healthy']);
    expect(upstreamStatuses(registry.getView('c'))).toEqual(['healthy']);

    // Changing only the prefix preserves health state.
    store.set([
      makeRoute({ id: 'a', name: 'a', prefix: '/newer', upstreams: [u1, u4], healthCheck: checkA }),
      makeRoute({ id: 'c', name: 'c', prefix: '/c', upstreams: [u5], healthCheck: checkB }),
    ]);
    registry.refresh();
    expect(registry.match({ path: '/new/items' })).toBeUndefined();
    expect(registry.match({ path: '/newer/items' })?.id).toBe('a');
    expect(upstreamStatuses(registry.getView('a'))).toEqual(['healthy', 'healthy']);

    // Changing a health-check setting resets that route's state only.
    store.set([
      makeRoute({
        id: 'a',
        name: 'a',
        prefix: '/newer',
        upstreams: [u1, u4],
        healthCheck: { ...checkA, path: '/changed' },
      }),
      makeRoute({ id: 'c', name: 'c', prefix: '/c', upstreams: [u5], healthCheck: checkB }),
    ]);
    registry.refresh();
    expect(upstreamStatuses(registry.getView('a'))).toEqual(['unknown', 'unknown']);
    expect(upstreamStatuses(registry.getView('c'))).toEqual(['healthy']);
    calls.length = 0;
    await registry.checkNow();
    expect(calls.map((call) => call.url).sort()).toEqual(
      [`${u1}/changed`, `${u4}/changed`, `${u5}/ready`].sort(),
    );

    // Disabling a route removes it from matching and probing; re-enabling resets health.
    store.set([
      makeRoute({
        id: 'a',
        name: 'a',
        prefix: '/newer',
        upstreams: [u1, u4],
        healthCheck: { ...checkA, path: '/changed' },
        enabled: false,
      }),
      makeRoute({ id: 'c', name: 'c', prefix: '/c', upstreams: [u5], healthCheck: checkB }),
    ]);
    registry.refresh();
    expect(registry.match({ path: '/newer/items' })).toBeUndefined();
    await expect(registry.resolve({ path: '/newer/items' })).resolves.toBeNull();
    expect(upstreamStatuses(registry.getView('a'))).toEqual(['unknown', 'unknown']);
    calls.length = 0;
    await registry.checkNow();
    expect(calls.map((call) => call.url)).toEqual([`${u5}/ready`]);

    // Removing a route drops its view and state entirely.
    store.set([
      makeRoute({ id: 'c', name: 'c', prefix: '/c', upstreams: [u5], healthCheck: checkB }),
    ]);
    registry.refresh();
    expect(registry.getView('a')).toBeUndefined();
    expect(registry.listViews().map((view) => view.id)).toEqual(['c']);
  });

  it('retains health state when an unrelated route is added', async () => {
    const { probe } = scriptedProbe(() => ({ ok: true, latencyMs: 1 }));
    const store = new MemoryStore([
      makeRoute({ id: 'a', prefix: '/a', upstreams: [u1], healthCheck: checkA }),
    ]);
    const registry = new ProxyRegistry({ store, probe, now: () => 500, policy: {} });
    await registry.checkNow();
    expect(upstreamStatuses(registry.getView('a'))).toEqual(['healthy']);
    store.set([
      ...store.list(),
      makeRoute({ id: 'b', prefix: '/b', upstreams: [u2], healthCheck: checkA }),
    ]);
    registry.refresh();
    expect(upstreamStatuses(registry.getView('a'))).toEqual(['healthy']);
    expect(upstreamStatuses(registry.getView('b'))).toEqual(['unknown']);
  });
});

describe('ProxyRegistry views and logging', () => {
  it('returns defensive snapshots of route and health state', async () => {
    const store = new MemoryStore([
      makeRoute({
        id: 'views',
        name: 'views',
        upstreams: ['http://127.0.0.1:3001', 'http://127.0.0.1:3002'],
      }),
    ]);
    const registry = new ProxyRegistry({ store, probe: alwaysOk, now: () => 100, policy: {} });
    expect(registry.listViews()).toHaveLength(1);
    expect(registry.getView('missing')).toBeUndefined();
    const initial = registry.getView('views');
    expect(initial?.health.upstreams.map((entry) => entry.upstream)).toEqual([
      'http://127.0.0.1:3001',
      'http://127.0.0.1:3002',
    ]);
    expect(initial?.health.upstreams.map((entry) => entry.status)).toEqual(['unknown', 'unknown']);

    const view = registry.getView('views');
    if (view === undefined) {
      throw new Error('expected view');
    }
    view.health.upstreams[0]!.status = 'unhealthy';
    view.health.upstreams[0]!.lastError = 'mutated';
    view.upstreams.push('http://127.0.0.1:9999');
    view.headers['x-mutated'] = 'yes';
    const fresh = registry.getView('views');
    expect(fresh?.health.upstreams[0]?.status).toBe('unknown');
    expect(fresh?.health.upstreams[0]?.lastError).toBeNull();
    expect(fresh?.upstreams).toEqual(['http://127.0.0.1:3001', 'http://127.0.0.1:3002']);
    expect(fresh?.headers).toEqual({});

    await registry.checkNow();
    const afterCheck = registry.getView('views');
    expect(afterCheck?.health.upstreams.map((entry) => entry.status)).toEqual([
      'healthy',
      'healthy',
    ]);
    expect(afterCheck?.health.upstreams[0]?.lastCheckedAt).toBe(100);
  });

  it('logs state transitions and never lets a throwing logger break checks', async () => {
    const entries: Array<{ level: string; message: string; fields?: Record<string, unknown> }> = [];
    const logger: ProxyRegistryLogger = (level, message, fields) => {
      entries.push({ level, message, ...(fields === undefined ? {} : { fields }) });
    };
    let ok = false;
    const store = new MemoryStore([
      makeRoute({
        id: 'logged',
        name: 'logged',
        upstreams: ['http://127.0.0.1:3001'],
        healthCheck: {
          ...defaultProxyHealthCheck,
          path: '/healthz',
          intervalMs: 5000,
          timeoutMs: 500,
          failThreshold: 1,
          recoverThreshold: 1,
        },
      }),
    ]);
    const registry = new ProxyRegistry({
      store,
      now: () => 1000,
      policy: {},
      logger,
      probe: () =>
        Promise.resolve(
          ok ? { ok: true, latencyMs: 3 } : { ok: false, latencyMs: 1, error: 'down' },
        ),
    });
    await registry.checkNow();
    expect(entries.some((entry) => entry.level === 'warn')).toBe(true);
    const warn = entries.find((entry) => entry.level === 'warn');
    expect(warn?.fields).toMatchObject({ routeId: 'logged', upstream: 'http://127.0.0.1:3001' });
    ok = true;
    await registry.checkNow();
    expect(entries.some((entry) => entry.level === 'info')).toBe(true);

    // A broken logger must not affect the state machine.
    const brokenStore = new MemoryStore([
      makeRoute({
        id: 'broken-log',
        upstreams: ['http://127.0.0.1:3001'],
        healthCheck: { ...defaultProxyHealthCheck, failThreshold: 1, recoverThreshold: 1 },
      }),
    ]);
    const brokenRegistry = new ProxyRegistry({
      store: brokenStore,
      now: () => 1,
      policy: {},
      probe: () => Promise.resolve({ ok: false, latencyMs: 0, error: 'nope' }),
      logger: () => {
        throw new Error('logger failed');
      },
    });
    await expect(brokenRegistry.checkNow()).resolves.toBeUndefined();
    expect(upstreamStatuses(brokenRegistry.getView('broken-log'))).toEqual(['unhealthy']);
  });
});

describe('ProxyRegistry scheduler timers', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const timerHealth: ProxyHealthCheck = {
    enabled: true,
    path: '/health',
    intervalMs: 1000,
    timeoutMs: 100,
    failThreshold: 1,
    recoverThreshold: 1,
    removeUnhealthy: true,
  };

  it('does not schedule or probe before start; start probes due routes promptly and stop clears timers', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { probe, calls } = scriptedProbe(() => ({ ok: true, latencyMs: 2 }));
    const store = new MemoryStore([
      makeRoute({
        id: 'timed',
        upstreams: ['http://127.0.0.1:3001', 'http://127.0.0.1:3002'],
        healthCheck: timerHealth,
      }),
    ]);
    const registry = new ProxyRegistry({ store, probe });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual([]);
    expect(registry.getView('timed')?.health.upstreams[0]?.status).toBe('unknown');
    const startTime = Date.now();

    registry.start();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    expect(upstreamStatuses(registry.getView('timed'))).toEqual(['healthy', 'healthy']);
    const firstCheckedAt = registry.getView('timed')?.health.upstreams[0]?.lastCheckedAt;
    expect(firstCheckedAt).toBe(startTime);

    // The next round happens only after intervalMs.
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(4);
    expect(registry.getView('timed')?.health.upstreams[0]?.lastCheckedAt).toBe(startTime + 1000);

    registry.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(4);

    // Starting again resumes probing; start() is idempotent.
    registry.start();
    registry.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(6);
    registry.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honors autoStart and probes routes added by a hot refresh after start', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const { probe, calls } = scriptedProbe(() => ({ ok: true, latencyMs: 1 }));
    const store = new MemoryStore([
      makeRoute({ id: 'first', upstreams: ['http://127.0.0.1:3001'], healthCheck: timerHealth }),
    ]);
    const registry = new ProxyRegistry({ store, probe, autoStart: true });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((call) => call.url)).toEqual(['http://127.0.0.1:3001/health']);

    store.set([
      ...store.list(),
      makeRoute({ id: 'second', upstreams: ['http://127.0.0.1:3002'], healthCheck: timerHealth }),
    ]);
    registry.refresh();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((call) => call.url)).toEqual([
      'http://127.0.0.1:3001/health',
      'http://127.0.0.1:3002/health',
    ]);
    expect(upstreamStatuses(registry.getView('second'))).toEqual(['healthy']);
    registry.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('schedules nothing when every route has health checks disabled or is disabled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    const { probe, calls } = scriptedProbe(() => ({ ok: true, latencyMs: 1 }));
    const store = new MemoryStore([
      makeRoute({
        id: 'hc-off',
        upstreams: ['http://127.0.0.1:3001'],
        healthCheck: { ...timerHealth, enabled: false },
      }),
      makeRoute({ id: 'route-off', upstreams: ['http://127.0.0.1:3002'], enabled: false }),
    ]);
    const registry = new ProxyRegistry({ store, probe });
    registry.start();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual([]);
    registry.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('ProxyRegistry constructor and lifecycle edge cases', () => {
  it('loads routes at construction so match works before start', () => {
    const store = new MemoryStore([makeRoute({ id: 'preloaded', prefix: '/pre' })]);
    const registry = new ProxyRegistry({ store, probe: alwaysOk });
    expect(registry.match({ path: '/pre/x' })?.id).toBe('preloaded');
    expect(registry.getView('preloaded')).toBeDefined();
    // Stop before start is safe and leaves no timer behind.
    expect(() => registry.stop()).not.toThrow();
    registry.stop();
  });

  it('can be constructed with only a store (default probe is not called until started/checked)', () => {
    const store = new MemoryStore([makeRoute({ id: 'minimal' })]);
    const registry = new ProxyRegistry({ store });
    expect(registry.match({ path: '/' })?.id).toBe('minimal');
    registry.stop();
  });
});
