import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeDocId } from '@shared/index.js';
import { createTestApp, errorOf, json, makeDocRow, type TestApp } from './helpers.js';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const SEED = [
  makeDocRow({
    id: 'sample/research/a.md',
    title: 'Alpha',
    tags: ['ai', 'ml'],
    html: '<h1>Alpha</h1><p>alpha body</p>',
  }),
  makeDocRow({
    id: 'sample/research/sub/b.md',
    title: 'Beta',
    tags: ['ai'],
    html: '<h1>Beta</h1><p>beta body</p>',
  }),
  makeDocRow({
    id: 'sample/course/c.md',
    title: 'Gamma',
    tags: ['ai', 'math'],
    html: '<h1>Gamma</h1><p>gamma body</p>',
  }),
  makeDocRow({
    id: 'sample/book/d.md',
    title: 'Delta',
    tags: ['reading'],
    html: '<h1>Delta</h1><p>delta body</p>',
  }),
  makeDocRow({
    id: 'sample/research/科研 笔记.md',
    title: '科研笔记',
    tags: ['中文'],
    html: '<h1>科研笔记</h1><p>中文正文</p>',
    toc: [
      { id: '背景', text: '背景', level: 2 },
      { id: '方法', text: '方法', level: 2 },
    ],
  }),
];

let current: TestApp | undefined;

afterEach(async () => {
  if (current !== undefined) {
    const app = current;
    current = undefined;
    await app.close();
  }
});

async function setup(): Promise<TestApp> {
  current = await createTestApp({ seed: SEED });
  return current;
}

const ids = (response: { body: string }): string[] => {
  const parsed = json(response) as { items: Array<{ id: string }> };
  return parsed.items.map((item) => item.id);
};

describe('GET /api/v1/health', () => {
  it('returns the shared health payload with uptime and timestamp', async () => {
    const t = await setup();
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    const body = json(response);
    expect(body.status).toBe('ok');
    expect(body.name).toBe('sciwork');
    expect(body.version).toBe('0.10.0');
    expect(typeof body.uptimeSeconds).toBe('number');
    expect(body.uptimeSeconds as number).toBeGreaterThanOrEqual(4);
    expect(typeof body.timestamp).toBe('number');
    expect(response.headers['x-request-id']).toEqual(expect.any(String));
  });
});

