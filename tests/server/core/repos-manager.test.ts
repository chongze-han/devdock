import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { docRepos, docs, indexErrors } from '@server/core/db/index.js';
import { AppError, ConflictError, NotFoundError } from '@server/core/errors/index.js';
import { createDocRepoManager, getRepoDir, getRepoDocsPath } from '@server/core/repos/index.js';
import {
  closeRepoResources,
  commitAll,
  createManagerEnv,
  runGit,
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

function countDocs(env: ManagerEnv, name: string): number {
  return env.db.select({ id: docs.id }).from(docs).where(eq(docs.rootName, name)).all().length;
}

function countErrors(env: ManagerEnv, name: string): number {
  return env.db
    .select({ id: indexErrors.id })
    .from(indexErrors)
    .where(eq(indexErrors.rootName, name))
    .all().length;
}

function countFts(env: ManagerEnv, prefix: string): number {
  // FTS5 virtual tables do not support LIKE on UNINDEXED columns; read ids instead.
  const rows = env.handle.sqlite.prepare('SELECT doc_id FROM docs_fts').all() as Array<{
    doc_id?: unknown;
  }>;
  return rows.filter((row) => typeof row.doc_id === 'string' && row.doc_id.startsWith(prefix))
    .length;
}

function reposDir(env: ManagerEnv): string {
  return join(env.config.dataDir, 'repos');
}

function repoNames(env: ManagerEnv): string[] {
  return env.db
    .select({ name: docRepos.name })
    .from(docRepos)
    .all()
    .map((row) => row.name);
}

afterEach(async () => {
  await closeRepoResources();
});

describe('DocRepoManager.add (auto folder, root docs preferred)', () => {
  it('sparse-clones only docs, indexes it, persists the row and returns a full aggregated view', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('handbook');
    const head = runGit(['rev-parse', 'HEAD'], upstream);
    const view = await env.manager.add({ url: 'https://github.com/acme/handbook' });
    const repoDir = getRepoDir(env.config.dataDir, 'handbook');

    expect(view).toMatchObject({
      name: 'handbook',
      title: 'handbook',
      description: '',
      provider: 'github',
      host: 'github.com',
      owner: 'acme',
      repo: 'handbook',
      folder: 'docs',
      sourceUrl: 'https://github.com/acme/handbook',
      ref: null,
      addedAt: 1000,
      updatedAt: 1000,
      lastSyncedAt: 1000,
      lastCommit: head,
      syncError: null,
      category: null,
      autoRegisterTags: true,
    });
    expect(view.counts).toEqual({
      docs: 4,
      folders: 3,
      tags: 5,
    });
    expect(view.folders).toEqual([
      { path: 'sample', name: 'sample', parent: null, docCount: 1, directDocs: 1 },
      { path: 'sub', name: 'sub', parent: null, docCount: 2, directDocs: 1 },
      { path: 'sub/deep', name: 'deep', parent: 'sub', docCount: 1, directDocs: 1 },
    ]);
    expect(view.rootDocs).toBe(1);

    // Worktree only contains the selected docs folder (+ .git); the docs-internal hierarchy is kept.
    expect(readdirSync(repoDir).sort()).toEqual(['.git', 'docs']);
    expect(existsSync(join(repoDir, 'docs', 'a.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'deep', 'c.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sample', 's.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'CR-2026-001'))).toBe(false);
    expect(existsSync(join(repoDir, 'notes'))).toBe(false);

    expect(env.indexerState.calls).toEqual(['handbook']);
    const row = env.db.select().from(docRepos).where(eq(docRepos.name, 'handbook')).get();
    expect(row).toMatchObject({
      name: 'handbook',
      title: 'handbook',
      description: '',
      provider: 'github',
      host: 'github.com',
      owner: 'acme',
      repo: 'handbook',
      prefix: '',
      cloneUrl: 'https://github.com/acme/handbook.git',
      sourceUrl: 'https://github.com/acme/handbook',
      ref: null,
      folder: 'docs',
      addedAt: 1000,
      updatedAt: 1000,
      lastSyncedAt: 1000,
      lastCommit: head,
      syncError: null,
      categoryId: null,
      autoRegisterTags: true,
    });

    expect(env.manager.resolveDocsPath('handbook')).toBe(
      join(env.config.dataDir, 'repos', 'handbook', 'docs'),
    );
    expect(env.manager.listSourceRoots()).toEqual([
      { name: 'handbook', path: join(env.config.dataDir, 'repos', 'handbook', 'docs') },
    ]);
    expect(env.manager.get('handbook')).toEqual(view);
    expect(env.manager.getView('handbook')).toEqual(view);
    // List cards omit the detail-only file list.
    const { files: _viewFiles, ...viewCard } = view;
    expect(env.manager.list()).toEqual([viewCard]);
    expect(env.manager.list()[0]?.files).toBeUndefined();
    // No staging/discover directories are left behind.
    expect(readdirSync(reposDir(env))).toEqual(['handbook']);
  });

  it('honors explicit title/description and a URL folder hint with a fixed ref', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('handbook');
    const head = runGit(['rev-parse', 'HEAD'], upstream);
    const view = await env.manager.add({
      url: 'https://github.com/acme/handbook/tree/main/CR-2026-001/docs',
      title: 'My CR Docs',
      description: 'Research docs',
    });
    expect(view).toMatchObject({
      name: 'my-cr-docs',
      title: 'My CR Docs',
      description: 'Research docs',
      folder: 'CR-2026-001/docs',
      ref: 'main',
      sourceUrl: 'https://github.com/acme/handbook/tree/main/CR-2026-001/docs',
      lastCommit: head,
    });
    expect(view.counts).toMatchObject({
      docs: 2,
      folders: 1,
      tags: 3,
    });
    expect(view.folders).toEqual([
      { path: 'guide', name: 'guide', parent: null, docCount: 1, directDocs: 1 },
    ]);
    expect(view.rootDocs).toBe(1);

    const repoDir = getRepoDir(env.config.dataDir, 'my-cr-docs');
    expect(readdirSync(repoDir).sort()).toEqual(['.git', 'CR-2026-001']);
    expect(existsSync(join(repoDir, 'CR-2026-001', 'docs', 'index.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'CR-2026-001', 'docs', 'guide', 'overview.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'CR-2026-001', 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'docs'))).toBe(false);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(readdirSync(reposDir(env))).toEqual(['my-cr-docs']);
  });

  it('auto-selects a unique non-root docs candidate and derives title/name from it', async () => {
    const env = createManagerEnv({ now: 1000 });
    env.addUpstream('cr-only', {
      'README.md': '# Root\n',
      'CR-2026-001/docs/index.md': '# CR Index\n\ntags: cr\ncategory: research\n\ncr index\n',
      'CR-2026-001/src/code.ts': 'export const x = 1;\n',
    });
    const view = await env.manager.add({ url: 'https://github.com/acme/cr-only' });
    expect(view).toMatchObject({
      name: 'cr-2026-001',
      title: 'CR-2026-001',
      folder: 'CR-2026-001/docs',
      sourceUrl: 'https://github.com/acme/cr-only',
      ref: null,
    });
    expect(view.counts).toMatchObject({ docs: 1, folders: 0, tags: 1 });
    expect(view.folders).toEqual([]);
    expect(view.rootDocs).toBe(1);
    const repoDir = getRepoDir(env.config.dataDir, 'cr-2026-001');
    expect(existsSync(join(repoDir, 'CR-2026-001', 'docs', 'index.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'CR-2026-001', 'src'))).toBe(false);
    expect(readdirSync(repoDir).sort()).toEqual(['.git', 'CR-2026-001']);
  });

  it('allows an explicit folder that is not an auto-discovered candidate (docs/sample)', async () => {
    const env = createManagerEnv({ now: 1000 });
    env.addUpstream('handbook');
    const view = await env.manager.add({
      url: 'https://github.com/acme/handbook',
      folder: 'docs/sample',
    });
    expect(view).toMatchObject({
      name: 'sample',
      title: 'sample',
      folder: 'docs/sample',
      sourceUrl: 'https://github.com/acme/handbook',
    });
    expect(view.counts).toMatchObject({ docs: 1, folders: 0, tags: 1 });
    expect(view.rootDocs).toBe(1);
    const repoDir = getRepoDir(env.config.dataDir, 'sample');
    expect(existsSync(join(repoDir, 'docs', 'sample', 's.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'a.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'docs', 'sub'))).toBe(false);
  });
});

describe('DocRepoManager.add failure paths', () => {
  it('requires an explicit folder when multiple non-root candidates exist', async () => {
    const env = createManagerEnv();
    env.addUpstream('multi', {
      'a/docs/x.md': '# X\n\ntags: x\ncategory: other\n',
      'b/docs/y.md': '# Y\n\ntags: y\ncategory: other\n',
    });
    const error = await captureAppError(env.manager.add({ url: 'https://github.com/acme/multi' }));
    expect(error.status).toBe(400);
    expect(error.code).toBe('REPO_FOLDER_REQUIRED');
    const details = error.details as {
      candidates: Array<{ path: string; recommended: boolean }>;
    };
    expect(details.candidates.map((c) => [c.path, c.recommended])).toEqual([
      ['a/docs', false],
      ['b/docs', false],
    ]);
    expect(env.indexerState.calls).toEqual([]);
    expect(repoNames(env)).toEqual([]);
    expect(existsSync(reposDir(env)) ? readdirSync(reposDir(env)) : []).toEqual([]);
    expect(env.manager.list()).toEqual([]);

    // Explicit folder resolves the ambiguity.
    const view = await env.manager.add({
      url: 'https://github.com/acme/multi',
      folder: 'a/docs',
    });
    expect(view).toMatchObject({ name: 'a', title: 'a', folder: 'a/docs' });
    expect(view.counts.docs).toBe(1);
  });

  it('throws REPO_FOLDER_REQUIRED with an empty candidate list when no docs folder exists', async () => {
    const env = createManagerEnv();
    env.addUpstream('no-docs', {
      'README.md': '# Root\n',
      'src/other.md': '# Other\n',
    });
    const error = await captureAppError(
      env.manager.add({ url: 'https://github.com/acme/no-docs' }),
    );
    expect(error.status).toBe(400);
    expect(error.code).toBe('REPO_FOLDER_REQUIRED');
    expect(error.details).toEqual({ candidates: [] });
    expect(repoNames(env)).toEqual([]);
    const entries = existsSync(reposDir(env)) ? readdirSync(reposDir(env)) : [];
    expect(entries).toEqual([]);
  });

  it('cleans up the staging checkout when an explicit folder is missing or has no markdown', async () => {
    const env = createManagerEnv();
    env.addUpstream('handbook');
    const missing = await captureAppError(
      env.manager.add({
        url: 'https://github.com/acme/handbook',
        folder: 'docs/does-not-exist',
      }),
    );
    expect(missing.status).toBe(400);
    expect(missing.code).toBe('REPO_FOLDER_NOT_FOUND');
    expect(missing.details).toMatchObject({ folder: 'docs/does-not-exist' });
    expect(env.indexerState.calls).toEqual([]);
    expect(repoNames(env)).toEqual([]);
    expect(countDocs(env, 'handbook')).toBe(0);
    expect(existsSync(reposDir(env)) ? readdirSync(reposDir(env)) : []).toEqual([]);

    const empty = await captureAppError(
      env.manager.add({
        url: 'https://github.com/acme/handbook',
        folder: 'empty-docs/docs',
      }),
    );
    expect(empty.status).toBe(400);
    expect(empty.code).toBe('REPO_FOLDER_NOT_FOUND');
    expect(empty.message).toMatch(/没有 Markdown 文档/);
    expect(env.indexerState.calls).toEqual([]);
    expect(repoNames(env)).toEqual([]);
    expect(existsSync(reposDir(env)) ? readdirSync(reposDir(env)) : []).toEqual([]);
  });

  it('rejects invalid folder characters before touching git or disk', async () => {
    const env = createManagerEnv();
    env.addUpstream('handbook');
    const error = await captureAppError(
      env.manager.add({ url: 'https://github.com/acme/handbook', folder: '../secret' }),
    );
    expect(error.status).toBe(400);
    expect(error.code).toBe('REPO_INVALID_FOLDER');
    expect(env.gitCalls).toEqual([]);
    expect(repoNames(env)).toEqual([]);
    expect(existsSync(reposDir(env))).toBe(false);
  });

  it('rejects duplicate (cloneUrl, folder, ref) additions with 409 REPO_ALREADY_EXISTS', async () => {
    const env = createManagerEnv();
    env.addUpstream('handbook');
    const first = await env.manager.add({ url: 'https://github.com/acme/handbook' });
    expect(first.name).toBe('handbook');
    const duplicate = await captureAppError(
      env.manager.add({ url: 'https://github.com/acme/handbook' }),
    );
    expect(duplicate).toBeInstanceOf(ConflictError);
    expect(duplicate.status).toBe(409);
    expect(duplicate.code).toBe('REPO_ALREADY_EXISTS');
    expect(duplicate.details).toMatchObject({ name: 'handbook' });
    expect(env.indexerState.calls).toEqual(['handbook']);
    expect(repoNames(env)).toEqual(['handbook']);
    expect(readdirSync(reposDir(env))).toEqual(['handbook']);

    // Different repo claiming the same title gets a -2 suffix.
    env.addUpstream('handbook-fork');
    env.setNow(1500);
    const fork = await env.manager.add({
      url: 'https://github.com/acme/handbook-fork',
      title: 'handbook',
    });
    expect(fork).toMatchObject({ name: 'handbook-2', title: 'handbook', repo: 'handbook-fork' });
    expect(env.manager.list().map((view) => view.name)).toEqual(['handbook-2', 'handbook']);
  });

  it('avoids existing directories and falls back to the repo slug for Chinese titles', async () => {
    const env = createManagerEnv();
    mkdirSync(join(reposDir(env), 'handbook'), { recursive: true });
    writeFileSync(join(reposDir(env), 'handbook', 'keep.txt'), 'existing data\n', 'utf8');
    env.addUpstream('handbook');
    const view = await env.manager.add({ url: 'https://github.com/acme/handbook' });
    expect(view.name).toBe('handbook-2');
    expect(readFileSync(join(reposDir(env), 'handbook', 'keep.txt'), 'utf8')).toBe(
      'existing data\n',
    );
    expect(existsSync(join(reposDir(env), 'handbook-2', 'docs', 'a.md'))).toBe(true);

    env.addUpstream('chinese-repo');
    const chinese = await env.manager.add({
      url: 'https://github.com/acme/chinese-repo',
      title: '我的手册',
    });
    expect(chinese).toMatchObject({ name: 'chinese-repo', title: '我的手册' });
  });

  it('rolls back DB rows, docs/index_errors and the checkout when reindexing fails', async () => {
    const env = createManagerEnv();
    env.addUpstream('handbook');
    env.indexerState.fail = new Error('simulated index failure');
    env.indexerState.failMutates = true;
    const error = await captureAppError(
      env.manager.add({ url: 'https://github.com/acme/handbook' }),
    );
    expect(error.status).toBe(500);
    expect(error.code).toBe('REPO_INDEX_FAILED');
    expect(error.message).toContain('simulated index failure');
    expect(error.message).toContain('回滚');
    expect(repoNames(env)).toEqual([]);
    expect(env.manager.list()).toEqual([]);
    expect(countFts(env, 'handbook/')).toBe(0);
    expect(
      env.handle.sqlite
        .prepare("SELECT COUNT(*) AS count FROM repo_tags WHERE repo_name = 'handbook'")
        .get(),
    ).toEqual({ count: 0 });
    expect(
      env.handle.sqlite
        .prepare("SELECT COUNT(*) AS count FROM taxonomy_events WHERE repo_name = 'handbook'")
        .get(),
    ).toEqual({ count: 0 });
    expect(existsSync(getRepoDir(env.config.dataDir, 'handbook'))).toBe(false);
    expect(existsSync(reposDir(env)) ? readdirSync(reposDir(env)) : []).toEqual([]);

    // A later retry succeeds cleanly once indexing works again.
    env.indexerState.fail = undefined;
    env.indexerState.failMutates = false;
    const view = await env.manager.add({ url: 'https://github.com/acme/handbook' });
    expect(view.name).toBe('handbook');
    expect(view.counts.docs).toBe(4);
    expect(env.indexerState.calls).toEqual(['handbook', 'handbook']);
  });
});

describe('DocRepoManager.sync', () => {
  it('fetches and resets, updates metadata and reindexes (modify/add/delete reflected)', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('handbook');
    const firstCommit = runGit(['rev-parse', 'HEAD'], upstream);
    await env.manager.add({ url: 'https://github.com/acme/handbook' });

    writeTree(upstream, {
      'docs/a.md': '# Alpha\n\ntags: alpha, shared, updated\ncategory: research\n\nupdated alpha\n',
      'docs/new.md': '# New\n\ntags: new\ncategory: course\n\nnew doc\n',
      'src/other.md': '# Other changed\n',
    });
    rmSync(join(upstream, 'docs', 'sub', 'b.md'));
    const secondCommit = commitAll(upstream, 'update docs');
    env.setNow(2000);

    const result = await env.manager.sync('handbook');
    expect(result.repo).toMatchObject({
      name: 'handbook',
      addedAt: 1000,
      updatedAt: 2000,
      lastSyncedAt: 2000,
      lastCommit: secondCommit,
      syncError: null,
    });
    expect(result.repo.counts).toEqual({
      docs: 4,
      folders: 3,
      tags: 7,
    });
    expect(
      result.repo.folders.map((folder) => [folder.path, folder.docCount, folder.directDocs]),
    ).toEqual([
      ['sample', 1, 1],
      ['sub', 1, 0],
      ['sub/deep', 1, 1],
    ]);
    expect(result.repo.rootDocs).toBe(2);
    expect(result.reindex).toMatchObject({ indexed: 4, total: 4, errors: [], removed: 4 });
    expect(env.indexerState.calls).toEqual(['handbook', 'handbook']);

    const repoDir = getRepoDir(env.config.dataDir, 'handbook');
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('updated alpha');
    expect(existsSync(join(repoDir, 'docs', 'new.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'b.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'deep', 'c.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(false);
    expect(firstCommit).not.toBe(secondCommit);

    // No upstream change: metadata refresh still happens, history stays at the same commit.
    env.setNow(2500);
    const again = await env.manager.sync('handbook');
    expect(again.repo).toMatchObject({
      lastCommit: secondCommit,
      lastSyncedAt: 2500,
      updatedAt: 2500,
      syncError: null,
    });
    expect(again.reindex).toMatchObject({ indexed: 4, total: 4, errors: [] });
  });

  it('records syncError and keeps indexed data when the upstream folder disappears, then recovers', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('handbook');
    const firstCommit = runGit(['rev-parse', 'HEAD'], upstream);
    await env.manager.add({ url: 'https://github.com/acme/handbook' });

    rmSync(join(upstream, 'docs'), { recursive: true, force: true });
    commitAll(upstream, 'remove docs');
    env.setNow(2000);
    const error = await captureAppError(env.manager.sync('handbook'));
    expect(error.status).toBe(409);
    expect(error.code).toBe('REPO_FOLDER_NOT_FOUND');
    expect(error.message).toMatch(/同步后的仓库中不存在目录 docs/);
    expect(env.indexerState.calls).toEqual(['handbook']);
    expect(countDocs(env, 'handbook')).toBe(4);
    const failedView = env.manager.get('handbook');
    expect(failedView).toMatchObject({
      lastSyncedAt: 1000,
      lastCommit: firstCommit,
      updatedAt: 1000,
    });
    expect(failedView?.syncError).toBeTruthy();
    expect(failedView?.syncError).toContain('docs');
    expect(failedView?.counts.docs).toBe(4);

    writeTree(upstream, {
      'docs/restored.md': '# Restored\n\ntags: restored\ncategory: other\n\nrestored\n',
    });
    const thirdCommit = commitAll(upstream, 'restore docs');
    env.setNow(3000);
    const recovered = await env.manager.sync('handbook');
    expect(recovered.repo).toMatchObject({
      lastCommit: thirdCommit,
      lastSyncedAt: 3000,
      updatedAt: 3000,
      syncError: null,
    });
    expect(recovered.repo.counts.docs).toBe(1);
    expect(recovered.repo.folders).toEqual([]);
    expect(recovered.repo.rootDocs).toBe(1);
    expect(recovered.reindex).toMatchObject({ indexed: 1, total: 1, errors: [] });
    expect(env.indexerState.calls).toEqual(['handbook', 'handbook']);
    expect(
      existsSync(join(getRepoDir(env.config.dataDir, 'handbook'), 'docs', 'restored.md')),
    ).toBe(true);
  });

  it('follows fixed branch refs and treats ref as part of the duplicate key', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('feature-repo');
    runGit(['checkout', '-q', '-b', 'feature'], upstream);
    writeTree(upstream, {
      'docs/a.md': '# Feature A\n\ntags: feature\ncategory: research\n\nfeature v1\n',
    });
    const featureV1 = commitAll(upstream, 'feature v1');
    runGit(['checkout', '-q', 'main'], upstream);

    const added = await env.manager.add({
      url: 'https://github.com/acme/feature-repo/tree/feature/docs',
    });
    expect(added).toMatchObject({
      name: 'feature-repo',
      title: 'feature-repo',
      ref: 'feature',
      folder: 'docs',
      lastCommit: featureV1,
      sourceUrl: 'https://github.com/acme/feature-repo/tree/feature/docs',
    });
    expect(
      readFileSync(join(getRepoDir(env.config.dataDir, 'feature-repo'), 'docs', 'a.md'), 'utf8'),
    ).toContain('feature v1');

    // Same URL+ref+folder again conflicts.
    const dup = await captureAppError(
      env.manager.add({ url: 'https://github.com/acme/feature-repo/tree/feature/docs' }),
    );
    expect(dup.code).toBe('REPO_ALREADY_EXISTS');
    // Same repo+folder but a different ref is a separate source and gets -2.
    const mainAdd = await env.manager.add({ url: 'https://github.com/acme/feature-repo' });
    expect(mainAdd).toMatchObject({ name: 'feature-repo-2', ref: null, folder: 'docs' });

    // Main moving must not affect the fixed-ref source.
    writeTree(upstream, {
      'docs/a.md': '# Main A\n\ntags: main\ncategory: other\n\nmain branch\n',
    });
    commitAll(upstream, 'main moves');
    env.setNow(2000);
    const unchanged = await env.manager.sync('feature-repo');
    expect(unchanged.repo.lastCommit).toBe(featureV1);
    expect(
      readFileSync(join(getRepoDir(env.config.dataDir, 'feature-repo'), 'docs', 'a.md'), 'utf8'),
    ).toContain('feature v1');

    runGit(['checkout', '-q', 'feature'], upstream);
    writeTree(upstream, {
      'docs/a.md': '# Feature A\n\ntags: feature\ncategory: research\n\nfeature v2\n',
    });
    const featureV2 = commitAll(upstream, 'feature v2');
    runGit(['checkout', '-q', 'main'], upstream);
    env.setNow(3000);
    const updated = await env.manager.sync('feature-repo');
    expect(updated.repo.lastCommit).toBe(featureV2);
    expect(
      readFileSync(join(getRepoDir(env.config.dataDir, 'feature-repo'), 'docs', 'a.md'), 'utf8'),
    ).toContain('feature v2');
  });

  it('throws 404 REPO_NOT_FOUND for an unknown repo and records REPO_DIR_MISSING when the checkout is gone', async () => {
    const env = createManagerEnv({ now: 1000 });
    const missing = await captureAppError(env.manager.sync('nope'));
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(missing.status).toBe(404);
    expect(missing.code).toBe('REPO_NOT_FOUND');
    expect(missing.details).toEqual({ name: 'nope' });
    expect(env.indexerState.calls).toEqual([]);

    env.addUpstream('handbook');
    await env.manager.add({ url: 'https://github.com/acme/handbook' });
    rmSync(getRepoDir(env.config.dataDir, 'handbook'), { recursive: true, force: true });
    env.setNow(2000);
    const dirError = await captureAppError(env.manager.sync('handbook'));
    expect(dirError.status).toBe(409);
    expect(dirError.code).toBe('REPO_DIR_MISSING');
    expect(dirError.message).toContain('本地仓库目录不存在');
    const view = env.manager.get('handbook');
    expect(view?.syncError).toBeTruthy();
    expect(view?.syncError).toContain('本地仓库目录不存在');
    expect(view?.lastSyncedAt).toBe(1000);
    expect(view?.counts.docs).toBe(4);
    expect(env.indexerState.calls).toEqual(['handbook']);
  });

  it('maps fetch failures to 502 REPO_SYNC_FAILED with syncError and no data loss', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('handbook');
    await env.manager.add({ url: 'https://github.com/acme/handbook' });
    rmSync(upstream, { recursive: true, force: true });
    env.setNow(2000);
    const error = await captureAppError(env.manager.sync('handbook'));
    expect(error.status).toBe(502);
    expect(error.code).toBe('REPO_SYNC_FAILED');
    expect(error.message).toMatch(/git 拉取仓库更新失败/);
    expect((error.details as { hint?: string }).hint).toBeTruthy();
    const view = env.manager.get('handbook');
    expect(view?.syncError).toBeTruthy();
    expect(view?.lastSyncedAt).toBe(1000);
    expect(view?.counts.docs).toBe(4);
    expect(env.indexerState.calls).toEqual(['handbook']);
    expect(countDocs(env, 'handbook')).toBe(4);
  });

  it('updates syncError when reindexing after a git sync fails, then clears it on the next success', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('handbook');
    await env.manager.add({ url: 'https://github.com/acme/handbook' });
    writeTree(upstream, {
      'docs/a.md': '# Alpha\n\ntags: alpha\ncategory: research\n\nchanged alpha\n',
    });
    const secondCommit = commitAll(upstream, 'change docs');

    env.indexerState.fail = new Error('simulated sync index failure');
    env.indexerState.failMutates = false;
    env.setNow(2000);
    const error = await captureAppError(env.manager.sync('handbook'));
    expect(error.status).toBe(500);
    expect(error.code).toBe('REPO_INDEX_FAILED');
    expect(error.message).toContain('simulated sync index failure');
    const failed = env.manager.get('handbook');
    expect(failed).toMatchObject({
      lastCommit: secondCommit,
      lastSyncedAt: 2000,
      updatedAt: 2000,
    });
    expect(failed?.syncError).toContain('simulated sync index failure');
    // Old indexed docs remain until a successful reindex.
    expect(failed?.counts.docs).toBe(4);
    expect(env.indexerState.calls).toEqual(['handbook', 'handbook']);

    env.indexerState.fail = undefined;
    env.setNow(3000);
    const recovered = await env.manager.sync('handbook');
    expect(recovered.repo.syncError).toBeNull();
    expect(recovered.repo.lastSyncedAt).toBe(3000);
    expect(recovered.repo.counts.docs).toBe(4);
    expect(recovered.repo.rootDocs).toBe(1);
    expect(env.indexerState.calls).toEqual(['handbook', 'handbook', 'handbook']);
  });
});

