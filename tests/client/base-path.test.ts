// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  buildApiUrl,
  docDetailUrl,
  docReposUrl,
  docsListUrl,
  healthUrl,
  proxyRoutesUrl,
  searchUrl,
} from '@client/lib/api-url';
import { apiRequest, fetchAuthorizedAsset } from '@client/lib/api';
import { getBasePath, stripBasePath, withBasePath } from '@client/lib/base-path';
import { clearDocumentBase, installApi, setDocumentBase } from './test-utils';

describe('runtime base path helpers', () => {
  it('defaults to the root entry when no <base> is present or base is "/"', () => {
    expect(getBasePath()).toBe('');
    setDocumentBase('/');
    expect(getBasePath()).toBe('');
    // No <base> tag and a deep route must never be mistaken for a prefix.
    clearDocumentBase();
    expect(getBasePath()).toBe('');
  });

  it('normalizes single-segment bases with/without trailing slash, relative and absolute URL forms', () => {
    setDocumentBase('/sciwork/');
    expect(getBasePath()).toBe('/sciwork');
    setDocumentBase('/sciwork');
    expect(getBasePath()).toBe('/sciwork');
    setDocumentBase('/console/');
    expect(getBasePath()).toBe('/console');
    setDocumentBase('https://example.com/console/');
    expect(getBasePath()).toBe('/console');
    setDocumentBase('sciwork/');
    expect(getBasePath()).toBe('/sciwork');
  });

  it('rejects unsafe or multi-segment base values and falls back to root', () => {
    for (const bad of [
      '/a/b/',
      '/sciwork/extra/',
      '/dev%2Fdock/',
      '/dev dock/',
      '/../',
      '/./',
      '/sciwork/../',
      'javascript:alert(1)',
    ]) {
      setDocumentBase(bad);
      expect(getBasePath(), bad).toBe('');
    }
  });

  it('reads <base> on every call (no stale module-level cache)', () => {
    setDocumentBase('/sciwork/');
    expect(getBasePath()).toBe('/sciwork');
    setDocumentBase('/console/');
    expect(getBasePath()).toBe('/console');
    expect(withBasePath('/api/v1/health')).toBe('/console/api/v1/health');
    clearDocumentBase();
    expect(getBasePath()).toBe('');
    expect(withBasePath('/api/v1/health')).toBe('/api/v1/health');
  });

  it('withBasePath prefixes same-origin paths once and leaves external/special values alone', () => {
    setDocumentBase('/sciwork/');
    expect(withBasePath('/repos/alpha')).toBe('/sciwork/repos/alpha');
    expect(withBasePath('api/v1/health')).toBe('/sciwork/api/v1/health');
    expect(withBasePath('/')).toBe('/sciwork/');
    expect(withBasePath('')).toBe('/sciwork/');
    expect(withBasePath('/sciwork/api/v1/health')).toBe('/sciwork/api/v1/health');
    expect(withBasePath('/sciworkish/x')).toBe('/sciwork/sciworkish/x');
    expect(withBasePath('https://example.com/x')).toBe('https://example.com/x');
    expect(withBasePath('//cdn.example.com/x')).toBe('//cdn.example.com/x');
    expect(withBasePath('#top')).toBe('#top');
    expect(withBasePath('?q=1')).toBe('?q=1');
    expect(withBasePath('mailto:a@b.c')).toBe('mailto:a@b.c');

    clearDocumentBase();
    expect(withBasePath('/repos/alpha')).toBe('/repos/alpha');
    expect(withBasePath('api/v1/health')).toBe('api/v1/health');
  });

  it('stripBasePath removes the base prefix without touching root-form or prefix-like paths', () => {
    setDocumentBase('/sciwork/');
    expect(stripBasePath('/sciwork/repos/alpha')).toBe('/repos/alpha');
    expect(stripBasePath('/sciwork/docs/a/b.md?x=1#h')).toBe('/docs/a/b.md?x=1#h');
    expect(stripBasePath('/sciwork')).toBe('/');
    expect(stripBasePath('/sciwork/')).toBe('/');
    expect(stripBasePath('/sciwork?x=1')).toBe('/?x=1');
    expect(stripBasePath('/sciwork#h')).toBe('/#h');
    expect(stripBasePath('/docs/a')).toBe('/docs/a');
    expect(stripBasePath('/repos/a')).toBe('/repos/a');
    expect(stripBasePath('/sciworkish/x')).toBe('/sciworkish/x');

    setDocumentBase('/console/');
    expect(stripBasePath('/console/docs/a')).toBe('/docs/a');
    expect(stripBasePath('/sciwork/docs/a')).toBe('/sciwork/docs/a');

    clearDocumentBase();
    expect(stripBasePath('/sciwork/docs/a')).toBe('/sciwork/docs/a');
  });
});

