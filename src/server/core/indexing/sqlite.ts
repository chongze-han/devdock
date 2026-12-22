import type BetterSqlite3 from 'better-sqlite3';
import type { SciworkDb } from '../db/index.js';

/**
 * Recover the better-sqlite3 client from a drizzle `SciworkDb`. `openDatabase()`
 * always returns a real client on `$client`; the narrow `SciworkDb` alias just
 * does not expose it in its type.
 */
export function getSqliteClient(db: SciworkDb): BetterSqlite3.Database {
  const candidate = db as SciworkDb & { $client?: BetterSqlite3.Database };
  if (candidate.$client === undefined) {
    throw new Error('SciworkDb 未暴露 better-sqlite3 $client，请传入 openDatabase() 返回的 db');
  }
  return candidate.$client;
}
