import type { IndexerStatus } from '@devdock/core/indexing';
import type { DevdockDb } from '@devdock/core/db';
import type { DevdockConfig, ReindexResponse } from '@devdock/shared';

export interface IndexerLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/**
 * Structural subset of core DocIndexer used by the CLI (fakeable in tests).
 * The real implementation is imported lazily from `@devdock/core/indexing`
 * inside `openLocalIndexer`, so API-first `devdock index` never loads the
 * Markdown pipeline / SQLite driver.
 */
export interface IndexerLike {
  reindex(): Promise<ReindexResponse>;
  startWatching(): Promise<void>;
  stopWatching(): Promise<void>;
  status(): IndexerStatus;
}

export type IndexerFactory = (options: {
  config: DevdockConfig;
  db: DevdockDb;
  logger?: IndexerLogger;
}) => IndexerLike;
