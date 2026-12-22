import type BetterSqlite3 from 'better-sqlite3';

export const LATEST_SCHEMA_VERSION = 2;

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

export const migrations: readonly Migration[] = [
  { version: 1, sql: V1_SQL },
  { version: 2, sql: V2_SQL },
];

/**
 * Programmatic, repeatable migrations. Uses PRAGMA user_version so a partially
 * migrated database is rolled back as a unit and can safely be retried.
 */
export function applyMigrations(sqlite: BetterSqlite3.Database): number {
  const current = Number(sqlite.pragma('user_version', { simple: true }));
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `数据库版本 ${current} 高于当前程序支持的版本 ${LATEST_SCHEMA_VERSION}，请升级 devdock。`,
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
