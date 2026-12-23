import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, errorOf, json, makeDocRow, type TestApp } from './helpers.js';

const TOKEN = 'server-api-token-0123456789abcdef';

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

function logFor(t: TestApp, requestId: string): Record<string, unknown> | undefined {
  return t.logs.lines().find((line) => line.requestId === requestId);
}

describe('request id and structured request logging', () => {
  it('echoes a valid inbound x-request-id and logs requestId/method/path/status/durationMs', async () => {
    const t = await setup();
    const requestId = 'trace-abc_1.2:3';
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { 'x-request-id': requestId },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).toBe(requestId);

    const line = logFor(t, requestId);
    expect(line).toBeDefined();
    expect(line?.msg).toBe('request completed');
    expect(line?.level).toBe(30);
    expect(line?.requestId).toBe(requestId);
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/api/v1/health');
    expect(line?.status).toBe(200);
    expect(typeof line?.durationMs).toBe('number');
    expect(line?.durationMs as number).toBeGreaterThanOrEqual(0);
    expect(line?.err).toBeUndefined();
  });

  it('replaces an invalid or oversized inbound request id with a generated UUID', async () => {
    const t = await setup();
    for (const invalid of ['bad id with spaces', 'x'.repeat(200), 'bad/slash', 'bad,comma']) {
      const response = await t.app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { 'x-request-id': invalid },
      });
      expect(response.statusCode).toBe(200);
      const assigned = String(response.headers['x-request-id']);
      expect(assigned).not.toBe(invalid);
      expect(assigned).toMatch(/^[0-9a-f-]{36}$/);
      expect(logFor(t, assigned)).toBeDefined();
    }
  });

  it('logs 4xx at warn level without a stack, and returns the unified JSON error body', async () => {
    const t = await setup();
    const notFound = await t.app.inject({
      method: 'GET',
      url: '/api/v1/does-not-exist',
      headers: { 'x-request-id': 'rid-404' },
    });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.headers['content-type']).toContain('application/json');
    expect(notFound.headers['x-request-id']).toBe('rid-404');
    expect(errorOf(notFound)).toEqual({
      code: 'NOT_FOUND',
      message: '接口不存在',
      requestId: 'rid-404',
    });
    expect(notFound.body).not.toContain('stack');

    const warnLine = logFor(t, 'rid-404');
    expect(warnLine?.level).toBe(40);
    expect(warnLine?.msg).toBe('request rejected');
    expect(warnLine?.code).toBe('NOT_FOUND');
    expect(warnLine?.requestId).toBe('rid-404');
    expect(warnLine?.method).toBe('GET');
    expect(warnLine?.path).toBe('/api/v1/does-not-exist');
    expect(warnLine?.status).toBe(404);
    expect(typeof warnLine?.durationMs).toBe('number');
    expect(warnLine?.err).toBeUndefined();
    expect(JSON.stringify(warnLine)).not.toContain('stack');

    const validation = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?page=0',
      headers: { 'x-request-id': 'rid-400' },
    });
    expect(validation.statusCode).toBe(400);
    expect(errorOf(validation).code).toBe('VALIDATION_ERROR');
    const validationLine = logFor(t, 'rid-400');
    expect(validationLine?.level).toBe(40);
    expect(validationLine?.code).toBe('VALIDATION_ERROR');
    expect(validationLine?.err).toBeUndefined();
    expect(JSON.stringify(validationLine)).not.toContain('stack');
    expect(JSON.stringify(validationLine)).not.toContain('ZodError');
  });

  it('maps unexpected errors to a generic 500 envelope and logs the full stack via pino err', async () => {
    const t = await setup({ seed: [makeDocRow({ id: 'sample/a.md' })] });
    t.indexer.failStats = new Error('stats exploded: internal detail');

    const response = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs/stats',
      headers: { 'x-request-id': 'rid-500' },
    });
    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['x-request-id']).toBe('rid-500');
    expect(errorOf(response)).toEqual({
      code: 'INTERNAL_ERROR',
      message: '服务器内部错误',
      requestId: 'rid-500',
    });
    // No internal detail, stack or cause leaks into the HTTP response.
    expect(response.body).not.toContain('stats exploded');
    expect(response.body).not.toContain('at ');
    expect(response.body).not.toContain('stack');
    expect(response.body).not.toContain('details');

    const line = logFor(t, 'rid-500');
    expect(line?.level).toBe(50);
    expect(line?.msg).toBe('request failed');
    expect(line?.status).toBe(500);
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/api/v1/docs/stats');
    expect(typeof line?.durationMs).toBe('number');
    const err = line?.err as { message?: string; stack?: string } | undefined;
    expect(err?.message).toBe('stats exploded: internal detail');
    expect(typeof err?.stack).toBe('string');
    expect(err?.stack).toContain('stats exploded');
    expect(err?.stack).toContain('Error:');
  });

  it('logs the malformed-URL framework error with the unified envelope and request id', async () => {
    const t = await setup();
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs/sample/%E0%A4%A',
      headers: { 'x-request-id': 'rid-bad-url' },
    });
    expect(response.statusCode).toBe(400);
    expect(errorOf(response).code).toBe('BAD_REQUEST');
    expect(response.headers['x-request-id']).toBe('rid-bad-url');
    const line = logFor(t, 'rid-bad-url');
    expect(line?.level).toBe(40);
    expect(line?.status).toBe(400);
    expect(line?.path).toBe('/api/v1/docs/sample/%E0%A4%A');
    expect(line?.err).toBeUndefined();
  });

  it('logs only the pathname (never the query string) and echoes x-request-id on errors', async () => {
    const t = await setup();
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?page=0&tag=secret-tag',
      headers: { 'x-request-id': 'rid-query' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.headers['x-request-id']).toBe('rid-query');
    const line = logFor(t, 'rid-query');
    expect(line?.path).toBe('/api/v1/docs');
    expect(JSON.stringify(line)).not.toContain('secret-tag');
  });
});