describe('DocRepoManager.remove', () => {
  it('deletes docs, FTS rows, index_errors and doc_repos in one transaction, then removes the checkout', async () => {
    const env = createManagerEnv({ now: 1000 });
    env.addUpstream('handbook');
    await env.manager.add({ url: 'https://github.com/acme/handbook' });
    // Unrelated root rows must survive a remove of handbook.
    env.db
      .insert(indexErrors)
      .values([
        {
          id: 'handbook/broken.md',
          rootName: 'handbook',
          relPath: 'broken.md',
          error: 'parse failed',
          failedAt: 900,
        },
        {
          id: 'other/keep.md',
          rootName: 'other',
          relPath: 'keep.md',
          error: 'keep me',
          failedAt: 900,
        },
      ])
      .run();
    expect(countDocs(env, 'handbook')).toBe(4);
    expect(countFts(env, 'handbook/')).toBe(4);
    expect(countErrors(env, 'handbook')).toBe(1);

    const result = await env.manager.remove('handbook');
    expect(result).toEqual({ name: 'handbook', deleted: true, removedDocs: 4 });
    expect(countDocs(env, 'handbook')).toBe(0);
    expect(countFts(env, 'handbook/')).toBe(0);
    expect(countErrors(env, 'handbook')).toBe(0);
    expect(countErrors(env, 'other')).toBe(1);
    expect(repoNames(env)).toEqual([]);
    expect(existsSync(getRepoDir(env.config.dataDir, 'handbook'))).toBe(false);
    expect(env.manager.get('handbook')).toBeUndefined();
    expect(env.manager.list()).toEqual([]);
    expect(env.manager.listSourceRoots()).toEqual([]);
    expect(env.indexerState.calls).toEqual(['handbook']);
    // Repo tags and audit history are preserved after removal.
    expect(
      env.handle.sqlite
        .prepare("SELECT COUNT(*) AS count FROM repo_tags WHERE repo_name = 'handbook'")
        .get(),
    ).toEqual({ count: 5 });
    const history = env.manager.history('handbook');
    expect(history[0]).toMatchObject({ action: 'repo_removed', repoName: 'handbook' });
    const removedDetails = history[0]!.details as {
      removedDocs?: number;
      tags?: Array<{ name?: string }>;
    };
    expect(removedDetails.removedDocs).toBe(4);
    expect(removedDetails.tags).toHaveLength(5);

    const again = await captureAppError(env.manager.remove('handbook'));
    expect(again).toBeInstanceOf(NotFoundError);
    expect(again.status).toBe(404);
    expect(again.code).toBe('REPO_NOT_FOUND');
  });
});

