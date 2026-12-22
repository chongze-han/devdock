import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DocRepoView } from '@devdock/shared';
import {
  docAlphaResearch,
  errorBody,
  healthFixture,
  installApi,
  makeListResponse,
  queryParam,
  renderApp,
  repoAlpha,
  repoBeta,
  reposResponse,
  statsFixture,
} from './test-utils';

const emptyStats = {
  ...statsFixture,
  totalDocs: 0,
  totalTags: 0,
  byCategory: { research: 0, course: 0, literature: 0, book: 0, other: 0 },
  byDirectory: [],
  tags: [],
  lastIndexedAt: null,
  repos: [],
};

const reindexResult = {
  indexed: 2,
  unchanged: 2,
  removed: 0,
  errors: [],
  total: 4,
  durationMs: 12,
  completedAt: 1_800_000_000_000,
};

describe('文档库仓库列表交互', () => {
  it('shows the empty state with CLI hint, repository-only copy and working add buttons', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repos') return { body: { items: [] } };
      if (request.url === '/api/v1/docs/stats') return { body: emptyStats };
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/');

    expect(await screen.findByRole('heading', { name: '还没有文档仓库' })).toBeTruthy();
    expect(screen.getByText(/只支持 GitHub \/ Gitea 仓库来源/)).toBeTruthy();
    expect(screen.getByText('devdock docs add <url>')).toBeTruthy();
    expect(screen.getByRole('button', { name: '添加仓库' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '添加第一个仓库' })).toBeTruthy();
    expect(document.querySelectorAll('.repo-card')).toHaveLength(0);
    expect(requests.some((request) => request.url.startsWith('/api/v1/search'))).toBe(false);
    expect(requests.some((request) => request.url.startsWith('/api/v1/docs?'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '添加第一个仓库' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '添加文档仓库' })).toBeTruthy();
    expect(within(dialog).getByLabelText(/仓库 URL/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('syncs a repository, shows a success notice, refetches repos/stats and keeps syncError visible after failure', async () => {
    let failNextSync = false;
    let syncFailed = false;
    let syncPosts = 0;
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos') {
        return {
          body: {
            items: [syncFailed ? { ...repoAlpha, syncError: '远端认证失败' } : repoAlpha, repoBeta],
          },
        };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/sync') {
        syncPosts += 1;
        if (failNextSync) {
          failNextSync = false;
          syncFailed = true;
          return { status: 502, body: errorBody('SYNC_FAILED', '无法连接远端仓库') };
        }
        return { body: { repo: repoAlpha, reindex: reindexResult } };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/');
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();

    const alphaCard = screen
      .getByRole('heading', { level: 2, name: 'Alpha 知识库' })
      .closest<HTMLElement>('.repo-card');
    expect(alphaCard).not.toBeNull();
    if (!alphaCard) throw new Error('alpha card missing');
    const reposGetsBefore = requests.filter(
      (request) => request.method === 'GET' && request.url === '/api/v1/docs/repos',
    ).length;
    const statsGetsBefore = requests.filter(
      (request) => request.method === 'GET' && request.url === '/api/v1/docs/stats',
    ).length;

    fireEvent.click(within(alphaCard).getByRole('button', { name: '同步仓库 Alpha 知识库' }));
    await waitFor(() => {
      expect(
        requests.some(
          (request) => request.method === 'POST' && request.url === '/api/v1/docs/repos/alpha/sync',
        ),
      ).toBe(true);
    });
    expect(await screen.findByText(/仓库「Alpha 知识库」同步完成/)).toBeTruthy();
    expect(screen.getByText('操作完成')).toBeTruthy();
    await waitFor(() => {
      expect(
        requests.filter(
          (request) => request.method === 'GET' && request.url === '/api/v1/docs/repos',
        ).length,
      ).toBeGreaterThan(reposGetsBefore);
      expect(
        requests.filter(
          (request) => request.method === 'GET' && request.url === '/api/v1/docs/stats',
        ).length,
      ).toBeGreaterThan(statsGetsBefore);
    });

    // Second sync fails: the mutation error banner and the server-side `syncError` both surface.
    failNextSync = true;
    fireEvent.click(within(alphaCard).getByRole('button', { name: '同步仓库 Alpha 知识库' }));
    await waitFor(() => {
      expect(syncPosts).toBe(2);
    });
    expect(await screen.findByText('同步仓库失败')).toBeTruthy();
    expect(screen.getByText('无法连接远端仓库')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText('同步失败：远端认证失败')).toBeTruthy();
    });
    expect(within(alphaCard).getAllByText('同步失败').length).toBeGreaterThan(0);
    expect(within(alphaCard).getByRole('button', { name: '同步仓库 Alpha 知识库' })).toBeTruthy();
  });

  it('confirms before removing a repository, calls DELETE, invalidates the list and shows a notice', async () => {
    let removed = false;
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos') {
        return { body: { items: removed ? [repoBeta] : [repoAlpha, repoBeta] } };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      if (request.method === 'DELETE' && request.url === '/api/v1/docs/repos/alpha') {
        removed = true;
        return { body: { name: 'alpha', deleted: true, removedDocs: 4 } };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/');
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '移除仓库 Alpha 知识库' }));
    let dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: '移除仓库「Alpha 知识库」？' }),
    ).toBeTruthy();
    expect(within(dialog).getByText(/GitHub\/Gitea 上的源仓库不会被删除/)).toBeTruthy();

    // Cancelling does not call DELETE.
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(requests.some((request) => request.method === 'DELETE')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '移除仓库 Alpha 知识库' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认移除' }));

    await waitFor(() => {
      expect(
        requests.some(
          (request) => request.method === 'DELETE' && request.url === '/api/v1/docs/repos/alpha',
        ),
      ).toBe(true);
    });
    expect(await screen.findByText('仓库「Alpha 知识库」已移除。')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeNull();
    });
    expect(screen.getByRole('heading', { level: 2, name: 'Beta 学习笔记' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a repo folder from a preview chip, keeps 文档库 nav active, and loads the folder docs', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repos') return { body: reposResponse };
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return { body: repoAlpha };
      }
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        return { body: makeListResponse([docAlphaResearch], { pageSize: 20 }) };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/');
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();
    const chip = document.querySelector<HTMLAnchorElement>(
      '.repo-folder-chip[href="/repos/alpha?folder=research"]',
    );
    expect(chip).not.toBeNull();
    if (!chip) throw new Error('research chip missing');
    fireEvent.click(chip);

    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha 知识库' })).toBeTruthy();
    await waitFor(() => {
      const docsRequest = requests.find(
        (request) => request.method === 'GET' && request.url.startsWith('/api/v1/docs?'),
      );
      expect(docsRequest).toBeDefined();
      expect(queryParam(docsRequest?.url ?? '', 'repo')).toBe('alpha');
      expect(queryParam(docsRequest?.url ?? '', 'folder')).toBe('research');
      expect(queryParam(docsRequest?.url ?? '', 'page')).toBe('1');
    });
    expect(await screen.findByText('机器学习实验记录')).toBeTruthy();
    expect(document.querySelector('.sidebar-nav .nav-item.active')?.textContent?.trim()).toBe(
      '文档库',
    );
    expect(screen.getByText('仓库详情', { selector: '.topbar-context-current' })).toBeTruthy();
    expect(document.querySelector('.repo-breadcrumb')?.textContent).toContain('research');
    expect(document.querySelector('.tree-select.active')?.textContent).toContain('research');
  });

  it('adds a repository from the library modal, closes it, navigates to /repos/:name and calls the new repo API', async () => {
    const newRepo: DocRepoView = {
      ...repoAlpha,
      name: 'new-docs',
      title: '新文档仓库',
      host: 'github.com',
      owner: 'acme',
      repo: 'new-docs',
      sourceUrl: 'https://github.com/acme/new-docs',
      lastSyncedAt: null,
      lastCommit: null,
      counts: { ...repoAlpha.counts, docs: 0, folders: 0, tags: 0 },
      folders: [],
      rootDocs: 0,
    };
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos') {
        return { body: reposResponse };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos') {
        return { status: 201, body: newRepo };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/new-docs') {
        return { body: newRepo };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        return { body: makeListResponse([]) };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/');
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '添加仓库' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/仓库 URL/), {
      target: { value: 'https://github.com/acme/new-docs' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加' }));

    await waitFor(() => {
      const post = requests.find(
        (request) => request.method === 'POST' && request.url === '/api/v1/docs/repos',
      );
      expect(post).toBeDefined();
      expect(post?.body).toEqual({ url: 'https://github.com/acme/new-docs' });
    });
    expect(await screen.findByRole('heading', { level: 1, name: '新文档仓库' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(
        requests.some(
          (request) => request.method === 'GET' && request.url === '/api/v1/docs/repos/new-docs',
        ),
      ).toBe(true);
    });
    expect(screen.getByText('这个文件夹暂无文档')).toBeTruthy();
  });
});
