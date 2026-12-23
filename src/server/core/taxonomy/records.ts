import { normalizeTaxonomySlug, type RepoCategoryView, type RepoTagView } from '@shared/index.js';
import type BetterSqlite3 from 'better-sqlite3';

export interface RepoCategoryRecord {
  id: string;
  slug: string;
  name: string;
  color: string | null;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface RepoTagRecord {
  id: string;
  repoName: string;
  slug: string;
  name: string;
  color: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

interface RawCategoryRow {
  id?: unknown;
  slug?: unknown;
  name?: unknown;
  color?: unknown;
  sort_order?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
  deleted_at?: unknown;
}

interface RawTagRow {
  id?: unknown;
  repo_name?: unknown;
  slug?: unknown;
  name?: unknown;
  color?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
  deleted_at?: unknown;
}

interface CountRow {
  count?: unknown;
}

interface DocTagsRow {
  tags?: unknown;
}

function toTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function toNullableTimestamp(value: unknown): number | null {
  return value === null || value === undefined ? null : toTimestamp(value);
}

function mapCategoryRow(row: RawCategoryRow): RepoCategoryRecord | undefined {
  if (typeof row.id !== 'string' || typeof row.slug !== 'string' || typeof row.name !== 'string') {
    return undefined;
  }
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    color: typeof row.color === 'string' ? row.color : null,
    sortOrder:
      typeof row.sort_order === 'number' && Number.isFinite(row.sort_order)
        ? Math.max(0, Math.trunc(row.sort_order))
        : 0,
    createdAt: toTimestamp(row.created_at),
    updatedAt: toTimestamp(row.updated_at),
    deletedAt: toNullableTimestamp(row.deleted_at),
  };
}

function mapTagRow(row: RawTagRow): RepoTagRecord | undefined {
  if (
    typeof row.id !== 'string' ||
    typeof row.repo_name !== 'string' ||
    typeof row.slug !== 'string' ||
    typeof row.name !== 'string'
  ) {
    return undefined;
  }
  return {
    id: row.id,
    repoName: row.repo_name,
    slug: row.slug,
    name: row.name,
    color: typeof row.color === 'string' ? row.color : null,
    createdAt: toTimestamp(row.created_at),
    updatedAt: toTimestamp(row.updated_at),
    deletedAt: toNullableTimestamp(row.deleted_at),
  };
}

export function getCategoryRecord(
  sqlite: BetterSqlite3.Database,
  id: string,
): RepoCategoryRecord | undefined {
  const row = sqlite
    .prepare(
      `SELECT id, slug, name, color, sort_order, created_at, updated_at, deleted_at
       FROM repo_categories WHERE id = ?`,
    )
    .get(id) as RawCategoryRow | undefined;
  return row === undefined ? undefined : mapCategoryRow(row);
}

export function getCategoryRecordBySlug(
  sqlite: BetterSqlite3.Database,
  slug: string,
): RepoCategoryRecord | undefined {
  const row = sqlite
    .prepare(
      `SELECT id, slug, name, color, sort_order, created_at, updated_at, deleted_at
       FROM repo_categories WHERE slug = ?`,
    )
    .get(slug) as RawCategoryRow | undefined;
  return row === undefined ? undefined : mapCategoryRow(row);
}

export function listCategoryRecords(
  sqlite: BetterSqlite3.Database,
  includeDeleted = false,
): RepoCategoryRecord[] {
  const rows = sqlite
    .prepare(
      `SELECT id, slug, name, color, sort_order, created_at, updated_at, deleted_at
       FROM repo_categories
       ${includeDeleted ? '' : 'WHERE deleted_at IS NULL'}
       ORDER BY sort_order ASC, created_at ASC, id ASC`,
    )
    .all() as RawCategoryRow[];
  const records: RepoCategoryRecord[] = [];
  for (const row of rows) {
    const mapped = mapCategoryRow(row);
    if (mapped !== undefined) {
      records.push(mapped);
    }
  }
  return records;
}

export function countCategoryRecords(sqlite: BetterSqlite3.Database): number {
  const row = sqlite.prepare('SELECT COUNT(*) AS count FROM repo_categories').get() as
    CountRow | undefined;
  return typeof row?.count === 'number' && row.count > 0 ? Math.floor(row.count) : 0;
}

export function countActiveCategoryRecords(sqlite: BetterSqlite3.Database): number {
  const row = sqlite
    .prepare('SELECT COUNT(*) AS count FROM repo_categories WHERE deleted_at IS NULL')
    .get() as CountRow | undefined;
  return typeof row?.count === 'number' && row.count > 0 ? Math.floor(row.count) : 0;
}

export function categoryRepoCounts(sqlite: BetterSqlite3.Database): Map<string, number> {
  const rows = sqlite
    .prepare(
      `SELECT category_id AS category_id, COUNT(*) AS count
       FROM doc_repos
       WHERE category_id IS NOT NULL
       GROUP BY category_id`,
    )
    .all() as Array<{ category_id?: unknown; count?: unknown }>;
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.category_id === 'string') {
      counts.set(
        row.category_id,
        typeof row.count === 'number' && row.count > 0 ? Math.floor(row.count) : 0,
      );
    }
  }
  return counts;
}

