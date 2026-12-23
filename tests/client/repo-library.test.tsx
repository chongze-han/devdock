import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DocRepoView, RepoCategoryView } from '@shared/index.js';
import {
  categoryCourse,
  categoryResearch,
  categorySoftware,
  docAlphaResearch,
  errorBody,
  healthFixture,
  installApi,
  makeListResponse,
  queryParam,
  renderApp,
  repoAlpha,
  repoBeta,
  repoCategoriesResponse,
  reposResponse,
  statsFixture,
  T0,
} from './test-utils';

const emptyStats = {
  ...statsFixture,
  totalDocs: 0,
  totalTags: 0,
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
  it('shows the empty state with MCP hint, repository-only copy and working add buttons', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repos') return { body: { items: [] } };
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.url === '/api/v1/docs/stats') return { body: emptyStats };
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/');

    expect(await screen.findByRole('heading', { name: '还没有文档仓库' })).toBeTruthy();
    expect(screen.getByText(/只支持 GitHub \/ Gitea 仓库来源/)).toBeTruthy();
    expect(screen.getByText('add_doc_repo')).toBeTruthy();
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
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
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
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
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
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha') {
        return { body: repoAlpha };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/alpha/tags') {
        return { body: { items: [] } };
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
      category: null,
      autoRegisterTags: true,
      counts: { ...repoAlpha.counts, docs: 0, folders: 0, tags: 0 },
      folders: [],
      rootDocs: 0,
    };
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos') {
        return { body: reposResponse };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repos') {
        return { status: 201, body: newRepo };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/new-docs') {
        return { body: newRepo };
      }
      if (request.method === 'GET' && request.url === '/api/v1/docs/repos/new-docs/tags') {
        return { body: { items: [] } };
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
      expect(post?.body).toEqual({
        url: 'https://github.com/acme/new-docs',
        categoryId: null,
        autoRegisterTags: true,
      });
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

  it('filters repository cards by global category (all / uncategorized / each category) without extra repo requests', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repos') return { body: reposResponse };
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/');
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Beta 学习笔记' })).toBeTruthy();
    const filter = screen.getByRole('group', { name: '按仓库分类筛选' });
    expect(within(filter).getByRole('button', { name: /^全部/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    // Uncategorized shows only Beta; Alpha belongs to 科研仓库.
    fireEvent.click(within(filter).getByRole('button', { name: /未分类/ }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeNull();
    });
    expect(screen.getByRole('heading', { level: 2, name: 'Beta 学习笔记' })).toBeTruthy();
    expect(
      within(filter)
        .getByRole('button', { name: /未分类/ })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    // A category with no repositories renders a dedicated empty state.
    fireEvent.click(within(filter).getByRole('button', { name: /课程笔记仓库/ }));
    expect(await screen.findByText('分类「课程笔记仓库」下还没有仓库')).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看全部仓库' })).toBeTruthy();

    fireEvent.click(within(filter).getByRole('button', { name: /科研仓库/ }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Beta 学习笔记' })).toBeNull();

    fireEvent.click(within(filter).getByRole('button', { name: /^全部/ }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Beta 学习笔记' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();
    expect(
      requests.filter(
        (request) => request.method === 'GET' && request.url === '/api/v1/docs/repos',
      ),
    ).toHaveLength(1);
    expect(screen.queryByText('科研项目')).toBeNull();
    expect(screen.queryByText('文献库')).toBeNull();
  });

  it('opens the category manager to create, rename/recolor, delete with warning and restore categories', async () => {
    let categories: RepoCategoryView[] = [categoryResearch, categorySoftware, categoryCourse];
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repos') return { body: reposResponse };
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs/repo-categories')) {
        return { body: { items: categories } };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docs/repo-categories') {
        const body = request.body as { name: string; color?: string | null };
        if (body.name === '科研仓库') {
          return {
            status: 409,
            body: errorBody(
              'CATEGORY_ALREADY_EXISTS',
              '分类「科研仓库」已存在',
              undefined,
              'req-cat',
            ),
          };
        }
        const created: RepoCategoryView = {
          id: 'cat-lab',
          slug: body.name.toLowerCase(),
          name: body.name,
          color: body.color ?? null,
          sortOrder: categories.length,
          createdAt: T0,
          updatedAt: T0,
          deletedAt: null,
          repoCount: 0,
        };
        categories = [...categories, created];
        return { status: 201, body: created };
      }
      const patchMatch = /^\/api\/v1\/docs\/repo-categories\/([^/]+)$/.exec(request.url);
      if (request.method === 'PATCH' && patchMatch) {
        const id = decodeURIComponent(patchMatch[1] ?? '');
        const body = request.body as { name?: string; color?: string | null };
        let updated: RepoCategoryView | undefined;
        categories = categories.map((category) => {
          if (category.id !== id) return category;
          updated = {
            ...category,
            name: body.name ?? category.name,
            slug: body.name ? body.name.toLowerCase() : category.slug,
            color: body.color !== undefined ? body.color : category.color,
            updatedAt: T0 + 60_000,
          };
          return updated;
        });
        if (!updated) {
          return { status: 404, body: errorBody('CATEGORY_NOT_FOUND', '分类不存在') };
        }
        return { body: updated };
      }
      const deleteMatch = /^\/api\/v1\/docs\/repo-categories\/([^/]+)$/.exec(request.url);
      if (request.method === 'DELETE' && deleteMatch) {
        const id = decodeURIComponent(deleteMatch[1] ?? '');
        categories = categories.map((category) =>
          category.id === id
            ? { ...category, deletedAt: T0 + 60_000, updatedAt: T0 + 60_000 }
            : category,
        );
        return { body: { id, deleted: true, clearedRepos: 0 } };
      }
      const restoreMatch = /^\/api\/v1\/docs\/repo-categories\/([^/]+)\/restore$/.exec(request.url);
      if (request.method === 'POST' && restoreMatch) {
        const id = decodeURIComponent(restoreMatch[1] ?? '');
        let restored: RepoCategoryView | undefined;
        categories = categories.map((category) => {
          if (category.id !== id) return category;
          restored = { ...category, deletedAt: null, updatedAt: T0 + 120_000 };
          return restored;
        });
        if (!restored) {
          return { status: 404, body: errorBody('CATEGORY_NOT_FOUND', '分类不存在') };
        }
        return { body: restored };
      }
      return {
        status: 404,
        body: errorBody('NOT_FOUND', `unexpected ${request.method} ${request.url}`),
      };
    });

    renderApp('/');
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '分类管理' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '管理仓库分类' })).toBeTruthy();
    await waitFor(() => {
      expect(within(dialog).getAllByText('科研仓库').length).toBeGreaterThan(0);
    });

    // Conflict error is surfaced without closing the dialog.
    fireEvent.change(within(dialog).getByLabelText(/分类名称/), {
      target: { value: '科研仓库' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '新建分类' }));
    expect(await within(dialog).findByText('分类操作失败')).toBeTruthy();
    expect(await within(dialog).findByText('分类「科研仓库」已存在')).toBeTruthy();
    const conflictPost = requests.find(
      (request) => request.method === 'POST' && request.url === '/api/v1/docs/repo-categories',
    );
    expect(conflictPost?.body).toEqual({ name: '科研仓库' });

    // Create with a custom colour.
    fireEvent.change(within(dialog).getByLabelText(/分类名称/), {
      target: { value: '实验仓库' },
    });
    fireEvent.click(within(dialog).getByLabelText('设置分类颜色'));
    fireEvent.change(within(dialog).getByLabelText('分类颜色选择器'), {
      target: { value: '#2f62c9' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '新建分类' }));
    await waitFor(() => {
      const posts = requests.filter(
        (request) => request.method === 'POST' && request.url === '/api/v1/docs/repo-categories',
      );
      expect(posts).toHaveLength(2);
    });
    expect(
      requests.filter(
        (request) => request.method === 'POST' && request.url === '/api/v1/docs/repo-categories',
      )[1]?.body,
    ).toEqual({ name: '实验仓库', color: '#2f62c9' });
    await waitFor(() => {
      expect(within(dialog).getAllByText('实验仓库').length).toBeGreaterThan(0);
    });

    // Rename + recolour an existing category.
    fireEvent.click(within(dialog).getByRole('button', { name: '编辑分类 科研仓库' }));
    const editInput = within(dialog).getByLabelText(/编辑分类名称/);
    expect((editInput as HTMLInputElement).value).toBe('科研仓库');
    fireEvent.change(editInput, { target: { value: '科研资料库' } });
    fireEvent.change(within(dialog).getByLabelText('分类颜色选择器'), {
      target: { value: '#2f62c9' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => {
      const patch = requests.find(
        (request) =>
          request.method === 'PATCH' && request.url === '/api/v1/docs/repo-categories/cat-research',
      );
      expect(patch).toBeDefined();
      expect(patch?.body).toEqual({ name: '科研资料库', color: '#2f62c9' });
    });
    await waitFor(() => {
      expect(within(dialog).getAllByText('科研资料库').length).toBeGreaterThan(0);
    });

    // Delete warns that repo membership is cleared, then restore from tombstones.
    fireEvent.click(within(dialog).getByRole('button', { name: '删除分类 软件仓库' }));
    expect(await within(dialog).findByText(/清空 0 个仓库的分类归属/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.method === 'DELETE' &&
            request.url === '/api/v1/docs/repo-categories/cat-software',
        ),
      ).toBe(true);
    });
    expect(await within(dialog).findByText('已删除分类')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '恢复分类 软件仓库' }));
    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.method === 'POST' &&
            request.url === '/api/v1/docs/repo-categories/cat-software/restore',
        ),
      ).toBe(true);
    });
    expect(await within(dialog).findByRole('button', { name: '编辑分类 软件仓库' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});
