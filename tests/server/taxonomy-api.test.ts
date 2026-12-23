import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '@server/app.js';
import { ProxyRegistry, ProxyRouteRepository } from '@server/core/proxy/index.js';
import { createFeatureServices } from '@server/feature-services.js';
import type {
  DocRepoListResponse,
  DocRepoView,
  RepoCategoryDeleteResponse,
  RepoCategoryListResponse,
  RepoCategoryView,
  RepoTagDiscoverResponse,
  RepoTagImportResponse,
  RepoTagListResponse,
  RepoTagView,
  TaxonomyHistoryResponse,
} from '@shared/index.js';
import {
  createFakeIndexer,
  createFakeRepoManager,
  createFakeSearch,
  createLogCapture,
  createTestApp,
  errorOf,
  json,
  makeDocRow,
  makeRepoView,
  type TestApp,
} from './helpers.js';
import { closeRepoResources, createManagerEnv } from './core/repos-fixtures.js';

const TOKEN = 'taxonomy-api-token-0123456789abcdef';

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

let current: TestApp | undefined;
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  if (current !== undefined) {
    const app = current;
    current = undefined;
    await app.close();
  }
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) {
      try {
        await cleanup();
      } catch {
        // best-effort teardown
      }
    }
  }
  await closeRepoResources();
});

async function setup(options: Parameters<typeof createTestApp>[0] = {}): Promise<TestApp> {
  current = await createTestApp(options);
  return current;
}

