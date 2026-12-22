import {
  FTS_FALLBACK,
  FTS_MIN_MATCH_LENGTH,
  FTS_TOKENIZER,
  LIMITS,
  searchQuerySchema,
  searchResponseSchema,
  type DocCategory,
  type SearchQuery,
  type SearchResponse,
  type SearchResult,
} from '@shared/index.js';
import type BetterSqlite3 from 'better-sqlite3';
import type { DevdockDb } from '../db/index.js';
import { ValidationError } from '../errors/index.js';
import {
  analyzeSearchQuery,
  buildLikePattern,
  escapeLikeToken,
  type SearchAnalysis,
} from './query.js';
import { buildTextSnippet, countTokenHits, sanitizeFtsSnippet } from './snippet.js';
import type { SearchEngineOptions } from './types.js';

const FTS_SNIPPET_TOKENS = 24;
const FTS_WEIGHTS = '0, 8, 4, 2, 1';

type SqlParam = string | number | null;

/**
 * `openDatabase().db` is a real better-sqlite3 drizzle instance with the
 * underlying client on `$client`; the narrow `DevdockDb` alias does not expose
 * it in its type, so recover it without `any`.
 */
function getSqliteClient(db: DevdockDb): BetterSqlite3.Database {
  const candidate = db as DevdockDb & { $client?: BetterSqlite3.Database };
  if (candidate.$client === undefined) {
    throw new Error('DevdockDb 未暴露 better-sqlite3 $client，请传入 openDatabase() 返回的 db');
  }
  return candidate.$client;
}

interface FtsRow {
  id: string;
  title: string;
  category: string;
  tags: string;
  date: string | null;
  directory: string;
  body_text: string;
  snippet: string | null;
  rank: number | null;
}

interface LikeRow {
  id: string;
  title: string;
  category: string;
  tags: string;
  date: string | null;
  directory: string;
  body_text: string;
  indexed_at: number;
}

interface PageResult {
  mode: 'fts' | 'like';
  items: SearchResult[];
  total: number;
  totalPages: number;
}

function parseTags(raw: unknown): string[] {
  if (typeof raw !== 'string') {
    return [];
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value)) {
      return value.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // Corrupt JSON in the DB: treat as no tags instead of failing the search.
  }
  return [];
}

function addFilterClauses(query: SearchQuery, clauses: string[], params: SqlParam[]): void {
  if (query.category !== undefined) {
    clauses.push('d.category = ?');
    params.push(query.category);
  }
  if (query.repo !== undefined) {
    clauses.push('d.root_name = ?');
    params.push(query.repo);
  }
  if (query.tag !== undefined) {
    clauses.push(
      'EXISTS (SELECT 1 FROM json_each(d.tags) AS tag_filter WHERE lower(tag_filter.value) = lower(?))',
    );
    params.push(query.tag);
  }
  if (query.directory !== undefined) {
    clauses.push("(d.directory = ? OR d.directory LIKE ? ESCAPE '\\')");
    params.push(query.directory, `${escapeLikeToken(query.directory)}/%`);
  }
}

/**
 * Full text search over `docs`/`docs_fts` (FTS5 trigram) with a bounded LIKE
 * fallback for short tokens. All user input is bound as parameters; FTS tokens
 * are quoted as string literals and LIKE wildcards are escaped.
 */
export class SearchService {
  private readonly db: SearchEngineOptions['db'];
  private readonly now: () => number;

  constructor(options: SearchEngineOptions) {
    this.db = options.db;
    this.now = options.now ?? (() => performance.now());
  }

