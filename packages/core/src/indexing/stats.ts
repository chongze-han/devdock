import {
  DOC_CATEGORIES,
  FTS_FALLBACK,
  FTS_MIN_MATCH_LENGTH,
  FTS_TOKENIZER,
  docStatsSchema,
  type DevdockConfig,
  type DocCategory,
  type DocStats,
} from '@devdock/shared';
import { getDatabaseSizeBytes, type DatabaseHandle, type DevdockDb } from '../db/index.js';
import { getSqliteClient } from './sqlite.js';

export interface CollectDocStatsInput {
  db: DevdockDb;
  config: DevdockConfig;
  lastIndexedAt: number | null;
  watching: boolean;
  indexing: boolean;
}

interface CountRow {
  count?: number;
}

interface CategoryRow {
  category?: string;
  count?: number;
}

interface FacetRow {
  value?: string;
  count?: number;
}

interface ErrorRow {
  id?: string;
  error?: string;
  failed_at?: number;
}

function isDocCategory(value: string): value is DocCategory {
  return (DOC_CATEGORIES as readonly string[]).includes(value);
}

function toNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function toFacet(row: FacetRow): { value: string; count: number } {
  return {
    value: typeof row.value === 'string' ? row.value : String(row.value ?? ''),
    count: toNonNegativeInt(row.count),
  };
}

/**
 * Aggregate `DocStats` from `docs`, `index_errors`, the database file size and
 * the indexer's in-memory state. The result is validated against the shared
 * `docStatsSchema`.
 */
export function collectDocStats(input: CollectDocStatsInput): DocStats {
  const sqlite = getSqliteClient(input.db);

  const totalRow = sqlite.prepare('SELECT COUNT(*) AS count FROM docs').get() as
    CountRow | undefined;
  const totalDocs = toNonNegativeInt(totalRow?.count);

  const categoryRows = sqlite
    .prepare('SELECT category AS category, COUNT(*) AS count FROM docs GROUP BY category')
    .all() as CategoryRow[];
  const byCategory: Record<DocCategory, number> = {
    research: 0,
    course: 0,
    literature: 0,
    book: 0,
    other: 0,
  };
  for (const row of categoryRows) {
    const count = toNonNegativeInt(row.count);
    const category = row.category;
    if (category !== undefined && isDocCategory(category)) {
      byCategory[category] += count;
    } else {
      byCategory.other += count;
    }
  }

  const directoryRows = sqlite
    .prepare(
      'SELECT directory AS value, COUNT(*) AS count FROM docs GROUP BY directory ORDER BY count DESC, value ASC LIMIT 100',
    )
    .all() as FacetRow[];
  const byDirectory = directoryRows.map(toFacet);

  const tagRows = sqlite
    .prepare(
      'SELECT je.value AS value, COUNT(*) AS count FROM docs, json_each(docs.tags) AS je GROUP BY je.value ORDER BY count DESC, value ASC LIMIT 200',
    )
    .all() as FacetRow[];
  const tags = tagRows.map(toFacet);

  const totalTagRow = sqlite
    .prepare('SELECT COUNT(DISTINCT je.value) AS count FROM docs, json_each(docs.tags) AS je')
    .get() as CountRow | undefined;
  const totalTags = toNonNegativeInt(totalTagRow?.count);

  const errorRows = sqlite
    .prepare(
      'SELECT id AS id, error AS error, failed_at AS failed_at FROM index_errors ORDER BY failed_at DESC, id ASC',
    )
    .all() as ErrorRow[];
  const errors = errorRows
    .filter(
      (row): row is { id: string; error: string; failed_at: number } =>
        typeof row.id === 'string' && typeof row.error === 'string',
    )
    .map((row) => ({
      id: row.id,
      error: row.error,
      failedAt: toNonNegativeInt(row.failed_at),
    }));

  let dbSizeBytes = 0;
  try {
    const handle: DatabaseHandle = {
      db: input.db,
      sqlite,
      path: sqlite.name,
      close: () => undefined,
    };
    dbSizeBytes = toNonNegativeInt(getDatabaseSizeBytes(handle));
  } catch {
    dbSizeBytes = 0;
  }

  const lastIndexedAt =
    input.lastIndexedAt === null ? null : Math.max(0, Math.floor(input.lastIndexedAt));

  return docStatsSchema.parse({
    totalDocs,
    totalTags,
    byCategory,
    byDirectory,
    tags,
    lastIndexedAt,
    watching: input.watching,
    indexing: input.indexing,
    errors,
    roots: input.config.docs.roots.map((root) => ({ name: root.name, path: root.path })),
    dbSizeBytes,
    fts: {
      tokenizer: FTS_TOKENIZER,
      minMatchLength: FTS_MIN_MATCH_LENGTH,
      fallback: FTS_FALLBACK,
    },
  });
}
