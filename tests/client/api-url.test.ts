// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  API_BASE_PATH,
  buildApiUrl,
  buildQueryString,
  docDetailUrl,
  docRepoDiscoverUrl,
  docRepoUrl,
  docReposUrl,
  docRepoSyncUrl,
  docStatsUrl,
  docsListUrl,
  healthUrl,
  proxyRouteUrl,
  proxyRoutesUrl,
  reindexUrl,
  repoCategoriesUrl,
  repoCategoryRestoreUrl,
  repoCategoryUrl,
  repoTagRestoreUrl,
  repoTagUrl,
  repoTagsDiscoverUrl,
  repoTagsImportUrl,
  repoTagsUrl,
  searchUrl,
  serializeTags,
  taxonomyHistoryUrl,
} from '@client/lib/api-url';

function searchParamsOf(url: string): URLSearchParams {
  return new URL(url, 'http://127.0.0.1').searchParams;
}

describe('buildQueryString', () => {
  it('skips empty, null and undefined values and keeps insertion order', () => {
    expect(
      buildQueryString({
        page: 2,
        pageSize: 20,
        tags: undefined,
        directory: '',
        tag: null,
        q: '机器学习',
      }),
    ).toBe('?page=2&pageSize=20&q=%E6%9C%BA%E5%99%A8%E5%AD%A6%E4%B9%A0');
  });

  it('encodes values and returns an empty string when nothing remains', () => {
    const qs = buildQueryString({ q: 'a b&c=d', tag: '科研 笔记' });
    expect(qs.startsWith('?')).toBe(true);
    expect(searchParamsOf(`/x${qs}`).get('q')).toBe('a b&c=d');
    expect(searchParamsOf(`/x${qs}`).get('tag')).toBe('科研 笔记');
    expect(buildQueryString({})).toBe('');
    expect(buildQueryString(undefined)).toBe('');
    expect(buildQueryString({ q: '' })).toBe('');
  });
});

describe('buildApiUrl', () => {
  it('prefixes /api/v1 and normalises a missing leading slash', () => {
    expect(API_BASE_PATH).toBe('/api/v1');
    expect(buildApiUrl('/health')).toBe('/api/v1/health');
    expect(buildApiUrl('health')).toBe('/api/v1/health');
    expect(buildApiUrl('/docs/stats')).toBe('/api/v1/docs/stats');
  });

  it('appends encoded query parameters', () => {
    const url = buildApiUrl('/docs', { page: 2, tags: 'a,b', tag: '机器学习' });
    expect(url.startsWith('/api/v1/docs?')).toBe(true);
    const params = searchParamsOf(url);
    expect(params.get('page')).toBe('2');
    expect(params.get('tags')).toBe('a,b');
    expect(params.get('tag')).toBe('机器学习');
    expect(url).toContain('tags=a%2Cb');
  });

  it('does not double-encode an already encoded path', () => {
    const path = '/docs/sample/%E7%A7%91%E7%A0%94/a.md';
    expect(buildApiUrl(path)).toBe(`/api/v1${path}`);
  });
});

