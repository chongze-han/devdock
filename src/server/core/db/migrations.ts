import { createHash } from 'node:crypto';
import { normalizeTaxonomySlug } from '@shared/index.js';
import type BetterSqlite3 from 'better-sqlite3';

export const LATEST_SCHEMA_VERSION = 3;

const V1_SQL = `
CREATE TABLE IF NOT EXISTS docs (
  id TEXT PRIMARY KEY NOT NULL,
  root_name TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  directory TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  tags TEXT NOT NULL,
  date TEXT,
  description TEXT,
  frontmatter TEXT NOT NULL,
  html TEXT NOT NULL,
  toc TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  body_text TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  mtime_ms INTEGER NOT NULL,
  size INTEGER NOT NULL,
  indexed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS docs_directory_idx ON docs (directory);
CREATE INDEX IF NOT EXISTS docs_category_idx ON docs (category);
CREATE INDEX IF NOT EXISTS docs_root_idx ON docs (root_name);

CREATE TABLE IF NOT EXISTS index_errors (
  id TEXT PRIMARY KEY NOT NULL,
  root_name TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  error TEXT NOT NULL,
  failed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS proxy_routes (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  host TEXT,
  prefix TEXT NOT NULL,
  upstreams TEXT NOT NULL,
  strip_prefix INTEGER NOT NULL DEFAULT 0,
  headers TEXT NOT NULL,
  health_check TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS proxy_routes_prefix_idx ON proxy_routes (prefix);
CREATE INDEX IF NOT EXISTS proxy_routes_host_idx ON proxy_routes (host);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
  doc_id UNINDEXED,
  title,
  tags,
  path,
  body,
  tokenize = 'trigram'
);

CREATE TRIGGER IF NOT EXISTS docs_fts_ai AFTER INSERT ON docs BEGIN
  INSERT INTO docs_fts (doc_id, title, tags, path, body)
  VALUES (new.id, new.title, new.tags, new.id, new.body_text);
END;

CREATE TRIGGER IF NOT EXISTS docs_fts_ad AFTER DELETE ON docs BEGIN
  DELETE FROM docs_fts WHERE doc_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS docs_fts_au AFTER UPDATE ON docs BEGIN
  DELETE FROM docs_fts WHERE doc_id = old.id;
  INSERT INTO docs_fts (doc_id, title, tags, path, body)
  VALUES (new.id, new.title, new.tags, new.id, new.body_text);
END;
`;

export interface Migration {
  version: number;
  sql: string;
  /**
   * Optional programmatic step executed inside the same transaction right after
   * `sql`. Used when data needs normalization/backfill that plain SQL cannot
   * express safely.
   */
  apply?: (sqlite: BetterSqlite3.Database) => void;
}

const V2_SQL = `
CREATE TABLE IF NOT EXISTS doc_repos (
  name TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  provider TEXT NOT NULL,
  host TEXT NOT NULL,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  prefix TEXT NOT NULL,
  clone_url TEXT NOT NULL,
  source_url TEXT NOT NULL,
  ref TEXT,
  folder TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_synced_at INTEGER,
  last_commit TEXT,
  sync_error TEXT
);
`;

const SQLITE_NOW_MS = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";

const V3_SQL = `
CREATE TABLE IF NOT EXISTS repo_categories (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  color TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS repo_tags (
  id TEXT PRIMARY KEY NOT NULL,
  repo_name TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS repo_tags_repo_slug_unique ON repo_tags (repo_name, slug);
CREATE INDEX IF NOT EXISTS repo_tags_repo_idx ON repo_tags (repo_name);

CREATE TABLE IF NOT EXISTS taxonomy_events (
  id TEXT PRIMARY KEY NOT NULL,
  repo_name TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  details TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS taxonomy_events_created_at_idx ON taxonomy_events (created_at);
CREATE INDEX IF NOT EXISTS taxonomy_events_repo_idx ON taxonomy_events (repo_name);

ALTER TABLE doc_repos ADD COLUMN category_id TEXT;
ALTER TABLE doc_repos ADD COLUMN auto_register_tags INTEGER NOT NULL DEFAULT 1;

INSERT OR IGNORE INTO repo_categories (id, slug, name, color, sort_order, created_at, updated_at, deleted_at)
VALUES
  ('repo-cat-research', 'research', '科研仓库', '#0969da', 0, ${SQLITE_NOW_MS}, ${SQLITE_NOW_MS}, NULL),
  ('repo-cat-software', 'software', '软件仓库', '#8250df', 1, ${SQLITE_NOW_MS}, ${SQLITE_NOW_MS}, NULL),
  ('repo-cat-course', 'course', '课程笔记仓库', '#1a7f37', 2, ${SQLITE_NOW_MS}, ${SQLITE_NOW_MS}, NULL);
`;

