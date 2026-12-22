import { describe, expect, it } from 'vitest';
import {
  categoryFromPath,
  decodeDocId,
  sciworkConfigSchema,
  docIdSchema,
  docListQuerySchema,
  docSummarySchema,
  encodeDocId,
  isReservedProxyPrefix,
  MCP_PATH,
  normalizeCategory,
  proxyHealthCheckSchema,
  proxyRouteCreateSchema,
  proxyRouteIdSchema,
  routePrefixConflictsWithMcp,
  routePrefixConflictsWithWorkbench,
  searchQuerySchema,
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

  it('infers categories from path segments and frontmatter aliases', () => {
    expect(categoryFromPath('research/project-alpha/README.md')).toBe('research');
    expect(categoryFromPath('courses/ml/lecture.md')).toBe('course');
    expect(categoryFromPath('literature/attention.md')).toBe('literature');
    expect(categoryFromPath('books/ddia/ch1.md')).toBe('book');
    expect(categoryFromPath('misc/note.md')).toBe('other');
    expect(normalizeCategory('科研项目')).toBe('research');
    expect(normalizeCategory('RESEARCH')).toBe('research');
    expect(normalizeCategory('unknown')).toBeUndefined();
  });

  it('applies list query defaults and rejects unknown filters', () => {
    expect(docListQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(docListQuerySchema.parse({ page: '2', pageSize: '5', category: 'book' })).toMatchObject({
      page: 2,
      pageSize: 5,
      category: 'book',
    });
    expect(docListQuerySchema.safeParse({ page: '0' }).success).toBe(false);
    expect(docListQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(docListQuerySchema.safeParse({ directory: '../x' }).success).toBe(false);
    expect(docListQuerySchema.safeParse({ evil: '1' }).success).toBe(false);
  });

  it('validates search queries and summary shape', () => {
    expect(searchQuerySchema.parse({})).toEqual({ q: '', page: 1, pageSize: 20 });
    expect(searchQuerySchema.parse({ q: '全文检索', tag: '项目' }).q).toBe('全文检索');
    expect(searchQuerySchema.safeParse({ q: 'x'.repeat(201) }).success).toBe(false);
    const summary = docSummarySchema.parse({
      id: 'sample/research/a.md',
      root: 'sample',
      path: 'research/a.md',
      directory: 'sample/research',
      title: '标题',
      category: 'research',
      tags: ['项目'],
      date: null,
      description: null,
      excerpt: '摘要',
      size: 10,
      mtimeMs: 1,
      indexedAt: 1,
    });
    expect(summary.category).toBe('research');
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
