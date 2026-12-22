import type BetterSqlite3 from 'better-sqlite3';
import type { DevdockDb } from '../db/index.js';

/**
 * Recover the better-sqlite3 client from a drizzle `DevdockDb`. `openDatabase()`
 * always returns a real client on `$client`; the narrow `DevdockDb` alias just
 * does not expose it in its type.
 */
export function getSqliteClient(db: DevdockDb): BetterSqlite3.Database {
  const candidate = db as DevdockDb & { $client?: BetterSqlite3.Database };
  if (candidate.$client === undefined) {
    throw new Error('DevdockDb 未暴露 better-sqlite3 $client，请传入 openDatabase() 返回的 db');
  }
  return candidate.$client;
}
