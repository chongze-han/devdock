import { afterEach, describe, expect, it } from 'vitest';
import { proxyRouteCreateSchema } from '@shared/index.js';
import {
  createTestGateway,
  errorOf,
  rawHttpRequest,
  startUpstream,
  type TestGateway,
  type TestUpstream,
} from './helpers.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) {
      try {
        await cleanup();
      } catch {
        // best-effort teardown
      }
    }
  }
});

async function startGateway(
  options: Parameters<typeof createTestGateway>[0] = {},
): Promise<{ t: TestGateway; base: string; port: number }> {
  const t = await createTestGateway(options);
  cleanups.push(t.close);
  const base = await t.gateway.listen({ host: '127.0.0.1', port: 0 });
  return { t, base, port: Number(new URL(base).port) };
}

async function startUp(handler: Parameters<typeof startUpstream>[0]): Promise<TestUpstream> {
  const upstream = await startUpstream(handler);
  cleanups.push(upstream.close);
  return upstream;
}

function makeLabelUpstream(label: string): Promise<TestUpstream> {
  return startUp((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ upstream: label, path: req.url }));
  });
}

async function addRoute(
  t: TestGateway,
  input: Record<string, unknown>,
): Promise<ReturnType<TestGateway['repo']['create']>> {
  const parsed = proxyRouteCreateSchema.parse({ prefix: '/', ...input });
  const route = t.repo.create(parsed);
  t.registry.refresh();
  return Promise.resolve(route);
}

