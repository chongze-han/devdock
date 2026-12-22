import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, errorOf, json, makeDocRow, type TestApp } from './helpers.js';

let current: TestApp | undefined;

afterEach(async () => {
  if (current !== undefined) {
    const app = current;
    current = undefined;
    await app.close();
  }
});

const INDEX_HTML =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>devdock</title><script src="./theme-boot.js"></script><link rel="stylesheet" href="./assets/app.css"></head><body><div id="root">devdock-spa 工作台</div><script type="module" src="./assets/app.js"></script></body></html>';

const WEB_FILES: Record<string, string> = {
  'index.html': INDEX_HTML,
  'theme-boot.js': 'window.__THEME_BOOT__ = true;\n',
  'assets/app.js': 'window.__APP__ = true;\n',
  'assets/app.css': 'body { color: #111; }\n',
};

const DOC_HTML = [
  '<h1>Guide</h1>',
  '<p><a href="/docs/sample/other.md">Other</a></p>',
  '<p><a href="/docs/sample/other.md#sec">Sec</a></p>',
  '<p><img src="/api/v1/assets/sample/assets/pic.png" alt="pic"></p>',
  '<p><a href="/api/v1/assets/sample/assets/data.txt">dl</a></p>',
  '<p><a href="https://example.com/docs/x">ext</a></p>',
  '<p><a href="#intro">anchor</a></p>',
  '<pre><code>href="/docs/inside-code" &lt;a href=&quot;/docs/escaped&quot;&gt;</code></pre>',
].join('');

const BASE_TAG_AT_HEAD_START = (href: string): RegExp =>
  new RegExp(`<head[^>]*>\\s*<base href="${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}">`);

