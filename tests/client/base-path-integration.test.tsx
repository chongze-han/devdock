import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DocDetail, DocSummary } from '@shared/index.js';
import {
  docAlphaCourse,
  docAlphaNotes,
  docAlphaResearch,
  docAlphaRoot,
  errorBody,
  healthFixture,
  installApi,
  makeListResponse,
  queryParam,
  renderApp,
  repoAlpha,
  repoAlphaTagsResponse,
  repoCategoriesResponse,
  reposResponse,
  statsFixture,
  T0,
} from './test-utils';

const BASE = '/sciwork';

function alphaDocsForFolder(folder: string | null): DocSummary[] {
  if (folder === 'research') return [docAlphaResearch];
  if (folder === 'research/notes') return [docAlphaNotes];
  if (folder === 'course') return [docAlphaCourse];
  return [docAlphaRoot];
}

function makeDetail(base: DocSummary, html: string): DocDetail {
  return {
    ...base,
    html,
    toc: [{ id: 'intro', text: base.title, level: 1 }],
    frontmatter: {
      title: base.title,
      tags: base.tags,
      date: base.date,
      description: base.description,
    },
  };
}

describe('runtime base `/sciwork` integration', () => {
  it('renders the repository library and navigates to repository detail with base-prefixed APIs and links', async () => {
    const requests = installApi((request) => {
      if (request.url === '/sciwork/api/v1/health') return { body: healthFixture };
      if (request.url === '/sciwork/api/v1/docs/repos') return { body: reposResponse };
      if (request.url === '/sciwork/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.url === '/sciwork/api/v1/docs/stats') return { body: statsFixture };
      if (request.method === 'GET' && request.url === '/sciwork/api/v1/docs/repos/alpha') {
        return { body: repoAlpha };
      }
      if (request.method === 'GET' && request.url === '/sciwork/api/v1/docs/repos/alpha/tags') {
        return { body: repoAlphaTagsResponse };
      }
      if (request.method === 'GET' && request.url.startsWith('/sciwork/api/v1/docs?')) {
        return {
          body: makeListResponse(alphaDocsForFolder(queryParam(request.url, 'folder'))),
        };
      }
      return {
        status: 404,
        body: errorBody('NOT_FOUND', `unexpected ${request.method} ${request.url}`),
      };
    });

    // Full browser path + explicit base (the helper also accepts `/` alone).
    renderApp('/sciwork/', { base: BASE });

    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'Beta 学习笔记' })).toBeTruthy();
    expect(requests.some((request) => request.url === '/sciwork/api/v1/health')).toBe(true);
    expect(requests.some((request) => request.url === '/sciwork/api/v1/docs/repos')).toBe(true);
    expect(requests.some((request) => request.url === '/sciwork/api/v1/docs/stats')).toBe(true);

    // Every request follows the runtime base; nothing escapes to the origin root
    // and nothing is prefixed twice.
    expect(requests.length).toBeGreaterThanOrEqual(3);
    for (const request of requests) {
      expect(request.url.startsWith('/sciwork/api/v1/'), request.url).toBe(true);
      expect(request.url.includes('/sciwork/sciwork'), request.url).toBe(false);
    }
    expect(requests.some((request) => request.url.startsWith('/api/v1/'))).toBe(false);

    // Router links are base-aware (React Router basename adds the prefix once).
    const card = document.querySelector<HTMLElement>('.repo-card');
    expect(card).not.toBeNull();
    if (!card) throw new Error('repo card missing');
    expect(within(card).getByRole('link', { name: 'Alpha 知识库' }).getAttribute('href')).toBe(
      '/sciwork/repos/alpha',
    );
    expect(
      within(card).getByRole('link', { name: '打开仓库 Alpha 知识库' }).getAttribute('href'),
    ).toBe('/sciwork/repos/alpha');
    expect(
      document.querySelector<HTMLAnchorElement>(
        '.repo-folder-chip[href="/sciwork/repos/alpha?folder=research"]',
      ),
    ).not.toBeNull();
    expect(
      document.querySelector<HTMLAnchorElement>('.repo-folder-chip[href="/sciwork/repos/alpha"]'),
    ).not.toBeNull();
    expect(
      document.querySelector<HTMLAnchorElement>('.repo-folder-chip[href^="/api/"]'),
    ).toBeNull();

    const sidebarHrefs = Array.from(
      document.querySelectorAll<HTMLAnchorElement>('.sidebar-nav .nav-item'),
    ).map((anchor) => anchor.getAttribute('href'));
    expect(sidebarHrefs).toEqual(['/sciwork', '/sciwork/routes', '/sciwork/index']);
    const mobileHrefs = Array.from(
      document.querySelectorAll<HTMLAnchorElement>('.mobile-nav-item'),
    ).map((anchor) => anchor.getAttribute('href'));
    expect(mobileHrefs).toEqual(['/sciwork', '/sciwork/routes', '/sciwork/index']);

    // Clicking the title link navigates client-side to /sciwork/repos/alpha.
    fireEvent.click(within(card).getByRole('link', { name: 'Alpha 知识库' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha 知识库' })).toBeTruthy();
    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.method === 'GET' && request.url === '/sciwork/api/v1/docs/repos/alpha',
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      const docsRequest = requests.find(
        (request) =>
          request.url.startsWith('/sciwork/api/v1/docs?') &&
          queryParam(request.url, 'repo') === 'alpha',
      );
      expect(docsRequest).toBeDefined();
      expect(queryParam(docsRequest?.url ?? '', 'folder')).toBeNull();
    });
    expect(screen.getByRole('link', { name: /返回文档库/ }).getAttribute('href')).toBe('/sciwork');
    expect(document.querySelector('.sidebar-nav .nav-item.active')?.getAttribute('href')).toBe(
      '/sciwork',
    );
    expect(screen.getByText('仓库详情', { selector: '.topbar-context-current' })).toBeTruthy();
    // Direct document link inside the repository is base-aware too.
    const docLink = document.querySelector<HTMLAnchorElement>('.doc-row-link');
    expect(docLink?.getAttribute('href')).toBe('/sciwork/docs/alpha/README.md');

    // No root-absolute API call slipped in during navigation.
    for (const request of requests) {
      expect(request.url.startsWith('/sciwork/api/v1/'), request.url).toBe(true);
      expect(request.url.includes('/sciwork/sciwork'), request.url).toBe(false);
    }
  });

  it('normalizes base-prefixed and root-form document links, and authorizes both asset URL forms under /sciwork', async () => {
    window.localStorage.setItem('sciwork.apiToken', 'base-token');
    const baseDoc: DocSummary = {
      id: 'alpha/research/base-demo.md',
      root: 'alpha',
      path: 'research/base-demo.md',
      directory: 'alpha/research',
      title: 'Base 路径文档',
      tags: ['base'],
      date: '2026-12-22',
      description: 'Base 路径文档。',
      excerpt: 'Base 路径文档。',
      size: 1024,
      mtimeMs: T0,
      indexedAt: T0,
    };
    const oneDoc: DocSummary = {
      ...baseDoc,
      id: 'alpha/course/one.md',
      path: 'course/one.md',
      directory: 'alpha/course',
      title: '链接 One',
    };
    const twoDoc: DocSummary = {
      ...baseDoc,
      id: 'alpha/course/two.md',
      path: 'course/two.md',
      directory: 'alpha/course',
      title: '链接 Two',
    };
    const baseDetail = makeDetail(
      baseDoc,
      [
        '<h1 id="intro">Base 路径文档</h1>',
        '<p>带前缀链接：<a href="/sciwork/docs/alpha/course/one.md">前缀链接</a></p>',
        '<p>根形式链接：<a href="/docs/alpha/course/two.md">根形式链接</a></p>',
        '<p><a href="#intro">跳到开头</a> · <a href="https://example.com/external" target="_blank" rel="noopener">外部链接</a></p>',
        '<p><img src="/sciwork/api/v1/assets/alpha/arch.png" alt="带前缀图">',
        '<img src="/api/v1/assets/alpha/other.png" alt="根形式图"></p>',
      ].join(''),
    );
    const oneDetail = makeDetail(
      oneDoc,
      '<h1 id="intro">链接 One</h1><p><a href="/docs/alpha/course/two.md">继续到 Two</a></p>',
    );
    const twoDetail = makeDetail(twoDoc, '<h1 id="intro">链接 Two</h1><p>根形式链接目标。</p>');

    const requests = installApi((request) => {
      if (request.method === 'GET' && request.url === '/sciwork/api/v1/health') {
        return { body: healthFixture };
      }
      if (request.method === 'GET' && request.url === '/sciwork/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (
        request.method === 'GET' &&
        request.url === '/sciwork/api/v1/docs/alpha/research/base-demo.md'
      ) {
        return { body: baseDetail };
      }
      if (request.method === 'GET' && request.url === '/sciwork/api/v1/docs/alpha/course/one.md') {
        return { body: oneDetail };
      }
      if (request.method === 'GET' && request.url === '/sciwork/api/v1/docs/alpha/course/two.md') {
        return { body: twoDetail };
      }
      if (request.method === 'GET' && request.url === '/sciwork/api/v1/assets/alpha/arch.png') {
        return { body: { asset: 'arch-bytes' } };
      }
      if (request.method === 'GET' && request.url === '/sciwork/api/v1/assets/alpha/other.png') {
        return { body: { asset: 'other-bytes' } };
      }
      return {
        status: 404,
        body: errorBody('NOT_FOUND', `unexpected ${request.method} ${request.url}`),
      };
    });

    renderApp('/docs/alpha/research/base-demo.md', { base: BASE });

    expect(await screen.findByText('Base 路径文档', { selector: '.doc-title' })).toBeTruthy();
    expect(requests.some((request) => request.url === '/sciwork/api/v1/health')).toBe(true);
    expect(
      requests.some(
        (request) => request.url === '/sciwork/api/v1/docs/alpha/research/base-demo.md',
      ),
    ).toBe(true);
    // No root-absolute API calls and no doubled base.
    for (const request of requests) {
      expect(request.url.startsWith('/sciwork/api/v1/'), request.url).toBe(true);
      expect(request.url.includes('/sciwork/sciwork'), request.url).toBe(false);
    }

    // The server-rendered hrefs are kept as-is (the Web app does not rewrite DOM text).
    const baseLink = screen.getByRole('link', { name: '前缀链接' });
    expect(baseLink.getAttribute('href')).toBe('/sciwork/docs/alpha/course/one.md');
    const rootLink = screen.getByRole('link', { name: '根形式链接' });
    expect(rootLink.getAttribute('href')).toBe('/docs/alpha/course/two.md');
    expect(screen.getByRole('link', { name: '跳到开头' }).getAttribute('href')).toBe('#intro');
    expect(screen.getByRole('link', { name: '外部链接' }).getAttribute('href')).toBe(
      'https://example.com/external',
    );

    // Both base-prefixed and root-form asset srcs are fetched through the base
    // with the API token and swapped to object URLs.
    await waitFor(() => {
      const images = Array.from(document.querySelectorAll<HTMLImageElement>('.markdown-body img'));
      expect(images).toHaveLength(2);
      expect(images.every((image) => image.getAttribute('src') === 'blob:mock-url')).toBe(true);
      expect(images[0]?.dataset.originalSrc).toBe('/sciwork/api/v1/assets/alpha/arch.png');
      expect(images[1]?.dataset.originalSrc).toBe('/api/v1/assets/alpha/other.png');
    });
    const assetRequests = requests.filter((request) => request.url.includes('/api/v1/assets/'));
    expect(assetRequests.map((request) => request.url).sort()).toEqual([
      '/sciwork/api/v1/assets/alpha/arch.png',
      '/sciwork/api/v1/assets/alpha/other.png',
    ]);
    expect(assetRequests.every((request) => request.headers['x-api-token'] === 'base-token')).toBe(
      true,
    );

    // Base-prefixed internal link → router path without base → fetch once.
    fireEvent.click(baseLink);
    expect(await screen.findByText('链接 One', { selector: '.doc-title' })).toBeTruthy();
    await waitFor(() => {
      expect(
        requests.some((request) => request.url === '/sciwork/api/v1/docs/alpha/course/one.md'),
      ).toBe(true);
    });
    expect(requests.some((request) => request.url === '/api/v1/docs/alpha/course/one.md')).toBe(
      false,
    );

    // Root-form link in the next document is normalized the same way (no double base).
    fireEvent.click(screen.getByRole('link', { name: '继续到 Two' }));
    expect(await screen.findByText('链接 Two', { selector: '.doc-title' })).toBeTruthy();
    await waitFor(() => {
      expect(
        requests.some((request) => request.url === '/sciwork/api/v1/docs/alpha/course/two.md'),
      ).toBe(true);
    });
    expect(requests.some((request) => request.url === '/sciwork/sciwork/docs')).toBe(false);
    expect(requests.some((request) => request.url.startsWith('/api/v1/'))).toBe(false);
  });
});