describe('GET /api/v1/docs', () => {
  it('lists summaries ordered by directory,title,id and omits html', async () => {
    const t = await setup();
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/docs' });
    expect(response.statusCode).toBe(200);
    const body = json(response) as {
      items: Array<Record<string, unknown>>;
      total: number;
      page: number;
      pageSize: number;
      totalPages: number;
    };
    expect(body.total).toBe(5);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(20);
    expect(body.totalPages).toBe(1);
    expect(body.items.map((item) => item.id)).toEqual([
      'sample/book/d.md',
      'sample/course/c.md',
      'sample/research/a.md',
      'sample/research/科研 笔记.md',
      'sample/research/sub/b.md',
    ]);
    const first = body.items[0]!;
    expect(first).toMatchObject({
      root: 'sample',
      path: 'book/d.md',
      directory: 'sample/book',
      title: 'Delta',
      tags: ['reading'],
    });
    expect(first.category).toBeUndefined();
    expect(first.html).toBeUndefined();
    expect(first.toc).toBeUndefined();
    expect(first.frontmatter).toBeUndefined();
  });

  it('filters by tag, multi-tag AND, directory prefix and paginates in SQL', async () => {
    const t = await setup();

    const byDirectory = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?directory=sample/research',
    });
    expect(byDirectory.statusCode).toBe(200);
    expect(ids(byDirectory)).toEqual([
      'sample/research/a.md',
      'sample/research/科研 笔记.md',
      'sample/research/sub/b.md',
    ]);

    const byTag = await t.app.inject({ method: 'GET', url: '/api/v1/docs?tag=ai' });
    expect(byTag.statusCode).toBe(200);
    expect(ids(byTag)).toEqual([
      'sample/course/c.md',
      'sample/research/a.md',
      'sample/research/sub/b.md',
    ]);

    // tags 多选 AND：逗号分隔和重复参数都支持，比较不区分大小写。
    const multiComma = await t.app.inject({ method: 'GET', url: '/api/v1/docs?tags=AI,ml' });
    expect(multiComma.statusCode).toBe(200);
    expect(ids(multiComma)).toEqual(['sample/research/a.md']);

    const multiRepeated = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?tags=ai&tags=math',
    });
    expect(multiRepeated.statusCode).toBe(200);
    expect(ids(multiRepeated)).toEqual(['sample/course/c.md']);

    const noIntersection = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?tags=ai,reading',
    });
    expect(noIntersection.statusCode).toBe(200);
    expect((json(noIntersection) as { total: number }).total).toBe(0);

    const unlikelyTag = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?tag=does-not-exist',
    });
    expect(unlikelyTag.statusCode).toBe(200);
    expect((json(unlikelyTag) as { total: number }).total).toBe(0);

    const page2 = await t.app.inject({ method: 'GET', url: '/api/v1/docs?page=2&pageSize=2' });
    expect(page2.statusCode).toBe(200);
    const paged = json(page2) as {
      items: Array<{ id: string }>;
      total: number;
      totalPages: number;
      page: number;
      pageSize: number;
    };
    expect(paged.total).toBe(5);
    expect(paged.totalPages).toBe(3);
    expect(paged.page).toBe(2);
    expect(paged.items.map((i) => i.id)).toEqual([
      'sample/research/a.md',
      'sample/research/科研 笔记.md',
    ]);

    const page3 = await t.app.inject({ method: 'GET', url: '/api/v1/docs?page=3&pageSize=2' });
    expect((json(page3) as { items: Array<{ id: string }> }).items.map((i) => i.id)).toEqual([
      'sample/research/sub/b.md',
    ]);
  });

  it('rejects invalid or unknown query parameters with VALIDATION_ERROR details', async () => {
    const t = await setup();
    for (const url of [
      '/api/v1/docs?page=0',
      '/api/v1/docs?page=abc',
      '/api/v1/docs?pageSize=101',
      '/api/v1/docs?category=research',
      `/api/v1/docs?tags=${'x'.repeat(61)}`,
      '/api/v1/docs?unknown=1',
      '/api/v1/docs?directory=../escape',
      '/api/v1/docs?tag=',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(400);
      const error = errorOf(response);
      expect(error.code, url).toBe('VALIDATION_ERROR');
      expect(error.requestId, url).toEqual(expect.any(String));
      const details = error.details as { fields: string[]; issues: unknown[] };
      expect(Array.isArray(details.issues)).toBe(true);
      expect(details.issues.length).toBeGreaterThan(0);
    }
  });
});