describe('control HTML base injection (v0.7)', () => {
  it('serves /, /index.html and SPA deep links with <base href="/"> on the direct control port (no-cache, correct content-length, security headers) while assets stay static and /api/* stays JSON', async () => {
    const t = await createTestApp({
      webFiles: WEB_FILES,
      seed: [makeDocRow({ id: 'sample/guide.md', title: 'Guide', html: DOC_HTML })],
    });
    current = t;

    for (const url of [
      '/',
      '/index.html',
      '/routes',
      '/index',
      '/repos/sample',
      '/docs/sample/guide.md',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type'], url).toBe('text/html; charset=utf-8');
      expect(response.headers['cache-control'], url).toBe('no-cache');
      expect(response.headers['x-content-type-options'], url).toBe('nosniff');
      expect(response.headers['content-security-policy'], url).toContain("default-src 'self'");
      expect(response.headers['x-request-id'], url).toEqual(expect.any(String));
      expect(response.body, url).toContain('devdock-spa 工作台');
      expect(response.body, url).toMatch(BASE_TAG_AT_HEAD_START('/'));
      expect(response.body, url).not.toContain('<base href="/devdock/">');
      // <base> is the first child of <head>.
      expect(response.body, url).toMatch(/<head[^>]*>\s*<base href="\/">\s*<meta charset="utf-8">/);
      // Content-Length matches the injected HTML bytes (incl. multibyte Chinese).
      expect(response.headers['content-length'], url).toBe(
        String(Buffer.byteLength(response.body)),
      );
    }

    // Static assets are served unchanged (no HTML/base rewriting).
    const js = await t.app.inject({ method: 'GET', url: '/assets/app.js' });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toContain('javascript');
    expect(js.body).toBe('window.__APP__ = true;\n');
    const boot = await t.app.inject({ method: 'GET', url: '/theme-boot.js' });
    expect(boot.statusCode).toBe(200);
    expect(boot.body).toBe('window.__THEME_BOOT__ = true;\n');
    const css = await t.app.inject({ method: 'GET', url: '/assets/app.css' });
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');

    // /api/* never returns HTML, including the Swagger page (its own HTML) and unknown API paths.
    const unknownApi = await t.app.inject({ method: 'GET', url: '/api/v1/unknown' });
    expect(unknownApi.statusCode).toBe(404);
    expect(unknownApi.headers['content-type']).toContain('application/json');
    expect(errorOf(unknownApi).code).toBe('NOT_FOUND');
    expect(unknownApi.body).not.toContain('devdock-spa');
    const rootApi = await t.app.inject({ method: 'GET', url: '/api/unknown' });
    expect(rootApi.statusCode).toBe(404);
    expect(rootApi.headers['content-type']).toContain('application/json');
    const swagger = await t.app.inject({ method: 'GET', url: '/api/docs' });
    expect(swagger.statusCode).toBe(200);
    expect(swagger.body).toContain('swagger');
    expect(swagger.body).not.toContain('devdock-spa');
    expect(swagger.body).not.toContain('<base href="/">');

    // HEAD gets the same headers/content-length but no body (Fastify/Node semantics).
    const head = await t.app.inject({ method: 'HEAD', url: '/' });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(head.headers['cache-control']).toBe('no-cache');
    expect(head.body).toBe('');
    const get = await t.app.inject({ method: 'GET', url: '/' });
    expect(head.headers['content-length']).toBe(String(Buffer.byteLength(get.body)));
  });

  it('injects <base href="/devdock/"> only when the header equals the configured workbenchPath; arbitrary header values are ignored', async () => {
    const t = await createTestApp({ webFiles: WEB_FILES });
    current = t;

    for (const url of ['/', '/index.html', '/routes', '/repos/sample', '/docs/sample/x.md']) {
      const viaWorkbench = await t.app.inject({
        method: 'GET',
        url,
        headers: { 'x-devdock-workbench-path': '/devdock' },
      });
      expect(viaWorkbench.statusCode, url).toBe(200);
      expect(viaWorkbench.body, url).toMatch(BASE_TAG_AT_HEAD_START('/devdock/'));
      expect(viaWorkbench.body, url).not.toContain('<base href="/">');
      expect(viaWorkbench.headers['cache-control'], url).toBe('no-cache');
      expect(viaWorkbench.headers['content-length'], url).toBe(
        String(Buffer.byteLength(viaWorkbench.body)),
      );
      expect(viaWorkbench.headers['x-request-id'], url).toEqual(expect.any(String));
    }

    // Never trust arbitrary header values (or near-matches).
    for (const bad of [
      '/evil',
      '/devdock/',
      '/devdock/extra',
      'devdock',
      '/',
      '/devdock?x=1',
      '',
    ]) {
      const response = await t.app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-devdock-workbench-path': bad },
      });
      expect(response.statusCode, JSON.stringify(bad)).toBe(200);
      expect(response.body, JSON.stringify(bad)).toMatch(BASE_TAG_AT_HEAD_START('/'));
      expect(response.body, JSON.stringify(bad)).not.toContain('<base href="/devdock/">');
    }

    // Without the header → direct base "/".
    const direct = await t.app.inject({ method: 'GET', url: '/' });
    expect(direct.body).toMatch(BASE_TAG_AT_HEAD_START('/'));

    // Static assets are unaffected by the header.
    const js = await t.app.inject({
      method: 'GET',
      url: '/assets/app.js',
      headers: { 'x-devdock-workbench-path': '/devdock' },
    });
    expect(js.statusCode).toBe(200);
    expect(js.body).toBe('window.__APP__ = true;\n');
  });

  it('uses the configured custom workbenchPath for base injection (and ignores the old default value)', async () => {
    const t = await createTestApp({ webFiles: WEB_FILES, workbenchPath: '/console' });
    current = t;

    const viaConsole = await t.app.inject({
      method: 'GET',
      url: '/',
      headers: { 'x-devdock-workbench-path': '/console' },
    });
    expect(viaConsole.statusCode).toBe(200);
    expect(viaConsole.body).toMatch(BASE_TAG_AT_HEAD_START('/console/'));

    const viaOldDefault = await t.app.inject({
      method: 'GET',
      url: '/',
      headers: { 'x-devdock-workbench-path': '/devdock' },
    });
    expect(viaOldDefault.body).toMatch(BASE_TAG_AT_HEAD_START('/'));
    expect(viaOldDefault.body).not.toContain('<base href="/console/">');
    expect(viaOldDefault.body).not.toContain('<base href="/devdock/">');

    const deep = await t.app.inject({
      method: 'GET',
      url: '/routes',
      headers: { 'x-devdock-workbench-path': '/console' },
    });
    expect(deep.body).toMatch(BASE_TAG_AT_HEAD_START('/console/'));
  });

  it('keeps the JSON hint when the Web build is missing (no base injection, no HTML)', async () => {
    const t = await createTestApp();
    current = t;
    for (const url of ['/', '/routes', '/index.html']) {
      const response = await t.app.inject({
        method: 'GET',
        url,
        headers: { 'x-devdock-workbench-path': '/devdock' },
      });
      expect(response.statusCode, url).toBe(404);
      expect(response.headers['content-type'], url).toContain('application/json');
      const error = errorOf(response);
      expect(error.code, url).toBe('NOT_FOUND');
      expect(error.message, url).toContain('Web 前端尚未构建');
      expect(response.body, url).not.toContain('<base');
      expect(response.body, url).not.toContain('<html');
    }
  });
});