async function request(
  app: FastifyInstance,
  method: Method,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const hasBody = body !== undefined;
  return app.inject({
    method,
    url,
    headers: {
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(hasBody ? { payload: JSON.stringify(body) } : {}),
  });
}

const DEFAULT_CATEGORY_IDS = ['repo-cat-research', 'repo-cat-software', 'repo-cat-course'];

describe('repository category dictionary API', () => {
  it('lists the seeded default categories, supports includeDeleted and validates the query', async () => {
    const t = await setup();
    const response = await request(t.app, 'GET', '/api/v1/docs/repo-categories');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    const body = json(response) as unknown as RepoCategoryListResponse;
    expect(body.items.map((category) => category.id)).toEqual(DEFAULT_CATEGORY_IDS);
    expect(body.items.map((category) => [category.slug, category.name, category.color])).toEqual([
      ['research', '科研仓库', '#0969da'],
      ['software', '软件仓库', '#8250df'],
      ['course', '课程笔记仓库', '#1a7f37'],
    ]);
    expect(body.items.every((category) => category.repoCount === 0)).toBe(true);
    expect(body.items.every((category) => category.deletedAt === null)).toBe(true);

    const includeDeleted = await request(
      t.app,
      'GET',
      '/api/v1/docs/repo-categories?includeDeleted=true',
    );
    expect(includeDeleted.statusCode).toBe(200);
    expect((json(includeDeleted) as unknown as RepoCategoryListResponse).items).toHaveLength(3);

    for (const query of ['?includeDeleted=maybe', '?unknown=1']) {
      const invalid = await request(t.app, 'GET', `/api/v1/docs/repo-categories${query}`);
      expect(invalid.statusCode, query).toBe(400);
      expect(errorOf(invalid).code, query).toBe('VALIDATION_ERROR');
    }
  });

  it('creates, updates, soft-deletes and restores categories, clearing repository references on delete', async () => {
    const manager = createFakeRepoManager({
      repos: [makeRepoView({ name: 'alpha', title: 'Alpha' })],
    });
    const t = await setup({ repoManager: manager });

    const createdResponse = await request(t.app, 'POST', '/api/v1/docs/repo-categories', {
      name: ' 实验室 文档 ',
      color: '#ABCDEF',
      sortOrder: 5,
    });
    expect(createdResponse.statusCode).toBe(201);
    const created = json(createdResponse) as unknown as RepoCategoryView;
    expect(created).toMatchObject({
      slug: '实验室 文档',
      name: '实验室 文档',
      color: '#ABCDEF',
      sortOrder: 5,
      repoCount: 0,
      deletedAt: null,
    });
    expect(created.id).toMatch(/^repo-cat-/);

    const duplicate = await request(t.app, 'POST', '/api/v1/docs/repo-categories', {
      name: '实验室   文档',
    });
    expect(duplicate.statusCode).toBe(409);
    expect(errorOf(duplicate).code).toBe('CATEGORY_ALREADY_EXISTS');

    for (const [payload, label] of [
      [{ name: 'bad,name' }, 'comma name'],
      [{ name: 'ok', color: 'blue' }, 'bad color'],
      [{ name: 'ok', extra: true }, 'extra field'],
      [{}, 'missing name'],
    ] as const) {
      const invalid = await request(t.app, 'POST', '/api/v1/docs/repo-categories', payload);
      expect(invalid.statusCode, label).toBe(400);
      expect(errorOf(invalid).code, label).toBe('VALIDATION_ERROR');
    }

    const updatedResponse = await request(
      t.app,
      'PATCH',
      `/api/v1/docs/repo-categories/${created.id}`,
      { name: '实验室 笔记', color: null, sortOrder: 1 },
    );
    expect(updatedResponse.statusCode).toBe(200);
    expect(json(updatedResponse)).toMatchObject({
      id: created.id,
      slug: '实验室 笔记',
      name: '实验室 笔记',
      color: null,
      sortOrder: 1,
    });

    const emptyPatch = await request(
      t.app,
      'PATCH',
      `/api/v1/docs/repo-categories/${created.id}`,
      {},
    );
    expect(emptyPatch.statusCode).toBe(200);
    expect(json(emptyPatch)).toMatchObject({ id: created.id, name: '实验室 笔记' });

    const renameConflict = await request(
      t.app,
      'PATCH',
      `/api/v1/docs/repo-categories/${created.id}`,
      { name: '科研仓库' },
    );
    expect(renameConflict.statusCode).toBe(409);
    expect(errorOf(renameConflict).code).toBe('CATEGORY_ALREADY_EXISTS');

    const missingPatch = await request(
      t.app,
      'PATCH',
      '/api/v1/docs/repo-categories/no-such-category',
      { name: 'X' },
    );
    expect(missingPatch.statusCode).toBe(404);
    expect(errorOf(missingPatch).code).toBe('CATEGORY_NOT_FOUND');

    for (const id of ['x'.repeat(101), '%20']) {
      const badId = await request(t.app, 'PATCH', `/api/v1/docs/repo-categories/${id}`, {
        name: 'X',
      });
      expect(badId.statusCode, id).toBe(400);
      expect(errorOf(badId).code, id).toBe('VALIDATION_ERROR');
    }

    // Assign the category to a repository, then delete the category: references
    // are cleared and cannot be restored automatically.
    const assigned = await request(t.app, 'PATCH', '/api/v1/docs/repos/alpha', {
      categoryId: created.id,
    });
    expect(assigned.statusCode).toBe(200);
    expect(json(assigned)).toMatchObject({
      name: 'alpha',
      category: { id: created.id, slug: '实验室 笔记', repoCount: 1 },
    });

    const deletedResponse = await request(
      t.app,
      'DELETE',
      `/api/v1/docs/repo-categories/${created.id}`,
    );
    expect(deletedResponse.statusCode).toBe(200);
    expect(json(deletedResponse)).toEqual({
      id: created.id,
      deleted: true,
      clearedRepos: 1,
    } satisfies RepoCategoryDeleteResponse);

    const repoAfterDelete = await request(t.app, 'GET', '/api/v1/docs/repos/alpha');
    expect(json(repoAfterDelete)).toMatchObject({ name: 'alpha', category: null });

    const activeList = await request(t.app, 'GET', '/api/v1/docs/repo-categories');
    expect(
      (json(activeList) as unknown as RepoCategoryListResponse).items.some(
        (category) => category.id === created.id,
      ),
    ).toBe(false);

    const tombstoneList = await request(
      t.app,
      'GET',
      '/api/v1/docs/repo-categories?includeDeleted=true',
    );
    const tombstone = (json(tombstoneList) as unknown as RepoCategoryListResponse).items.find(
      (category) => category.id === created.id,
    );
    expect(tombstone?.deletedAt).toEqual(expect.any(Number));

    const updateDeleted = await request(
      t.app,
      'PATCH',
      `/api/v1/docs/repo-categories/${created.id}`,
      { name: 'X' },
    );
    expect(updateDeleted.statusCode).toBe(404);
    expect(errorOf(updateDeleted).code).toBe('CATEGORY_NOT_FOUND');

    const restoredResponse = await request(
      t.app,
      'POST',
      `/api/v1/docs/repo-categories/${created.id}/restore`,
    );
    expect(restoredResponse.statusCode).toBe(200);
    expect(json(restoredResponse)).toMatchObject({
      id: created.id,
      slug: '实验室 笔记',
      deletedAt: null,
      repoCount: 0,
    });

    const stillCleared = await request(t.app, 'GET', '/api/v1/docs/repos/alpha');
    expect(json(stillCleared)).toMatchObject({ name: 'alpha', category: null });

    const missingDelete = await request(
      t.app,
      'DELETE',
      '/api/v1/docs/repo-categories/no-such-category',
    );
    expect(missingDelete.statusCode).toBe(404);
    expect(errorOf(missingDelete).code).toBe('CATEGORY_NOT_FOUND');

    const missingRestore = await request(
      t.app,
      'POST',
      '/api/v1/docs/repo-categories/no-such-category/restore',
    );
    expect(missingRestore.statusCode).toBe(404);
    expect(errorOf(missingRestore).code).toBe('CATEGORY_NOT_FOUND');
  });
});

describe('repository category assignment and filtering API', () => {
  it('assigns/clears a repository category, filters GET /docs/repos by category slug and validates inputs', async () => {
    const manager = createFakeRepoManager({
      repos: [
        makeRepoView({ name: 'alpha', title: 'Alpha' }),
        makeRepoView({ name: 'beta', title: 'Beta' }),
      ],
    });
    const t = await setup({ repoManager: manager });

    const setAlpha = await request(t.app, 'PATCH', '/api/v1/docs/repos/alpha', {
      categoryId: 'repo-cat-software',
    });
    expect(setAlpha.statusCode).toBe(200);
    expect(json(setAlpha)).toMatchObject({
      name: 'alpha',
      category: { id: 'repo-cat-software', slug: 'software' },
    });

    const setBeta = await request(t.app, 'PATCH', '/api/v1/docs/repos/beta', {
      categoryId: 'repo-cat-research',
    });
    expect(setBeta.statusCode).toBe(200);

    const softwareList = await request(t.app, 'GET', '/api/v1/docs/repos?category=software');
    expect(softwareList.statusCode).toBe(200);
    expect((json(softwareList) as unknown as DocRepoListResponse).items.map((r) => r.name)).toEqual(
      ['alpha'],
    );

    const researchList = await request(t.app, 'GET', '/api/v1/docs/repos?category=research');
    expect((json(researchList) as unknown as DocRepoListResponse).items.map((r) => r.name)).toEqual(
      ['beta'],
    );

    const unknownCategory = await request(t.app, 'GET', '/api/v1/docs/repos?category=unknown');
    expect(unknownCategory.statusCode).toBe(200);
    expect(json(unknownCategory)).toEqual({ items: [] });

    const cleared = await request(t.app, 'PATCH', '/api/v1/docs/repos/alpha', {
      categoryId: null,
    });
    expect(cleared.statusCode).toBe(200);
    expect(json(cleared)).toMatchObject({ name: 'alpha', category: null });

    const afterClear = await request(t.app, 'GET', '/api/v1/docs/repos?category=software');
    expect(json(afterClear)).toEqual({ items: [] });

    for (const [payload, label] of [
      [{}, 'missing categoryId'],
      [{ categoryId: '' }, 'empty categoryId'],
      [{ categoryId: 'x'.repeat(101) }, 'long categoryId'],
      [{ categoryId: null, extra: 1 }, 'extra field'],
    ] as const) {
      const invalid = await request(t.app, 'PATCH', '/api/v1/docs/repos/alpha', payload);
      expect(invalid.statusCode, label).toBe(400);
      expect(errorOf(invalid).code, label).toBe('VALIDATION_ERROR');
    }

    for (const query of ['?category=', `?category=${'x'.repeat(301)}`, '?unknown=1']) {
      const invalid = await request(t.app, 'GET', `/api/v1/docs/repos${query}`);
      expect(invalid.statusCode, query).toBe(400);
      expect(errorOf(invalid).code, query).toBe('VALIDATION_ERROR');
    }

    const missingRepo = await request(t.app, 'PATCH', '/api/v1/docs/repos/nope', {
      categoryId: 'repo-cat-research',
    });
    expect(missingRepo.statusCode).toBe(404);
    expect(errorOf(missingRepo).code).toBe('REPO_NOT_FOUND');

    const missingCategory = await request(t.app, 'PATCH', '/api/v1/docs/repos/alpha', {
      categoryId: 'no-such-category',
    });
    expect(missingCategory.statusCode).toBe(404);
    expect(errorOf(missingCategory).code).toBe('CATEGORY_NOT_FOUND');

    await request(t.app, 'DELETE', '/api/v1/docs/repo-categories/repo-cat-course');
    const deletedCategory = await request(t.app, 'PATCH', '/api/v1/docs/repos/alpha', {
      categoryId: 'repo-cat-course',
    });
    expect(deletedCategory.statusCode).toBe(404);
    expect(errorOf(deletedCategory).code).toBe('CATEGORY_NOT_FOUND');
  });

  it('adds a repository with categoryId and autoRegisterTags and returns the new DocRepoView fields', async () => {
    const t = await setup();
    const response = await request(t.app, 'POST', '/api/v1/docs/repos', {
      url: 'https://github.com/octo/notes',
      folder: 'docs',
      title: 'Notes',
      categoryId: 'repo-cat-research',
      autoRegisterTags: false,
    });
    expect(response.statusCode).toBe(201);
    const body = json(response) as unknown as DocRepoView;
    expect(body).toMatchObject({
      name: 'notes',
      title: 'Notes',
      autoRegisterTags: false,
      category: { id: 'repo-cat-research', slug: 'research' },
      counts: { docs: 0, folders: 0, tags: 0 },
    });
  });
});

describe('repository tag definitions API', () => {
  it('creates/updates/lists/soft-deletes/restores tags, discovers and imports tags, and validates inputs', async () => {
    const manager = createFakeRepoManager({
      repos: [makeRepoView({ name: 'sample', title: 'Sample' })],
      discoverTagsResult: {
        unknown: [{ name: 'Undefined', slug: 'undefined', docCount: 2 }],
      },
    });
    const t = await setup({ repoManager: manager });

    const initial = await request(t.app, 'GET', '/api/v1/docs/repos/sample/tags');
    expect(initial.statusCode).toBe(200);
    expect(json(initial)).toEqual({ items: [] });
    expect(manager.calls).toContainEqual({ method: 'listTags', args: ['sample', {}] });

    const createdResponse = await request(t.app, 'POST', '/api/v1/docs/repos/sample/tags', {
      name: ' AI ',
      color: '#0969da',
    });
    expect(createdResponse.statusCode).toBe(201);
    const created = json(createdResponse) as unknown as RepoTagView;
    expect(created).toMatchObject({
      repoName: 'sample',
      slug: 'ai',
      name: 'AI',
      color: '#0969da',
      deletedAt: null,
      docCount: 0,
    });

    const duplicate = await request(t.app, 'POST', '/api/v1/docs/repos/sample/tags', {
      name: 'ai',
    });
    expect(duplicate.statusCode).toBe(409);
    expect(errorOf(duplicate).code).toBe('TAG_ALREADY_EXISTS');

    for (const [payload, label] of [
      [{ name: 'bad,name' }, 'comma name'],
      [{ name: 'ok', color: '#abc' }, 'bad color'],
      [{ name: 'ok', extra: true }, 'extra field'],
      [{}, 'missing name'],
    ] as const) {
      const invalid = await request(t.app, 'POST', '/api/v1/docs/repos/sample/tags', payload);
      expect(invalid.statusCode, label).toBe(400);
      expect(errorOf(invalid).code, label).toBe('VALIDATION_ERROR');
    }

    const secondResponse = await request(t.app, 'POST', '/api/v1/docs/repos/sample/tags', {
      name: 'ML',
    });
    expect(secondResponse.statusCode).toBe(201);
    const second = json(secondResponse) as unknown as RepoTagView;
    expect(second).toMatchObject({ slug: 'ml', color: null });

    const renamedResponse = await request(
      t.app,
      'PATCH',
      `/api/v1/docs/repos/sample/tags/${second.id}`,
      { name: '机器学习', color: '#abcdef' },
    );
    expect(renamedResponse.statusCode).toBe(200);
    expect(json(renamedResponse)).toMatchObject({
      id: second.id,
      slug: '机器学习',
      name: '机器学习',
      color: '#abcdef',
    });

    const renameConflict = await request(
      t.app,
      'PATCH',
      `/api/v1/docs/repos/sample/tags/${second.id}`,
      { name: 'AI' },
    );
    expect(renameConflict.statusCode).toBe(409);
    expect(errorOf(renameConflict).code).toBe('TAG_ALREADY_EXISTS');

    const emptyPatch = await request(
      t.app,
      'PATCH',
      `/api/v1/docs/repos/sample/tags/${second.id}`,
      {},
    );
    expect(emptyPatch.statusCode).toBe(200);
    expect(json(emptyPatch)).toMatchObject({ id: second.id, name: '机器学习' });

    for (const id of ['x'.repeat(101), '%20']) {
      const badId = await request(t.app, 'PATCH', `/api/v1/docs/repos/sample/tags/${id}`, {
        name: 'X',
      });
      expect(badId.statusCode, id).toBe(400);
      expect(errorOf(badId).code, id).toBe('VALIDATION_ERROR');
    }

    const missingTag = await request(t.app, 'PATCH', '/api/v1/docs/repos/sample/tags/no-such-tag', {
      name: 'X',
    });
    expect(missingTag.statusCode).toBe(404);
    expect(errorOf(missingTag).code).toBe('TAG_NOT_FOUND');

    const deletedResponse = await request(
      t.app,
      'DELETE',
      `/api/v1/docs/repos/sample/tags/${created.id}`,
    );
    expect(deletedResponse.statusCode).toBe(200);
    expect(json(deletedResponse)).toMatchObject({
      id: created.id,
      deletedAt: expect.any(Number),
    });

    const activeList = json(
      await request(t.app, 'GET', '/api/v1/docs/repos/sample/tags'),
    ) as unknown as RepoTagListResponse;
    expect(activeList.items.map((tag) => tag.id)).toEqual([second.id]);

    const allList = json(
      await request(t.app, 'GET', '/api/v1/docs/repos/sample/tags?includeDeleted=true'),
    ) as unknown as RepoTagListResponse;
    expect(allList.items.map((tag) => tag.id).sort()).toEqual([created.id, second.id].sort());

    const updateDeleted = await request(
      t.app,
      'PATCH',
      `/api/v1/docs/repos/sample/tags/${created.id}`,
      { name: 'X' },
    );
    expect(updateDeleted.statusCode).toBe(404);
    expect(errorOf(updateDeleted).code).toBe('TAG_NOT_FOUND');

    const restoredResponse = await request(
      t.app,
      'POST',
      `/api/v1/docs/repos/sample/tags/${created.id}/restore`,
    );
    expect(restoredResponse.statusCode).toBe(200);
    expect(json(restoredResponse)).toMatchObject({
      id: created.id,
      deletedAt: null,
      slug: 'ai',
    });

    const missingRestore = await request(
      t.app,
      'POST',
      '/api/v1/docs/repos/sample/tags/no-such-tag/restore',
    );
    expect(missingRestore.statusCode).toBe(404);
    expect(errorOf(missingRestore).code).toBe('TAG_NOT_FOUND');

    const discovered = await request(t.app, 'POST', '/api/v1/docs/repos/sample/tags/discover');
    expect(discovered.statusCode).toBe(200);
    expect(json(discovered)).toEqual({
      unknown: [{ name: 'Undefined', slug: 'undefined', docCount: 2 }],
    } satisfies RepoTagDiscoverResponse);

    const importedResponse = await request(t.app, 'POST', '/api/v1/docs/repos/sample/tags/import', {
      names: ['AI', 'NEW', 'new', 'bad,name', ''],
    });
    expect(importedResponse.statusCode).toBe(200);
    const imported = json(importedResponse) as unknown as RepoTagImportResponse;
    expect(imported.created.map((tag) => tag.name)).toEqual(['NEW']);
    expect(imported.skipped).toEqual([
      { name: 'AI', reason: 'already_exists' },
      { name: 'new', reason: 'duplicate' },
      { name: 'bad,name', reason: 'invalid_name' },
      { name: '', reason: 'invalid_name' },
    ]);

    for (const [payload, label] of [
      [{ names: [] }, 'empty names'],
      [{ names: ['ok'], extra: 1 }, 'extra field'],
      [{}, 'missing names'],
    ] as const) {
      const invalid = await request(
        t.app,
        'POST',
        '/api/v1/docs/repos/sample/tags/import',
        payload,
      );
      expect(invalid.statusCode, label).toBe(400);
      expect(errorOf(invalid).code, label).toBe('VALIDATION_ERROR');
    }

    for (const query of ['?includeDeleted=maybe', '?unknown=1']) {
      const invalid = await request(t.app, 'GET', `/api/v1/docs/repos/sample/tags${query}`);
      expect(invalid.statusCode, query).toBe(400);
      expect(errorOf(invalid).code, query).toBe('VALIDATION_ERROR');
    }

    const missingRepo = await request(t.app, 'GET', '/api/v1/docs/repos/nope/tags');
    expect(missingRepo.statusCode).toBe(404);
    expect(errorOf(missingRepo).code).toBe('REPO_NOT_FOUND');
  });
});

describe('taxonomy history API', () => {
  it('returns newest-first audit events with repo/limit filters and validates the query', async () => {
    const t = await setup({
      repoManager: createFakeRepoManager({
        repos: [makeRepoView({ name: 'sample', title: 'Sample' })],
      }),
    });

    const category = json(
      await request(t.app, 'POST', '/api/v1/docs/repo-categories', { name: '历史分类' }),
    ) as unknown as RepoCategoryView;
    await request(t.app, 'POST', '/api/v1/docs/repos/sample/tags', { name: 'HistTag' });
    await request(t.app, 'PATCH', '/api/v1/docs/repos/sample', { categoryId: category.id });

    const allResponse = await request(t.app, 'GET', '/api/v1/docs/taxonomy/history');
    expect(allResponse.statusCode).toBe(200);
    const all = json(allResponse) as unknown as TaxonomyHistoryResponse;
    expect(all.items).toHaveLength(3);
    expect(all.items[0]).toMatchObject({
      repoName: 'sample',
      entityType: 'repo',
      action: 'repo_category_assigned',
    });
    expect(all.items.map((event) => event.action).sort()).toEqual(
      ['repo_category_assigned', 'repo_category_created', 'repo_tag_created'].sort(),
    );

    const scoped = json(
      await request(t.app, 'GET', '/api/v1/docs/taxonomy/history?repo=sample'),
    ) as unknown as TaxonomyHistoryResponse;
    expect(scoped.items).toHaveLength(2);
    expect(scoped.items.every((event) => event.repoName === 'sample')).toBe(true);
    expect(scoped.items.map((event) => event.action)).toEqual([
      'repo_category_assigned',
      'repo_tag_created',
    ]);

    const limited = json(
      await request(t.app, 'GET', '/api/v1/docs/taxonomy/history?repo=sample&limit=1'),
    ) as unknown as TaxonomyHistoryResponse;
    expect(limited.items).toHaveLength(1);
    expect(limited.items[0]?.action).toBe('repo_category_assigned');

    for (const query of [
      '?limit=0',
      '?limit=201',
      '?limit=abc',
      '?repo=bad%20name',
      '?unknown=1',
    ]) {
      const invalid = await request(t.app, 'GET', `/api/v1/docs/taxonomy/history${query}`);
      expect(invalid.statusCode, query).toBe(400);
      expect(errorOf(invalid).code, query).toBe('VALIDATION_ERROR');
    }
  });
});

describe('taxonomy route priority and auth', () => {
  it('keeps taxonomy/repos routes ahead of /docs/* while preserving document detail', async () => {
    const t = await setup({
      seed: [makeDocRow({ id: 'sample/a.md', title: 'A' })],
    });
    t.repoManager.repos = [makeRepoView({ name: 'sample', title: 'Sample' })];

    const repos = await request(t.app, 'GET', '/api/v1/docs/repos');
    expect(repos.statusCode).toBe(200);
    expect((json(repos) as unknown as DocRepoListResponse).items[0]?.name).toBe('sample');

    const repo = await request(t.app, 'GET', '/api/v1/docs/repos/sample');
    expect(repo.statusCode).toBe(200);
    expect(json(repo)).toMatchObject({ name: 'sample' });

    const tags = await request(t.app, 'GET', '/api/v1/docs/repos/sample/tags');
    expect(tags.statusCode).toBe(200);
    expect(json(tags)).toEqual({ items: [] });

    const missingRepo = await request(t.app, 'GET', '/api/v1/docs/repos/nope/tags');
    expect(missingRepo.statusCode).toBe(404);
    expect(errorOf(missingRepo).code).toBe('REPO_NOT_FOUND');

    const categories = await request(t.app, 'GET', '/api/v1/docs/repo-categories');
    expect(categories.statusCode).toBe(200);

    const history = await request(t.app, 'GET', '/api/v1/docs/taxonomy/history');
    expect(history.statusCode).toBe(200);

    const detail = await request(t.app, 'GET', '/api/v1/docs/sample/a.md');
    expect(detail.statusCode).toBe(200);
    expect(json(detail)).toMatchObject({ id: 'sample/a.md', title: 'A' });
  });

  it('requires the API token for every taxonomy route when configured', async () => {
    const t = await setup({
      apiToken: TOKEN,
      repoManager: createFakeRepoManager({
        repos: [makeRepoView({ name: 'sample', title: 'Sample' })],
      }),
    });

    const protectedRequests: Array<{ method: Method; url: string; body?: unknown }> = [
      { method: 'GET', url: '/api/v1/docs/repo-categories' },
      { method: 'POST', url: '/api/v1/docs/repo-categories', body: { name: 'AuthCat' } },
      {
        method: 'PATCH',
        url: '/api/v1/docs/repo-categories/repo-cat-research',
        body: { name: 'Auth Research' },
      },
      { method: 'DELETE', url: '/api/v1/docs/repo-categories/repo-cat-research' },
      { method: 'POST', url: '/api/v1/docs/repo-categories/repo-cat-research/restore' },
      { method: 'GET', url: '/api/v1/docs/taxonomy/history' },
      { method: 'GET', url: '/api/v1/docs/repos' },
      {
        method: 'POST',
        url: '/api/v1/docs/repos/discover',
        body: { url: 'https://github.com/a/b' },
      },
      { method: 'GET', url: '/api/v1/docs/repos/sample' },
      { method: 'PATCH', url: '/api/v1/docs/repos/sample', body: { categoryId: null } },
      { method: 'DELETE', url: '/api/v1/docs/repos/sample' },
      { method: 'POST', url: '/api/v1/docs/repos/sample/sync', body: {} },
      { method: 'GET', url: '/api/v1/docs/repos/sample/tags' },
      { method: 'POST', url: '/api/v1/docs/repos/sample/tags', body: { name: 'AuthTag' } },
      { method: 'POST', url: '/api/v1/docs/repos/sample/tags/discover' },
      { method: 'POST', url: '/api/v1/docs/repos/sample/tags/import', body: { names: ['X'] } },
      {
        method: 'PATCH',
        url: '/api/v1/docs/repos/sample/tags/repo-tag-1',
        body: { name: 'Y' },
      },
      { method: 'DELETE', url: '/api/v1/docs/repos/sample/tags/repo-tag-1' },
      { method: 'POST', url: '/api/v1/docs/repos/sample/tags/repo-tag-1/restore' },
    ];

    for (const entry of protectedRequests) {
      const response = await request(t.app, entry.method, entry.url, entry.body);
      expect(response.statusCode, `${entry.method} ${entry.url}`).toBe(401);
      expect(errorOf(response).code, `${entry.method} ${entry.url}`).toBe('UNAUTHORIZED');
      expect(response.body).not.toContain(TOKEN);
    }

    const health = await request(t.app, 'GET', '/api/v1/health');
    expect(health.statusCode).toBe(200);

    const authorizedGet = await request(t.app, 'GET', '/api/v1/docs/repo-categories', undefined, {
      'x-api-token': TOKEN,
    });
    expect(authorizedGet.statusCode).toBe(200);

    const authorizedPost = await request(
      t.app,
      'POST',
      '/api/v1/docs/repo-categories',
      { name: 'AuthCat' },
      { authorization: `Bearer ${TOKEN}` },
    );
    expect(authorizedPost.statusCode).toBe(201);
    expect(t.logs.raw()).not.toContain(TOKEN);
  });
});

interface RealCoreStack {
  app: FastifyInstance;
  env: ReturnType<typeof createManagerEnv>;
}

async function setupRealCore(): Promise<RealCoreStack> {
  const env = createManagerEnv({ now: 1000 });
  const proxyRepository = new ProxyRouteRepository(env.db);
  const registry = new ProxyRegistry({
    store: proxyRepository,
    policy: { allowedHosts: [] },
    probe: () => Promise.resolve({ ok: true, latencyMs: 1 }),
    autoStart: false,
  });
  const indexer = createFakeIndexer();
  const search = createFakeSearch();
  const logs = createLogCapture();
  const services = createFeatureServices({
    config: env.config,
    db: env.db,
    indexer,
    repoManager: env.manager,
    searchService: search,
    proxyRepository,
    registry,
  });
  const app = await buildApp({
    config: env.config,
    db: env.db,
    indexer,
    repoManager: env.manager,
    searchService: search,
    proxyRepository,
    registry,
    services,
    webDistDir: join(env.dir, 'web-missing'),
    logger: logs.logger,
    startedAt: Date.now() - 5000,
  });
  cleanups.push(async () => {
    await app.close();
    registry.stop();
  });
  return { app, env };
}

describe('taxonomy API with real core manager (integration)', () => {
  it('serves seeded categories, ignores undefined tags, imports/refreshes tags with AND filtering, and manages categories/history end to end', async () => {
    const { app, env } = await setupRealCore();

    // Seeded default categories come from the real v3 migration.
    const categoriesResponse = await request(app, 'GET', '/api/v1/docs/repo-categories');
    expect(categoriesResponse.statusCode).toBe(200);
    const seeded = (json(categoriesResponse) as unknown as RepoCategoryListResponse).items;
    expect(
      seeded.map((category) => [
        category.id,
        category.slug,
        category.name,
        category.color,
        category.sortOrder,
        category.repoCount,
      ]),
    ).toEqual([
      ['repo-cat-research', 'research', '科研仓库', '#0969da', 0, 0],
      ['repo-cat-software', 'software', '软件仓库', '#8250df', 1, 0],
      ['repo-cat-course', 'course', '课程笔记仓库', '#1a7f37', 2, 0],
    ]);

    env.addUpstream('handbook', {
      'docs/a.md': '---\ntitle: Alpha\ntags: [alpha, shared]\n---\n\n# Alpha\n\nalpha body\n',
      'docs/b.md': '---\ntitle: Beta\ntags: [beta, shared]\n---\n\n# Beta\n\nbeta body\n',
      'docs/c.md': '---\ntitle: Gamma\ntags: [alpha]\n---\n\n# Gamma\n\ngamma body\n',
    });

    // Add with categoryId + autoRegisterTags=false: unknown raw tags are ignored.
    const addedResponse = await request(app, 'POST', '/api/v1/docs/repos', {
      url: 'https://github.com/acme/handbook',
      folder: 'docs',
      title: 'Handbook',
      categoryId: 'repo-cat-research',
      autoRegisterTags: false,
    });
    expect(addedResponse.statusCode).toBe(201);
    const added = json(addedResponse) as unknown as DocRepoView;
    expect(added).toMatchObject({
      name: 'handbook',
      autoRegisterTags: false,
      category: { id: 'repo-cat-research', slug: 'research' },
      counts: { docs: 3, tags: 0 },
    });

    const ignoredDocs = json(
      await request(app, 'GET', '/api/v1/docs?repo=handbook'),
    ) as unknown as {
      items: Array<{ id: string; tags: string[] }>;
    };
    expect(ignoredDocs.items).toHaveLength(3);
    expect(ignoredDocs.items.every((item) => item.tags.length === 0)).toBe(true);
    const ignoredTagFilter = json(
      await request(app, 'GET', '/api/v1/docs?tags=alpha'),
    ) as unknown as { total: number };
    expect(ignoredTagFilter.total).toBe(0);
    const detail = json(await request(app, 'GET', '/api/v1/docs/handbook/a.md')) as unknown as {
      tags: string[];
      frontmatter: { tags: string[] };
    };
    expect(detail.tags).toEqual([]);
    expect(detail.frontmatter.tags).toEqual([]);

    const noTags = json(
      await request(app, 'GET', '/api/v1/docs/repos/handbook/tags'),
    ) as unknown as RepoTagListResponse;
    expect(noTags.items).toEqual([]);

    const discovered = json(
      await request(app, 'POST', '/api/v1/docs/repos/handbook/tags/discover'),
    ) as unknown as RepoTagDiscoverResponse;
    expect(discovered.unknown.map((item) => [item.name, item.slug, item.docCount])).toEqual([
      ['alpha', 'alpha', 2],
      ['shared', 'shared', 2],
      ['beta', 'beta', 1],
    ]);

    const importedResponse = await request(app, 'POST', '/api/v1/docs/repos/handbook/tags/import', {
      names: ['Alpha', 'shared', 'alpha', 'bad,name', ''],
    });
    expect(importedResponse.statusCode).toBe(200);
    const imported = json(importedResponse) as unknown as RepoTagImportResponse;
    expect(imported.created.map((tag) => [tag.slug, tag.name])).toEqual([
      ['alpha', 'Alpha'],
      ['shared', 'shared'],
    ]);
    expect(imported.skipped).toEqual([
      { name: 'alpha', reason: 'duplicate' },
      { name: 'bad,name', reason: 'invalid_name' },
      { name: '', reason: 'invalid_name' },
    ]);

    // Import refreshes docs.tags: alpha + shared are now defined and searchable.
    const alphaDocs = json(await request(app, 'GET', '/api/v1/docs?tags=alpha')) as unknown as {
      items: Array<{ id: string }>;
    };
    expect(alphaDocs.items.map((item) => item.id)).toEqual(['handbook/a.md', 'handbook/c.md']);

    const alphaAndShared = json(
      await request(app, 'GET', '/api/v1/docs?tags=alpha,shared'),
    ) as unknown as { items: Array<{ id: string }> };
    expect(alphaAndShared.items.map((item) => item.id)).toEqual(['handbook/a.md']);

    const repeatedParams = json(
      await request(app, 'GET', '/api/v1/docs?tags=alpha&tags=shared'),
    ) as unknown as { items: Array<{ id: string }> };
    expect(repeatedParams.items.map((item) => item.id)).toEqual(['handbook/a.md']);

    const noIntersection = json(
      await request(app, 'GET', '/api/v1/docs?tags=alpha,beta'),
    ) as unknown as { total: number };
    expect(noIntersection.total).toBe(0);

    const sharedDocs = json(await request(app, 'GET', '/api/v1/docs?tag=shared')) as unknown as {
      items: Array<{ id: string }>;
    };
    expect(sharedDocs.items.map((item) => item.id)).toEqual(['handbook/a.md', 'handbook/b.md']);

    // Create a tag definition, then rename it: stale raw tags are not auto-revived.
    const betaResponse = await request(app, 'POST', '/api/v1/docs/repos/handbook/tags', {
      name: 'Beta',
      color: '#0969da',
    });
    expect(betaResponse.statusCode).toBe(201);
    const beta = json(betaResponse) as unknown as RepoTagView;
    expect(beta).toMatchObject({ slug: 'beta', name: 'Beta', color: '#0969da', docCount: 1 });

    const betaDocs = json(
      await request(app, 'GET', '/api/v1/docs?tags=beta,shared'),
    ) as unknown as { items: Array<{ id: string }> };
    expect(betaDocs.items.map((item) => item.id)).toEqual(['handbook/b.md']);

    const betaRenamed = await request(app, 'PATCH', `/api/v1/docs/repos/handbook/tags/${beta.id}`, {
      name: '贝塔',
      color: null,
    });
    expect(betaRenamed.statusCode).toBe(200);
    expect(json(betaRenamed)).toMatchObject({ slug: '贝塔', name: '贝塔', color: null });

    const oldBeta = json(await request(app, 'GET', '/api/v1/docs?tags=beta')) as unknown as {
      total: number;
    };
    expect(oldBeta.total).toBe(0);

    // Soft-delete shared, verify docs refresh and tombstones, then restore.
    const sharedTag = imported.created.find((tag) => tag.slug === 'shared');
    expect(sharedTag).toBeDefined();
    const sharedId = sharedTag!.id;

    const deletedShared = await request(
      app,
      'DELETE',
      `/api/v1/docs/repos/handbook/tags/${sharedId}`,
    );
    expect(deletedShared.statusCode).toBe(200);
    expect(json(deletedShared)).toMatchObject({ id: sharedId, deletedAt: expect.any(Number) });

    const sharedAfterDelete = json(
      await request(app, 'GET', '/api/v1/docs?tags=shared'),
    ) as unknown as { total: number };
    expect(sharedAfterDelete.total).toBe(0);

    const activeTags = json(
      await request(app, 'GET', '/api/v1/docs/repos/handbook/tags'),
    ) as unknown as RepoTagListResponse;
    expect(activeTags.items.some((tag) => tag.id === sharedId)).toBe(false);

    const allTags = json(
      await request(app, 'GET', '/api/v1/docs/repos/handbook/tags?includeDeleted=true'),
    ) as unknown as RepoTagListResponse;
    expect(allTags.items.find((tag) => tag.id === sharedId)?.deletedAt).toEqual(expect.any(Number));

    const restoredShared = await request(
      app,
      'POST',
      `/api/v1/docs/repos/handbook/tags/${sharedId}/restore`,
    );
    expect(restoredShared.statusCode).toBe(200);
    expect(json(restoredShared)).toMatchObject({ id: sharedId, deletedAt: null });

    const sharedAfterRestore = json(
      await request(app, 'GET', '/api/v1/docs?tags=shared'),
    ) as unknown as { items: Array<{ id: string }> };
    expect(sharedAfterRestore.items.map((item) => item.id)).toEqual([
      'handbook/a.md',
      'handbook/b.md',
    ]);

    // Category assignment, filtering, rename, delete (clears repo refs), tombstone and restore.
    const byResearch = json(
      await request(app, 'GET', '/api/v1/docs/repos?category=research'),
    ) as unknown as DocRepoListResponse;
    expect(byResearch.items.map((repo) => repo.name)).toEqual(['handbook']);

    const softwareFilter = await request(app, 'GET', '/api/v1/docs/repos?category=software');
    expect(json(softwareFilter)).toEqual({ items: [] });

    const customResponse = await request(app, 'POST', '/api/v1/docs/repo-categories', {
      name: '实验室 文档',
      color: '#ABCDEF',
      sortOrder: 5,
    });
    expect(customResponse.statusCode).toBe(201);
    const custom = json(customResponse) as unknown as RepoCategoryView;
    expect(custom).toMatchObject({ slug: '实验室 文档', color: '#ABCDEF', sortOrder: 5 });

    const moved = await request(app, 'PATCH', '/api/v1/docs/repos/handbook', {
      categoryId: custom.id,
    });
    expect(moved.statusCode).toBe(200);
    expect(json(moved)).toMatchObject({
      name: 'handbook',
      category: { id: custom.id, slug: '实验室 文档' },
    });

    const byCustom = json(
      await request(app, 'GET', `/api/v1/docs/repos?category=${encodeURIComponent('实验室 文档')}`),
    ) as unknown as DocRepoListResponse;
    expect(byCustom.items.map((repo) => repo.name)).toEqual(['handbook']);
    const researchAfterMove = await request(app, 'GET', '/api/v1/docs/repos?category=research');
    expect(json(researchAfterMove)).toEqual({ items: [] });

    const renamedCategory = await request(
      app,
      'PATCH',
      `/api/v1/docs/repo-categories/${custom.id}`,
      { name: '实验室 笔记', color: '#ABCDEF', sortOrder: 1 },
    );
    expect(renamedCategory.statusCode).toBe(200);
    expect(json(renamedCategory)).toMatchObject({
      id: custom.id,
      slug: '实验室 笔记',
      name: '实验室 笔记',
    });

    const repoViewAfterRename = json(
      await request(app, 'GET', '/api/v1/docs/repos/handbook'),
    ) as unknown as DocRepoView;
    expect(repoViewAfterRename.category).toMatchObject({ id: custom.id, name: '实验室 笔记' });

    const duplicateCategory = await request(app, 'POST', '/api/v1/docs/repo-categories', {
      name: '实验室 笔记',
    });
    expect(duplicateCategory.statusCode).toBe(409);
    expect(errorOf(duplicateCategory).code).toBe('CATEGORY_ALREADY_EXISTS');

    const renameToDefault = await request(
      app,
      'PATCH',
      `/api/v1/docs/repo-categories/${custom.id}`,
      { name: '科研仓库' },
    );
    expect(renameToDefault.statusCode).toBe(409);
    expect(errorOf(renameToDefault).code).toBe('CATEGORY_ALREADY_EXISTS');

    const deletedCategoryResponse = await request(
      app,
      'DELETE',
      `/api/v1/docs/repo-categories/${custom.id}`,
    );
    expect(deletedCategoryResponse.statusCode).toBe(200);
    expect(json(deletedCategoryResponse)).toEqual({
      id: custom.id,
      deleted: true,
      clearedRepos: 1,
    } satisfies RepoCategoryDeleteResponse);

    const clearedRepo = json(
      await request(app, 'GET', '/api/v1/docs/repos/handbook'),
    ) as unknown as DocRepoView;
    expect(clearedRepo.category).toBeNull();

    const afterDeleteList = json(
      await request(app, 'GET', '/api/v1/docs/repo-categories'),
    ) as unknown as RepoCategoryListResponse;
    expect(afterDeleteList.items.some((category) => category.id === custom.id)).toBe(false);

    const tombstoneList = json(
      await request(app, 'GET', '/api/v1/docs/repo-categories?includeDeleted=true'),
    ) as unknown as RepoCategoryListResponse;
    expect(tombstoneList.items.find((category) => category.id === custom.id)?.deletedAt).toEqual(
      expect.any(Number),
    );

    const restoredCategoryResponse = await request(
      app,
      'POST',
      `/api/v1/docs/repo-categories/${custom.id}/restore`,
    );
    expect(restoredCategoryResponse.statusCode).toBe(200);
    expect(json(restoredCategoryResponse)).toMatchObject({
      id: custom.id,
      slug: '实验室 笔记',
      deletedAt: null,
      repoCount: 0,
    });

    const reassigned = await request(app, 'PATCH', '/api/v1/docs/repos/handbook', {
      categoryId: custom.id,
    });
    expect(reassigned.statusCode).toBe(200);
    expect(json(reassigned)).toMatchObject({
      name: 'handbook',
      category: { id: custom.id, repoCount: 1 },
    });

    const historyResponse = await request(
      app,
      'GET',
      '/api/v1/docs/taxonomy/history?repo=handbook&limit=200',
    );
    expect(historyResponse.statusCode).toBe(200);
    const history = json(historyResponse) as unknown as TaxonomyHistoryResponse;
    const actions = new Set(history.items.map((event) => event.action));
    for (const action of [
      'repo_added',
      'repo_category_assigned',
      'repo_category_cleared',
      'repo_tag_imported',
      'repo_tag_created',
      'repo_tag_updated',
      'repo_tag_deleted',
      'repo_tag_restored',
    ] as const) {
      expect(actions.has(action), action).toBe(true);
    }
    expect(history.items.every((event) => event.repoName === 'handbook')).toBe(true);
  });
});