describe('GET /api/v1/docs/* detail', () => {
  it('returns html, toc and frontmatter for a URL-encoded id', async () => {
    const t = await setup();
    const id = 'sample/research/科研 笔记.md';
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/v1/docs/${encodeDocId(id)}`,
    });
    expect(response.statusCode).toBe(200);
    const body = json(response);
    expect(body).toMatchObject({
      id,
      root: 'sample',
      path: 'research/科研 笔记.md',
      directory: 'sample/research',
      title: '科研笔记',
      tags: ['中文'],
      html: '<h1>科研笔记</h1><p>中文正文</p>',
    });
    expect(body.category).toBeUndefined();
    expect(body.toc).toEqual([
      { id: '背景', text: '背景', level: 2 },
      { id: '方法', text: '方法', level: 2 },
    ]);
    expect(body.frontmatter).toMatchObject({ title: '科研笔记', tags: ['中文'] });
    expect(body.frontmatter).not.toHaveProperty('category');
  });

  it('handles literal percent signs without double-decoding', async () => {
    const t = await createTestApp({
      seed: [makeDocRow({ id: 'sample/100% done.md', title: '100% done' })],
    });
    current = t;
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/v1/docs/${encodeDocId('sample/100% done.md')}`,
    });
    expect(response.statusCode).toBe(200);
    expect((json(response) as { id: string }).id).toBe('sample/100% done.md');
  });

  it('returns JSON 404 for a missing document and for rows outside configured roots', async () => {
    const t = await createTestApp({
      seed: [makeDocRow({ id: 'other/secret.md', rootName: 'other', relPath: 'secret.md' })],
    });
    current = t;
    const missing = await t.app.inject({ method: 'GET', url: '/api/v1/docs/sample/missing.md' });
    expect(missing.statusCode).toBe(404);
    expect(errorOf(missing).code).toBe('DOC_NOT_FOUND');
    expect(missing.headers['content-type']).toContain('application/json');

    const outsideRoot = await t.app.inject({ method: 'GET', url: '/api/v1/docs/other/secret.md' });
    expect(outsideRoot.statusCode).toBe(404);
    const error = errorOf(outsideRoot);
    expect(error.code).toBe('DOC_NOT_FOUND');
    expect(outsideRoot.body).not.toContain('secret body');
  });

  it('rejects traversal, backslash, NUL and malformed percent-encoding with 400', async () => {
    const t = await setup();
    for (const url of [
      '/api/v1/docs/sample/%2e%2e/secret.md',
      '/api/v1/docs/sample/..%2f..%2fetc%2fpasswd',
      '/api/v1/docs/sample/research%5C..%5Csecret.md',
      '/api/v1/docs/sample/a%00.md',
      '/api/v1/docs/sample',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(400);
      expect(response.headers['content-type'], url).toContain('application/json');
      expect(errorOf(response).code, url).toBe('INVALID_DOC_ID');
    }

    // Malformed percent-encoding is rejected by the router before route
    // handlers; frameworkErrors still emits our envelope with a request id.
    const malformed = await t.app.inject({ method: 'GET', url: '/api/v1/docs/sample/%E0%A4%A' });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.headers['content-type']).toContain('application/json');
    const error = errorOf(malformed);
    expect(error.code).toBe('BAD_REQUEST');
    expect(error.requestId).toEqual(expect.any(String));
    expect(malformed.headers['x-request-id']).toBe(error.requestId);
  });
});

describe('POST /api/v1/docs/reindex and GET /api/v1/docs/stats', () => {
  it('awaits the indexer and returns its ReindexResponse', async () => {
    const t = await setup();
    t.indexer.reindexResult = {
      indexed: 3,
      unchanged: 2,
      removed: 1,
      errors: [{ id: 'sample/bad.md', error: 'frontmatter 无效', failedAt: 1700000000123 }],
      total: 6,
      durationMs: 42,
      completedAt: 1700000000456,
    };
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/v1/docs/reindex',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(response.statusCode).toBe(200);
    expect(json(response)).toEqual(t.indexer.reindexResult);
    expect(t.indexer.calls).toContain('reindex');
  });

  it('accepts an absent body as {} but rejects unknown body keys', async () => {
    const t = await setup();
    const noBody = await t.app.inject({ method: 'POST', url: '/api/v1/docs/reindex' });
    expect(noBody.statusCode).toBe(200);
    const before = t.indexer.calls.length;

    const bad = await t.app.inject({
      method: 'POST',
      url: '/api/v1/docs/reindex',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ unexpected: true }),
    });
    expect(bad.statusCode).toBe(400);
    expect(errorOf(bad).code).toBe('VALIDATION_ERROR');
    expect(t.indexer.calls.length).toBe(before);
  });

  it('returns stats from indexer.getStats()', async () => {
    const t = await setup();
    t.indexer.stats = {
      ...t.indexer.stats,
      totalDocs: 5,
      totalTags: 4,
      byDirectory: [{ value: 'sample/research', count: 3 }],
      tags: [{ value: 'ai', count: 3 }],
      lastIndexedAt: 1700000000000,
      repos: [{ name: 'sample', title: 'Sample Repo', docCount: 5 }],
      dbSizeBytes: 4096,
    };
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/docs/stats' });
    expect(response.statusCode).toBe(200);
    const body = json(response);
    expect(body.totalDocs).toBe(5);
    expect(body.byCategory).toBeUndefined();
    expect(body.fts).toEqual({ tokenizer: 'trigram', minMatchLength: 3, fallback: 'like' });
    // v0.4 stats: per-repository counts instead of local roots/watching.
    expect(body.repos).toEqual([{ name: 'sample', title: 'Sample Repo', docCount: 5 }]);
    expect(body.watching).toBeUndefined();
    expect(body.roots).toBeUndefined();
    expect(t.indexer.calls).toContain('getStats');
  });
});

