import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DocRepoFolder, DocRepoView, DocSummary, ReindexResponse } from '@shared/index.js';
import type { RepoTagView } from '@shared/index.js';
import {
  categoryCourse,
  categoryResearch,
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
  repoAlphaTags,
  repoBeta,
  repoCategoriesResponse,
  reposResponse,
  statsFixture,
  T0,
  taxonomyHistoryFixture,
  type CapturedRequest,
  type MockResult,
} from './test-utils';

const reindexResult: ReindexResponse = {
  indexed: 2,
  unchanged: 2,
  removed: 0,
  errors: [],
  total: 4,
  durationMs: 15,
  completedAt: T0 + 60_000,
};

function docsRequests(requests: CapturedRequest[]): CapturedRequest[] {
  return requests.filter(
    (request) => request.method === 'GET' && request.url.startsWith('/api/v1/docs?'),
  );
}

/** Default taxonomy responses so existing repo-detail tests stay focused on docs/folders. */
function taxonomyFallback(request: CapturedRequest): MockResult | null {
  if (request.method === 'GET' && request.url === '/api/v1/docs/repo-categories') {
    return { body: repoCategoriesResponse };
  }
  if (request.method === 'GET' && /^\/api\/v1\/docs\/repos\/[^/]+\/tags$/.test(request.url)) {
    return { body: { items: [] } };
  }
  return null;
}

function lastDocsRequest(requests: CapturedRequest[]): CapturedRequest | undefined {
  return docsRequests(requests).at(-1);
}

function treeSelect(label: string): HTMLButtonElement {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tree-select'));
  const match = buttons.find((button) => button.querySelector('.tree-name')?.textContent === label);
  if (!match) {
    throw new Error(`tree node not found: ${label}`);
  }
  return match;
}

function treeSelectOrNull(label: string): HTMLButtonElement | null {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tree-select'));
  return (
    buttons.find((button) => button.querySelector('.tree-name')?.textContent === label) ?? null
  );
}

function treeFile(label: string): HTMLAnchorElement {
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('.tree-file'));
  const match = links.find((link) => link.querySelector('.tree-name')?.textContent === label);
  if (!match) {
    throw new Error(`tree file not found: ${label}`);
  }
  return match;
}

function treeFileOrNull(label: string): HTMLAnchorElement | null {
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('.tree-file'));
  return links.find((link) => link.querySelector('.tree-name')?.textContent === label) ?? null;
}

function folderTile(label: string): HTMLButtonElement {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.folder-tile'));
  const match = buttons.find(
    (button) => button.querySelector('.folder-tile-name')?.textContent === label,
  );
  if (!match) {
    throw new Error(`folder tile not found: ${label}`);
  }
  return match;
}

function alphaDocsForFolder(folder: string | null): DocSummary[] {
  if (folder === 'research') return [docAlphaResearch];
  if (folder === 'research/notes') return [docAlphaNotes];
  if (folder === 'course') return [docAlphaCourse];
  return [docAlphaRoot];
}

