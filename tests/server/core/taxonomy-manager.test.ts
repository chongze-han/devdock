import { afterEach, describe, expect, it } from 'vitest';
import { AppError, ConflictError, NotFoundError } from '@server/core/errors/index.js';
import {
  closeRepoResources,
  commitAll,
  createManagerEnv,
  writeTree,
  type ManagerEnv,
} from './repos-fixtures.js';

async function captureAppError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('expected an AppError');
}

function docTags(env: ManagerEnv, id: string): { tags: string[]; rawTags: string[] } {
  const row = env.handle.sqlite.prepare('SELECT tags, raw_tags FROM docs WHERE id = ?').get(id) as {
    tags: string;
    raw_tags: string;
  };
  return {
    tags: JSON.parse(row.tags) as string[],
    rawTags: JSON.parse(row.raw_tags) as string[],
  };
}

afterEach(async () => {
  await closeRepoResources();
});

describe('repo category dictionary', () => {
  it('seeds defaults and supports create/update/delete/restore with conflicts and events', async () => {
    const env = createManagerEnv({ now: 1000 });
    const initial = env.manager.listCategories();
    expect(
      initial.map((category) => [
        category.id,
        category.slug,
        category.name,
        category.color,
        category.sortOrder,
        category.repoCount,
        category.deletedAt,
      ]),
    ).toEqual([
      ['repo-cat-research', 'research', '科研仓库', '#0969da', 0, 0, null],
      ['repo-cat-software', 'software', '软件仓库', '#8250df', 1, 0, null],
      ['repo-cat-course', 'course', '课程笔记仓库', '#1a7f37', 2, 0, null],
    ]);

    const created = env.manager.createCategory({
      name: ' 实验室 文档 ',
      color: '#ABCDEF',
      sortOrder: 5,
    });
    expect(created).toMatchObject({
      slug: '实验室 文档',
      name: '实验室 文档',
      color: '#ABCDEF',
      sortOrder: 5,
      repoCount: 0,
      deletedAt: null,
    });
    expect(created.id).toMatch(/^repo-cat-/);
    expect(env.manager.listCategories()).toHaveLength(4);

    const conflict = await captureAppError(
      Promise.resolve().then(() => env.manager.createCategory({ name: '实验室   文档' })),
    );
    expect(conflict).toBeInstanceOf(ConflictError);
    expect(conflict.code).toBe('CATEGORY_ALREADY_EXISTS');
    expect((conflict.details as { deletedAt?: unknown }).deletedAt).toBeNull();

    expect(() => env.manager.createCategory({ name: 'bad,name' })).toThrow();
    expect(() => env.manager.createCategory({ name: 'ok', color: 'blue' })).toThrow();

    const updated = env.manager.updateCategoryDef(created.id, {
      name: '实验室 笔记',
      color: null,
      sortOrder: 1,
    });
    expect(updated).toMatchObject({
      id: created.id,
      slug: '实验室 笔记',
      name: '实验室 笔记',
      color: null,
      sortOrder: 1,
    });
    const renameConflict = await captureAppError(
      Promise.resolve().then(() => env.manager.updateCategoryDef(created.id, { name: '科研仓库' })),
    );
    expect(renameConflict).toBeInstanceOf(ConflictError);
    expect(renameConflict.code).toBe('CATEGORY_ALREADY_EXISTS');

    const missing = await captureAppError(
      Promise.resolve().then(() => env.manager.updateCategoryDef('nope', { name: 'x' })),
    );
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(missing.code).toBe('CATEGORY_NOT_FOUND');

    const deleted = env.manager.deleteCategory(created.id);
    expect(deleted).toEqual({ id: created.id, deleted: true, clearedRepos: 0 });
    expect(env.manager.listCategories().some((category) => category.id === created.id)).toBe(false);
    const tombstone = env.manager
      .listCategories({ includeDeleted: true })
      .find((category) => category.id === created.id)!;
    expect(tombstone.deletedAt).toBe(1000);

    const recreate = await captureAppError(
      Promise.resolve().then(() => env.manager.createCategory({ name: '实验室 笔记' })),
    );
    expect(recreate).toBeInstanceOf(ConflictError);
    expect((recreate.details as { deletedAt?: unknown }).deletedAt).toBe(1000);

    const updateDeleted = await captureAppError(
      Promise.resolve().then(() => env.manager.updateCategoryDef(created.id, { name: 'x' })),
    );
    expect(updateDeleted.code).toBe('CATEGORY_NOT_FOUND');
    const restored = env.manager.restoreCategory(created.id);
    expect(restored).toMatchObject({
      id: created.id,
      slug: '实验室 笔记',
      deletedAt: null,
      repoCount: 0,
    });
    expect(env.manager.restoreCategory(created.id)).toEqual(restored);
    const actions = env.manager.history().map((event) => event.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'repo_category_created',
        'repo_category_updated',
        'repo_category_deleted',
        'repo_category_restored',
      ]),
    );
    expect(env.manager.history()[0]).toMatchObject({ action: 'repo_category_restored' });
  });

  it('assigns/filters/clears repository categories and rejects missing or deleted ids', async () => {
    const env = createManagerEnv({ now: 1000 });
    const research = env.manager.listCategories().find((category) => category.slug === 'research')!;
    const software = env.manager.listCategories().find((category) => category.slug === 'software')!;
    env.addUpstream('handbook');
    const view = await env.manager.add({
      url: 'https://github.com/acme/handbook',
      categoryId: research.id,
    });
    expect(view.category).toEqual({ ...research, repoCount: 1 });
    expect(view.autoRegisterTags).toBe(true);
    expect(view.counts.tags).toBe(5);
    expect(env.manager.list({ category: 'research' }).map((repo) => repo.name)).toEqual([
      'handbook',
    ]);
    expect(env.manager.list({ category: 'software' })).toEqual([]);
    expect(
      env.manager.listCategories().find((category) => category.id === research.id),
    ).toMatchObject({ repoCount: 1 });
    expect(env.manager.history('handbook').map((event) => event.action)).toEqual(
      expect.arrayContaining(['repo_added', 'repo_category_assigned']),
    );

    env.setNow(2000);
    const moved = env.manager.updateCategory('handbook', software.id);
    expect(moved.category).toMatchObject({ id: software.id, slug: 'software', repoCount: 1 });
    expect(env.manager.list({ category: 'research' })).toEqual([]);
    expect(env.manager.list({ category: 'software' }).map((repo) => repo.name)).toEqual([
      'handbook',
    ]);

    env.setNow(3000);
    const cleared = env.manager.updateCategory('handbook', null);
    expect(cleared.category).toBeNull();
    expect(env.manager.list({ category: 'software' })).toEqual([]);
    expect(env.manager.history('handbook')[0]).toMatchObject({ action: 'repo_category_cleared' });

    const invalid = await captureAppError(
      Promise.resolve().then(() => env.manager.updateCategory('handbook', 'missing-cat')),
    );
    expect(invalid).toBeInstanceOf(NotFoundError);
    expect(invalid.code).toBe('CATEGORY_NOT_FOUND');

    const temporary = env.manager.createCategory({ name: '临时分类' });
    env.manager.deleteCategory(temporary.id);
    const deletedError = await captureAppError(
      Promise.resolve().then(() => env.manager.updateCategory('handbook', temporary.id)),
    );
    expect(deletedError.status).toBe(404);
    expect(deletedError.code).toBe('CATEGORY_NOT_FOUND');

    const gitCallsBefore = env.gitCalls.length;
    const addError = await captureAppError(
      env.manager.add({ url: 'https://github.com/acme/other', categoryId: 'missing' }),
    );
    expect(addError.status).toBe(404);
    expect(addError.code).toBe('CATEGORY_NOT_FOUND');
    expect(env.gitCalls.length).toBe(gitCallsBefore);
    expect(env.manager.list()).toHaveLength(1);
  });

  it('soft-deletes a category, clears repo assignments, records events and can restore it', async () => {
    const env = createManagerEnv({ now: 1000 });
    const research = env.manager.listCategories().find((category) => category.slug === 'research')!;
    env.addUpstream('handbook');
    await env.manager.add({ url: 'https://github.com/acme/handbook', categoryId: research.id });

    const deleted = env.manager.deleteCategory(research.id);
    expect(deleted).toEqual({ id: research.id, deleted: true, clearedRepos: 1 });
    expect(env.manager.get('handbook')!.category).toBeNull();
    expect(env.manager.listCategories().some((category) => category.id === research.id)).toBe(
      false,
    );
    const tombstone = env.manager
      .listCategories({ includeDeleted: true })
      .find((category) => category.id === research.id)!;
    expect(tombstone.deletedAt).toBe(1000);
    expect(tombstone.repoCount).toBe(0);

    const deletedEvent = env.manager
      .history()
      .find((event) => event.action === 'repo_category_deleted')!;
    expect(deletedEvent.details).toMatchObject({
      id: research.id,
      clearedRepos: 1,
      repos: ['handbook'],
    });
    expect(env.manager.history('handbook')[0]).toMatchObject({ action: 'repo_category_cleared' });

    const restored = env.manager.restoreCategory(research.id);
    expect(restored.deletedAt).toBeNull();
    expect(restored.repoCount).toBe(0);
    expect(env.manager.get('handbook')!.category).toBeNull();
    expect(env.manager.history()[0]).toMatchObject({ action: 'repo_category_restored' });
    expect(env.manager.deleteCategory(research.id)).toEqual({
      id: research.id,
      deleted: true,
      clearedRepos: 0,
    });
  });
});

