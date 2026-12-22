import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { migrations, openDatabase, type DatabaseHandle } from '@server/core/db/index.js';
import { docRepos, docs } from '@server/core/db/schema.js';

describe('database foundation', () => {
  const handles: DatabaseHandle[] = [];
  const dirs: string[] = [];

  afterEach(() => {
    for (const handle of handles.splice(0)) {
      handle.close();
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeDb(): DatabaseHandle {
    const dir = mkdtempSync(join(tmpdir(), 'devdock-db-'));
    dirs.push(dir);
    const handle = openDatabase(join(dir, 'test.db'));
    handles.push(handle);
    return handle;
  }

  it('applies migrations idempotently and enables WAL + FKs + busy_timeout', () => {
    const handle = makeDb();
    expect(handle.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(handle.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(handle.sqlite.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(handle.sqlite.pragma('user_version', { simple: true })).toBe(2);
    // Re-open once more to simulate repeated runs.
    handle.close();
    const again = openDatabase(handle.path);
    handles.push(again);
    expect(again.sqlite.pragma('user_version', { simple: true })).toBe(2);
  });

  it('keeps docs_fts synchronized via triggers and supports Chinese trigram search', () => {
    const { db, sqlite } = makeDb();
    db.insert(docs)
      .values({
        id: 'sample/research/alpha.md',
        rootName: 'sample',
        relPath: 'research/alpha.md',
        directory: 'sample/research',
        title: '科研项目进度',
        category: 'research',
        tags: ['项目', '检索'],
        date: null,
        description: null,
        frontmatter: {
          tags: ['项目', '检索'],
          date: null,
          category: 'research',
          description: null,
        },
        html: '<p>中文全文搜索测试</p>',
        toc: [],
        excerpt: '中文全文搜索测试',
        bodyText: '中文全文搜索测试 文档内容',
        contentHash: 'abc',
        mtimeMs: 1,
        size: 10,
        indexedAt: 1,
      })
      .run();
    const row = sqlite
      .prepare('SELECT doc_id FROM docs_fts WHERE docs_fts MATCH ?')
      .all('"中文全文"') as Array<{ doc_id: string }>;
    expect(row.map((r) => r.doc_id)).toEqual(['sample/research/alpha.md']);

    db.update(docs).set({ title: '更新后的标题' }).run();
    const updated = sqlite
      .prepare('SELECT title FROM docs_fts WHERE doc_id = ?')
      .get('sample/research/alpha.md') as { title: string };
    expect(updated.title).toBe('更新后的标题');
    expect(
      (
        sqlite.prepare('SELECT count(*) AS count FROM docs_fts').get() as {
          count: number;
        }
      ).count,
    ).toBe(1);

    db.delete(docs).run();
    expect(
      (sqlite.prepare('SELECT count(*) AS count FROM docs_fts').get() as { count: number }).count,
    ).toBe(0);
  });

  it('upgrades a v1 database to v2, keeps existing rows and creates doc_repos', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devdock-db-'));
    dirs.push(dir);
    const path = join(dir, 'upgrade.db');
    const legacy = new BetterSqlite3(path);
    legacy.exec(migrations[0]!.sql);
    legacy.pragma('user_version = 1');
    legacy.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('legacy', 'kept');
    legacy.close();

    const handle = openDatabase(path);
    handles.push(handle);
    expect(handle.sqlite.pragma('user_version', { simple: true })).toBe(2);
    expect(
      (
        handle.sqlite.prepare('SELECT value FROM meta WHERE key = ?').get('legacy') as {
          value: string;
        }
      ).value,
    ).toBe('kept');
    const columns = handle.sqlite.prepare('PRAGMA table_info(doc_repos)').all() as Array<{
      name: string;
    }>;
    expect(columns.map((column) => column.name)).toEqual([
      'name',
      'title',
      'description',
      'provider',
      'host',
      'owner',
      'repo',
      'prefix',
      'clone_url',
      'source_url',
      'ref',
      'folder',
      'added_at',
      'updated_at',
      'last_synced_at',
      'last_commit',
      'sync_error',
    ]);
    // Re-running migrations/openDatabase is idempotent.
    expect(handle.sqlite.pragma('user_version', { simple: true })).toBe(2);
    handle.close();
    const again = openDatabase(path);
    handles.push(again);
    expect(again.sqlite.pragma('user_version', { simple: true })).toBe(2);
    expect(
      (
        again.sqlite.prepare('SELECT count(*) AS count FROM meta WHERE key = ?').get('legacy') as {
          count: number;
        }
      ).count,
    ).toBe(1);
  });

  it('stores repository sources in doc_repos with a unique name and all metadata columns', () => {
    const handle = makeDb();
    const { db, sqlite } = handle;
    db.insert(docRepos)
      .values({
        name: 'project-alpha',
        title: '项目 Alpha',
        description: '项目文档',
        provider: 'github',
        host: 'github.com',
        owner: 'acme',
        repo: 'project-alpha',
        prefix: '',
        cloneUrl: 'https://github.com/acme/project-alpha.git',
        sourceUrl: 'https://github.com/acme/project-alpha',
        ref: 'main',
        folder: 'docs',
        addedAt: 1000,
        updatedAt: 1001,
        lastSyncedAt: 1002,
        lastCommit: 'abc123',
        syncError: null,
      })
      .run();

    const rows = db.select().from(docRepos).all();
    expect(rows).toEqual([
      {
        name: 'project-alpha',
        title: '项目 Alpha',
        description: '项目文档',
        provider: 'github',
        host: 'github.com',
        owner: 'acme',
        repo: 'project-alpha',
        prefix: '',
        cloneUrl: 'https://github.com/acme/project-alpha.git',
        sourceUrl: 'https://github.com/acme/project-alpha',
        ref: 'main',
        folder: 'docs',
        addedAt: 1000,
        updatedAt: 1001,
        lastSyncedAt: 1002,
        lastCommit: 'abc123',
        syncError: null,
      },
    ]);
    expect(
      sqlite.prepare('SELECT count(*) AS count FROM doc_repos').get() as { count: number },
    ).toEqual({ count: 1 });

    // name is the primary key: duplicate inserts are rejected.
    expect(() =>
      db
        .insert(docRepos)
        .values({
          name: 'project-alpha',
          title: 'Duplicate',
          description: '',
          provider: 'gitea',
          host: 'gitea.local',
          owner: 'acme',
          repo: 'dup',
          prefix: '',
          cloneUrl: 'https://gitea.local/acme/dup.git',
          sourceUrl: 'https://gitea.local/acme/dup',
          ref: null,
          folder: '',
          addedAt: 2000,
          updatedAt: 2000,
          lastSyncedAt: null,
          lastCommit: null,
          syncError: null,
        })
        .run(),
    ).toThrow();
    expect(db.select().from(docRepos).all()).toHaveLength(1);
  });
});
