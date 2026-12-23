import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';
import { applyMigrations } from './migrations.js';

export * from './migrations.js';
export * from './schema.js';

export type SciworkDb = BetterSQLite3Database<typeof schema>;

export interface OpenDatabaseOptions {
  path: string;
  busyTimeoutMs?: number;
}

export interface DatabaseHandle {
  db: SciworkDb;
  sqlite: BetterSqlite3.Database;
  path: string;
  close: () => void;
}

export const DEFAULT_BUSY_TIMEOUT_MS = 5000;

/**
 * Opens a SQLite connection with WAL, foreign keys and busy_timeout. Every
 * process (server) owns its own connection. Writes are serialized by
 * SQLite's busy handler; long-running processes should prefer calling the
 * running server's API (HTTP API and MCP tools do this for routes and indexing).
 */
export function openDatabase(input: string | OpenDatabaseOptions): DatabaseHandle {
  const options: OpenDatabaseOptions = typeof input === 'string' ? { path: input } : input;
  const dbPath = options.path;
  const inMemory = dbPath === ':memory:';
  if (!inMemory) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const sqlite = new BetterSqlite3(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma(`busy_timeout = ${Math.max(0, options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS)}`);
  sqlite.pragma('synchronous = NORMAL');
  try {
    applyMigrations(sqlite);
  } catch (error) {
    if (sqlite.open) {
      sqlite.close();
    }
    throw error;
  }
  const db = drizzle(sqlite, { schema });
  return {
    db,
    sqlite,
    path: dbPath,
    close: () => {
      if (sqlite.open) {
        sqlite.close();
      }
    },
  };
}

export function getDatabaseSizeBytes(handle: DatabaseHandle): number {
  if (handle.path === ':memory:') {
    return 0;
  }
  const row = handle.sqlite
    .prepare(
      'SELECT COALESCE(page_count, 0) * COALESCE(page_size, 0) AS bytes FROM pragma_page_count(), pragma_page_size()',
    )
    .get() as { bytes?: number } | undefined;
  return row?.bytes ?? 0;
}
