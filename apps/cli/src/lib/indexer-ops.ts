import { createDocIndexer, type IndexerStatus } from '@devdock/core/indexing';
import type { DevdockDb } from '@devdock/core/db';
import type { DevdockConfig, ReindexResponse } from '@devdock/shared';

export interface IndexerLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** Structural subset of core DocIndexer used by the CLI (fakeable in tests). */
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

/** Only referenced by tests/fakes; real CLI fallbacks import indexing lazily. */
export function createIndexerFor(
  ctx: { deps: { indexerFactory?: IndexerFactory } },
  options: { config: DevdockConfig; db: DevdockDb; logger?: IndexerLogger },
): IndexerLike {
  return ctx.deps.indexerFactory !== undefined
    ? ctx.deps.indexerFactory(options)
    : createDocIndexer(options);
}
