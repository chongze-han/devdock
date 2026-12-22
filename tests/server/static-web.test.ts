import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, errorOf, type TestApp } from './helpers.js';

const INDEX_HTML =
  '<!doctype html><html lang="zh-CN"><head><title>devdock</title></head><body><div id="root">devdock-spa</div><script type="module" src="/assets/app.js"></script></body></html>';

const WEB_FILES: Record<string, string> = {
  'index.html': INDEX_HTML,
  'assets/app.js': 'window.__DEVDOCK__ = true;\n',
  'assets/style.css': 'body { color: #111; }\n',
  'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
};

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

describe('static Web hosting + SPA fallback', () => {
  it('serves index.html at / and hashed assets with correct content types', async () => {
    const t = await setup({ webFiles: WEB_FILES });
    const root = await t.app.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(200);
    expect(root.headers['content-type']).toContain('text/html');
    expect(root.body).toContain('devdock-spa');
    expect(root.headers['x-request-id']).toEqual(expect.any(String));
    expect(root.headers['x-content-type-options']).toBe('nosniff');
    expect(String(root.headers['content-security-policy'])).toContain(
      "script-src 'self' 'unsafe-inline'",
    );

    const js = await t.app.inject({ method: 'GET', url: '/assets/app.js' });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toContain('javascript');
    expect(js.body).toContain('__DEVDOCK__');
    expect(js.headers['x-request-id']).toEqual(expect.any(String));

    const css = await t.app.inject({ method: 'GET', url: '/assets/style.css' });
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');

    const svg = await t.app.inject({ method: 'GET', url: '/favicon.svg' });
    expect(svg.statusCode).toBe(200);
    expect(svg.headers['content-type']).toContain('image/svg+xml');
  });

  it('falls back to index.html for SPA routes but never for /api paths', async () => {
    const t = await setup({ webFiles: WEB_FILES });
    for (const url of [
      '/routes',
      '/services',
      '/index',
      '/docs/sample/research/a.md',
      '/nested/path/',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type'], url).toContain('text/html');
      expect(response.body, url).toContain('devdock-spa');
      // SPA fallback responses are not cached so a rebuild is picked up.
      expect(response.headers['cache-control'], url).toBe('no-cache');
    }

    const unknownApi = await t.app.inject({ method: 'GET', url: '/api/v1/not-a-route' });
    expect(unknownApi.statusCode).toBe(404);
    expect(unknownApi.headers['content-type']).toContain('application/json');
    expect(unknownApi.body).not.toContain('devdock-spa');
    expect(errorOf(unknownApi).code).toBe('NOT_FOUND');

    const unknownRootApi = await t.app.inject({ method: 'GET', url: '/api/not-a-route' });
    expect(unknownRootApi.statusCode).toBe(404);
    expect(unknownRootApi.headers['content-type']).toContain('application/json');
    expect(unknownRootApi.body).not.toContain('devdock-spa');

    // Existing API + Swagger routes still win over the SPA fallback.
    const health = await t.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(health.statusCode).toBe(200);
    expect(health.headers['content-type']).toContain('application/json');
    const swagger = await t.app.inject({ method: 'GET', url: '/api/docs' });
    expect(swagger.statusCode).toBe(200);
    expect(swagger.headers['content-type']).toContain('text/html');
    expect(swagger.body).not.toContain('devdock-spa');

    const post = await t.app.inject({ method: 'POST', url: '/not-an-api' });
    expect(post.statusCode).toBe(404);
    expect(post.headers['content-type']).toContain('application/json');
  });

  it('never serves files outside the Web dist directory via traversal', async () => {
    const t = await setup({ webFiles: WEB_FILES });
    // package.json lives above the dist dir; whatever the status, its content
    // must never be disclosed (SPA fallback HTML is fine).
    for (const url of [
      '/../package.json',
      '/%2e%2e/package.json',
      '/assets/../../package.json',
      '/assets/%2e%2e/%2e%2e/package.json',
      '/..%2f..%2fapps%2fserver%2fpackage.json',
      '/.env',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.body, url).not.toContain('"packageManager"');
      expect(response.body, url).not.toContain('"onlyBuiltDependencies"');
      if (response.statusCode === 200) {
        expect(response.headers['content-type'], url).toContain('text/html');
        expect(response.body, url).toContain('devdock-spa');
      }
    }
  });

  it('returns a JSON hint at / when dist/public is missing (and never HTML)', async () => {
    const t = await setup();
    for (const url of ['/', '/routes', '/index']) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.headers['content-type'], url).toContain('application/json');
      const error = errorOf(response);
      expect(error.code, url).toBe('NOT_FOUND');
      expect(error.message, url).toContain('Web 前端尚未构建');
      expect(error.message, url).toContain('dist/public');
      expect(response.body, url).not.toContain('<html');
    }

    // Everything else still works without a Web build.
    const health = await t.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(health.statusCode).toBe(200);
    const docs = await t.app.inject({ method: 'GET', url: '/api/v1/docs' });
    expect(docs.statusCode).toBe(200);
    expect(docs.headers['content-type']).toContain('application/json');
  });
});
