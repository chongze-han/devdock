import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { proxyRouteCreateSchema } from '@shared/index.js';
import { buildGateway } from '@server/gateway/index.js';
import {
  createTestApp,
  createTestGateway,
  errorOf,
  json,
  makeDocRow,
  rawHttpRequest,
  readBody,
  startUpstream,
  type CreateTestAppOptions,
  type CreateTestGatewayOptions,
  type TestApp,
  type TestGateway,
  type TestUpstream,
} from './helpers.js';
import { getFreePort } from './process-helpers.js';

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

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const TOKEN = 'gateway-workbench-token-0123456789';

const INDEX_HTML =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>devdock</title><script src="./theme-boot.js"></script><link rel="stylesheet" href="./assets/app.css"></head><body><div id="root">devdock-spa</div><script type="module" src="./assets/app.js"></script></body></html>';

const WEB_FILES: Record<string, string> = {
  'index.html': INDEX_HTML,
  'theme-boot.js': 'window.__THEME_BOOT__ = true;\n',
  'assets/app.js': 'window.__APP__ = true;\n',
  'assets/app.css': 'body { color: #111; }\n',
};

interface StartedGateway {
  t: TestGateway;
  base: string;
  port: number;
}

async function startGateway(options: CreateTestGatewayOptions = {}): Promise<StartedGateway> {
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

async function startControlEcho(): Promise<TestUpstream> {
  return startUp(async (req, res) => {
    const body = await readBody(req);
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, max-age=9',
      'x-control-custom': 'yes',
      'content-security-policy': "default-src 'self'",
      connection: 'keep-alive, x-secret-resp',
      'x-secret-resp': 'leak',
      'keep-alive': 'timeout=99',
      'proxy-connection': 'keep-alive',
    });
    res.end(
      JSON.stringify({
        method: req.method,
        url: req.url,
        headers: req.headers,
        bodyLength: body.length,
        bodySha256: createHash('sha256').update(body).digest('hex'),
        bodyText: body.toString('utf8'),
      }),
    );
  });
}

interface FullStack {
  t: TestApp;
  gateway: FastifyInstance;
  control: string;
  gatewayBase: string;
  controlPort: number;
  gatewayPort: number;
}

async function startFullStack(options: CreateTestAppOptions = {}): Promise<FullStack> {
  const controlPort = await getFreePort();
  const gatewayPort = await getFreePort();
  const t = await createTestApp({
    ...options,
    port: controlPort,
    gatewayPort,
    gatewayHost: '127.0.0.1',
  });
  await t.app.listen({ host: '127.0.0.1', port: controlPort });
  const gateway = await buildGateway({
    config: t.config,
    registry: t.registry,
    logger: t.logs.logger,
  });
  await gateway.listen({ host: '127.0.0.1', port: gatewayPort });
  cleanups.push(async () => {
    await gateway.close();
    await t.close();
  });
  return {
    t,
    gateway,
    control: `http://127.0.0.1:${controlPort}`,
    gatewayBase: `http://127.0.0.1:${gatewayPort}`,
    controlPort,
    gatewayPort,
  };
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

describe('workbench redirect and routing priority', () => {
  it('308-redirects exact /devdock to /devdock/ preserving the raw query, before user root routes and without touching upstreams', async () => {
    const control = await startControlEcho();
    const user = await startUp((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ upstream: 'user', path: req.url }));
    });
    const { t, base } = await startGateway({ port: control.port });
    // A hostless root route would swallow every path — the built-in workbench
    // must still take precedence for /devdock*.
    await addRoute(t, { name: 'root-user', prefix: '/', upstreams: [user.url] });

    const redirect = await rawHttpRequest(base, {
      path: '/devdock?x=1&y=%2B',
      headers: { 'x-request-id': 'wb-redirect' },
    });
    expect(redirect.status).toBe(308);
    expect(redirect.headers.location).toBe('/devdock/?x=1&y=%2B');
    expect(redirect.headers['x-request-id']).toBe('wb-redirect');
    expect(redirect.headers['cache-control']).toBe('no-store');
    expect(control.requests).toHaveLength(0);
    expect(user.requests).toHaveLength(0);

    // `/devdock/` is forwarded to the control root, not to the user route.
    const root = await rawHttpRequest(base, { path: '/devdock/' });
    expect(root.status).toBe(200);
    expect(control.requests[0]?.url).toBe('/');
    expect(user.requests).toHaveLength(0);

    // The root user route still serves `/` (portal only when no root route matches).
    const home = await rawHttpRequest(base, { path: '/' });
    expect(home.status).toBe(200);
    expect(JSON.parse(home.text)).toMatchObject({ upstream: 'user', path: '/' });
    expect(user.requests).toHaveLength(1);

    // `/devdock-extra` is NOT the workbench namespace → it falls through to the
    // normal user routing (here the hostless root route), never to the control service.
    const similar = await rawHttpRequest(base, { path: '/devdock-extra' });
    expect(similar.status).toBe(200);
    expect(JSON.parse(similar.text)).toMatchObject({ upstream: 'user', path: '/devdock-extra' });
    expect(control.requests).toHaveLength(1);
    expect(user.requests).toHaveLength(2);
  });
});