describe('gateway root portal', () => {
  it('serves the static service portal at / and /index.html with strict security headers; unknown paths stay JSON 404', async () => {
    const { t, base } = await startGateway();
    const response = await rawHttpRequest(base, {
      path: '/',
      headers: { 'x-request-id': 'portal-1' },
    });
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.headers['x-request-id']).toBe('portal-1');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['x-frame-options']).toBe('DENY');
    const csp = String(response.headers['content-security-policy']);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("style-src 'unsafe-inline'");
    expect(csp).toContain('img-src data:');
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('script-src');

    const html = response.text;
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('服务导航');
    expect(html).toContain('工作台');
    expect(html).toContain('href="/sciwork/"');
    expect(html).toContain('还没有手动添加的代理服务');
    expect(html).toContain('#fafafa');
    expect(html).toContain('#21252b');
    expect(html).not.toMatch(/<script\b/i);

    const line = t.logs.lines().find((entry) => entry.requestId === 'portal-1');
    expect(line?.msg).toBe('request completed');
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/');
    expect(line?.status).toBe(200);
    expect(typeof line?.durationMs).toBe('number');
    expect(line?.err).toBeUndefined();

    // `/index.html` behaves like `/` when no root route matches.
    const index = await rawHttpRequest(base, { path: '/index.html' });
    expect(index.status).toBe(200);
    expect(index.headers['content-type']).toContain('text/html');
    expect(index.text).toContain('服务导航');
    expect(index.text).toContain('href="/sciwork/"');

    // Non-root unknown paths and non-GET methods are still unified JSON 404.
    const unknown = await rawHttpRequest(base, { path: '/nope' });
    expect(unknown.status).toBe(404);
    expect(unknown.headers['content-type']).toContain('application/json');
    expect(errorOf(unknown).code).toBe('NO_ROUTE');
    const postRoot = await rawHttpRequest(base, { method: 'POST', path: '/' });
    expect(postRoot.status).toBe(404);
    expect(errorOf(postRoot).code).toBe('NO_ROUTE');

    // Traversal attempts are rejected before the portal check.
    const traversal = await rawHttpRequest(base, { path: '/%2e%2e/secret' });
    expect(traversal.status).toBe(400);
    expect(errorOf(traversal).code).toBe('INVALID_PATH');
  });

  it('answers HEAD / with the portal headers/content-length and no body', async () => {
    const { base } = await startGateway();
    const get = await rawHttpRequest(base, { path: '/' });
    const head = await rawHttpRequest(base, { method: 'HEAD', path: '/' });
    expect(head.status).toBe(200);
    expect(head.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(head.headers['cache-control']).toBe('no-store');
    expect(head.headers['x-content-type-options']).toBe('nosniff');
    expect(head.headers['x-request-id']).toEqual(expect.any(String));
    expect(head.body.length).toBe(0);
    expect(head.headers['content-length']).toBe(String(Buffer.byteLength(get.text)));
    expect(head.headers['content-length']).toBe(String(get.body.length));
  });

  it('lists enabled user routes from the live registry (with health + link), hides disabled routes and never touches upstreams for the portal', async () => {
    const upstream = await startUp((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ upstream: 'A', path: req.url }));
    });
    const { t, base } = await startGateway();

    let html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).toContain('还没有手动添加的代理服务');
    expect(html).not.toContain('href="/gitea/"');

    const route = await addRoute(t, {
      name: 'myapp',
      prefix: '/gitea',
      upstreams: [upstream.url],
    });
    html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).toContain('myapp');
    expect(html).toContain('href="/gitea/"');
    expect(html).toContain('<code class="chip">/gitea/</code>');
    expect(html).toContain('待检查');
    expect(html).not.toContain('还没有手动添加的代理服务');
    // Never expose upstream addresses on the portal.
    expect(html).not.toContain('127.0.0.1');
    expect(html).not.toContain(upstream.url);
    // Rendering the portal must not resolve/select upstreams.
    expect(upstream.requests).toHaveLength(0);

    // The card link actually leads to the proxied service.
    const proxied = await rawHttpRequest(base, { path: '/gitea/hello?x=1' });
    expect(proxied.status).toBe(200);
    expect(JSON.parse(proxied.text)).toEqual({ upstream: 'A', path: '/gitea/hello?x=1' });
    expect(upstream.requests).toHaveLength(1);

    // Disabled routes disappear immediately from the portal.
    t.repo.update(
      route.id,
      proxyRouteCreateSchema.parse({
        name: 'myapp',
        prefix: '/gitea',
        upstreams: [upstream.url],
        enabled: false,
      }),
    );
    t.registry.refresh();
    html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).not.toContain('myapp');
    expect(html).not.toContain('href="/gitea/"');
    expect(html).toContain('还没有手动添加的代理服务');

    // Re-enabling shows it again; deleting returns to the empty state.
    t.repo.update(
      route.id,
      proxyRouteCreateSchema.parse({
        name: 'myapp',
        prefix: '/gitea',
        upstreams: [upstream.url],
        enabled: true,
      }),
    );
    t.registry.refresh();
    expect((await rawHttpRequest(base, { path: '/' })).text).toContain('href="/gitea/"');
    t.repo.remove(route.id);
    t.registry.refresh();
    expect((await rawHttpRequest(base, { path: '/' })).text).toContain('还没有手动添加的代理服务');
  });

  it('reflects live upstream health transitions in the portal (待检查 → 部分异常 → 全部异常 → 运行正常)', async () => {
    const a = await makeLabelUpstream('A');
    const b = await makeLabelUpstream('B');
    let healthy = new Set<string>();
    const { t, base } = await startGateway({
      probe: (url) => {
        const origin = new URL(url).origin;
        return Promise.resolve(
          healthy.has(origin)
            ? { ok: true, latencyMs: 1 }
            : { ok: false, latencyMs: 1, error: 'probe failed' },
        );
      },
    });
    await addRoute(t, {
      name: 'pool',
      prefix: '/pool',
      upstreams: [a.url, b.url],
      healthCheck: {
        enabled: true,
        path: '/health',
        intervalMs: 5000,
        timeoutMs: 500,
        failThreshold: 1,
        recoverThreshold: 1,
        removeUnhealthy: true,
      },
    });

    let html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).toContain('待检查');
    expect(html).toContain('2 个节点待检查');

    healthy = new Set([a.url]);
    await t.registry.checkNow();
    html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).toContain('部分异常');
    expect(html).toContain('1/2 节点健康，1 个异常');

    healthy = new Set();
    await t.registry.checkNow();
    html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).toContain('全部异常');
    expect(html).toContain('2 个节点均异常');

    healthy = new Set([a.url, b.url]);
    await t.registry.checkNow();
    html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).toContain('运行正常');
    expect(html).toContain('2 个节点健康');
  });

  it('keeps root routes working: matching host/root routes proxy / and /index.html; otherwise the portal renders without consuming round-robin cursors', async () => {
    const a = await makeLabelUpstream('A');
    const b = await makeLabelUpstream('B');
    const { t, base, port } = await startGateway();

    // Host-limited root route for `portal.localhost` with two upstreams.
    const hostRoute = await addRoute(t, {
      name: 'hostroot',
      host: 'portal.localhost',
      prefix: '/',
      upstreams: [a.url, b.url],
    });

    // Default host: no matching root route → portal lists the host route card.
    let html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).toContain('hostroot');
    expect(html).toContain(`href="//portal.localhost:${port}/"`);
    expect(html).toContain('待检查');
    // Rendering the portal several times must not advance this route's cursor.
    await rawHttpRequest(base, { path: '/' });
    await rawHttpRequest(base, { path: '/' });

    const first = await rawHttpRequest(base, {
      path: '/',
      headers: { host: `portal.localhost:${port}` },
    });
    expect(first.status).toBe(200);
    expect(JSON.parse(first.text)).toMatchObject({ upstream: 'A', path: '/' });
    const second = await rawHttpRequest(base, {
      path: '/',
      headers: { host: `portal.localhost:${port}` },
    });
    expect(JSON.parse(second.text)).toMatchObject({ upstream: 'B', path: '/' });

    // The route was never resolved during portal rendering; the third selection
    // goes back to A and `/index.html` is proxied for the matching host too.
    const indexForHost = await rawHttpRequest(base, {
      path: '/index.html',
      headers: { host: `portal.localhost:${port}` },
    });
    expect(indexForHost.status).toBe(200);
    expect(JSON.parse(indexForHost.text)).toMatchObject({ upstream: 'A', path: '/index.html' });
    expect((await rawHttpRequest(base, { path: '/index.html' })).text).toContain('服务导航');

    // Removing the host route makes the default-host portal empty.
    t.repo.remove(hostRoute.id);
    t.registry.refresh();
    html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).toContain('还没有手动添加的代理服务');

    // A hostless enabled root route proxies / and /index.html (portal not shown).
    const rootRoute = await addRoute(t, { name: 'root', prefix: '/', upstreams: [a.url] });
    const rootRes = await rawHttpRequest(base, { path: '/' });
    expect(rootRes.status).toBe(200);
    expect(JSON.parse(rootRes.text)).toMatchObject({ upstream: 'A', path: '/' });
    const rootIndex = await rawHttpRequest(base, { path: '/index.html' });
    expect(JSON.parse(rootIndex.text)).toMatchObject({ upstream: 'A', path: '/index.html' });

    // A disabled root route no longer suppresses the portal.
    t.repo.update(
      rootRoute.id,
      proxyRouteCreateSchema.parse({
        name: 'root',
        prefix: '/',
        upstreams: [a.url],
        enabled: false,
      }),
    );
    t.registry.refresh();
    html = (await rawHttpRequest(base, { path: '/' })).text;
    expect(html).toContain('还没有手动添加的代理服务');
    expect(html).toContain('服务导航');

    // After deleting the route the portal remains the / response.
    t.repo.remove(rootRoute.id);
    t.registry.refresh();
    expect((await rawHttpRequest(base, { path: '/' })).text).toContain('工作台');
  });
});