describe('docs detail HTML link prefixing (response-only)', () => {
  it('prefixes /docs/ and /api/v1/assets/ links with /devdock when requested through the workbench; direct requests stay canonical', async () => {
    const t = await createTestApp({
      webFiles: WEB_FILES,
      seed: [
        makeDocRow({
          id: 'sample/guide.md',
          title: 'Guide',
          html: DOC_HTML,
          toc: [{ id: 'intro', text: 'Intro', level: 2 }],
        }),
      ],
    });
    current = t;

    // Direct control-port request: stored HTML returned byte-for-byte.
    const direct = await t.app.inject({ method: 'GET', url: '/api/v1/docs/sample/guide.md' });
    expect(direct.statusCode).toBe(200);
    const directBody = json(direct);
    expect(directBody.html).toBe(DOC_HTML);
    expect(directBody.toc).toEqual([{ id: 'intro', text: 'Intro', level: 2 }]);

    // Through the gateway workbench (trusted header): prefixed links, nothing else.
    const prefixed = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs/sample/guide.md',
      headers: { 'x-devdock-workbench-path': '/devdock', 'x-request-id': 'wb-docs-1' },
    });
    expect(prefixed.statusCode).toBe(200);
    expect(prefixed.headers['x-request-id']).toBe('wb-docs-1');
    const body = json(prefixed);
    const html = String(body.html);
    expect(html).toContain('href="/devdock/docs/sample/other.md"');
    expect(html).toContain('href="/devdock/docs/sample/other.md#sec"');
    expect(html).toContain('src="/devdock/api/v1/assets/sample/assets/pic.png"');
    expect(html).toContain('href="/devdock/api/v1/assets/sample/assets/data.txt"');
    // External URLs, anchors and non-link attributes are untouched.
    expect(html).toContain('href="https://example.com/docs/x"');
    expect(html).toContain('href="#intro"');
    expect(html).toContain('alt="pic"');
    // Code-block text (escaped quotes) is untouched: only real HTML tags are rewritten.
    expect(html).toContain('href="/docs/inside-code"');
    expect(html).toContain('href=&quot;/docs/escaped&quot;');
    expect(html).not.toContain('/devdock/docs/inside-code');
    expect(html).not.toContain('/devdock/docs/escaped');
    // TOC / other fields unchanged.
    expect(body.toc).toEqual([{ id: 'intro', text: 'Intro', level: 2 }]);
    expect(body.title).toBe('Guide');
    expect(body.id).toBe('sample/guide.md');

    // The DB row / next direct response is not modified (response-only transform).
    const again = await t.app.inject({ method: 'GET', url: '/api/v1/docs/sample/guide.md' });
    expect((json(again) as { html: string }).html).toBe(DOC_HTML);
    expect((json(again) as { html: string }).html).not.toContain('/devdock/docs/');

    // Arbitrary/wrong workbench header does not rewrite.
    for (const bad of ['/evil', '/devdock/', '/devdock/extra', '/']) {
      const response = await t.app.inject({
        method: 'GET',
        url: '/api/v1/docs/sample/guide.md',
        headers: { 'x-devdock-workbench-path': bad },
      });
      expect((json(response) as { html: string }).html, bad).toBe(DOC_HTML);
    }

    // Docs list / other endpoints are unaffected by the header.
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs',
      headers: { 'x-devdock-workbench-path': '/devdock' },
    });
    expect(list.statusCode).toBe(200);
    expect((json(list) as { total: number }).total).toBe(1);
  });

  it('uses the configured custom workbenchPath for docs HTML prefixing', async () => {
    const t = await createTestApp({
      webFiles: WEB_FILES,
      workbenchPath: '/console',
      seed: [makeDocRow({ id: 'sample/guide.md', title: 'Guide', html: DOC_HTML })],
    });
    current = t;

    const viaConsole = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs/sample/guide.md',
      headers: { 'x-devdock-workbench-path': '/console' },
    });
    const html = String(json(viaConsole).html);
    expect(html).toContain('href="/console/docs/sample/other.md"');
    expect(html).toContain('src="/console/api/v1/assets/sample/assets/pic.png"');

    const viaOldDefault = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs/sample/guide.md',
      headers: { 'x-devdock-workbench-path': '/devdock' },
    });
    expect(json(viaOldDefault).html).toBe(DOC_HTML);
  });
});
