import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import {
  LATEST_SCHEMA_VERSION,
  migrations,
  openDatabase,
  type DatabaseHandle,
} from '@server/core/db/index.js';
import { docRepos, docs } from '@server/core/db/schema.js';

interface TableInfoRow {
  name: string;
}

interface DefaultCategoryRow {
  id: string;
  slug: string;
  name: string;
  color: string | null;
  sort_order: number;
  deleted_at: number | null;
}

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
    const dir = mkdtempSync(join(tmpdir(), 'sciwork-db-'));
    dirs.push(dir);
    const handle = openDatabase(join(dir, 'test.db'));
    handles.push(handle);
    return handle;
  }

  function tableColumns(handle: DatabaseHandle, table: string): string[] {
    return (handle.sqlite.prepare(`PRAGMA table_info(${table})`).all() as TableInfoRow[]).map(
      (column) => column.name,
    );
  }

  function defaultCategories(handle: DatabaseHandle): DefaultCategoryRow[] {
    return handle.sqlite
      .prepare(
        'SELECT id, slug, name, color, sort_order, deleted_at FROM repo_categories ORDER BY sort_order ASC',
      )
      .all() as DefaultCategoryRow[];
  }

  it('applies migrations idempotently, seeds default categories and enables WAL + FKs + timeout', () => {
    const handle = makeDb();
    expect(handle.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(handle.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(handle.sqlite.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(handle.sqlite.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);
    expect(LATEST_SCHEMA_VERSION).toBe(3);
    expect(defaultCategories(handle)).toEqual([
      {
        id: 'repo-cat-research',
        slug: 'research',
        name: '科研仓库',
        color: '#0969da',
        sort_order: 0,
        deleted_at: null,
      },
      {
        id: 'repo-cat-software',
        slug: 'software',
        name: '软件仓库',
        color: '#8250df',
        sort_order: 1,
        deleted_at: null,
      },
      {
        id: 'repo-cat-course',
        slug: 'course',
        name: '课程笔记仓库',
        color: '#1a7f37',
        sort_order: 2,
        deleted_at: null,
      },
    ]);
    const timestamps = handle.sqlite
      .prepare('SELECT created_at, updated_at FROM repo_categories')
      .all() as Array<{ created_at: number; updated_at: number }>;
    for (const row of timestamps) {
      expect(row.created_at).toBeGreaterThan(1_000_000_000_000);
      expect(row.updated_at).toBe(row.created_at);
    }

    // Re-open once more to simulate repeated runs.
    handle.close();
    const again = openDatabase(handle.path);
    handles.push(again);
    expect(again.sqlite.pragma('user_version', { simple: true })).toBe(3);
    expect(defaultCategories(again)).toHaveLength(3);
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
        tags: ['项目', '检索'],
        rawTags: ['项目', '检索'],
        date: null,
        description: null,
        frontmatter: {
          tags: ['项目', '检索'],
          date: null,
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

  it('upgrades a v1 database through v3, keeps existing rows and creates doc_repos', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sciwork-db-'));
    dirs.push(dir);
    const path = join(dir, 'upgrade.db');
    const legacy = new BetterSqlite3(path);
    legacy.exec(migrations[0]!.sql);
    legacy.pragma('user_version = 1');
    legacy.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('legacy', 'kept');
    legacy.close();

    const handle = openDatabase(path);
    handles.push(handle);
    expect(handle.sqlite.pragma('user_version', { simple: true })).toBe(3);
    expect(
      (
        handle.sqlite.prepare('SELECT value FROM meta WHERE key = ?').get('legacy') as {
          value: string;
        }
      ).value,
    ).toBe('kept');
    expect(tableColumns(handle, 'doc_repos')).toEqual([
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
      'category_id',
      'auto_register_tags',
    ]);
    expect(tableColumns(handle, 'docs')).toEqual([
      'id',
      'root_name',
      'rel_path',
      'directory',
      'title',
      'tags',
      'raw_tags',
      'date',
      'description',
      'frontmatter',
      'html',
      'toc',
      'excerpt',
      'body_text',
      'content_hash',
      'mtime_ms',
      'size',
      'indexed_at',
    ]);
    expect(defaultCategories(handle)).toHaveLength(3);
    // Re-running migrations/openDatabase is idempotent.
    expect(handle.sqlite.pragma('user_version', { simple: true })).toBe(3);
    handle.close();
    const again = openDatabase(path);
    handles.push(again);
    expect(again.sqlite.pragma('user_version', { simple: true })).toBe(3);
    expect(
      (
        again.sqlite.prepare('SELECT count(*) AS count FROM meta WHERE key = ?').get('legacy') as {
          count: number;
        }
      ).count,
    ).toBe(1);
    expect(defaultCategories(again)).toHaveLength(3);
  });

  it('migrates v2 docs/tags/categories to v3 while preserving data, history and FTS', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sciwork-db-'));
    dirs.push(dir);
    const path = join(dir, 'v2.db');
    const legacy = new BetterSqlite3(path);
    legacy.exec(migrations[0]!.sql);
    legacy.exec(migrations[1]!.sql);
    legacy.pragma('user_version = 2');
    legacy
      .prepare(
        `INSERT INTO doc_repos
          (name, title, description, provider, host, owner, repo, prefix, clone_url, source_url, ref,
           folder, added_at, updated_at, last_synced_at, last_commit, sync_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'alpha',
        'Alpha',
        '',
        'github',
        'github.com',
        'acme',
        'alpha',
        '',
        'https://github.com/acme/alpha.git',
        'https://github.com/acme/alpha',
        null,
        'docs',
        1000,
        1000,
        null,
        null,
        null,
      );
    const insertOldDoc = legacy.prepare(
      `INSERT INTO docs
        (id, root_name, rel_path, directory, title, category, tags, date, description, frontmatter,
         html, toc, excerpt, body_text, content_hash, mtime_ms, size, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertOldDoc.run(
      'alpha/a.md',
      'alpha',
      'a.md',
      'alpha',
      'Alpha A',
      'research',
      JSON.stringify(['AI', '科研']),
      null,
      null,
      JSON.stringify({
        title: 'Alpha A',
        tags: ['AI', '科研'],
        date: null,
        category: 'research',
        description: null,
      }),
      '<p>深度学习迁移测试</p>',
      '[]',
      '深度学习迁移测试',
      '这是一篇关于深度学习的教程',
      'hash-a',
      1,
      20,
      1000,
    );
    insertOldDoc.run(
      'alpha/b.md',
      'alpha',
      'b.md',
      'alpha',
      'Alpha B',
      'course',
      JSON.stringify(['ai', '其他']),
      null,
      null,
      JSON.stringify({
        title: 'Alpha B',
        tags: ['ai', '其他'],
        date: null,
        category: 'course',
        description: null,
      }),
      '<p>第二篇迁移内容</p>',
      '[]',
      '第二篇迁移内容',
      '第二篇迁移内容',
      'hash-b',
      2,
      21,
      1000,
    );
    insertOldDoc.run(
      'beta/c.md',
      'beta',
      'c.md',
      'beta',
      'Beta C',
      'book',
      JSON.stringify(['AI']),
      null,
      null,
      JSON.stringify({
        title: 'Beta C',
        tags: ['AI'],
        date: null,
        category: 'book',
        description: null,
      }),
      '<p>beta 内容</p>',
      '[]',
      'beta 内容',
      'beta 内容',
      'hash-c',
      3,
      22,
      1000,
    );
    legacy.close();

    const handle = openDatabase(path);
    handles.push(handle);
    const { sqlite } = handle;
    expect(sqlite.pragma('user_version', { simple: true })).toBe(3);
    expect(tableColumns(handle, 'docs')).toEqual([
      'id',
      'root_name',
      'rel_path',
      'directory',
      'title',
      'tags',
      'raw_tags',
      'date',
      'description',
      'frontmatter',
      'html',
      'toc',
      'excerpt',
      'body_text',
      'content_hash',
      'mtime_ms',
      'size',
      'indexed_at',
    ]);
    expect(tableColumns(handle, 'doc_repos')).toContain('category_id');
    expect(tableColumns(handle, 'doc_repos')).toContain('auto_register_tags');
    const repoRow = sqlite
      .prepare('SELECT category_id, auto_register_tags FROM doc_repos WHERE name = ?')
      .get('alpha') as { category_id: string | null; auto_register_tags: number };
    expect(repoRow).toEqual({ category_id: null, auto_register_tags: 1 });

    // Old docs rows keep tags, get raw_tags backfilled and lose frontmatter.category.
    const migratedDocs = sqlite
      .prepare('SELECT id, tags, raw_tags, frontmatter FROM docs ORDER BY id ASC')
      .all() as Array<{ id: string; tags: string; raw_tags: string; frontmatter: string }>;
    expect(migratedDocs.map((row) => row.id)).toEqual(['alpha/a.md', 'alpha/b.md', 'beta/c.md']);
    const a = migratedDocs[0]!;
    expect(JSON.parse(a.tags) as string[]).toEqual(['AI', '科研']);
    expect(JSON.parse(a.raw_tags) as string[]).toEqual(['AI', '科研']);
    expect(JSON.parse(a.frontmatter) as unknown).toEqual({
      title: 'Alpha A',
      tags: ['AI', '科研'],
      date: null,
      description: null,
    });
    const b = migratedDocs[1]!;
    expect(JSON.parse(b.frontmatter) as unknown).toEqual({
      title: 'Alpha B',
      tags: ['ai', '其他'],
      date: null,
      description: null,
    });

    // Old docs.category distribution is preserved as audit history per repository.
    const legacyEvents = sqlite
      .prepare(
        `SELECT id, repo_name, entity_type, entity_id, action, summary, details
         FROM taxonomy_events WHERE action = 'legacy_doc_categories' ORDER BY repo_name ASC`,
      )
      .all() as Array<{
      id: string;
      repo_name: string;
      entity_type: string;
      entity_id: string;
      action: string;
      summary: string;
      details: string;
    }>;
    expect(legacyEvents.map((event) => event.repo_name)).toEqual(['alpha', 'beta']);
    expect(legacyEvents[0]).toMatchObject({
      entity_type: 'doc',
      entity_id: 'alpha',
      action: 'legacy_doc_categories',
    });
    expect(legacyEvents[0]!.summary).toContain('迁移旧文档分类记录');
    expect(JSON.parse(legacyEvents[0]!.details) as unknown).toEqual({
      categories: { course: 1, research: 1 },
      total: 2,
    });
    expect(JSON.parse(legacyEvents[1]!.details) as unknown).toEqual({
      categories: { book: 1 },
      total: 1,
    });

    // Old tags are aggregated into active per-repo definitions deduped by normalized slug.
    const tagRows = sqlite
      .prepare(
        'SELECT repo_name, slug, name, color, deleted_at FROM repo_tags ORDER BY repo_name, slug',
      )
      .all() as Array<{
      repo_name: string;
      slug: string;
      name: string;
      color: string | null;
      deleted_at: number | null;
    }>;
    expect(tagRows).toEqual([
      { repo_name: 'alpha', slug: 'ai', name: 'AI', color: null, deleted_at: null },
      { repo_name: 'alpha', slug: '其他', name: '其他', color: null, deleted_at: null },
      { repo_name: 'alpha', slug: '科研', name: '科研', color: null, deleted_at: null },
      { repo_name: 'beta', slug: 'ai', name: 'AI', color: null, deleted_at: null },
    ]);
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO repo_tags
            (id, repo_name, slug, name, color, created_at, updated_at, deleted_at)
           VALUES ('dup', 'alpha', 'ai', 'dup', NULL, 1, 1, NULL)`,
        )
        .run(),
    ).toThrow();

    // FTS content is complete and triggers were recreated on the rebuilt docs table.
    expect(
      (
        sqlite
          .prepare('SELECT doc_id FROM docs_fts WHERE docs_fts MATCH ?')
          .all('"深度学习"') as Array<{ doc_id: string }>
      ).map((row) => row.doc_id),
    ).toEqual(['alpha/a.md']);
    sqlite.prepare('UPDATE docs SET title = ? WHERE id = ?').run('Alpha A2', 'alpha/a.md');
    const updatedFts = sqlite
      .prepare('SELECT title FROM docs_fts WHERE doc_id = ?')
      .get('alpha/a.md') as { title: string };
    expect(updatedFts.title).toBe('Alpha A2');
    sqlite
      .prepare(
        `INSERT INTO docs
          (id, root_name, rel_path, directory, title, tags, raw_tags, date, description, frontmatter,
           html, toc, excerpt, body_text, content_hash, mtime_ms, size, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'alpha/new.md',
        'alpha',
        'new.md',
        'alpha',
        'New Doc',
        '[]',
        '[]',
        null,
        null,
        JSON.stringify({ tags: [], date: null, description: null }),
        '<p>迁移后新增文档</p>',
        '[]',
        '迁移后新增文档',
        '迁移后新增文档',
        'hash-new',
        4,
        10,
        1000,
      );
    expect(
      (
        sqlite
          .prepare('SELECT doc_id FROM docs_fts WHERE docs_fts MATCH ?')
          .all('"迁移后"') as Array<{ doc_id: string }>
      ).map((row) => row.doc_id),
    ).toEqual(['alpha/new.md']);
    sqlite.prepare('DELETE FROM docs WHERE id = ?').run('alpha/new.md');
    expect(
      sqlite.prepare('SELECT COUNT(*) AS count FROM docs_fts WHERE doc_id = ?').get('alpha/new.md'),
    ).toEqual({ count: 0 });

    // Re-opening is idempotent and does not duplicate seeds/tags/events.
    handle.close();
    const again = openDatabase(path);
    handles.push(again);
    expect(again.sqlite.pragma('user_version', { simple: true })).toBe(3);
    expect(defaultCategories(again)).toHaveLength(3);
    expect(
      (
        again.sqlite.prepare('SELECT COUNT(*) AS count FROM repo_tags').get() as {
          count: number;
        }
      ).count,
    ).toBe(4);
    expect(
      (
        again.sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM taxonomy_events WHERE action = 'legacy_doc_categories'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(2);
  });

  it('rolls back a failed v3 migration and rejects databases newer than the program', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sciwork-db-'));
    dirs.push(dir);
    const path = join(dir, 'broken-v3.db');
    const legacy = new BetterSqlite3(path);
    legacy.exec(migrations[0]!.sql);
    legacy.exec(migrations[1]!.sql);
    legacy.pragma('user_version = 2');
    legacy.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('legacy', 'kept');
    // A conflicting pre-existing table makes the v3 seed fail inside the transaction.
    legacy.exec('CREATE TABLE repo_categories (id TEXT PRIMARY KEY)');
    legacy.close();

    expect(() => openDatabase(path)).toThrow();
    const raw = new BetterSqlite3(path);
    try {
      expect(raw.pragma('user_version', { simple: true })).toBe(2);
      expect(
        (
          raw.prepare('SELECT value FROM meta WHERE key = ?').get('legacy') as {
            value: string;
          }
        ).value,
      ).toBe('kept');
      const docColumns = (raw.prepare('PRAGMA table_info(docs)').all() as TableInfoRow[]).map(
        (column) => column.name,
      );
      expect(docColumns).toContain('category');
      expect(docColumns).not.toContain('raw_tags');
      const repoColumns = (raw.prepare('PRAGMA table_info(doc_repos)').all() as TableInfoRow[]).map(
        (column) => column.name,
      );
      expect(repoColumns).not.toContain('category_id');
      expect(repoColumns).not.toContain('auto_register_tags');
      const repoTagTable = raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'repo_tags'")
        .get();
      expect(repoTagTable).toBeUndefined();
    } finally {
      raw.close();
    }

    const newerDir = mkdtempSync(join(tmpdir(), 'sciwork-db-'));
    dirs.push(newerDir);
    const newerPath = join(newerDir, 'newer.db');
    const newer = new BetterSqlite3(newerPath);
    newer.pragma('user_version = 4');
    newer.close();
    expect(() => openDatabase(newerPath)).toThrow(/高于当前程序支持的版本/);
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
        categoryId: null,
        autoRegisterTags: true,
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
        categoryId: null,
        autoRegisterTags: true,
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
          categoryId: null,
          autoRegisterTags: false,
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