export function categoryRepoCount(sqlite: BetterSqlite3.Database, categoryId: string): number {
  const row = sqlite
    .prepare('SELECT COUNT(*) AS count FROM doc_repos WHERE category_id = ?')
    .get(categoryId) as CountRow | undefined;
  return typeof row?.count === 'number' && row.count > 0 ? Math.floor(row.count) : 0;
}

export function getTagRecord(
  sqlite: BetterSqlite3.Database,
  repoName: string,
  id: string,
): RepoTagRecord | undefined {
  const row = sqlite
    .prepare(
      `SELECT id, repo_name, slug, name, color, created_at, updated_at, deleted_at
       FROM repo_tags WHERE repo_name = ? AND id = ?`,
    )
    .get(repoName, id) as RawTagRow | undefined;
  return row === undefined ? undefined : mapTagRow(row);
}

export function getTagRecordBySlug(
  sqlite: BetterSqlite3.Database,
  repoName: string,
  slug: string,
): RepoTagRecord | undefined {
  const row = sqlite
    .prepare(
      `SELECT id, repo_name, slug, name, color, created_at, updated_at, deleted_at
       FROM repo_tags WHERE repo_name = ? AND slug = ?`,
    )
    .get(repoName, slug) as RawTagRow | undefined;
  return row === undefined ? undefined : mapTagRow(row);
}

export function listTagRecords(
  sqlite: BetterSqlite3.Database,
  repoName: string,
  includeDeleted = false,
): RepoTagRecord[] {
  const rows = sqlite
    .prepare(
      `SELECT id, repo_name, slug, name, color, created_at, updated_at, deleted_at
       FROM repo_tags
       WHERE repo_name = ?${includeDeleted ? '' : ' AND deleted_at IS NULL'}
       ORDER BY created_at ASC, name ASC, id ASC`,
    )
    .all(repoName) as RawTagRow[];
  const records: RepoTagRecord[] = [];
  for (const row of rows) {
    const mapped = mapTagRow(row);
    if (mapped !== undefined) {
      records.push(mapped);
    }
  }
  return records;
}

export function countActiveTags(sqlite: BetterSqlite3.Database, repoName: string): number {
  const row = sqlite
    .prepare('SELECT COUNT(*) AS count FROM repo_tags WHERE repo_name = ? AND deleted_at IS NULL')
    .get(repoName) as CountRow | undefined;
  return typeof row?.count === 'number' && row.count > 0 ? Math.floor(row.count) : 0;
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
    // Corrupt JSON in docs.tags: ignore instead of failing view aggregation.
  }
  return [];
}

/**
 * Count documents per active tag slug in a repository. A document counts once
 * for each distinct normalized tag slug present in its resolved `docs.tags`.
 */
export function tagDocCounts(
  sqlite: BetterSqlite3.Database,
  repoName: string,
): Map<string, number> {
  const rows = sqlite
    .prepare('SELECT tags FROM docs WHERE root_name = ?')
    .all(repoName) as DocTagsRow[];
  const counts = new Map<string, number>();
  for (const row of rows) {
    const slugs = new Set<string>();
    for (const tag of parseStringArray(row.tags)) {
      const slug = normalizeTaxonomySlug(tag);
      if (slug !== '') {
        slugs.add(slug);
      }
    }
    for (const slug of slugs) {
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
  }
  return counts;
}

export function tagDocCount(
  sqlite: BetterSqlite3.Database,
  repoName: string,
  slug: string,
): number {
  return tagDocCounts(sqlite, repoName).get(slug) ?? 0;
}

export function toRepoCategoryView(
  record: RepoCategoryRecord,
  repoCount: number,
): RepoCategoryView {
  return {
    id: record.id,
    slug: record.slug,
    name: record.name,
    color: record.color,
    sortOrder: record.sortOrder,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    deletedAt: record.deletedAt,
    repoCount,
  };
}

export function toRepoTagView(record: RepoTagRecord, docCount: number): RepoTagView {
  return {
    id: record.id,
    repoName: record.repoName,
    slug: record.slug,
    name: record.name,
    color: record.color,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    deletedAt: record.deletedAt,
    docCount,
  };
}