describe('repo tag definitions', () => {
  it('discovers, creates, imports, renames, soft-deletes and restores tags with refresh', async () => {
    const env = createManagerEnv({ now: 1000 });
    env.addUpstream('notes', {
      'docs/a.md': '---\ntags: [AI, 科研]\n---\n# A\n\nbody a\n',
      'docs/b.md': '---\ntags: [AI, deep]\n---\n# B\n\nbody b\n',
    });
    const added = await env.manager.add({
      url: 'https://github.com/acme/notes',
      folder: 'docs',
      autoRegisterTags: false,
    });
    expect(added.autoRegisterTags).toBe(false);
    expect(added.counts.tags).toBe(0);
    expect(added.counts.docs).toBe(2);
    expect(docTags(env, 'notes/a.md')).toEqual({ tags: [], rawTags: ['AI', '科研'] });
    expect(docTags(env, 'notes/b.md')).toEqual({ tags: [], rawTags: ['AI', 'deep'] });
    expect(env.manager.discoverTags('notes').unknown).toEqual([
      { name: 'AI', slug: 'ai', docCount: 2 },
      { name: 'deep', slug: 'deep', docCount: 1 },
      { name: '科研', slug: '科研', docCount: 1 },
    ]);

    const ai = env.manager.createTag('notes', { name: 'AI', color: '#123456' });
    expect(ai).toMatchObject({
      repoName: 'notes',
      slug: 'ai',
      name: 'AI',
      color: '#123456',
      docCount: 2,
      deletedAt: null,
    });
    expect(env.manager.get('notes')!.counts.tags).toBe(1);
    expect(docTags(env, 'notes/a.md')).toEqual({ tags: ['AI'], rawTags: ['AI', '科研'] });
    expect(docTags(env, 'notes/b.md')).toEqual({ tags: ['AI'], rawTags: ['AI', 'deep'] });
    expect(env.manager.discoverTags('notes').unknown.map((item) => item.slug)).toEqual([
      'deep',
      '科研',
    ]);

    const conflict = await captureAppError(
      Promise.resolve().then(() => env.manager.createTag('notes', { name: ' ai ' })),
    );
    expect(conflict).toBeInstanceOf(ConflictError);
    expect(conflict.code).toBe('TAG_ALREADY_EXISTS');
    expect(conflict.details).toMatchObject({ deletedAt: null });

    const imported = env.manager.importTags('notes', {
      names: ['科研', 'deep', 'bad,name', 'AI', '新标签', '新标签'],
    });
    expect(imported.created.map((tag) => [tag.slug, tag.name, tag.docCount])).toEqual([
      ['科研', '科研', 1],
      ['deep', 'deep', 1],
      ['新标签', '新标签', 0],
    ]);
    expect(imported.skipped).toEqual([
      { name: 'bad,name', reason: 'invalid_name' },
      { name: 'AI', reason: 'already_exists' },
      { name: '新标签', reason: 'duplicate' },
    ]);
    expect(docTags(env, 'notes/a.md')).toEqual({
      tags: ['AI', '科研'],
      rawTags: ['AI', '科研'],
    });
    expect(docTags(env, 'notes/b.md')).toEqual({ tags: ['AI', 'deep'], rawTags: ['AI', 'deep'] });

    env.setNow(2000);
    const renamed = env.manager.updateTag('notes', ai.id, { name: 'ML', color: null });
    expect(renamed).toMatchObject({ slug: 'ml', name: 'ML', color: null, docCount: 0 });
    // Renaming changes the slug; refresh removes the old name from doc snapshots.
    expect(docTags(env, 'notes/a.md')).toEqual({ tags: ['科研'], rawTags: ['AI', '科研'] });
    expect(docTags(env, 'notes/b.md')).toEqual({ tags: ['deep'], rawTags: ['AI', 'deep'] });

    const renameConflict = await captureAppError(
      Promise.resolve().then(() => env.manager.updateTag('notes', renamed.id, { name: '科研' })),
    );
    expect(renameConflict).toBeInstanceOf(ConflictError);
    expect(renameConflict.code).toBe('TAG_ALREADY_EXISTS');

    const deep = env.manager.listTags('notes').find((tag) => tag.slug === 'deep')!;
    const deleted = env.manager.deleteTag('notes', deep.id);
    expect(deleted.deletedAt).toBe(2000);
    expect(deleted.docCount).toBe(0);
    expect(env.manager.listTags('notes').map((tag) => tag.slug)).not.toContain('deep');
    expect(
      env.manager.listTags('notes', { includeDeleted: true }).find((tag) => tag.id === deep.id)
        ?.deletedAt,
    ).toBe(2000);
    expect(docTags(env, 'notes/b.md')).toEqual({ tags: [], rawTags: ['AI', 'deep'] });

    const tombstoneConflict = await captureAppError(
      Promise.resolve().then(() => env.manager.createTag('notes', { name: 'deep' })),
    );
    expect(tombstoneConflict).toBeInstanceOf(ConflictError);
    expect(tombstoneConflict.code).toBe('TAG_ALREADY_EXISTS');
    expect(tombstoneConflict.details).toMatchObject({ deletedAt: 2000 });

    env.setNow(3000);
    const restored = env.manager.restoreTag('notes', deep.id);
    expect(restored).toMatchObject({ slug: 'deep', deletedAt: null, docCount: 1 });
    expect(docTags(env, 'notes/b.md')).toEqual({ tags: ['deep'], rawTags: ['AI', 'deep'] });

    const missing = await captureAppError(
      Promise.resolve().then(() => env.manager.deleteTag('notes', 'missing-tag')),
    );
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(missing.code).toBe('TAG_NOT_FOUND');

    const recent = env.manager.history('notes', 5);
    expect(recent).toHaveLength(5);
    expect(recent[0]).toMatchObject({ action: 'repo_tag_restored' });
    const actions = env.manager.history('notes', 50).map((event) => event.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'repo_added',
        'repo_tag_created',
        'repo_tag_imported',
        'repo_tag_updated',
        'repo_tag_deleted',
        'repo_tag_restored',
      ]),
    );
  });

  it('enforces per-repository tag and category limits', async () => {
    const env = createManagerEnv({ now: 1000 });
    const sqlite = env.handle.sqlite;
    sqlite
      .prepare(
        `INSERT INTO doc_repos
          (name, title, description, provider, host, owner, repo, prefix, clone_url, source_url, ref,
           folder, category_id, auto_register_tags, added_at, updated_at, last_synced_at, last_commit,
           sync_error)
         VALUES ('limit', 'Limit', '', 'github', 'github.com', 'acme', 'limit', '',
           'https://github.com/acme/limit.git', 'https://github.com/acme/limit', NULL, 'docs', NULL, 1,
           1000, 1000, NULL, NULL, NULL)`,
      )
      .run();
    const insertTag = sqlite.prepare(
      `INSERT INTO repo_tags
        (id, repo_name, slug, name, color, created_at, updated_at, deleted_at)
       VALUES (?, 'limit', ?, ?, NULL, 1000, 1000, ?)`,
    );
    sqlite.transaction(() => {
      for (let index = 0; index < 500; index += 1) {
        insertTag.run(`tag-${index}`, `tag-${index}`, `tag-${index}`, null);
      }
      insertTag.run('tag-deleted', 'tag-deleted', 'tag-deleted', 1000);
    })();

    const tagLimit = await captureAppError(
      Promise.resolve().then(() => env.manager.createTag('limit', { name: 'overflow' })),
    );
    expect(tagLimit.status).toBe(400);
    expect(tagLimit.code).toBe('TAG_LIMIT_EXCEEDED');
    const restoreTagLimit = await captureAppError(
      Promise.resolve().then(() => env.manager.restoreTag('limit', 'tag-deleted')),
    );
    expect(restoreTagLimit.status).toBe(400);
    expect(restoreTagLimit.code).toBe('TAG_LIMIT_EXCEEDED');

    const insertCategory = sqlite.prepare(
      `INSERT INTO repo_categories
        (id, slug, name, color, sort_order, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, NULL, 10, 1000, 1000, ?)`,
    );
    sqlite.transaction(() => {
      for (let index = 0; index < 97; index += 1) {
        insertCategory.run(`cat-${index}`, `cat-${index}`, `分类 ${index}`, null);
      }
      insertCategory.run('cat-deleted', 'cat-deleted', '已删分类', 1000);
    })();
    expect(env.manager.listCategories()).toHaveLength(100);
    const categoryLimit = await captureAppError(
      Promise.resolve().then(() => env.manager.createCategory({ name: 'overflow-category' })),
    );
    expect(categoryLimit.status).toBe(400);
    expect(categoryLimit.code).toBe('CATEGORY_LIMIT_EXCEEDED');
    const restoreCategoryLimit = await captureAppError(
      Promise.resolve().then(() => env.manager.restoreCategory('cat-deleted')),
    );
    expect(restoreCategoryLimit.status).toBe(400);
    expect(restoreCategoryLimit.code).toBe('CATEGORY_LIMIT_EXCEEDED');
  });

  it('does not auto-revive tombstones on sync while auto-registering genuinely new tags', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('handbook', {
      'docs/a.md': '---\ntags: [AI]\n---\n# A\n\nbody\n',
    });
    const added = await env.manager.add({ url: 'https://github.com/acme/handbook' });
    expect(added.counts.tags).toBe(1);
    const ai = env.manager.listTags('handbook')[0]!;
    expect(ai).toMatchObject({ slug: 'ai', name: 'AI', docCount: 1 });

    env.manager.deleteTag('handbook', ai.id);
    expect(env.manager.get('handbook')!.counts.tags).toBe(0);

    writeTree(upstream, {
      'docs/a.md': '---\ntags: [AI, fresh]\n---\n# A\n\nupdated body\n',
    });
    commitAll(upstream, 'update docs');
    env.setNow(2000);
    const synced = await env.manager.sync('handbook');
    expect(synced.repo.counts.tags).toBe(1);
    const active = env.manager.listTags('handbook');
    expect(active.map((tag) => [tag.slug, tag.name, tag.docCount])).toEqual([
      ['fresh', 'fresh', 1],
    ]);
    const tombstone = env.manager
      .listTags('handbook', { includeDeleted: true })
      .find((tag) => tag.id === ai.id)!;
    expect(tombstone.deletedAt).toBe(1000);
    expect(docTags(env, 'handbook/a.md')).toEqual({
      tags: ['fresh'],
      rawTags: ['AI', 'fresh'],
    });
    expect(env.manager.discoverTags('handbook').unknown).toEqual([]);
  });

  it('preserves retained tags and history when a failed re-add reuses the same name', async () => {
    const env = createManagerEnv({ now: 1000 });
    env.addUpstream('handbook', {
      'docs/a.md': '---\ntags: [AI]\n---\n# A\n\nbody\n',
    });
    const added = await env.manager.add({ url: 'https://github.com/acme/handbook' });
    expect(added.name).toBe('handbook');
    const tagsBefore = env.handle.sqlite
      .prepare('SELECT id, slug, name FROM repo_tags WHERE repo_name = ? ORDER BY slug')
      .all('handbook');
    expect(tagsBefore).toHaveLength(1);

    await env.manager.remove('handbook');
    expect(
      env.handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM repo_tags WHERE repo_name = ?')
        .get('handbook'),
    ).toEqual({ count: 1 });
    const eventsAfterRemove = env.manager.history('handbook');
    expect(eventsAfterRemove.some((event) => event.action === 'repo_removed')).toBe(true);
    expect(eventsAfterRemove.filter((event) => event.action === 'repo_added')).toHaveLength(1);

    env.indexerState.fail = new Error('index boom');
    const error = await captureAppError(
      env.manager.add({ url: 'https://github.com/acme/handbook' }),
    );
    expect(error.code).toBe('REPO_INDEX_FAILED');
    expect(env.manager.get('handbook')).toBeUndefined();

    // The failed attempt must roll back only its own rows: prior tag
    // definitions, the repo_removed event and the original repo_added event
    // remain, while the failed attempt's repo_added event is gone.
    expect(
      env.handle.sqlite
        .prepare('SELECT id, slug, name FROM repo_tags WHERE repo_name = ? ORDER BY slug')
        .all('handbook'),
    ).toEqual(tagsBefore);
    const eventsAfterFailure = env.manager.history('handbook');
    expect(eventsAfterFailure.some((event) => event.action === 'repo_removed')).toBe(true);
    expect(eventsAfterFailure.filter((event) => event.action === 'repo_added')).toHaveLength(1);
  });
});