interface LegacyCategoryRow {
  repo_name?: unknown;
  category?: unknown;
  count?: unknown;
}

interface LegacyTagRow {
  repo_name?: unknown;
  tags?: unknown;
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // Corrupt JSON in a legacy row: skip its tags rather than aborting migration.
  }
  return [];
}

function migrationNowMs(sqlite: BetterSqlite3.Database): number {
  const row = sqlite.prepare(`SELECT ${SQLITE_NOW_MS} AS now`).get() as
    { now?: unknown } | undefined;
  const value = typeof row?.now === 'number' && Number.isFinite(row.now) ? row.now : Date.now();
  return Math.max(0, Math.trunc(value));
}

function migrateV3Data(sqlite: BetterSqlite3.Database): void {
  const now = migrationNowMs(sqlite);

  // 1. Preserve the old per-repository docs.category distribution as history.
  const docRepoRows = sqlite
    .prepare('SELECT name FROM doc_repos ORDER BY name ASC')
    .all() as Array<{
    name?: unknown;
  }>;
  const docRootRows = sqlite
    .prepare('SELECT DISTINCT root_name AS name FROM docs ORDER BY root_name ASC')
    .all() as Array<{ name?: unknown }>;
  const repoNames = new Set<string>();
  for (const row of [...docRepoRows, ...docRootRows]) {
    if (typeof row.name === 'string' && row.name !== '') {
      repoNames.add(row.name);
    }
  }
  const categoryRows = sqlite
    .prepare(
      'SELECT root_name AS repo_name, category AS category, COUNT(*) AS count FROM docs GROUP BY root_name, category ORDER BY root_name ASC, category ASC',
    )
    .all() as LegacyCategoryRow[];
  const categoriesByRepo = new Map<string, Record<string, number>>();
  for (const row of categoryRows) {
    if (typeof row.repo_name !== 'string' || typeof row.category !== 'string') {
      continue;
    }
    const count = typeof row.count === 'number' && row.count > 0 ? Math.floor(row.count) : 0;
    let counts = categoriesByRepo.get(row.repo_name);
    if (counts === undefined) {
      counts = {};
      categoriesByRepo.set(row.repo_name, counts);
    }
    counts[row.category] = count;
  }
  const insertEvent = sqlite.prepare(
    `INSERT OR IGNORE INTO taxonomy_events
      (id, repo_name, entity_type, entity_id, action, summary, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const repo of [...repoNames].sort()) {
    const counts = categoriesByRepo.get(repo) ?? {};
    const sortedCounts: Record<string, number> = {};
    for (const key of Object.keys(counts).sort()) {
      const value = counts[key];
      if (value !== undefined) {
        sortedCounts[key] = value;
      }
    }
    const total = Object.values(sortedCounts).reduce((sum, value) => sum + value, 0);
    insertEvent.run(
      `evt-legacy-doc-categories-${repo}`,
      repo,
      'doc',
      repo,
      'legacy_doc_categories',
      `迁移旧文档分类记录（共 ${total} 篇文档）`,
      JSON.stringify({ categories: sortedCounts, total }),
      now,
    );
  }

  // 2. Turn every old raw document tag into an active per-repository definition.
  const legacyTagRows = sqlite
    .prepare('SELECT root_name AS repo_name, tags AS tags FROM docs ORDER BY root_name ASC, id ASC')
    .all() as LegacyTagRow[];
  const tagsByRepo = new Map<string, Map<string, string>>();
  for (const row of legacyTagRows) {
    if (typeof row.repo_name !== 'string' || row.repo_name === '') {
      continue;
    }
    const tags = parseStringArray(row.tags);
    let bySlug = tagsByRepo.get(row.repo_name);
    if (bySlug === undefined) {
      bySlug = new Map();
      tagsByRepo.set(row.repo_name, bySlug);
    }
    for (const rawTag of tags) {
      const name = rawTag.trim();
      if (name === '') {
        continue;
      }
      const slug = normalizeTaxonomySlug(name);
      if (slug === '' || bySlug.has(slug)) {
        continue;
      }
      bySlug.set(slug, name);
    }
  }
  const insertTag = sqlite.prepare(
    `INSERT OR IGNORE INTO repo_tags
      (id, repo_name, slug, name, color, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)`,
  );
  for (const repo of [...tagsByRepo.keys()].sort()) {
    const bySlug = tagsByRepo.get(repo);
    if (bySlug === undefined) {
      continue;
    }
    for (const slug of [...bySlug.keys()].sort()) {
      const name = bySlug.get(slug);
      if (name === undefined) {
        continue;
      }
      const digest = createHash('sha256').update(`${repo}\u0000${slug}`).digest('hex').slice(0, 24);
      insertTag.run(`repo-tag-${digest}`, repo, slug, name, now, now);
    }
  }

  // 3. Rebuild docs without category and with raw_tags; recreate FTS + triggers.
  sqlite.exec(`
    DROP TRIGGER IF EXISTS docs_fts_ai;
    DROP TRIGGER IF EXISTS docs_fts_ad;
    DROP TRIGGER IF EXISTS docs_fts_au;
    DROP TABLE IF EXISTS docs_fts;

    CREATE TABLE docs_v3 (
      id TEXT PRIMARY KEY NOT NULL,
      root_name TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      directory TEXT NOT NULL,
      title TEXT NOT NULL,
      tags TEXT NOT NULL,
      raw_tags TEXT NOT NULL,
      date TEXT,
      description TEXT,
      frontmatter TEXT NOT NULL,
      html TEXT NOT NULL,
      toc TEXT NOT NULL,
      excerpt TEXT NOT NULL,
      body_text TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      mtime_ms INTEGER NOT NULL,
      size INTEGER NOT NULL,
      indexed_at INTEGER NOT NULL
    );

    INSERT INTO docs_v3 (
      id, root_name, rel_path, directory, title, tags, raw_tags, date, description, frontmatter,
      html, toc, excerpt, body_text, content_hash, mtime_ms, size, indexed_at
    )
    SELECT
      id, root_name, rel_path, directory, title, tags, tags, date, description,
      CASE
        WHEN json_valid(frontmatter) THEN json_remove(frontmatter, '$.category')
        ELSE frontmatter
      END,
      html, toc, excerpt, body_text, content_hash, mtime_ms, size, indexed_at
    FROM docs;

    DROP TABLE docs;
    ALTER TABLE docs_v3 RENAME TO docs;

    CREATE INDEX docs_directory_idx ON docs (directory);
    CREATE INDEX docs_root_idx ON docs (root_name);

    CREATE VIRTUAL TABLE docs_fts USING fts5(
      doc_id UNINDEXED,
      title,
      tags,
      path,
      body,
      tokenize = 'trigram'
    );

    INSERT INTO docs_fts (doc_id, title, tags, path, body)
    SELECT id, title, tags, id, body_text FROM docs;

    CREATE TRIGGER docs_fts_ai AFTER INSERT ON docs BEGIN
      INSERT INTO docs_fts (doc_id, title, tags, path, body)
      VALUES (new.id, new.title, new.tags, new.id, new.body_text);
    END;

    CREATE TRIGGER docs_fts_ad AFTER DELETE ON docs BEGIN
      DELETE FROM docs_fts WHERE doc_id = old.id;
    END;

    CREATE TRIGGER docs_fts_au AFTER UPDATE ON docs BEGIN
      DELETE FROM docs_fts WHERE doc_id = old.id;
      INSERT INTO docs_fts (doc_id, title, tags, path, body)
      VALUES (new.id, new.title, new.tags, new.id, new.body_text);
    END;
  `);
}

export const migrations: readonly Migration[] = [
  { version: 1, sql: V1_SQL },
  { version: 2, sql: V2_SQL },
  { version: 3, sql: V3_SQL, apply: migrateV3Data },
];

/**
 * Programmatic, repeatable migrations. Uses PRAGMA user_version so a partially
 * migrated database is rolled back as a unit and can safely be retried.
 */
export function applyMigrations(sqlite: BetterSqlite3.Database): number {
  const current = Number(sqlite.pragma('user_version', { simple: true }));
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `数据库版本 ${current} 高于当前程序支持的版本 ${LATEST_SCHEMA_VERSION}，请升级 sciwork。`,
    );
  }
  let version = current;
  for (const migration of migrations) {
    if (migration.version <= version) {
      continue;
    }
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      sqlite.exec(migration.sql);
      migration.apply?.(sqlite);
      sqlite.pragma(`user_version = ${migration.version}`);
      sqlite.exec('COMMIT');
      version = migration.version;
    } catch (error) {
      if (sqlite.inTransaction) {
        sqlite.exec('ROLLBACK');
      }
      throw error;
    }
  }
  return version;
}