describe('localOnlyGuard and apiToken', () => {
  it('without a token: allows loopback (IPv4/IPv6) and rejects remote clients with 403 JSON', async () => {
    const t = await setup();

    const local = await t.app.inject({ method: 'GET', url: '/api/v1/docs' });
    expect(local.statusCode).toBe(200);

    const ipv6 = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      remoteAddress: '::1',
    });
    expect(ipv6.statusCode).toBe(200);

    const remote = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      remoteAddress: '10.1.2.3',
    });
    expect(remote.statusCode).toBe(403);
    expect(remote.headers['content-type']).toContain('application/json');
    const error = errorOf(remote);
    expect(error.code).toBe('FORBIDDEN');
    expect(error.requestId).toEqual(expect.any(String));

    // Spoofing X-Forwarded-For must not bypass the socket-level check.
    const spoofed = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      remoteAddress: '10.1.2.3',
      headers: { 'x-forwarded-for': '127.0.0.1' },
    });
    expect(spoofed.statusCode).toBe(403);

    // Health is always reachable, even from remote addresses.
    const remoteHealth = await t.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      remoteAddress: '10.1.2.3',
    });
    expect(remoteHealth.statusCode).toBe(200);
    expect(remoteHealth.headers['x-request-id']).toEqual(expect.any(String));
  });

  it('with apiToken: requires the token for every route except health, even on loopback', async () => {
    const t = await setup({ apiToken: TOKEN });
    t.search.respond = (input) => ({
      query: input.q,
      mode: 'empty',
      items: [],
      total: 0,
      page: input.page,
      pageSize: input.pageSize,
      totalPages: 0,
      tookMs: 0,
    });

    const health = await t.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(health.statusCode).toBe(200);

    const missing = await t.app.inject({ method: 'GET', url: '/api/v1/docs' });
    expect(missing.statusCode).toBe(401);
    expect(errorOf(missing).code).toBe('UNAUTHORIZED');
    expect(missing.body).not.toContain(TOKEN);

    const wrong = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      headers: { 'x-api-token': 'wrong-token-0123456789' },
    });
    expect(wrong.statusCode).toBe(403);
    expect(errorOf(wrong).code).toBe('FORBIDDEN');

    const viaHeader = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      headers: { 'x-api-token': TOKEN },
    });
    expect(viaHeader.statusCode).toBe(200);

    const viaBearer = await t.app.inject({
      method: 'GET',
      url: '/api/v1/search?q=hello',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(viaBearer.statusCode).toBe(200);

    const reindexBlocked = await t.app.inject({ method: 'POST', url: '/api/v1/docs/reindex' });
    expect(reindexBlocked.statusCode).toBe(401);
    expect(t.indexer.calls).not.toContain('reindex');

    // Remote clients with the correct token are allowed; without it they get 401.
    const remoteAuthorised = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      remoteAddress: '10.9.8.7',
      headers: { 'x-api-token': TOKEN },
    });
    expect(remoteAuthorised.statusCode).toBe(200);

    const remoteMissing = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      remoteAddress: '10.9.8.7',
    });
    expect(remoteMissing.statusCode).toBe(401);

    // No secret is ever written to the request logs or error bodies.
    expect(t.logs.raw()).not.toContain(TOKEN);
    expect(wrong.body).not.toContain('wrong-token-0123456789');
    expect(JSON.stringify(errorOf(missing))).not.toContain(TOKEN);
  });

  it('allows CORS preflight without a token but still guards the real request', async () => {
    const t = await setup({ apiToken: TOKEN });
    const preflight = await t.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/docs',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'content-type,x-api-token',
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(String(preflight.headers['access-control-allow-headers'])).toContain('x-api-token');

    const actual = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      headers: { origin: 'http://localhost:5173' },
    });
    expect(actual.statusCode).toBe(401);
    // The allowed origin still gets CORS headers on the auth failure.
    expect(actual.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });
});

