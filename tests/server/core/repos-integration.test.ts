import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { docs } from '@server/core/db/index.js';
import { createDocIndexer } from '@server/core/indexing/index.js';
import { createDocRepoManager, getRepoDir } from '@server/core/repos/index.js';
import { closeRepoResources, commitAll, createManagerEnv, writeTree } from './repos-fixtures.js';

afterEach(async () => {
  await closeRepoResources();
});

describe('DocRepoManager + real DocIndexer integration', () => {
  it('indexes a newly added repo, reindexes on sync and cleans up on remove', async () => {
    const env = createManagerEnv({ now: 1000 });
    const upstream = env.addUpstream('handbook');
    const realIndexer = createDocIndexer({
      config: env.config,
      db: env.db,
      now: () => env.clock.now,
    });
    const manager = createDocRepoManager({
      config: env.config,
      db: env.db,
      git: env.git,
      indexer: realIndexer,
      now: () => env.clock.now,
      timeoutMs: 30_000,
    });

    const view = await manager.add({ url: 'https://github.com/acme/handbook' });
    expect(view.counts.docs).toBe(4);
    expect(view.counts.folders).toBe(3);
    expect(view.counts.tags).toBe(5);
    expect(view.category).toBeNull();
    expect(view.autoRegisterTags).toBe(true);
    expect(view.rootDocs).toBe(1);
    expect(
      view.folders.map((folder) => [
        folder.path,
        folder.parent,
        folder.docCount,
        folder.directDocs,
      ]),
    ).toEqual([
      ['sample', null, 1, 1],
      ['sub', null, 2, 1],
      ['sub/deep', 'sub', 1, 1],
    ]);
    const rows = env.db
      .select({ id: docs.id, title: docs.title, tags: docs.tags, rawTags: docs.rawTags })
      .from(docs)
      .where(eq(docs.rootName, 'handbook'))
      .all();
    expect(rows.map((row) => row.id).sort()).toEqual([
      'handbook/a.md',
      'handbook/sample/s.md',
      'handbook/sub/b.md',
      'handbook/sub/deep/c.md',
    ]);
    expect(rows.find((row) => row.id === 'handbook/a.md')?.title).toBe('Alpha');
    expect(rows.find((row) => row.id === 'handbook/a.md')?.tags).toEqual(['alpha', 'shared']);
    expect(rows.find((row) => row.id === 'handbook/a.md')?.rawTags).toEqual(['alpha', 'shared']);
    expect(rows.find((row) => row.id === 'handbook/sub/deep/c.md')?.title).toBe('Gamma');

    // Sync: modify one file, add one, delete one — the real indexer follows.
    writeTree(upstream, {
      'docs/a.md': '# Alpha Updated\n\nupdated content\n',
      'docs/new.md': '# New Doc\n\nnew content\n',
    });
    rmSync(join(upstream, 'docs', 'sub', 'b.md'));
    const secondCommit = commitAll(upstream, 'update docs');
    env.setNow(2000);
    const synced = await manager.sync('handbook');
    expect(synced.repo).toMatchObject({
      lastCommit: secondCommit,
      lastSyncedAt: 2000,
      updatedAt: 2000,
      syncError: null,
    });
    expect(synced.repo.counts.docs).toBe(4);
    expect(synced.repo.rootDocs).toBe(2);
    expect(synced.repo.folders.map((folder) => [folder.path, folder.docCount])).toEqual([
      ['sample', 1],
      ['sub', 1],
      ['sub/deep', 1],
    ]);
    expect(synced.reindex).toMatchObject({ total: 4, removed: 1, errors: [] });
    expect(synced.reindex.indexed).toBeGreaterThanOrEqual(1);
    const after = env.db
      .select({ id: docs.id, title: docs.title })
      .from(docs)
      .where(eq(docs.rootName, 'handbook'))
      .all();
    expect(after.map((row) => row.id).sort()).toEqual([
      'handbook/a.md',
      'handbook/new.md',
      'handbook/sample/s.md',
      'handbook/sub/deep/c.md',
    ]);
    expect(after.find((row) => row.id === 'handbook/a.md')?.title).toBe('Alpha Updated');
    expect(after.find((row) => row.id === 'handbook/new.md')?.title).toBe('New Doc');

    const removed = await manager.remove('handbook');
    expect(removed).toEqual({ name: 'handbook', deleted: true, removedDocs: 4 });
    expect(env.db.select({ id: docs.id }).from(docs).all()).toEqual([]);
    expect(
      env.handle.sqlite
        .prepare("SELECT COUNT(*) AS count FROM repo_tags WHERE repo_name = 'handbook'")
        .get(),
    ).toEqual({ count: 5 });
    expect(manager.history('handbook')[0]).toMatchObject({ action: 'repo_removed' });
    expect(
      env.db.select({ id: docs.id }).from(docs).where(eq(docs.rootName, 'handbook')).all(),
    ).toEqual([]);
    expect(manager.get('handbook')).toBeUndefined();
    expect(existsSync(getRepoDir(env.config.dataDir, 'handbook'))).toBe(false);
    const ftsRows = env.handle.sqlite.prepare('SELECT doc_id FROM docs_fts').all() as Array<{
      doc_id?: unknown;
    }>;
    expect(
      ftsRows.filter((row) => typeof row.doc_id === 'string' && row.doc_id.startsWith('handbook/')),
    ).toEqual([]);
  }, 30_000);
});