describe('GET /api/v1/docs repo + folder filters', () => {
  const FILTER_SEED = [
    makeDocRow({ id: 'sample/root.md', title: 'Root Doc' }),
    makeDocRow({
      id: 'sample/research/a.md',
      title: 'Research A',
      tags: ['ai'],
    }),
    makeDocRow({
      id: 'sample/research/deep/b.md',
      title: 'Research Deep B',
      tags: ['ai'],
    }),
    makeDocRow({ id: 'sample/course/c.md', title: 'Course C', tags: ['ai'] }),
    makeDocRow({ id: 'sample/literature/d.md', title: 'Literature D' }),
  ];

  it('filters by repo and by exact repo+folder (direct docs only, no recursion); empty folder means the repo docs root', async () => {
    const t = await createTestApp({ seed: FILTER_SEED });
    current = t;

    // repo only: every document of the repository.
    const all = await t.app.inject({ method: 'GET', url: '/api/v1/docs?repo=sample&pageSize=100' });
    expect(all.statusCode).toBe(200);
    expect((json(all) as { total: number }).total).toBe(5);
    expect(ids(all)).toEqual([
      'sample/root.md',
      'sample/course/c.md',
      'sample/literature/d.md',
      'sample/research/a.md',
      'sample/research/deep/b.md',
    ]);

    // folder='' → documents directly in the selected docs root (directory === repo).
    const atRoot = await t.app.inject({ method: 'GET', url: '/api/v1/docs?repo=sample&folder=' });
    expect(atRoot.statusCode).toBe(200);
    expect(ids(atRoot)).toEqual(['sample/root.md']);
    expect((json(atRoot) as { total: number }).total).toBe(1);

    // non-empty folder → exact directory, NOT recursive: deep/b.md is excluded.
    const research = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?repo=sample&folder=research',
    });
    expect(research.statusCode).toBe(200);
    expect(ids(research)).toEqual(['sample/research/a.md']);
    expect((json(research) as { total: number }).total).toBe(1);

    const deep = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?repo=sample&folder=research/deep',
    });
    expect(deep.statusCode).toBe(200);
    expect(ids(deep)).toEqual(['sample/research/deep/b.md']);

    // unknown repo / unknown folder → empty page (not an error).
    const unknownRepo = await t.app.inject({ method: 'GET', url: '/api/v1/docs?repo=nope' });
    expect(unknownRepo.statusCode).toBe(200);
    expect((json(unknownRepo) as { total: number }).total).toBe(0);
    const unknownFolder = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?repo=sample&folder=missing',
    });
    expect(unknownFolder.statusCode).toBe(200);
    expect((json(unknownFolder) as { total: number }).total).toBe(0);

    // repo+folder combines with the tag/tags filters.
    const tagged = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?repo=sample&folder=research&tag=ai&tags=ai',
    });
    expect(tagged.statusCode).toBe(200);
    expect(ids(tagged)).toEqual(['sample/research/a.md']);
    const wrongTag = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs?repo=sample&folder=research&tag=not-there',
    });
    expect((json(wrongTag) as { total: number }).total).toBe(0);
  });

  it('rejects folder without repo (and invalid folder/repo values) with 400 VALIDATION_ERROR', async () => {
    const t = await createTestApp({ seed: FILTER_SEED });
    current = t;
    for (const url of [
      '/api/v1/docs?folder=research',
      '/api/v1/docs?folder=',
      '/api/v1/docs?repo=sample&folder=../escape',
      '/api/v1/docs?repo=sample&folder=/abs',
      '/api/v1/docs?repo=sample&folder=a%5Cb',
      '/api/v1/docs?repo=bad%20name',
      '/api/v1/docs?repo=sample&folder=research&unknown=1',
    ]) {
      const response = await t.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(400);
      const error = errorOf(response);
      expect(error.code, url).toBe('VALIDATION_ERROR');
      const details = error.details as { fields: string[]; issues: unknown[] };
      expect(Array.isArray(details.issues) && details.issues.length > 0, url).toBe(true);
    }
  });
});