describe('DocRepoManager listing, ordering and lookups', () => {
  it('lists newest first, supports get/getView/requireView/resolveDocsPath/listSourceRoots', async () => {
    const env = createManagerEnv({ now: 1000 });
    env.addUpstream('handbook');
    env.addUpstream('cr-only', {
      'CR-2026-001/docs/index.md': '# CR Index\n\ntags: cr\ncategory: research\n\ncr index\n',
    });
    const first = await env.manager.add({ url: 'https://github.com/acme/handbook' });
    env.setNow(2000);
    const second = await env.manager.add({ url: 'https://github.com/acme/cr-only' });
    expect(first.addedAt).toBe(1000);
    expect(second.addedAt).toBe(2000);

    const listed = env.manager.list();
    expect(listed.map((view) => view.name)).toEqual(['cr-2026-001', 'handbook']);
    const { files: _secondFiles, ...secondCard } = second;
    const { files: _firstFiles, ...firstCard } = first;
    expect(listed).toEqual([secondCard, firstCard]);
    expect(env.manager.get('handbook')).toEqual(first);
    expect(env.manager.getView('handbook')).toEqual(first);
    expect(env.manager.requireView('cr-2026-001')).toEqual(second);
    expect(env.manager.get('nope')).toBeUndefined();
    expect(env.manager.getView('nope')).toBeUndefined();
    const missing = await captureAppError(
      Promise.resolve().then(() => env.manager.requireView('nope')),
    );
    expect(missing.status).toBe(404);
    expect(missing.code).toBe('REPO_NOT_FOUND');
    const missingPath = await captureAppError(
      Promise.resolve().then(() => env.manager.resolveDocsPath('nope')),
    );
    expect(missingPath.status).toBe(404);
    expect(missingPath.code).toBe('REPO_NOT_FOUND');

    expect(env.manager.resolveDocsPath('handbook')).toBe(
      getRepoDocsPath(env.config.dataDir, 'handbook', 'docs'),
    );
    expect(env.manager.listSourceRoots()).toEqual([
      {
        name: 'cr-2026-001',
        path: getRepoDocsPath(env.config.dataDir, 'cr-2026-001', 'CR-2026-001/docs'),
      },
      { name: 'handbook', path: getRepoDocsPath(env.config.dataDir, 'handbook', 'docs') },
    ]);

    // listSourceRoots keeps returning the configured root even when the checkout is gone.
    rmSync(getRepoDir(env.config.dataDir, 'cr-2026-001'), { recursive: true, force: true });
    expect(env.manager.listSourceRoots().map((root) => root.name)).toEqual([
      'cr-2026-001',
      'handbook',
    ]);
    expect(env.manager.get('cr-2026-001')?.counts.docs).toBe(1);
  });

  it('works without an indexer: add succeeds with zero counts and sync returns an empty reindex response', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('handbook');
    const noIndexer = createDocRepoManager({
      config: env.config,
      db: env.db,
      git: env.git,
      now: () => env.clock.now,
    });
    const view = await noIndexer.add({ url: 'https://github.com/acme/handbook' });
    expect(view.counts).toEqual({
      docs: 0,
      folders: 0,
      tags: 0,
    });
    expect(view.folders).toEqual([]);
    expect(view.rootDocs).toBe(0);
    expect(view.lastCommit).toBe(runGit(['rev-parse', 'HEAD'], upstream));
    expect(env.indexerState.calls).toEqual([]);
    expect(countDocs(env, 'handbook')).toBe(0);

    writeTree(upstream, { 'docs/new.md': '# New\n\ntags: new\ncategory: other\n\nnew\n' });
    const newCommit = commitAll(upstream, 'new doc');
    env.setNow(2000);
    const synced = await noIndexer.sync('handbook');
    expect(synced.repo.lastCommit).toBe(newCommit);
    expect(synced.repo.syncError).toBeNull();
    expect(synced.reindex).toEqual({
      indexed: 0,
      unchanged: 0,
      removed: 0,
      errors: [],
      total: 0,
      durationMs: 0,
      completedAt: 2000,
    });
  });
});