describe('resource URL builders', () => {
  it('builds document list, detail, stats and search URLs', () => {
    expect(healthUrl()).toBe('/api/v1/health');
    expect(docStatsUrl()).toBe('/api/v1/docs/stats');
    expect(reindexUrl()).toBe('/api/v1/docs/reindex');

    const list = docsListUrl({
      page: 2,
      pageSize: 20,
      tags: ['机器学习', '实验'],
      tag: '线代',
    });
    expect(list.startsWith('/api/v1/docs?')).toBe(true);
    const listParams = searchParamsOf(list);
    expect(listParams.get('page')).toBe('2');
    expect(listParams.get('pageSize')).toBe('20');
    expect(listParams.get('tags')).toBe('机器学习,实验');
    expect(listParams.get('tag')).toBe('线代');
    expect(listParams.get('directory')).toBeNull();
    expect(searchParamsOf(docsListUrl({ tags: [] })).get('tags')).toBeNull();

    expect(docsListUrl()).toBe('/api/v1/docs?page=1&pageSize=20');

    expect(docDetailUrl('sample/研究 笔记/a#b.md')).toBe(
      '/api/v1/docs/sample/%E7%A0%94%E7%A9%B6%20%E7%AC%94%E8%AE%B0/a%23b.md',
    );

    const search = searchUrl('机器学习', { page: 1, pageSize: 20, directory: 'sample/research' });
    expect(search.startsWith('/api/v1/search?')).toBe(true);
    const searchParams = searchParamsOf(search);
    expect(searchParams.get('q')).toBe('机器学习');
    expect(searchParams.get('directory')).toBe('sample/research');
    expect(searchParams.get('page')).toBe('1');
  });

  it('builds proxy URLs', () => {
    expect(proxyRoutesUrl()).toBe('/api/v1/proxy/routes');
    expect(proxyRouteUrl('abc-123')).toBe('/api/v1/proxy/routes/abc-123');
    expect(proxyRouteUrl('id with/slash')).toBe('/api/v1/proxy/routes/id%20with%2Fslash');
  });

  it('builds repository, discovery and sync URLs', () => {
    expect(docReposUrl()).toBe('/api/v1/docs/repos');
    expect(searchParamsOf(docReposUrl({ category: '科研 仓库' })).get('category')).toBe(
      '科研 仓库',
    );
    expect(docRepoDiscoverUrl()).toBe('/api/v1/docs/repos/discover');
    expect(docRepoUrl('alpha')).toBe('/api/v1/docs/repos/alpha');
    expect(docRepoUrl('a b/c')).toBe('/api/v1/docs/repos/a%20b%2Fc');
    expect(docRepoSyncUrl('alpha')).toBe('/api/v1/docs/repos/alpha/sync');
    expect(docRepoSyncUrl('a b/c')).toBe('/api/v1/docs/repos/a%20b%2Fc/sync');
  });

  it('builds repository category, tag and taxonomy history URLs', () => {
    expect(repoCategoriesUrl()).toBe('/api/v1/docs/repo-categories');
    expect(repoCategoriesUrl(true)).toBe('/api/v1/docs/repo-categories?includeDeleted=true');
    expect(repoCategoryUrl('id with/slash')).toBe('/api/v1/docs/repo-categories/id%20with%2Fslash');
    expect(repoCategoryRestoreUrl('a b')).toBe('/api/v1/docs/repo-categories/a%20b/restore');

    expect(repoTagsUrl('alpha')).toBe('/api/v1/docs/repos/alpha/tags');
    expect(repoTagsUrl('a b', true)).toBe('/api/v1/docs/repos/a%20b/tags?includeDeleted=true');
    expect(repoTagUrl('alpha', 'tag/1')).toBe('/api/v1/docs/repos/alpha/tags/tag%2F1');
    expect(repoTagRestoreUrl('alpha', 'tag 1')).toBe(
      '/api/v1/docs/repos/alpha/tags/tag%201/restore',
    );
    expect(repoTagsDiscoverUrl('alpha')).toBe('/api/v1/docs/repos/alpha/tags/discover');
    expect(repoTagsImportUrl('alpha')).toBe('/api/v1/docs/repos/alpha/tags/import');

    expect(taxonomyHistoryUrl()).toBe('/api/v1/docs/taxonomy/history');
    expect(searchParamsOf(taxonomyHistoryUrl({ repo: 'alpha', limit: 50 })).get('repo')).toBe(
      'alpha',
    );
    expect(searchParamsOf(taxonomyHistoryUrl({ repo: 'alpha', limit: 20 })).get('limit')).toBe(
      '20',
    );
  });

  it('serialises tag selections by trimming, de-duplicating and skipping empties', () => {
    expect(serializeTags([])).toBeUndefined();
    expect(serializeTags([' ', ''])).toBeUndefined();
    expect(serializeTags([' 机器学习 ', '实验', '机器学习'])).toBe('机器学习,实验');
  });

  it('passes repo/folder filters to /docs but only repo (never folder) to /search', () => {
    const list = docsListUrl({
      page: 1,
      pageSize: 20,
      repo: 'alpha',
      folder: 'CR-2026-001/docs',
    });
    const listParams = searchParamsOf(list);
    expect(listParams.get('repo')).toBe('alpha');
    expect(listParams.get('folder')).toBe('CR-2026-001/docs');
    expect(listParams.get('page')).toBe('1');
    expect(listParams.get('pageSize')).toBe('20');

    // Empty folder means root: the folder parameter is omitted entirely.
    expect(searchParamsOf(docsListUrl({ repo: 'alpha', folder: '' })).get('folder')).toBeNull();
    expect(docsListUrl({ repo: 'alpha', folder: '' })).toBe(
      '/api/v1/docs?page=1&pageSize=20&repo=alpha',
    );

    const search = searchUrl('机器学习', {
      page: 2,
      pageSize: 20,
      repo: 'alpha',
      folder: 'research',
    });
    const searchParams = searchParamsOf(search);
    expect(searchParams.get('q')).toBe('机器学习');
    expect(searchParams.get('repo')).toBe('alpha');
    expect(searchParams.get('folder')).toBeNull();
    expect(searchParams.get('page')).toBe('2');
  });
});