describe('CORS', () => {
  it('returns ACAO only for configured origins and handles preflight', async () => {
    const t = await setup();
    const allowed = await t.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'http://localhost:5173' },
    });
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(String(allowed.headers['access-control-expose-headers'])).toContain('x-request-id');
    expect(String(allowed.headers.vary)).toContain('Origin');

    const allowedAlt = await t.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'http://127.0.0.1:5173' },
    });
    expect(allowedAlt.headers['access-control-allow-origin']).toBe('http://127.0.0.1:5173');

    const disallowed = await t.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'https://evil.example' },
    });
    expect(disallowed.statusCode).toBe(200);
    expect(disallowed.headers['access-control-allow-origin']).toBeUndefined();

    const noOrigin = await t.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(noOrigin.statusCode).toBe(200);
    expect(noOrigin.headers['access-control-allow-origin']).toBeUndefined();

    const preflight = await t.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/proxy/routes',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-api-token',
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(String(preflight.headers['access-control-allow-methods'])).toContain('POST');
    expect(String(preflight.headers['access-control-allow-headers'])).toContain('x-api-token');

    const badPreflight = await t.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/proxy/routes',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
      },
    });
    expect(badPreflight.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('honours a custom corsOrigins list from config', async () => {
    const t = await setup({ corsOrigins: ['http://app.example:4567'] });
    const custom = await t.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'http://app.example:4567' },
    });
    expect(custom.headers['access-control-allow-origin']).toBe('http://app.example:4567');
    const oldDefault = await t.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'http://localhost:5173' },
    });
    expect(oldDefault.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('keeps CORS and helmet headers on a guard rejection (403 from a remote client)', async () => {
    const t = await setup();
    const rejected = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      remoteAddress: '203.0.113.9',
      headers: { origin: 'http://localhost:5173' },
    });
    expect(rejected.statusCode).toBe(403);
    expect(rejected.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(rejected.headers['x-content-type-options']).toBe('nosniff');
    expect(rejected.headers['x-frame-options']).toBeDefined();
    expect(rejected.headers['content-security-policy']).toContain("default-src 'self'");
  });
});