describe('GET /api/v1/search repo filter pass-through', () => {
  it('validates the query and forwards repo/tag/tags/directory/page to the search engine', async () => {
    const t = await createTestApp();
    current = t;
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

    const response = await t.app.inject({
      method: 'GET',
      url: '/api/v1/search?q=hello&repo=sample&tag=ai&tags=AI,ml&directory=sample/research&page=2&pageSize=5',
    });
    expect(response.statusCode).toBe(200);
    expect(t.search.calls).toHaveLength(1);
    expect(t.search.calls[0]).toMatchObject({
      q: 'hello',
      repo: 'sample',
      tag: 'ai',
      tags: ['AI', 'ml'],
      directory: 'sample/research',
      page: 2,
      pageSize: 5,
    });
    const body = json(response);
    expect(body).toMatchObject({ query: 'hello', mode: 'empty', page: 2, pageSize: 5, total: 0 });

    // Without repo the optional field is simply absent.
    const plain = await t.app.inject({ method: 'GET', url: '/api/v1/search?q=hello' });
    expect(plain.statusCode).toBe(200);
    expect(t.search.calls[1]?.repo).toBeUndefined();

    // Invalid repo names are rejected before reaching the engine.
    const invalid = await t.app.inject({
      method: 'GET',
      url: '/api/v1/search?q=hello&repo=bad%20name',
    });
    expect(invalid.statusCode).toBe(400);
    expect(errorOf(invalid).code).toBe('VALIDATION_ERROR');
    expect(t.search.calls).toHaveLength(2);
  });
});

