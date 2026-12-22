import type { DevdockDb } from '@devdock/core/db';
import type { DevdockConfig, ReindexResponse } from '@devdock/shared';

export interface IndexerLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/**
 * Structural subset of the v0.4 core DocIndexer used by the CLI (fakeable in
 * tests). The real implementation is imported lazily from
 * `@devdock/core/indexing` inside `openLocalIndexer`. The repository-based
 * indexer reads `doc_repos` rows itself; there is no watch API anymore.
 */
export interface IndexerLike {
  reindex(): Promise<ReindexResponse>;
}

export type IndexerFactory = (options: {
  config: DevdockConfig;
  db: DevdockDb;
  logger?: IndexerLogger;
}) => IndexerLike;