describe('helmet security headers', () => {
  it('sets CSP allowing Swagger UI/self scripts, nosniff, frameguard and referrer policy', async () => {
    const t = await setup();
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(response.headers['x-xss-protection']).toBe('0');
    const csp = String(response.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('upgrade-insecure-requests');
    // No HSTS for plain HTTP listeners.
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });
});

describe('Swagger /api/docs', () => {
  it('serves the UI, static assets and a generated OpenAPI document covering every API route', async () => {
    const t = await setup();
    const page = await t.app.inject({ method: 'GET', url: '/api/docs' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.body).toContain('swagger');
    expect(String(page.headers['content-security-policy'])).toContain(
      "script-src 'self' 'unsafe-inline'",
    );

    const css = await t.app.inject({ method: 'GET', url: '/api/docs/static/swagger-ui.css' });
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');

    const specResponse = await t.app.inject({ method: 'GET', url: '/api/docs/json' });
    expect(specResponse.statusCode).toBe(200);
    expect(specResponse.headers['content-type']).toContain('application/json');
    const spec = json(specResponse) as {
      openapi: string;
      info: { title: string; version: string };
      tags: Array<{ name: string }>;
      paths: Record<
        string,
        Record<string, { summary?: string; tags?: string[]; requestBody?: unknown }>
      >;
    };
    expect(spec.openapi).toBe('3.0.3');
    expect(spec.info.title).toContain('sciwork');
    expect(spec.info.version).toBe('0.10.0');
    expect(spec.tags.map((tag) => tag.name)).toEqual([
      'system',
      'docs',
      'repos',
      'search',
      'proxy',
    ]);

    const expectedPaths: Record<string, string[]> = {
      '/api/v1/health': ['get'],
      '/api/v1/docs': ['get'],
      '/api/v1/docs/stats': ['get'],
      '/api/v1/docs/reindex': ['post'],
      '/api/v1/docs/repo-categories': ['get', 'post'],
      '/api/v1/docs/repo-categories/{id}': ['patch', 'delete'],
      '/api/v1/docs/repo-categories/{id}/restore': ['post'],
      '/api/v1/docs/taxonomy/history': ['get'],
      '/api/v1/docs/repos': ['get', 'post'],
      '/api/v1/docs/repos/discover': ['post'],
      '/api/v1/docs/repos/{name}': ['get', 'patch', 'delete'],
      '/api/v1/docs/repos/{name}/sync': ['post'],
      '/api/v1/docs/repos/{name}/tags': ['get', 'post'],
      '/api/v1/docs/repos/{name}/tags/discover': ['post'],
      '/api/v1/docs/repos/{name}/tags/import': ['post'],
      '/api/v1/docs/repos/{name}/tags/{id}': ['patch', 'delete'],
      '/api/v1/docs/repos/{name}/tags/{id}/restore': ['post'],
      '/api/v1/docs/{*}': ['get'],
      '/api/v1/assets/{*}': ['get'],
      '/api/v1/search': ['get'],
      '/api/v1/proxy/routes': ['get', 'post'],
      '/api/v1/proxy/routes/{id}': ['get', 'put', 'delete'],
      '/api/v1/proxy/whitelist': ['get'],
    };
    for (const [path, methods] of Object.entries(expectedPaths)) {
      const operations = spec.paths[path];
      expect(operations, path).toBeDefined();
      for (const method of methods) {
        const operation = operations?.[method];
        expect(operation, `${method} ${path}`).toBeDefined();
        expect(typeof operation?.summary).toBe('string');
        expect((operation?.summary ?? '').length).toBeGreaterThan(0);
        expect(Array.isArray(operation?.tags) && operation.tags.length > 0).toBe(true);
      }
    }

    // Exact path set: the v0.4 repository API is published and no removed
    // service-deployment endpoints are present.
    expect(Object.keys(spec.paths).sort()).toEqual(Object.keys(expectedPaths).sort());
    const repoPaths = Object.keys(spec.paths).filter((path) => path.includes('/docs/repos'));
    expect(repoPaths).toHaveLength(9);
    expect(spec.paths['/api/v1/docs/repos']?.['post']?.tags).toContain('repos');
    expect(spec.paths['/api/v1/docs/repo-categories']?.['post']?.tags).toContain('repos');

    // Request bodies are derived from the shared zod schemas.
    expect(spec.paths['/api/v1/proxy/routes']?.['post']?.requestBody).toBeDefined();
    expect(spec.paths['/api/v1/search']?.['get']).toBeDefined();
    expect(spec.paths['/api/v1/docs/repos']?.['post']?.requestBody).toBeDefined();
    expect(spec.paths['/api/v1/docs/repos/discover']?.['post']?.requestBody).toBeDefined();
    expect(spec.paths['/api/v1/docs/repos/{name}/sync']?.['post']?.requestBody).toBeDefined();
    expect(spec.paths['/api/v1/docs/repo-categories']?.['post']?.requestBody).toBeDefined();
    expect(spec.paths['/api/v1/docs/repo-categories/{id}/restore']?.['post']).toBeDefined();
    expect(spec.paths['/api/v1/docs/repos/{name}']?.['patch']?.requestBody).toBeDefined();
    expect(spec.paths['/api/v1/docs/repos/{name}/tags']?.['post']?.requestBody).toBeDefined();
    expect(
      spec.paths['/api/v1/docs/repos/{name}/tags/import']?.['post']?.requestBody,
    ).toBeDefined();
    expect(spec.paths['/api/v1/docs/repos/{name}/tags/{id}']?.['patch']?.requestBody).toBeDefined();

    const components = (
      json(specResponse) as { components?: { schemas?: Record<string, unknown> } }
    ).components;
    expect(components?.schemas).toBeDefined();
  });
});

describe('unknown routes and API body errors', () => {
  it('returns JSON 404 for unknown /api paths and never HTML', async () => {
    const t = await setup();
    for (const [method, url] of [
      ['GET', '/api/v1/unknown'],
      ['GET', '/api/other'],
      ['POST', '/api/v1/docs/reindex/extra'],
      ['DELETE', '/api/v1/health'],
    ] as const) {
      const response = await t.app.inject({ method, url });
      expect(response.statusCode, `${method} ${url}`).toBe(404);
      expect(response.headers['content-type'], `${method} ${url}`).toContain('application/json');
      expect(errorOf(response).code).toBe('NOT_FOUND');
    }
  });

  it('has no service-deployment endpoints: /api/v1/docker/* all return the unified JSON 404', async () => {
    const t = await setup();
    for (const [method, url] of [
      ['GET', '/api/v1/docker/status'],
      ['POST', '/api/v1/docker/up'],
      ['POST', '/api/v1/docker/down'],
      ['POST', '/api/v1/docker/restart'],
      ['GET', '/api/v1/docker/logs?service=app&tail=50'],
      ['DELETE', '/api/v1/docker/up'],
    ] as const) {
      const response = await t.app.inject({ method, url });
      expect(response.statusCode, `${method} ${url}`).toBe(404);
      expect(response.headers['content-type'], `${method} ${url}`).toContain('application/json');
      expect(response.body, `${method} ${url}`).not.toContain('<html');
      const error = errorOf(response);
      expect(error.code, `${method} ${url}`).toBe('NOT_FOUND');
      expect(error.requestId, `${method} ${url}`).toEqual(expect.any(String));
      expect(response.headers['x-request-id'], `${method} ${url}`).toBe(error.requestId);
      const warn = t.logs
        .lines()
        .find(
          (line) =>
            line.requestId === error.requestId &&
            line.msg === 'request rejected' &&
            line.path === (url.split('?')[0] ?? url),
        );
      expect(warn?.level, `${method} ${url}`).toBe(40);
      expect(warn?.status, `${method} ${url}`).toBe(404);
      expect(warn?.code, `${method} ${url}`).toBe('NOT_FOUND');
    }
  });

  it('maps oversized API bodies to 413 PAYLOAD_TOO_LARGE JSON (warn log, no stack)', async () => {
    const t = await setup();
    const big = JSON.stringify({ data: 'a'.repeat(1024 * 1024 + 500) });
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/v1/docs/reindex',
      headers: { 'content-type': 'application/json', 'x-request-id': 'rid-413' },
      payload: big,
    });
    expect(response.statusCode).toBe(413);
    expect(response.headers['content-type']).toContain('application/json');
    const error = errorOf(response);
    expect(error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(error.requestId).toBe('rid-413');
    expect(t.indexer.calls).not.toContain('reindex');

    const line = logFor(t, 'rid-413');
    expect(line?.level).toBe(40);
    expect(line?.status).toBe(413);
    expect(line?.code).toBe('PAYLOAD_TOO_LARGE');
    expect(line?.err).toBeUndefined();
    expect(JSON.stringify(line)).not.toContain('stack');
    expect(response.body).not.toContain('at ');
  });

  it('maps malformed or empty JSON bodies to 400 INVALID_JSON', async () => {
    const t = await setup();
    const malformed = await t.app.inject({
      method: 'POST',
      url: '/api/v1/docs/reindex',
      headers: { 'content-type': 'application/json' },
      payload: '{"broken":',
    });
    expect(malformed.statusCode).toBe(400);
    expect(errorOf(malformed).code).toBe('INVALID_JSON');
    expect(JSON.stringify(errorOf(malformed))).not.toContain('broken');

    const empty = await t.app.inject({
      method: 'POST',
      url: '/api/v1/docs/reindex',
      headers: { 'content-type': 'application/json' },
      payload: '',
    });
    expect(empty.statusCode).toBe(400);
    expect(errorOf(empty).code).toBe('INVALID_JSON');
    expect(t.indexer.calls).not.toContain('reindex');
  });
});