describe('GET /api/v1/assets/*', () => {
  async function setupAssets(): Promise<TestApp> {
    const t = await createTestApp();
    current = t;
    const assets = join(t.ws.docsDir, 'assets');
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, 'pic.png'), PNG_BYTES);
    writeFileSync(join(assets, '中文 图.png'), PNG_BYTES);
    writeFileSync(
      join(assets, 'vector.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>',
    );
    writeFileSync(join(assets, 'data.txt'), 'hello asset');
    writeFileSync(join(assets, 'page.html'), '<script>alert(1)</script>');
    writeFileSync(join(t.ws.docsDir, '.hidden.png'), PNG_BYTES);
    writeFileSync(join(t.ws.docsDir, 'escape.png'), PNG_BYTES);
    writeFileSync(join(t.ws.dir, 'outside.png'), PNG_BYTES);
    symlinkSync(join(t.ws.dir, 'outside.png'), join(assets, 'link.png'));
    return t;
  }

  it('streams allowed assets with MIME, length, cache and nosniff headers', async () => {
    const t = await setupAssets();
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeDocId('sample/assets/pic.png')}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['content-length']).toBe(String(PNG_BYTES.length));
    expect(response.headers['cache-control']).toBe('private, max-age=60');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.rawPayload.equals(PNG_BYTES)).toBe(true);

    const text = await t.app.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeDocId('sample/assets/data.txt')}`,
    });
    expect(text.statusCode).toBe(200);
    expect(text.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(text.body).toBe('hello asset');

    const chinese = await t.app.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeDocId('sample/assets/中文 图.png')}`,
    });
    expect(chinese.statusCode).toBe(200);
    expect(chinese.rawPayload.equals(PNG_BYTES)).toBe(true);
  });

  it('adds the strict sandbox CSP for SVG assets only', async () => {
    const t = await setupAssets();
    const svg = await t.app.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeDocId('sample/assets/vector.svg')}`,
    });
    expect(svg.statusCode).toBe(200);
    expect(svg.headers['content-type']).toBe('image/svg+xml');
    expect(svg.headers['content-security-policy']).toBe(
      "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    );

    const png = await t.app.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeDocId('sample/assets/pic.png')}`,
    });
    expect(png.headers['content-security-policy']).not.toContain('sandbox');
  });

  it('rejects disallowed extensions, hidden files, symlink escapes and traversal', async () => {
    const t = await setupAssets();
    const cases: Array<[string, number, string]> = [
      [`sample/assets/page.html`, 404, 'ASSET_NOT_FOUND'],
      [`sample/.hidden.png`, 400, 'INVALID_ASSET_PATH'],
      [`sample/assets/link.png`, 400, 'INVALID_ASSET_PATH'],
      ['sample/../outside.png', 400, 'INVALID_ASSET_PATH'],
      [`sample/assets/nope.png`, 404, 'ASSET_NOT_FOUND'],
      [`other/assets/pic.png`, 404, 'ASSET_NOT_FOUND'],
    ];
    for (const [id, status, code] of cases) {
      const response = await t.app.inject({
        method: 'GET',
        url: `/api/v1/assets/${encodeDocId(id)}`,
      });
      expect(response.statusCode, id).toBe(status);
      expect(response.headers['content-type'], id).toContain('application/json');
      expect(errorOf(response).code, id).toBe(code);
      // Fixed Chinese messages only: never leak the real filesystem path.
      expect(response.body, id).not.toContain(t.ws.dir);
      expect(response.body, id).not.toContain('outside.png');
    }
  });

  it('returns 404 JSON for an empty asset wildcard', async () => {
    const t = await setupAssets();
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/assets/' });
    expect([400, 404]).toContain(response.statusCode);
    expect(response.headers['content-type']).toContain('application/json');
  });

  it('only serves files under imported repository roots: no imported repos means assets and detail are 404', async () => {
    const t = await createTestApp({
      seed: [makeDocRow({ id: 'sample/root.md', title: 'Root Doc' })],
      // No repository is registered in doc_repos / exposed by the manager.
      roots: [],
    });
    current = t;
    const assets = join(t.ws.docsDir, 'assets');
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, 'pic.png'), PNG_BYTES);

    // The file and the docs row physically exist, but without an imported
    // repository the id is not an allowed source root.
    const asset = await t.app.inject({
      method: 'GET',
      url: `/api/v1/assets/${encodeDocId('sample/assets/pic.png')}`,
    });
    expect(asset.statusCode).toBe(404);
    expect(asset.headers['content-type']).toContain('application/json');
    expect(errorOf(asset).code).toBe('ASSET_NOT_FOUND');
    expect(asset.body).not.toContain(t.ws.dir);

    const detail = await t.app.inject({ method: 'GET', url: '/api/v1/docs/sample/root.md' });
    expect(detail.statusCode).toBe(404);
    expect(errorOf(detail).code).toBe('DOC_NOT_FOUND');
    expect(detail.body).not.toContain('Root Doc');
  });
});