describe('workbench forwarding to the control service', () => {
  it('strips the prefix, preserves raw path/query/body, sets trusted workbench + forwarding headers, keeps credentials and response headers, and strips hop-by-hop headers', async () => {
    const control = await startControlEcho();
    const { t, base, port } = await startGateway({ port: control.port });
    const rid = 'wb-fwd-1';

    const response = await rawHttpRequest(base, {
      path: '/devdock/docs/a%20b/c?x=1&y=%E4%B8%AD',
      headers: {
        'x-request-id': rid,
        // A client-supplied marker must never reach the control service.
        'x-devdock-workbench-path': '/evil',
        'x-forwarded-for': '203.0.113.5',
        'x-forwarded-proto': 'https',
        'x-api-token': 'client-token-0123456789',
        authorization: 'Bearer abc',
        'x-custom-client': 'abc',
        connection: 'keep-alive, x-secret-hop',
        'x-secret-hop': 'must-not-forward',
        'keep-alive': 'timeout=5',
        'proxy-connection': 'keep-alive',
        te: 'gzip',
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    const echo = JSON.parse(response.text) as {
      method: string;
      url: string;
      headers: Record<string, string | string[] | undefined>;
      bodyLength: number;
      bodySha256: string;
      bodyText: string;
    };
    expect(echo.method).toBe('GET');
    expect(echo.url).toBe('/docs/a%20b/c?x=1&y=%E4%B8%AD');

    const h = echo.headers;
    // Trusted marker: always the configured workbench path, never `/evil`.
    expect(h['x-devdock-workbench-path']).toBe('/devdock');
    expect(h['x-request-id']).toBe(rid);
    expect(h['x-forwarded-for']).toBe('203.0.113.5, 127.0.0.1');
    expect(h['x-forwarded-proto']).toBe('http');
    expect(h['x-forwarded-host']).toBe(`127.0.0.1:${port}`);
    expect(h.host).toBe(control.host);
    // Credentials and normal headers pass through for the control guard.
    expect(h['x-api-token']).toBe('client-token-0123456789');
    expect(h.authorization).toBe('Bearer abc');
    expect(h['x-custom-client']).toBe('abc');
    // Hop-by-hop + Connection-listed headers are not forwarded.
    expect(h['x-secret-hop']).toBeUndefined();
    expect(h['proxy-connection']).toBeUndefined();
    expect(h['keep-alive']).toBeUndefined();
    expect(h.te).toBeUndefined();
    expect(h['transfer-encoding']).toBeUndefined();
    expect(h.connection === undefined || h.connection === 'keep-alive').toBe(true);

    // Control response headers (CSP/cache/custom) are preserved; hop-by-hop leak stripped.
    expect(response.headers['x-request-id']).toBe(rid);
    expect(response.headers['cache-control']).toBe('private, max-age=9');
    expect(response.headers['x-control-custom']).toBe('yes');
    expect(response.headers['content-security-policy']).toBe("default-src 'self'");
    expect(response.headers['x-secret-resp']).toBeUndefined();
    expect(response.headers['proxy-connection']).toBeUndefined();
    expect(response.headers['keep-alive']).not.toBe('timeout=99');
    expect(String(response.headers.connection ?? '')).not.toContain('x-secret-resp');

    // POST body is streamed to the prefixed-stripped control path unchanged.
    const payload = JSON.stringify({ hello: '世界', n: 42 });
    const post = await rawHttpRequest(base, {
      method: 'POST',
      path: '/devdock/api/v1/health',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(post.status).toBe(200);
    const postEcho = JSON.parse(post.text) as typeof echo;
    expect(postEcho.method).toBe('POST');
    expect(postEcho.url).toBe('/api/v1/health');
    expect(postEcho.bodyText).toBe(payload);
    expect(postEcho.bodyLength).toBe(Buffer.byteLength(payload));
    expect(postEcho.headers['content-length']).toBe(String(Buffer.byteLength(payload)));
    expect(postEcho.headers['content-type']).toBe('application/json');
    expect(postEcho.headers['x-devdock-workbench-path']).toBe('/devdock');

    const line = t.logs.lines().find((entry) => entry.requestId === rid);
    expect(line?.msg).toBe('request completed');
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/devdock/docs/a%20b/c');
    expect(line?.status).toBe(200);
    expect(typeof line?.durationMs).toBe('number');
  });
});

describe('workbench without apiToken: gateway-side API gate', () => {
  it('blocks /devdock/api/* (except /api/v1/health) with 403 WORKBENCH_TOKEN_REQUIRED while shell/static/SPA and non-API paths load', async () => {
    const stack = await startFullStack({
      webFiles: WEB_FILES,
      seed: [makeDocRow({ id: 'sample/guide.md', title: 'Guide', html: '<h1>Guide</h1>' })],
    });
    const { t: app, control, gatewayBase } = stack;

    // Trailing-slash redirect keeps the query.
    const redirect = await rawHttpRequest(gatewayBase, { path: '/devdock?x=1' });
    expect(redirect.status).toBe(308);
    expect(redirect.headers.location).toBe('/devdock/?x=1');

    // Workbench shell + static assets + SPA deep links load without a token.
    const shell = await rawHttpRequest(gatewayBase, {
      path: '/devdock/',
      headers: { 'x-request-id': 'wb-shell' },
    });
    expect(shell.status).toBe(200);
    expect(shell.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(shell.headers['content-security-policy']).toContain("default-src 'self'");
    expect(shell.headers['cache-control']).toBe('no-cache');
    expect(shell.headers['x-request-id']).toBe('wb-shell');
    expect(shell.text).toContain('<base href="/devdock/">');
    expect(shell.text).toContain('devdock-spa');
    expect(shell.text).toContain('src="./theme-boot.js"');

    const js = await rawHttpRequest(gatewayBase, { path: '/devdock/assets/app.js' });
    expect(js.status).toBe(200);
    expect(js.headers['content-type']).toContain('javascript');
    expect(js.text).toContain('__APP__');
    const boot = await rawHttpRequest(gatewayBase, { path: '/devdock/theme-boot.js' });
    expect(boot.status).toBe(200);
    expect(boot.text).toContain('__THEME_BOOT__');
    const css = await rawHttpRequest(gatewayBase, { path: '/devdock/assets/app.css' });
    expect(css.status).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');
    const spa = await rawHttpRequest(gatewayBase, { path: '/devdock/routes' });
    expect(spa.status).toBe(200);
    expect(spa.headers['content-type']).toContain('text/html');
    expect(spa.text).toContain('<base href="/devdock/">');
    expect(spa.text).toContain('devdock-spa');

    // `/devdock/apiary` is not the `/api` namespace → served normally.
    const apiary = await rawHttpRequest(gatewayBase, { path: '/devdock/apiary' });
    expect(apiary.status).toBe(200);
    expect(apiary.headers['content-type']).toContain('text/html');
    expect(apiary.text).toContain('<base href="/devdock/">');

    // Health is exempt from the gateway gate (with or without query).
    const health = await rawHttpRequest(gatewayBase, { path: '/devdock/api/v1/health' });
    expect(health.status).toBe(200);
    expect(json(health)).toMatchObject({ status: 'ok', name: 'sciwork' });
    expect(
      (await rawHttpRequest(gatewayBase, { path: '/devdock/api/v1/health?probe=1' })).status,
    ).toBe(200);

    // Every other API path is blocked by the gateway itself.
    for (const [method, path] of [
      ['GET', '/devdock/api/v1/docs'],
      ['POST', '/devdock/api/v1/docs/reindex'],
      ['GET', '/devdock/api/v1/repos'],
      ['GET', '/devdock/api/docs'],
      ['GET', '/devdock/api'],
      ['GET', '/devdock/api/v1/health/extra'],
      ['GET', '/devdock/api/v1/health/../docs'],
    ] as const) {
      const response = await rawHttpRequest(gatewayBase, {
        method,
        path,
        headers:
          method === 'POST'
            ? { 'content-type': 'application/json', 'x-request-id': `wb-block-${path}` }
            : { 'x-request-id': `wb-block-${path}` },
        body: method === 'POST' ? '{}' : undefined,
      });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.headers['content-type'], `${method} ${path}`).toContain('application/json');
      const error = errorOf(response);
      expect(error.code, `${method} ${path}`).toBe('WORKBENCH_TOKEN_REQUIRED');
      expect(error.message, `${method} ${path}`).toContain('server.apiToken');
      expect(error.message, `${method} ${path}`).toContain('node scripts/init-config.mjs');
      expect(error.message, `${method} ${path}`).toContain('本机');
      expect(error.requestId, `${method} ${path}`).toEqual(expect.any(String));
      expect(response.headers['x-request-id'], `${method} ${path}`).toBe(error.requestId);
      expect(response.text, `${method} ${path}`).not.toContain('stack');
    }
    expect(app.indexer.calls).not.toContain('reindex');

    // Blocked requests never reached the control service's API routes.
    const controlApiLogs = app.logs
      .lines()
      .filter(
        (line) =>
          line.path === '/api/v1/docs' ||
          line.path === '/api/docs' ||
          line.path === '/api/v1/docs/reindex' ||
          line.path === '/api/v1/repos',
      );
    expect(controlApiLogs).toEqual([]);

    // Gateway logs the 403 as a warn without a stack.
    const blockedWarn = app.logs
      .lines()
      .find((line) => line.msg === 'request rejected' && line.path === '/devdock/api/v1/docs');
    expect(blockedWarn?.level).toBe(40);
    expect(blockedWarn?.status).toBe(403);
    expect(blockedWarn?.code).toBe('WORKBENCH_TOKEN_REQUIRED');
    expect(blockedWarn?.err).toBeUndefined();
    expect(JSON.stringify(blockedWarn)).not.toContain('stack');

    // Direct control port still works on loopback without a token: the gate is
    // specific to the gateway's built-in workbench route.
    const directDocs = await rawHttpRequest(control, { path: '/api/v1/docs' });
    expect(directDocs.status).toBe(200);
    expect(json(directDocs)).toMatchObject({ total: 1 });
    // Direct control port serves index with base "/" (no matching workbench header).
    const directShell = await rawHttpRequest(control, { path: '/' });
    expect(directShell.status).toBe(200);
    expect(directShell.text).toContain('<base href="/">');
    expect(directShell.text).not.toContain('<base href="/devdock/">');
    expect(directShell.text).toContain('devdock-spa');
  });
});

describe('workbench with apiToken: control guard end-to-end', () => {
  it('forwards credentials unchanged (health exempt; missing 401, wrong 403, correct 200 via header/Bearer), streams POST bodies, prefixes doc HTML links via the gateway, serves assets and Swagger, and leaves direct control responses canonical', async () => {
    const docHtml = [
      '<h1>Guide</h1>',
      '<p><a href="/docs/sample/other.md">Other</a></p>',
      '<p><a href="/docs/sample/other.md#sec">Sec</a></p>',
      '<p><img src="/api/v1/assets/sample/assets/pic.png" alt="pic"></p>',
      '<p><a href="/api/v1/assets/sample/assets/data.txt">dl</a></p>',
      '<p><a href="https://example.com/docs/x">ext</a></p>',
      '<pre><code>href="/docs/inside-code" &lt;a href=&quot;/docs/escaped&quot;&gt;</code></pre>',
    ].join('');
    const stack = await startFullStack({
      apiToken: TOKEN,
      webFiles: WEB_FILES,
      seed: [makeDocRow({ id: 'sample/guide.md', title: 'Guide', html: docHtml })],
    });
    const { t: app, control, gatewayBase } = stack;

    // Real asset files in the seeded repository docs root.
    const assetsDir = join(app.ws.docsDir, 'assets');
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(join(assetsDir, 'pic.png'), PNG_BYTES);
    writeFileSync(join(assetsDir, 'data.txt'), 'hello asset');

    // Shell/static need no token.
    const shell = await rawHttpRequest(gatewayBase, { path: '/devdock/' });
    expect(shell.status).toBe(200);
    expect(shell.text).toContain('<base href="/devdock/">');
    const js = await rawHttpRequest(gatewayBase, { path: '/devdock/assets/app.js' });
    expect(js.status).toBe(200);

    // Health is always reachable without a token, even when apiToken is configured.
    const health = await rawHttpRequest(gatewayBase, { path: '/devdock/api/v1/health' });
    expect(health.status).toBe(200);
    expect(json(health)).toMatchObject({ status: 'ok' });

    // Missing token → control's 401 UNAUTHORIZED is forwarded unchanged (not a gateway 403).
    const missing = await rawHttpRequest(gatewayBase, {
      path: '/devdock/api/v1/docs',
      headers: { 'x-request-id': 'wb-401' },
    });
    expect(missing.status).toBe(401);
    expect(missing.headers['content-type']).toContain('application/json');
    expect(missing.headers['x-request-id']).toBe('wb-401');
    const missingError = errorOf(missing);
    expect(missingError.code).toBe('UNAUTHORIZED');
    expect(missingError.requestId).toBe('wb-401');
    expect(missing.text).not.toContain('WORKBENCH_TOKEN_REQUIRED');
    expect(missing.text).not.toContain(TOKEN);

    // Wrong token → control's 403 FORBIDDEN.
    const wrong = await rawHttpRequest(gatewayBase, {
      path: '/devdock/api/v1/docs',
      headers: { 'x-api-token': 'wrong-token-0123456789' },
    });
    expect(wrong.status).toBe(403);
    expect(errorOf(wrong).code).toBe('FORBIDDEN');
    expect(errorOf(wrong).code).not.toBe('WORKBENCH_TOKEN_REQUIRED');

    // Correct token: x-api-token header and Authorization: Bearer both work.
    const viaHeader = await rawHttpRequest(gatewayBase, {
      path: '/devdock/api/v1/docs',
      headers: { 'x-api-token': TOKEN },
    });
    expect(viaHeader.status).toBe(200);
    expect(json(viaHeader)).toMatchObject({ total: 1 });
    const viaBearer = await rawHttpRequest(gatewayBase, {
      path: '/devdock/api/v1/docs',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(viaBearer.status).toBe(200);

    // POST JSON body reaches the control API through the workbench proxy.
    const reindex = await rawHttpRequest(gatewayBase, {
      method: 'POST',
      path: '/devdock/api/v1/docs/reindex',
      headers: { 'content-type': 'application/json', 'x-api-token': TOKEN },
      body: '{}',
    });
    expect(reindex.status).toBe(200);
    expect(app.indexer.calls).toContain('reindex');

    // Docs detail via the gateway: in-document links are prefixed in the response only.
    const detail = await rawHttpRequest(gatewayBase, {
      path: '/devdock/api/v1/docs/sample/guide.md',
      headers: { 'x-api-token': TOKEN },
    });
    expect(detail.status).toBe(200);
    const html = (JSON.parse(detail.text) as { html: string }).html;
    expect(html).toContain('href="/devdock/docs/sample/other.md"');
    expect(html).toContain('href="/devdock/docs/sample/other.md#sec"');
    expect(html).toContain('src="/devdock/api/v1/assets/sample/assets/pic.png"');
    expect(html).toContain('href="/devdock/api/v1/assets/sample/assets/data.txt"');
    expect(html).toContain('href="https://example.com/docs/x"');
    // Code-block text and escaped markup are untouched (only real tags are rewritten).
    expect(html).toContain('href="/docs/inside-code"');
    expect(html).toContain('href=&quot;/docs/escaped&quot;');
    expect(html).not.toContain('/devdock/docs/inside-code');
    expect(html).not.toContain('/devdock/docs/escaped');

    // Same request on the control port (with token, no workbench header) stays canonical.
    const direct = await rawHttpRequest(control, {
      path: '/api/v1/docs/sample/guide.md',
      headers: { 'x-api-token': TOKEN },
    });
    expect(direct.status).toBe(200);
    const directHtml = (JSON.parse(direct.text) as { html: string }).html;
    expect(directHtml).toBe(docHtml);
    expect(directHtml).not.toContain('/devdock/docs/');
    expect(directHtml).not.toContain('/devdock/api/v1/assets/');
    // A direct client sending an arbitrary header value gets no prefix rewrite.
    const directSpoof = await rawHttpRequest(control, {
      path: '/api/v1/docs/sample/guide.md',
      headers: { 'x-api-token': TOKEN, 'x-devdock-workbench-path': '/evil' },
    });
    expect((JSON.parse(directSpoof.text) as { html: string }).html).toBe(docHtml);

    // Asset through the workbench proxy: prefix stripped, bytes intact, token forwarded.
    const pic = await rawHttpRequest(gatewayBase, {
      path: '/devdock/api/v1/assets/sample/assets/pic.png',
      headers: { 'x-api-token': TOKEN },
    });
    expect(pic.status).toBe(200);
    expect(pic.headers['content-type']).toBe('image/png');
    expect(pic.body.equals(PNG_BYTES)).toBe(true);
    const picNoToken = await rawHttpRequest(gatewayBase, {
      path: '/devdock/api/v1/assets/sample/assets/pic.png',
    });
    expect(picNoToken.status).toBe(401);

    // With an apiToken configured the existing control guard applies: it covers
    // `/api/v1/*` only, so the Swagger UI at `/api/docs` stays readable (as on
    // the direct control port) both with and without a token. (`/devdock/api/docs`
    // IS blocked by the gateway when no apiToken is configured at all — see the
    // previous suite.)
    const swaggerNoToken = await rawHttpRequest(gatewayBase, { path: '/devdock/api/docs' });
    expect(swaggerNoToken.status).toBe(200);
    expect(swaggerNoToken.headers['content-type']).toContain('text/html');
    const swaggerWithToken = await rawHttpRequest(gatewayBase, {
      path: '/devdock/api/docs',
      headers: { 'x-api-token': TOKEN },
    });
    expect(swaggerWithToken.status).toBe(200);
    expect(swaggerWithToken.headers['content-type']).toContain('text/html');
    expect(swaggerWithToken.text).toContain('swagger');
    // The API schema/operations under /api/v1 are still token-protected.
    const schemaNoToken = await rawHttpRequest(gatewayBase, {
      path: '/devdock/api/v1/proxy/routes',
    });
    expect(schemaNoToken.status).toBe(401);
  });
});

describe('custom workbenchPath and workbench failure mapping', () => {
  it('honours a custom workbenchPath (e.g. /console): /console works, /devdock is unmatched, portal/base/docs use the configured path', async () => {
    const stack = await startFullStack({ workbenchPath: '/console', webFiles: WEB_FILES });
    const { control, gatewayBase } = stack;

    const portal = await rawHttpRequest(gatewayBase, { path: '/' });
    expect(portal.status).toBe(200);
    expect(portal.text).toContain('href="/console/"');
    expect(portal.text).toContain('href="/console/routes"');
    expect(portal.text).not.toContain('href="/devdock/"');

    const redirect = await rawHttpRequest(gatewayBase, { path: '/console' });
    expect(redirect.status).toBe(308);
    expect(redirect.headers.location).toBe('/console/');

    const oldPath = await rawHttpRequest(gatewayBase, { path: '/devdock/' });
    expect(oldPath.status).toBe(404);
    expect(errorOf(oldPath).code).toBe('NO_ROUTE');

    const shell = await rawHttpRequest(gatewayBase, { path: '/console/' });
    expect(shell.status).toBe(200);
    expect(shell.text).toContain('<base href="/console/">');
    expect(shell.text).toContain('devdock-spa');

    const health = await rawHttpRequest(gatewayBase, { path: '/console/api/v1/health' });
    expect(health.status).toBe(200);
    const blocked = await rawHttpRequest(gatewayBase, { path: '/console/api/v1/docs' });
    expect(blocked.status).toBe(403);
    expect(errorOf(blocked).code).toBe('WORKBENCH_TOKEN_REQUIRED');

    // Control base injection only trusts the configured value.
    const withConsole = await rawHttpRequest(control, {
      path: '/',
      headers: { 'x-devdock-workbench-path': '/console' },
    });
    expect(withConsole.text).toContain('<base href="/console/">');
    const withOldValue = await rawHttpRequest(control, {
      path: '/',
      headers: { 'x-devdock-workbench-path': '/devdock' },
    });
    expect(withOldValue.text).toContain('<base href="/">');
    expect(withOldValue.text).not.toContain('<base href="/devdock/">');
  });

  it('maps workbench forward failures to unified JSON: 502 (control unreachable), 504 (timeout) and 413 (body limit, content-length and chunked)', async () => {
    // 1) Control unreachable → 502 BAD_GATEWAY.
    const deadPort = await getFreePort();
    const closed = await startGateway({ port: deadPort });
    const refused = await rawHttpRequest(closed.base, {
      path: '/devdock/api/v1/health',
      headers: { 'x-request-id': 'wb-502' },
    });
    expect(refused.status).toBe(502);
    expect(refused.headers['content-type']).toContain('application/json');
    expect(refused.headers['x-request-id']).toBe('wb-502');
    const refusedError = errorOf(refused);
    expect(refusedError.code).toBe('BAD_GATEWAY');
    expect(refusedError.requestId).toBe('wb-502');
    expect(refused.text).not.toContain('ECONNREFUSED');
    expect(refused.text).not.toContain('stack');
    const refusedLine = closed.t.logs
      .lines()
      .find((entry) => entry.requestId === 'wb-502' && entry.msg === 'request failed');
    expect(refusedLine?.level).toBe(50);
    expect(refusedLine?.status).toBe(502);
    expect(refusedLine?.code).toBe('BAD_GATEWAY');
    expect(refusedLine?.path).toBe('/devdock/api/v1/health');
    expect(typeof (refusedLine?.err as { stack?: string } | undefined)?.stack).toBe('string');

    // 2) Slow control → 504 GATEWAY_TIMEOUT.
    const slow = await startUp((_req, res) => {
      const timer = setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('late');
        }
      }, 1500);
      timer.unref();
    });
    const slowGateway = await startGateway({ port: slow.port, upstreamTimeoutMs: 180 });
    const started = Date.now();
    const timedOut = await rawHttpRequest(slowGateway.base, {
      path: '/devdock/api/v1/health',
      headers: { 'x-request-id': 'wb-504' },
    });
    const elapsed = Date.now() - started;
    expect(timedOut.status).toBe(504);
    expect(timedOut.headers['x-request-id']).toBe('wb-504');
    const timeoutError = errorOf(timedOut);
    expect(timeoutError.code).toBe('GATEWAY_TIMEOUT');
    expect(timeoutError.requestId).toBe('wb-504');
    expect(timeoutError.message).toContain('超时');
    expect(timedOut.text).not.toContain('stack');
    expect(elapsed).toBeGreaterThanOrEqual(160);
    expect(elapsed).toBeLessThan(1300);
    const timeoutLine = slowGateway.t.logs
      .lines()
      .find((entry) => entry.requestId === 'wb-504' && entry.msg === 'request failed');
    expect(timeoutLine?.level).toBe(50);
    expect(timeoutLine?.status).toBe(504);
    expect(timeoutLine?.code).toBe('GATEWAY_TIMEOUT');
    expect(typeof (timeoutLine?.err as { stack?: string } | undefined)?.stack).toBe('string');

    // 3) Body limit: content-length > maxBodyBytes → 413 before forwarding; chunked overflow → 413.
    const control = await startControlEcho();
    const limited = await startGateway({ port: control.port, maxBodyBytes: 1024 });
    const big = Buffer.alloc(2048, 0x61);
    const byLength = await rawHttpRequest(limited.base, {
      method: 'POST',
      path: '/devdock/submit',
      headers: { 'content-type': 'application/octet-stream', 'x-request-id': 'wb-413' },
      body: big,
    });
    expect(byLength.status).toBe(413);
    expect(byLength.headers['content-type']).toContain('application/json');
    expect(byLength.headers['x-request-id']).toBe('wb-413');
    const lengthError = errorOf(byLength);
    expect(lengthError.code).toBe('PAYLOAD_TOO_LARGE');
    expect(lengthError.requestId).toBe('wb-413');
    expect(control.requests).toHaveLength(0);
    const lengthLog = limited.t.logs
      .lines()
      .find((entry) => entry.requestId === 'wb-413' && entry.msg === 'request rejected');
    expect(lengthLog?.level).toBe(40);
    expect(lengthLog?.status).toBe(413);
    expect(lengthLog?.code).toBe('PAYLOAD_TOO_LARGE');
    expect(lengthLog?.err).toBeUndefined();

    const chunkedBig = Buffer.alloc(4096, 0x62);
    const byChunked = await rawHttpRequest(limited.base, {
      method: 'POST',
      path: '/devdock/chunked-big',
      headers: { 'content-type': 'application/octet-stream', 'x-request-id': 'wb-413-chunked' },
      body: chunkedBig,
      chunked: true,
    });
    expect(byChunked.status).toBe(413);
    expect(byChunked.headers['x-request-id']).toBe('wb-413-chunked');
    expect(errorOf(byChunked).code).toBe('PAYLOAD_TOO_LARGE');
    expect(byChunked.text).not.toContain('DEVDOCK_BODY_TOO_LARGE');
    const chunkedLog = limited.t.logs
      .lines()
      .find(
        (entry) =>
          entry.requestId === 'wb-413-chunked' &&
          entry.msg === 'request rejected' &&
          entry.status === 413,
      );
    expect(chunkedLog?.code).toBe('PAYLOAD_TOO_LARGE');
    expect(chunkedLog?.err).toBeUndefined();

    // Workbench still works after the aborted uploads.
    const after = await rawHttpRequest(limited.base, { path: '/devdock/api/v1/health' });
    expect(after.status).toBe(200);
  });
});