describe('API URL builders under a runtime base', () => {
  it('prefixes every API builder with the <base> path and keeps root behavior unchanged', () => {
    clearDocumentBase();
    expect(healthUrl()).toBe('/api/v1/health');
    expect(buildApiUrl('/docs/stats')).toBe('/api/v1/docs/stats');

    setDocumentBase('/sciwork/');
    expect(healthUrl()).toBe('/sciwork/api/v1/health');
    expect(buildApiUrl('/docs/stats')).toBe('/sciwork/api/v1/docs/stats');
    expect(buildApiUrl('proxy/routes')).toBe('/sciwork/api/v1/proxy/routes');
    expect(docDetailUrl('alpha/research/项目.md')).toBe(
      '/sciwork/api/v1/docs/alpha/research/%E9%A1%B9%E7%9B%AE.md',
    );
    expect(docReposUrl()).toBe('/sciwork/api/v1/docs/repos');
    expect(proxyRoutesUrl()).toBe('/sciwork/api/v1/proxy/routes');

    const list = new URL(docsListUrl({ repo: 'alpha', folder: 'docs', page: 2 }), 'http://x');
    expect(list.pathname).toBe('/sciwork/api/v1/docs');
    expect(list.searchParams.get('repo')).toBe('alpha');
    expect(list.searchParams.get('folder')).toBe('docs');
    expect(list.searchParams.get('page')).toBe('2');

    const search = new URL(searchUrl('机器学习', { repo: 'alpha', page: 1 }), 'http://x');
    expect(search.pathname).toBe('/sciwork/api/v1/search');
    expect(search.searchParams.get('q')).toBe('机器学习');
    expect(search.searchParams.get('folder')).toBeNull();

    setDocumentBase('https://example.com/console/');
    expect(healthUrl()).toBe('/console/api/v1/health');
  });
});

describe('apiRequest / fetchAuthorizedAsset follow the runtime base', () => {
  it('fetches /health, root API paths and already-built URLs under /sciwork exactly once', async () => {
    setDocumentBase('/sciwork/');
    const requests = installApi(() => ({ body: { ok: true } }));

    await apiRequest('/health');
    await apiRequest('/api/v1/health');
    await apiRequest(healthUrl());
    await apiRequest('/sciwork/api/v1/health');
    await apiRequest('/docs/stats');

    expect(requests.map((request) => request.url)).toEqual([
      '/sciwork/api/v1/health',
      '/sciwork/api/v1/health',
      '/sciwork/api/v1/health',
      '/sciwork/api/v1/health',
      '/sciwork/api/v1/docs/stats',
    ]);
    expect(requests.every((request) => !request.url.includes('/sciwork/sciwork'))).toBe(true);
  });

  it('resolves root-form asset URLs through the base and keeps already-prefixed URLs intact', async () => {
    setDocumentBase('/sciwork/');
    window.localStorage.setItem('sciwork.apiToken', 'test-token');
    const requests = installApi(() => ({ body: { asset: 'bytes' } }));

    await fetchAuthorizedAsset('/api/v1/assets/alpha/arch.png', 'test-token');
    await fetchAuthorizedAsset('/sciwork/api/v1/assets/alpha/arch.png', 'test-token');
    await fetchAuthorizedAsset('/assets/plain.png', 'test-token');

    expect(requests.map((request) => request.url)).toEqual([
      '/sciwork/api/v1/assets/alpha/arch.png',
      '/sciwork/api/v1/assets/alpha/arch.png',
      '/sciwork/assets/plain.png',
    ]);
    expect(requests[0]?.headers['x-api-token']).toBe('test-token');
    expect(requests.some((request) => request.url.includes('/sciwork/sciwork'))).toBe(false);

    clearDocumentBase();
    const rootRequests = installApi(() => ({ body: { asset: 'bytes' } }));
    await fetchAuthorizedAsset('/api/v1/assets/alpha/arch.png', 'test-token');
    expect(rootRequests.map((request) => request.url)).toEqual(['/api/v1/assets/alpha/arch.png']);
  });
});
