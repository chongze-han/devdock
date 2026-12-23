import { describe, expect, it } from 'vitest';
import {
  decodeDocId,
  sciworkConfigSchema,
  docFrontmatterInputSchema,
  docFrontmatterSchema,
  docIdSchema,
  docListQuerySchema,
  docSummarySchema,
  docRepoAddRequestSchema,
  docRepoListQuerySchema,
  docRepoUpdateRequestSchema,
  encodeDocId,
  isReservedProxyPrefix,
  MCP_PATH,
  normalizeTaxonomySlug,
  proxyHealthCheckSchema,
  proxyRouteCreateSchema,
  proxyRouteIdSchema,
  repoCategoryCreateSchema,
  repoCategorySchema,
  repoCategoryUpdateSchema,
  repoTagCreateSchema,
  repoTagImportRequestSchema,
  repoTagUpdateSchema,
  routePrefixConflictsWithMcp,
  routePrefixConflictsWithWorkbench,
  searchQuerySchema,
  taxonomyColorSchema,
  taxonomyHistoryQuerySchema,
  taxonomyNameSchema,
  upstreamUrlSchema,
} from '@shared/index.js';

describe('document helpers', () => {
  it('encodes and decodes ids with unicode and slashes', () => {
    const id = 'sample/research/科研 项目.md';
    const encoded = encodeDocId(id);
    expect(encoded).toBe('sample/research/%E7%A7%91%E7%A0%94%20%E9%A1%B9%E7%9B%AE.md');
    expect(decodeDocId(encoded)).toBe(id);
  });

  it('validates doc ids and rejects traversal', () => {
    expect(docIdSchema.safeParse('sample/a/b.md').success).toBe(true);
    for (const bad of [
      'sample/../a.md',
      '/sample/a.md',
      'sample\\a.md',
      'onlyroot',
      'sample//a.md',
    ]) {
      expect(docIdSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('normalizes taxonomy slugs (NFKC, whitespace, case) and keeps CJK', () => {
    expect(normalizeTaxonomySlug('  Research   Notes  ')).toBe('research notes');
    expect(normalizeTaxonomySlug('ＡＩ　科研\tNotes')).toBe('ai 科研 notes');
    expect(normalizeTaxonomySlug('科研\n项目')).toBe('科研 项目');
    expect(normalizeTaxonomySlug('机器学习')).toBe('机器学习');
  });

  it('validates taxonomy names and colors', () => {
    expect(taxonomyColorSchema.parse(null)).toBeNull();
    expect(taxonomyColorSchema.parse('#0969da')).toBe('#0969da');
    expect(taxonomyColorSchema.safeParse('#fff').success).toBe(false);
    expect(taxonomyColorSchema.safeParse('red').success).toBe(false);
    expect(taxonomyNameSchema.parse('  机器学习  ')).toBe('机器学习');
    expect(taxonomyNameSchema.safeParse('').success).toBe(false);
    expect(taxonomyNameSchema.safeParse('a,b').success).toBe(false);
    expect(taxonomyNameSchema.safeParse('a;b').success).toBe(false);
    expect(taxonomyNameSchema.safeParse('a，b').success).toBe(false);
    expect(taxonomyNameSchema.safeParse('x'.repeat(61)).success).toBe(false);
  });

  it('applies list query defaults and rejects unknown filters', () => {
    expect(docListQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(
      docListQuerySchema.parse({ page: '2', pageSize: '5', tag: '项目', tags: 'AI, 科研' }),
    ).toMatchObject({
      page: 2,
      pageSize: 5,
      tag: '项目',
      tags: ['AI', '科研'],
    });
    expect(docListQuerySchema.parse({ tags: ['AI', 'ai', '科研'] }).tags).toEqual(['AI', '科研']);
    expect(docListQuerySchema.parse({ tags: '' }).tags).toBeUndefined();
    expect(docListQuerySchema.safeParse({ page: '0' }).success).toBe(false);
    expect(docListQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(docListQuerySchema.safeParse({ directory: '../x' }).success).toBe(false);
    expect(docListQuerySchema.safeParse({ category: 'book' }).success).toBe(false);
    expect(docListQuerySchema.safeParse({ evil: '1' }).success).toBe(false);
  });

  it('validates search queries and summary shape', () => {
    expect(searchQuerySchema.parse({})).toEqual({ q: '', page: 1, pageSize: 20 });
    expect(searchQuerySchema.parse({ q: '全文检索', tag: '项目' }).q).toBe('全文检索');
    expect(searchQuerySchema.parse({ q: '全文检索', tags: 'AI, 科研' }).tags).toEqual([
      'AI',
      '科研',
    ]);
    expect(searchQuerySchema.parse({ q: '全文检索', tags: ['AI', 'deep'] }).tags).toEqual([
      'AI',
      'deep',
    ]);
    expect(searchQuerySchema.safeParse({ q: 'x', category: 'book' }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: 'x'.repeat(201) }).success).toBe(false);
    const summary = docSummarySchema.parse({
      id: 'sample/research/a.md',
      root: 'sample',
      path: 'research/a.md',
      directory: 'sample/research',
      title: '标题',
      tags: ['项目'],
      date: null,
      description: null,
      excerpt: '摘要',
      size: 10,
      mtimeMs: 1,
      indexedAt: 1,
    });
    expect(summary).not.toHaveProperty('category');
    expect(summary.tags).toEqual(['项目']);
  });

  it('ignores frontmatter category and keeps the new frontmatter shape', () => {
    expect(docFrontmatterInputSchema.parse({ title: 'T', category: 'research' })).toEqual({
      title: 'T',
    });
    const parsed = docFrontmatterSchema.parse({
      title: 'T',
      tags: ['项目'],
      date: null,
      description: null,
    });
    expect(parsed).not.toHaveProperty('category');
  });
});

describe('taxonomy schemas', () => {
  it('validates category create/update/view shapes', () => {
    expect(repoCategoryCreateSchema.parse({ name: ' 科研仓库 ' })).toEqual({ name: '科研仓库' });
    expect(
      repoCategoryCreateSchema.safeParse({ name: 'A', color: '#123456', sortOrder: 3 }).success,
    ).toBe(true);
    expect(repoCategoryCreateSchema.safeParse({ name: 'A', extra: 1 }).success).toBe(false);
    expect(repoCategoryCreateSchema.safeParse({ name: 'A', color: 'blue' }).success).toBe(false);
    expect(repoCategoryUpdateSchema.parse({ color: null })).toEqual({ color: null });
    const view = repoCategorySchema.parse({
      id: 'repo-cat-research',
      slug: 'research',
      name: '科研仓库',
      color: '#0969da',
      sortOrder: 0,
      createdAt: 1,
      updatedAt: 2,
      deletedAt: null,
      repoCount: 3,
    });
    expect(view.name).toBe('科研仓库');
  });

  it('validates tag create/update/import and history query schemas', () => {
    expect(repoTagCreateSchema.parse({ name: ' AI ', color: '#abcdef' })).toEqual({
      name: 'AI',
      color: '#abcdef',
    });
    expect(repoTagCreateSchema.safeParse({ name: 'A,B' }).success).toBe(false);
    expect(repoTagUpdateSchema.parse({ color: null })).toEqual({ color: null });
    expect(repoTagImportRequestSchema.safeParse({ names: ['a'] }).success).toBe(true);
    expect(repoTagImportRequestSchema.safeParse({ names: [] }).success).toBe(false);
    expect(repoTagImportRequestSchema.safeParse({ names: ['a'], extra: true }).success).toBe(false);
    expect(taxonomyHistoryQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(taxonomyHistoryQuerySchema.parse({ repo: 'handbook', limit: '10' })).toEqual({
      repo: 'handbook',
      limit: 10,
    });
    expect(taxonomyHistoryQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
  });

  it('validates repo add/update/list category fields', () => {
    const add = docRepoAddRequestSchema.parse({
      url: 'https://github.com/acme/handbook',
      categoryId: 'repo-cat-research',
      autoRegisterTags: false,
    });
    expect(add).toMatchObject({
      categoryId: 'repo-cat-research',
      autoRegisterTags: false,
    });
    expect(docRepoUpdateRequestSchema.parse({ categoryId: null })).toEqual({ categoryId: null });
    expect(docRepoUpdateRequestSchema.safeParse({ categoryId: null, extra: 1 }).success).toBe(
      false,
    );
    expect(docRepoListQuerySchema.parse({ category: 'research' })).toEqual({
      category: 'research',
    });
    expect(docRepoListQuerySchema.safeParse({ category: '' }).success).toBe(false);
  });
});

describe('proxy schemas', () => {
  it('normalizes route inputs and health defaults', () => {
    const route = proxyRouteCreateSchema.parse({
      name: 'Gitea',
      host: 'Gitea.LocalHost',
      prefix: '/gitea/',
      upstreams: ['http://127.0.0.1:3000/'],
      headers: { 'X-Custom': 'yes' },
    });
    expect(route).toMatchObject({
      name: 'Gitea',
      host: 'gitea.localhost',
      prefix: '/gitea',
      upstreams: ['http://127.0.0.1:3000'],
      stripPrefix: false,
      headers: { 'x-custom': 'yes' },
      enabled: true,
    });
    const hc = proxyHealthCheckSchema.parse({ enabled: false });
    expect(hc).toMatchObject({ enabled: false, path: '/', intervalMs: 15000, timeoutMs: 3000 });
  });

  it('rejects reserved headers, bad upstreams, and traversal prefixes', () => {
    const base = { name: 'a', upstreams: ['http://127.0.0.1:8080'] };
    expect(
      proxyRouteCreateSchema.safeParse({ ...base, headers: { Connection: 'x' } }).success,
    ).toBe(false);
    expect(
      proxyRouteCreateSchema.safeParse({ ...base, headers: { 'X-Test': 'a\r\nb' } }).success,
    ).toBe(false);
    expect(proxyRouteCreateSchema.safeParse({ ...base, prefix: '/a/../b' }).success).toBe(false);
    expect(
      proxyRouteCreateSchema.safeParse({ ...base, upstreams: ['ftp://127.0.0.1'] }).success,
    ).toBe(false);
    expect(upstreamUrlSchema.safeParse('http://user:pass@localhost:3000').success).toBe(false);
    expect(upstreamUrlSchema.safeParse('http://localhost:3000/api?x=1').success).toBe(false);
    expect(upstreamUrlSchema.safeParse('https://internal.example/base').success).toBe(true);
  });
});

describe('config schema', () => {
  const minimal = {
    dataDir: '/tmp/sciwork',
  };

  it('fills defaults for server/gateway/security', () => {
    const config = sciworkConfigSchema.parse(minimal);
    expect(config.version).toBe(1);
    expect(config.server).toMatchObject({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '0.0.0.0',
      gatewayPort: 80,
      workbenchPath: '/sciwork',
    });
    expect(config.gateway.maxBodyBytes).toBe(10 * 1024 * 1024);
    expect(config.security).toEqual({ allowedUpstreamHosts: [] });
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
  });

  it('enforces port and non-loopback token constraints and rejects local docs roots', () => {
    expect(
      sciworkConfigSchema.safeParse({
        ...minimal,
        server: { host: '127.0.0.1', port: 8080, gatewayPort: 8080 },
      }).success,
    ).toBe(false);
    // Obsolete Docker deployment keys are not part of the config schema anymore.
    expect(
      sciworkConfigSchema.safeParse({
        ...minimal,
        gitea: { deploy: true },
      }).success,
    ).toBe(false);
    expect(
      sciworkConfigSchema.safeParse({
        ...minimal,
        runner: { deploy: true },
      }).success,
    ).toBe(false);
    expect(
      sciworkConfigSchema.safeParse({
        ...minimal,
        server: { host: '0.0.0.0' },
      }).success,
    ).toBe(false);
    expect(
      sciworkConfigSchema.safeParse({
        ...minimal,
        server: { host: '0.0.0.0', apiToken: 'a-very-long-api-token' },
      }).success,
    ).toBe(true);
    expect(
      sciworkConfigSchema.safeParse({
        ...minimal,
        docs: { roots: [{ name: 'notes', path: '/tmp/docs' }] },
      }).success,
    ).toBe(false);
  });

  it('validates the workbench path and reserved route overlap helper', () => {
    for (const workbenchPath of ['/sciwork', '/console', '/a/b', '/workbench_1']) {
      expect(sciworkConfigSchema.safeParse({ ...minimal, server: { workbenchPath } }).success).toBe(
        true,
      );
    }
    for (const workbenchPath of ['/', '', 'sciwork', '/sciwork/', '/a//b', '/a/../b', '/a?x=1']) {
      expect(sciworkConfigSchema.safeParse({ ...minimal, server: { workbenchPath } }).success).toBe(
        false,
      );
    }
    expect(routePrefixConflictsWithWorkbench('/sciwork', '/sciwork')).toBe(true);
    expect(routePrefixConflictsWithWorkbench('/sciwork/docs', '/sciwork')).toBe(true);
    expect(routePrefixConflictsWithWorkbench('/gitea', '/sciwork')).toBe(false);
    expect(routePrefixConflictsWithWorkbench('/sciwork-extra', '/sciwork')).toBe(false);
    expect(routePrefixConflictsWithWorkbench('/', '/sciwork')).toBe(false);
  });

  it('reserves /mcp and paths beneath it (independent of the workbench path)', () => {
    expect(MCP_PATH).toBe('/mcp');
    for (const prefix of ['/mcp', '/mcp/', '/mcp/tools', '/mcp/tools/list', '/mcp/a/b']) {
      expect(routePrefixConflictsWithMcp(prefix), prefix).toBe(true);
      expect(isReservedProxyPrefix(prefix, '/sciwork'), prefix).toBe(true);
      expect(isReservedProxyPrefix(prefix, '/workbench'), prefix).toBe(true);
    }
    for (const prefix of ['/mcp-extra', '/mcp2', '/mcp_extra', '/gitea', '/sciwork-extra', '/']) {
      expect(routePrefixConflictsWithMcp(prefix), prefix).toBe(false);
      expect(isReservedProxyPrefix(prefix, '/workbench'), prefix).toBe(false);
    }
    // Existing workbench helper behavior is unchanged (it only knows the workbench path).
    expect(routePrefixConflictsWithWorkbench('/mcp', '/sciwork')).toBe(false);
    expect(routePrefixConflictsWithWorkbench('/sciwork/x', '/sciwork')).toBe(true);
    expect(isReservedProxyPrefix('/sciwork/x', '/sciwork')).toBe(true);
    expect(isReservedProxyPrefix('/workbench/x', '/workbench')).toBe(true);
    // isReservedProxyPrefix accepts a custom workbench path and keeps `/` allowed.
    expect(isReservedProxyPrefix('/console', '/console')).toBe(true);
    expect(isReservedProxyPrefix('/', '/console')).toBe(false);
  });

  it('validates proxy route ids with the shared proxyRouteIdSchema', () => {
    expect(proxyRouteIdSchema.parse('  abc-123  ')).toBe('abc-123');
    expect(proxyRouteIdSchema.safeParse('').success).toBe(false);
    expect(proxyRouteIdSchema.safeParse('   ').success).toBe(false);
    expect(proxyRouteIdSchema.safeParse('x'.repeat(100)).success).toBe(true);
    expect(proxyRouteIdSchema.safeParse('x'.repeat(101)).success).toBe(false);
  });
});