  search(input: SearchQuery): SearchResponse {
    const startedAt = this.now();
    const parsed = searchQuerySchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('搜索参数无效', {
        details: {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.map((part) => String(part)).join('.'),
            message: issue.message,
          })),
        },
      });
    }
    const query = parsed.data;
    const analysis = analyzeSearchQuery(query.q);

    if (analysis.mode === 'empty') {
      return searchResponseSchema.parse({
        query: analysis.query,
        mode: 'empty',
        items: [],
        total: 0,
        page: query.page,
        pageSize: query.pageSize,
        totalPages: 0,
        tookMs: this.elapsedSince(startedAt),
      });
    }

    let result: PageResult | null = null;
    if (analysis.mode === 'fts') {
      try {
        result = this.runFts(query, analysis);
      } catch {
        // Defensive: if FTS5 cannot parse a pathological query, the LIKE
        // fallback still returns safe, correct results.
        result = null;
      }
    }
    const pageResult = result ?? this.runLike(query, analysis);
    return searchResponseSchema.parse({
      query: analysis.query,
      mode: pageResult.mode,
      items: pageResult.items,
      total: pageResult.total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: pageResult.totalPages,
      tookMs: this.elapsedSince(startedAt),
    });
  }

  private elapsedSince(startedAt: number): number {
    const elapsed = this.now() - startedAt;
    return Number.isFinite(elapsed) ? Math.max(0, Math.round(elapsed)) : 0;
  }

  private runFts(query: SearchQuery, analysis: SearchAnalysis): PageResult {
    const sqlite = getSqliteClient(this.db);
    const ftsQuery = analysis.ftsQuery;
    if (ftsQuery === null) {
      throw new Error('missing FTS query');
    }
    const clauses: string[] = [];
    const filterParams: SqlParam[] = [];
    addFilterClauses(query, clauses, filterParams);
    const filterSql = clauses.length === 0 ? '' : ` AND ${clauses.join(' AND ')}`;
    const whereParams: SqlParam[] = [ftsQuery, ...filterParams];

    const countRow = sqlite
      .prepare(
        `SELECT COUNT(*) AS total FROM docs_fts JOIN docs d ON d.id = docs_fts.doc_id WHERE docs_fts MATCH ?${filterSql}`,
      )
      .get(...whereParams) as { total?: number } | undefined;
    const total = typeof countRow?.total === 'number' ? countRow.total : 0;
    const totalPages = Math.ceil(total / query.pageSize);
    if (total === 0) {
      return { mode: 'fts', items: [], total: 0, totalPages: 0 };
    }
    const offset = (query.page - 1) * query.pageSize;
    if (offset >= total) {
      return { mode: 'fts', items: [], total, totalPages };
    }

    const rows = sqlite
      .prepare(
        `SELECT d.id AS id, d.title AS title, d.category AS category, d.tags AS tags, d.date AS date,
                d.directory AS directory, d.body_text AS body_text,
                snippet(docs_fts, 4, char(1), char(2), '…', ${FTS_SNIPPET_TOKENS}) AS snippet,
                bm25(docs_fts, ${FTS_WEIGHTS}) AS rank
         FROM docs_fts
         JOIN docs d ON d.id = docs_fts.doc_id
         WHERE docs_fts MATCH ?${filterSql}
         ORDER BY bm25(docs_fts, ${FTS_WEIGHTS}) ASC, d.id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...whereParams, query.pageSize, offset) as FtsRow[];

    const items = rows.map((row) => {
      const rawRank = row.rank;
      const score = typeof rawRank === 'number' && Number.isFinite(rawRank) ? -rawRank : 0;
      return {
        id: row.id,
        title: row.title,
        category: row.category as DocCategory,
        tags: parseTags(row.tags),
        date: row.date,
        directory: row.directory,
        snippet: sanitizeFtsSnippet(row.snippet, analysis.tokens, row.body_text),
        score,
      } satisfies SearchResult;
    });
    return { mode: 'fts', items, total, totalPages };
  }

  private runLike(query: SearchQuery, analysis: SearchAnalysis): PageResult {
    const sqlite = getSqliteClient(this.db);
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    addFilterClauses(query, clauses, params);
    for (const token of analysis.tokens) {
      const pattern = buildLikePattern(token);
      clauses.push(
        "(d.title LIKE ? ESCAPE '\\' OR d.tags LIKE ? ESCAPE '\\' OR d.id LIKE ? ESCAPE '\\' OR d.body_text LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern, pattern);
    }
    const whereSql = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`;
    const rows = sqlite
      .prepare(
        `SELECT d.id AS id, d.title AS title, d.category AS category, d.tags AS tags, d.date AS date,
                d.directory AS directory, d.body_text AS body_text, d.indexed_at AS indexed_at
         FROM docs d${whereSql}
         ORDER BY d.indexed_at DESC, d.id ASC
         LIMIT ?`,
      )
      .all(...params, LIMITS.searchFallbackRowsMax) as LikeRow[];

    const lowered = analysis.tokens.map((token) => token.toLowerCase());
    const matched: SearchResult[] = [];
    for (const row of rows) {
      const tags = parseTags(row.tags);
      const fields = [row.title, tags.join(' '), row.id, row.body_text];
      const loweredFields = fields.map((field) => field.toLowerCase());
      const allMatch = lowered.every((token) =>
        loweredFields.some((field) => field.includes(token)),
      );
      if (!allMatch) {
        continue;
      }
      matched.push({
        id: row.id,
        title: row.title,
        category: row.category as DocCategory,
        tags,
        date: row.date,
        directory: row.directory,
        snippet: buildTextSnippet(row.body_text, analysis.tokens),
        score: Math.max(1, countTokenHits(fields, analysis.tokens)),
      });
    }
    const total = matched.length;
    const totalPages = Math.ceil(total / query.pageSize);
    const offset = (query.page - 1) * query.pageSize;
    const items = matched.slice(offset, offset + query.pageSize);
    return { mode: 'like', items, total, totalPages };
  }
}

// Keep the shared constants tree-shakeable and visibly tied to this module's
// documented FTS configuration (the stats endpoint reports the same values).
export const SEARCH_FTS_CONFIG = {
  tokenizer: FTS_TOKENIZER,
  minMatchLength: FTS_MIN_MATCH_LENGTH,
  fallback: FTS_FALLBACK,
} as const;
