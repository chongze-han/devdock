import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type DatabaseHandle } from '../src/db/index.js';
import { docs } from '../src/db/schema.js';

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
    expect(handle.sqlite.pragma('user_version', { simple: true })).toBe(1);
    // Re-open once more to simulate repeated runs.
    handle.close();
    const again = openDatabase(handle.path);
    handles.push(again);
    expect(again.sqlite.pragma('user_version', { simple: true })).toBe(1);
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
});