describe('仓库详情 `/repos/:name`', () => {
  it('renders the hero, folder tree, subfolder tiles and direct docs for a deep-linked folder, then navigates via tiles/tree', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      const fallback = taxonomyFallback(request);
      if (fallback) return fallback;
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return { body: repoAlpha };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        return {
          body: makeListResponse(alphaDocsForFolder(queryParam(request.url, 'folder'))),
        };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/alpha?folder=research');

    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha 知识库' })).toBeTruthy();
    // Reading/keyboard order: mobile toggle → content → right-hand folder tree.
    // (Desktop CSS places content in column 1 and the aside in column 2.)
    const layout = document.querySelector('.repo-layout');
    const layoutChildren = Array.from(layout?.children ?? []).map((element) => element.className);
    expect(layoutChildren).toHaveLength(3);
    expect(layoutChildren[0]).toContain('repo-tree-mobile-toggle-wrap');
    expect(layoutChildren[1]).toContain('repo-content');
    expect(layoutChildren[2]).toContain('repo-sidebar');

    // Hero metadata & actions.
    const hero = document.querySelector<HTMLElement>('.repo-hero');
    expect(hero?.textContent).toContain('GitHub');
    expect(hero?.textContent).toContain('acme/alpha-docs');
    expect(hero?.textContent).toContain('docs');
    expect(hero?.textContent).toContain('main');
    expect(hero?.textContent).toContain('a1b2c3d');
    expect(hero?.textContent).toContain('最近同步');
    const sourceLink = screen.getByRole('link', { name: /打开源仓库/ });
    expect(sourceLink.getAttribute('href')).toBe('https://github.com/acme/alpha-docs');
    expect(sourceLink.getAttribute('target')).toBe('_blank');
    expect(screen.getByRole('button', { name: '同步仓库 Alpha 知识库' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除仓库 Alpha 知识库' })).toBeTruthy();

    // 文档库 nav stays active inside the repository workspace; topbar says 仓库详情.
    expect(document.querySelector('.sidebar-nav .nav-item.active')?.textContent?.trim()).toBe(
      '文档库',
    );
    expect(screen.getByText('仓库详情', { selector: '.topbar-context-current' })).toBeTruthy();

    // Deep link loaded the direct docs of the requested folder (not its children).
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(request).toBeDefined();
      expect(queryParam(request?.url ?? '', 'repo')).toBe('alpha');
      expect(queryParam(request?.url ?? '', 'folder')).toBe('research');
      expect(queryParam(request?.url ?? '', 'page')).toBe('1');
    });
    expect(await screen.findByText('机器学习实验记录')).toBeTruthy();
    expect(screen.queryByText('Alpha 导览')).toBeNull();
    expect(screen.queryByText('论文阅读笔记')).toBeNull();

    // Folder tree: root + top-level nodes, current node highlighted, children of top-level visible.
    expect(treeSelect('根目录').classList.contains('active')).toBe(false);
    expect(treeSelect('research').classList.contains('active')).toBe(true);
    expect(treeSelect('research').getAttribute('aria-current')).toBe('true');
    expect(treeSelect('course')).toBeTruthy();
    expect(treeSelect('notes')).toBeTruthy();
    // The right-hand tree lists Markdown files alongside folders.
    expect(document.querySelector('.repo-sidebar-title')?.textContent).toContain('目录与文件');
    expect(treeFile('README.md').getAttribute('href')).toBe('/docs/alpha/README.md');
    expect(treeFile('project-alpha.md').getAttribute('href')).toBe(
      '/docs/alpha/research/project-alpha.md',
    );
    expect(treeFileOrNull('reading.md')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开 notes' }));
    expect(treeFile('reading.md').getAttribute('href')).toBe(
      '/docs/alpha/research/notes/reading.md',
    );
    expect(document.querySelector('.repo-breadcrumb')?.textContent).toContain('Alpha 知识库');
    expect(document.querySelector('.repo-breadcrumb')?.textContent).toContain('research');
    expect(document.querySelector('.repo-breadcrumb')?.textContent).not.toContain('notes');

    // The research folder has one direct child folder tile; clicking it loads its direct docs.
    expect(folderTile('notes')).toBeTruthy();
    expect(document.querySelector('.repo-section-title')?.textContent).toContain('子文件夹');
    fireEvent.click(folderTile('notes'));

    expect(await screen.findByText('论文阅读笔记')).toBeTruthy();
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'folder')).toBe('research/notes');
      expect(queryParam(request?.url ?? '', 'page')).toBe('1');
    });
    expect(treeSelect('notes').classList.contains('active')).toBe(true);
    expect(treeSelect('research').classList.contains('active')).toBe(false);
    expect(document.querySelector('.repo-breadcrumb')?.textContent).toContain('notes');
    expect(screen.queryByText('机器学习实验记录')).toBeNull();

    // Tree click navigates to another folder through the same URL-query mechanism.
    fireEvent.click(treeSelect('course'));
    expect(await screen.findByText('线性代数课程笔记')).toBeTruthy();
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'folder')).toBe('course');
    });
    expect(treeSelect('course').classList.contains('active')).toBe(true);

    // Root row brings back direct root documents.
    fireEvent.click(treeSelect('根目录'));
    expect(await screen.findByText('Alpha 导览')).toBeTruthy();
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'folder')).toBeNull();
    });
    expect(treeSelect('根目录').classList.contains('active')).toBe(true);
  });

  it('builds a deep folder tree and supports expanding/collapsing every level', async () => {
    const folders: DocRepoFolder[] = [
      { path: '00-研究看板', name: '00-研究看板', parent: null, docCount: 1, directDocs: 0 },
      {
        path: '00-研究看板/01-文献',
        name: '01-文献',
        parent: '00-研究看板',
        docCount: 2,
        directDocs: 1,
      },
      {
        path: '00-研究看板/01-文献/02-理论与方法',
        name: '02-理论与方法',
        parent: '00-研究看板/01-文献',
        docCount: 2,
        directDocs: 0,
      },
      {
        path: '00-研究看板/01-文献/02-理论与方法/Niu2022',
        name: 'Niu2022',
        parent: '00-研究看板/01-文献/02-理论与方法',
        docCount: 2,
        directDocs: 2,
      },
    ];
    const deepFolder = '00-研究看板/01-文献/02-理论与方法/Niu2022';
    const deepRepo: DocRepoView = {
      ...repoAlpha,
      name: 'deep',
      title: 'Deep 研究仓库',
      folder: 'docs/cr-research',
      ref: 'research',
      folders,
      rootDocs: 0,
      counts: { ...repoAlpha.counts, docs: 2, folders: 4, tags: 2 },
      files: [
        {
          id: `deep/${deepFolder}/paper.md`,
          path: `${deepFolder}/paper.md`,
          title: 'Niu2022 精读',
        },
      ],
    };
    const deepDoc: DocSummary = {
      id: `deep/${deepFolder}/paper.md`,
      root: 'deep',
      path: `${deepFolder}/paper.md`,
      directory: `deep/${deepFolder}`,
      title: 'Niu2022 精读',
      tags: ['Niu2022'],
      date: '2026-12-16',
      description: 'Niu2022 论文精读笔记。',
      excerpt: 'Niu2022 论文精读笔记。',
      size: 1000,
      mtimeMs: T0,
      indexedAt: T0,
    };
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      const fallback = taxonomyFallback(request);
      if (fallback) return fallback;
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/deep') {
        return { body: deepRepo };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        const folder = queryParam(request.url, 'folder');
        return { body: makeListResponse(folder === deepFolder ? [deepDoc] : []) };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/deep');
    expect(await screen.findByRole('heading', { level: 1, name: 'Deep 研究仓库' })).toBeTruthy();
    expect(await screen.findByText('这个文件夹暂无文档')).toBeTruthy();

    // Top-level opens by default; deeper levels start collapsed.
    expect(treeSelect('00-研究看板')).toBeTruthy();
    expect(treeSelect('01-文献')).toBeTruthy();
    expect(treeSelectOrNull('02-理论与方法')).toBeNull();
    expect(treeSelectOrNull('Niu2022')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '展开 01-文献' }));
    expect(treeSelect('02-理论与方法')).toBeTruthy();
    expect(treeSelectOrNull('Niu2022')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开 02-理论与方法' }));
    expect(treeSelect('Niu2022')).toBeTruthy();

    fireEvent.click(treeSelect('Niu2022'));
    expect(await screen.findByText('Niu2022 精读')).toBeTruthy();
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'repo')).toBe('deep');
      expect(queryParam(request?.url ?? '', 'folder')).toBe(deepFolder);
    });
    expect(treeSelect('Niu2022').classList.contains('active')).toBe(true);
    expect(treeSelect('Niu2022').getAttribute('aria-current')).toBe('true');
    expect(document.querySelector('.repo-breadcrumb')?.textContent).toContain('Niu2022');
    expect(document.querySelector('.repo-breadcrumb')?.textContent).toContain('02-理论与方法');

    // Every level can be collapsed and reopened, including the active ancestor chain.
    fireEvent.click(screen.getByRole('button', { name: '折叠 02-理论与方法' }));
    expect(treeSelectOrNull('Niu2022')).toBeNull();
    expect(
      screen.getByRole('button', { name: '展开 02-理论与方法' }).getAttribute('aria-expanded'),
    ).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '展开 02-理论与方法' }));
    expect(treeSelect('Niu2022')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '折叠 00-研究看板' }));
    expect(treeSelectOrNull('01-文献')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开 00-研究看板' }));
    expect(treeSelect('01-文献')).toBeTruthy();
    expect(treeSelect('Niu2022').classList.contains('active')).toBe(true);
  });

  it('syncs a repository, shows a success notice, clears syncError after refetch and refreshes docs', async () => {
    let synced = false;
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      const fallback = taxonomyFallback(request);
      if (fallback) return fallback;
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return {
          body: synced
            ? {
                ...repoAlpha,
                syncError: null,
                lastCommit: 'f9e8d7c6b5a4',
                lastSyncedAt: T0 + 60_000,
              }
            : { ...repoAlpha, syncError: '上次同步超时' },
        };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/sync') {
        synced = true;
        return {
          body: {
            repo: {
              ...repoAlpha,
              syncError: null,
              lastCommit: 'f9e8d7c6b5a4',
              lastSyncedAt: T0 + 60_000,
            },
            reindex: reindexResult,
          },
        };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        return { body: makeListResponse(alphaDocsForFolder(queryParam(request.url, 'folder'))) };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/alpha?folder=research');
    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha 知识库' })).toBeTruthy();
    expect(await screen.findByText('上次同步失败：上次同步超时')).toBeTruthy();
    expect(screen.getAllByText('同步失败').length).toBeGreaterThan(0);
    expect(await screen.findByText('机器学习实验记录')).toBeTruthy();

    const repoGetsBefore = requests.filter(
      (request) => request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha',
    ).length;
    const docsGetsBefore = docsRequests(requests).length;

    fireEvent.click(screen.getByRole('button', { name: '同步仓库 Alpha 知识库' }));
    await waitFor(() => {
      expect(
        requests.some(
          (request) => request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/sync',
        ),
      ).toBe(true);
    });
    expect(await screen.findByText(/仓库「Alpha 知识库」同步完成/)).toBeTruthy();
    expect(screen.getByText(/新增\/更新 2 篇/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText(/提交 f9e8d7c/)).toBeTruthy();
    });
    expect(screen.queryByText('上次同步失败：上次同步超时')).toBeNull();
    expect(screen.getByText(/最近同步/)).toBeTruthy();
    await waitFor(() => {
      expect(
        requests.filter(
          (request) => request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha',
        ).length,
      ).toBeGreaterThan(repoGetsBefore);
      expect(docsRequests(requests).length).toBeGreaterThan(docsGetsBefore);
    });
    expect(await screen.findByText('机器学习实验记录')).toBeTruthy();
  });

  it('confirms removal, DELETEs the repository, invalidates and navigates back to the library with a notice', async () => {
    let removed = false;
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      const fallback = taxonomyFallback(request);
      if (fallback) return fallback;
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return { body: repoAlpha };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos') {
        return { body: { items: removed ? [repoBeta] : reposResponse.items } };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      if (request.method === 'DELETE' && request.url === '/api/v1/docs/repos/alpha') {
        removed = true;
        return { body: { name: 'alpha', deleted: true, removedDocs: 4 } };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        return { body: makeListResponse(alphaDocsForFolder(queryParam(request.url, 'folder'))) };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/alpha');
    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha 知识库' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '移除仓库 Alpha 知识库' }));
    const dialog = await screen.findByRole('dialog');
    expect(withinHeading(dialog, '移除仓库「Alpha 知识库」？')).toBeTruthy();
    expect(dialog.textContent).toContain('GitHub/Gitea 上的源仓库不会被删除');
    fireEvent.click(screen.getByRole('button', { name: '确认移除' }));

    await waitFor(() => {
      expect(
        requests.some(
          (request) => request.method === 'DELETE' && request.url === '/api/v1/docs/repos/alpha',
        ),
      ).toBe(true);
    });
    expect(await screen.findByRole('heading', { level: 1, name: '文档库' })).toBeTruthy();
    expect(await screen.findByText('仓库「Alpha 知识库」已移除。')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeNull();
    });
    expect(await screen.findByRole('heading', { level: 2, name: 'Beta 学习笔记' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.sidebar-nav .nav-item.active')?.textContent?.trim()).toBe(
      '文档库',
    );
  });

  it('shows a friendly not-found state for an unknown repository without requesting docs', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      const fallback = taxonomyFallback(request);
      if (fallback) return fallback;
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/missing') {
        return { status: 404, body: errorBody('REPO_NOT_FOUND', '仓库不存在') };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/missing');
    expect(await screen.findByRole('heading', { name: '没有找到这个仓库' })).toBeTruthy();
    expect(screen.getByText(/仓库「missing」/)).toBeTruthy();
    const backLinks = screen.getAllByRole('link', { name: /返回文档库/ });
    expect(backLinks.length).toBeGreaterThan(0);
    expect(backLinks[0]?.getAttribute('href')).toBe('/');
    expect(document.querySelector('.sidebar-nav .nav-item.active')?.textContent?.trim()).toBe(
      '文档库',
    );
    expect(requests.filter((request) => request.url.startsWith('/api/v1/docs?'))).toHaveLength(0);
  });

  it('paginates direct documents via URL query and resets the page when switching folders', async () => {
    const coursePage2: DocSummary = {
      ...docAlphaCourse,
      id: 'alpha/course/review.md',
      path: 'course/review.md',
      title: '线性代数复习提纲',
    };
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      const fallback = taxonomyFallback(request);
      if (fallback) return fallback;
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return { body: repoAlpha };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        const folder = queryParam(request.url, 'folder');
        const page = Number(queryParam(request.url, 'page') ?? '1');
        if (folder === 'course') {
          return {
            body: makeListResponse([page === 2 ? coursePage2 : docAlphaCourse], {
              total: 21,
              page,
              pageSize: 20,
              totalPages: 2,
            }),
          };
        }
        return { body: makeListResponse(alphaDocsForFolder(folder)) };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/alpha?folder=course');
    expect(await screen.findByText('线性代数课程笔记')).toBeTruthy();
    expect(document.querySelector('.pagination-info')?.textContent).toContain('第 1 / 2 页');

    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }));
    expect(await screen.findByText('线性代数复习提纲')).toBeTruthy();
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'folder')).toBe('course');
      expect(queryParam(request?.url ?? '', 'page')).toBe('2');
    });
    expect(document.querySelector('.pagination-info')?.textContent).toContain('第 2 / 2 页');
    expect(screen.getByRole('button', { name: '第 2 页' }).getAttribute('aria-current')).toBe(
      'page',
    );

    // Switching folders resets the page query and loads page 1 of the new folder.
    fireEvent.click(treeSelect('research'));
    expect(await screen.findByText('机器学习实验记录')).toBeTruthy();
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'folder')).toBe('research');
      expect(queryParam(request?.url ?? '', 'page')).toBe('1');
    });
    expect(document.querySelector('.pagination')).toBeNull();
  });

  it('handles an unknown folder query without requesting docs and returns to the root on demand', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      const fallback = taxonomyFallback(request);
      if (fallback) return fallback;
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return { body: repoAlpha };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        return { body: makeListResponse(alphaDocsForFolder(queryParam(request.url, 'folder'))) };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/alpha?folder=ghost');
    expect(await screen.findByRole('heading', { name: '未找到该文件夹' })).toBeTruthy();
    expect(screen.getByText(/仓库「Alpha 知识库」中没有文件夹/)).toBeTruthy();
    expect(document.querySelector('.repo-breadcrumb')?.textContent).toContain('ghost');
    expect(requests.filter((request) => request.url.startsWith('/api/v1/docs?'))).toHaveLength(0);
    expect(treeSelect('根目录').classList.contains('active')).toBe(true);
    expect(treeSelectOrNull('ghost')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '返回根目录' }));
    expect(await screen.findByText('Alpha 导览')).toBeTruthy();
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'folder')).toBeNull();
      expect(queryParam(request?.url ?? '', 'page')).toBe('1');
    });
    expect(treeSelect('根目录').classList.contains('active')).toBe(true);
    expect(document.querySelector('.repo-breadcrumb')?.textContent).not.toContain('ghost');
  });

  it('shows the repository category badge and autoRegisterTags status, and PATCHes category updates', async () => {
    let current = { ...repoAlpha };
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return { body: current };
      }
      if (request.method === 'PATCH' && request.url === '/api/v1/docs/repos/alpha') {
        const body = request.body as { categoryId: string | null };
        current = {
          ...current,
          category:
            body.categoryId === 'cat-course'
              ? categoryCourse
              : body.categoryId === 'cat-research'
                ? categoryResearch
                : null,
        };
        return { body: current };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha/tags') {
        return { body: { items: [] } };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        return { body: makeListResponse([docAlphaRoot]) };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/alpha');
    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha 知识库' })).toBeTruthy();
    const hero = document.querySelector<HTMLElement>('.repo-hero');
    expect(hero?.textContent).toContain('科研仓库');
    expect(hero?.textContent).toContain('自动登记标签');
    expect(hero?.textContent).toContain('已开启（初始化与 sync 时自动登记新标签）');

    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: '修改仓库分类' });
    expect(select.value).toBe('cat-research');
    fireEvent.change(select, { target: { value: 'cat-course' } });
    await waitFor(() => {
      const patch = requests.find(
        (request) => request.method === 'PATCH' && request.url === '/api/v1/docs/repos/alpha',
      );
      expect(patch?.body).toEqual({ categoryId: 'cat-course' });
    });
    await waitFor(() => {
      expect(screen.getByRole<HTMLSelectElement>('combobox', { name: '修改仓库分类' }).value).toBe(
        'cat-course',
      );
    });
    expect(document.querySelector('.repo-hero')?.textContent).toContain('课程笔记仓库');

    fireEvent.change(screen.getByRole<HTMLSelectElement>('combobox', { name: '修改仓库分类' }), {
      target: { value: '' },
    });
    await waitFor(() => {
      const patches = requests.filter(
        (request) => request.method === 'PATCH' && request.url === '/api/v1/docs/repos/alpha',
      );
      expect(patches.at(-1)?.body).toEqual({ categoryId: null });
    });
    await waitFor(() => {
      expect(screen.getByRole<HTMLSelectElement>('combobox', { name: '修改仓库分类' }).value).toBe(
        '',
      );
    });
    expect(document.querySelector('.repo-hero .repo-category-badge--none')?.textContent).toContain(
      '未分类',
    );
  });

  it('filters repository documents by multiple tags with AND semantics, resets pagination and shows a no-match state', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return { body: repoAlpha };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha/tags') {
        return { body: { items: repoAlphaTags } };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        const tags = queryParam(request.url, 'tags');
        const page = Number(queryParam(request.url, 'page') ?? '1');
        if (tags) {
          return {
            body: makeListResponse([], { total: 0, page, pageSize: 20, totalPages: 0 }),
          };
        }
        return {
          body: makeListResponse([docAlphaResearch], {
            total: 21,
            page,
            pageSize: 20,
            totalPages: 2,
          }),
        };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/alpha?folder=research&page=2');
    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha 知识库' })).toBeTruthy();
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'page')).toBe('2');
      expect(queryParam(request?.url ?? '', 'folder')).toBe('research');
    });

    const filter = await screen.findByRole('group', { name: '选择标签（AND）' });
    // eslint-disable-next-line @typescript-eslint/unbound-method -- shared mock installed in tests/client/setup.ts
    const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView);
    scrollIntoView.mockClear();
    fireEvent.click(within(filter).getByRole('button', { name: /#机器学习/ }));
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'tags')).toBe('机器学习');
      expect(queryParam(request?.url ?? '', 'page')).toBe('1');
      expect(queryParam(request?.url ?? '', 'folder')).toBe('research');
    });
    expect(
      within(filter)
        .getByRole('button', { name: /#机器学习/ })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(document.querySelector('.repo-tag-selected')?.textContent).toContain('机器学习');
    expect(scrollIntoView).not.toHaveBeenCalled();

    // Selecting a second tag narrows with AND semantics and resets pagination again.
    fireEvent.click(within(filter).getByRole('button', { name: /#实验/ }));
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'tags')).toBe('机器学习,实验');
      expect(queryParam(request?.url ?? '', 'page')).toBe('1');
    });
    expect(within(filter).getByRole('button', { name: /#实验/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(document.querySelector('.repo-tag-selected')?.textContent).toContain('实验');
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(await screen.findByText('没有同时包含所选标签的文档')).toBeTruthy();

    const clearButtons = screen.getAllByRole('button', { name: /清空标签筛选/ });
    fireEvent.click(clearButtons[0] as HTMLButtonElement);
    await waitFor(() => {
      const request = lastDocsRequest(requests);
      expect(queryParam(request?.url ?? '', 'tags')).toBeNull();
      expect(queryParam(request?.url ?? '', 'page')).toBe('1');
    });
    expect(await screen.findByText('机器学习实验记录')).toBeTruthy();
    expect(screen.queryByText('没有同时包含所选标签的文档')).toBeNull();
  });

  it('lists all repository tags, toggles visibility, edits colors, renames and creates tags', async () => {
    let tags: RepoTagView[] = repoAlphaTags;
    const history = taxonomyHistoryFixture.items;
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return { body: repoAlpha };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs/repos/alpha/tags')) {
        const includeDeleted = request.url.includes('includeDeleted=true');
        return {
          body: { items: includeDeleted ? tags : tags.filter((tag) => tag.deletedAt === null) },
        };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs/taxonomy/history')) {
        return { body: { items: history } };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        return { body: makeListResponse([docAlphaResearch]) };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/tags/discover') {
        return {
          body: {
            unknown: [
              { name: '深度学习', slug: '深度学习', docCount: 2 },
              { name: '待忽略', slug: '待忽略', docCount: 1 },
            ],
          },
        };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/tags/import') {
        const body = request.body as { names: string[] };
        const created: RepoTagView[] = body.names.map((name, index) => ({
          id: `tag-import-${index}`,
          repoName: 'alpha',
          slug: name.toLowerCase(),
          name,
          color: null,
          createdAt: T0,
          updatedAt: T0,
          deletedAt: null,
          docCount: 2,
        }));
        tags = [...tags, ...created];
        return { body: { created, skipped: [] } };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/tags') {
        const body = request.body as { name: string; color?: string | null };
        const created: RepoTagView = {
          id: 'tag-new',
          repoName: 'alpha',
          slug: body.name.toLowerCase(),
          name: body.name,
          color: body.color ?? null,
          createdAt: T0,
          updatedAt: T0,
          deletedAt: null,
          docCount: 0,
        };
        tags = [...tags, created];
        return { status: 201, body: created };
      }
      const tagMatch = /^\/api\/v1\/docs\/repos\/alpha\/tags\/([^/]+)$/.exec(request.url);
      if (request.method === 'PATCH' && tagMatch) {
        const id = decodeURIComponent(tagMatch[1] ?? '');
        const body = request.body as { name?: string; color?: string | null };
        let updated: RepoTagView | undefined;
        tags = tags.map((tag) => {
          if (tag.id !== id) return tag;
          updated = {
            ...tag,
            name: body.name ?? tag.name,
            slug: body.name ? body.name.toLowerCase() : tag.slug,
            color: body.color !== undefined ? body.color : tag.color,
            updatedAt: T0 + 60_000,
          };
          return updated;
        });
        if (!updated) {
          return { status: 404, body: errorBody('TAG_NOT_FOUND', '标签不存在') };
        }
        return { body: updated };
      }
      if (request.method === 'DELETE' && tagMatch) {
        const id = decodeURIComponent(tagMatch[1] ?? '');
        let deleted: RepoTagView | undefined;
        tags = tags.map((tag) => {
          if (tag.id !== id) return tag;
          deleted = { ...tag, deletedAt: T0 + 60_000, updatedAt: T0 + 60_000 };
          return deleted;
        });
        if (!deleted) {
          return { status: 404, body: errorBody('TAG_NOT_FOUND', '标签不存在') };
        }
        return { body: deleted };
      }
      const restoreMatch = /^\/api\/v1\/docs\/repos\/alpha\/tags\/([^/]+)\/restore$/.exec(
        request.url,
      );
      if (request.method === 'POST' && restoreMatch) {
        const id = decodeURIComponent(restoreMatch[1] ?? '');
        let restored: RepoTagView | undefined;
        tags = tags.map((tag) => {
          if (tag.id !== id) return tag;
          restored = { ...tag, deletedAt: null, updatedAt: T0 + 120_000 };
          return restored;
        });
        if (!restored) {
          return { status: 404, body: errorBody('TAG_NOT_FOUND', '标签不存在') };
        }
        return { body: restored };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/repos/alpha');
    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha 知识库' })).toBeTruthy();
    await waitFor(() => {
      expect(docsRequests(requests).length).toBeGreaterThan(0);
    });
    const docsBefore = docsRequests(requests).length;

    fireEvent.click(screen.getByRole('button', { name: '管理标签' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '管理仓库标签' })).toBeTruthy();
    // Opening the modal automatically lists defined tags plus all raw tags from documents.
    expect(await within(dialog).findByRole('checkbox', { name: '显示标签 机器学习' })).toBeTruthy();
    expect(await within(dialog).findByRole('checkbox', { name: '显示标签 深度学习' })).toBeTruthy();
    expect(within(dialog).getByRole('checkbox', { name: '显示标签 待忽略' })).toBeTruthy();
    expect(within(dialog).getByText('已显示 3 / 共 5')).toBeTruthy();
    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/tags/discover',
        ),
      ).toBe(true);
    });
    expect(
      within(dialog).getByRole<HTMLInputElement>('checkbox', { name: '显示标签 机器学习' }).checked,
    ).toBe(true);
    expect(
      within(dialog).getByRole<HTMLInputElement>('checkbox', { name: '显示标签 深度学习' }).checked,
    ).toBe(false);
    expect(await within(dialog).findByText('创建标签「机器学习」')).toBeTruthy();
    expect(within(dialog).getByText('repo_tag_created')).toBeTruthy();
    expect(within(dialog).getByText('仓库「Alpha 知识库」归入分类「科研仓库」')).toBeTruthy();

    // Unchecking hides (soft-deletes) the tag; checking again restores it.
    const paperCheckbox = within(dialog).getByRole<HTMLInputElement>('checkbox', {
      name: '显示标签 论文',
    });
    fireEvent.click(paperCheckbox);
    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.method === 'DELETE' &&
            request.url === '/api/v1/docs/repos/alpha/tags/tag-paper',
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(
        within(dialog).getByRole<HTMLInputElement>('checkbox', { name: '显示标签 论文' }).checked,
      ).toBe(false);
    });
    expect(within(dialog).getByText(/1 篇文档 · 已隐藏/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '显示标签 论文' }));
    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.method === 'POST' &&
            request.url === '/api/v1/docs/repos/alpha/tags/tag-paper/restore',
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(
        within(dialog).getByRole<HTMLInputElement>('checkbox', { name: '显示标签 论文' }).checked,
      ).toBe(true);
    });

    // Checking an unknown raw tag imports/shows it.
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '显示标签 深度学习' }));
    await waitFor(() => {
      const post = requests.find(
        (request) =>
          request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/tags/import',
      );
      expect(post?.body).toEqual({ names: ['深度学习'] });
    });
    await waitFor(() => {
      expect(
        within(dialog).getByRole<HTMLInputElement>('checkbox', { name: '显示标签 深度学习' })
          .checked,
      ).toBe(true);
    });
    expect(
      within(dialog).getByRole<HTMLInputElement>('checkbox', { name: '显示标签 待忽略' }).checked,
    ).toBe(false);

    // Edit color inline for a shown tag.
    fireEvent.change(within(dialog).getByLabelText('标签颜色 机器学习'), {
      target: { value: '#0184bc' },
    });
    await waitFor(() => {
      const patch = requests.find(
        (request) =>
          request.method === 'PATCH' && request.url === '/api/v1/docs/repos/alpha/tags/tag-ml',
      );
      expect(patch?.body).toEqual({ color: '#0184bc' });
    });

    // Rename a shown tag.
    fireEvent.click(within(dialog).getByRole('button', { name: '重命名标签 机器学习' }));
    const editInput = within(dialog).getByRole<HTMLInputElement>('textbox', {
      name: /重命名标签/,
    });
    expect(editInput.value).toBe('机器学习');
    fireEvent.change(editInput, { target: { value: '机器学习2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => {
      const patch = requests
        .filter(
          (request) =>
            request.method === 'PATCH' && request.url === '/api/v1/docs/repos/alpha/tags/tag-ml',
        )
        .at(-1);
      expect(patch?.body).toEqual({ name: '机器学习2' });
    });
    expect(await within(dialog).findByText('#机器学习2')).toBeTruthy();

    // Create a tag; it immediately joins the list as shown.
    fireEvent.change(within(dialog).getByLabelText(/^标签名称/), {
      target: { value: '新标签' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '新建标签' }));
    await waitFor(() => {
      const post = requests.find(
        (request) => request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/tags',
      );
      expect(post?.body).toEqual({ name: '新标签' });
    });
    expect(await within(dialog).findByText('#新标签')).toBeTruthy();
    await waitFor(() => {
      expect(docsRequests(requests).length).toBeGreaterThan(docsBefore);
    });
  });
});

function withinHeading(dialog: HTMLElement, name: string): boolean {
  return Array.from(dialog.querySelectorAll('h2')).some((heading) => heading.textContent === name);
}
