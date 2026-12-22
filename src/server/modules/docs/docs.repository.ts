import { and, asc, count, eq, sql, type SQL } from 'drizzle-orm';
import { docs, type SciworkDb } from '@server/core/db/index.js';
import type {
  DocDetail,
  DocListQuery,
  DocRepoAddRequest,
  DocRepoDeleteResponse,
  DocRepoDiscoverRequest,
  DocRepoDiscoverResponse,
  DocRepoView,
  DocRepoSyncResponse,
  DocSummary,
  SearchQuery,
  SearchResponse,
} from '@shared/index.js';
import type { DocsRow } from '@server/core/db/index.js';
import type { RepoManagerLike, RepoSourceRoot, SearchEngineLike } from '../../types/app.js';

export interface DocListResult {
  items: DocSummary[];
  total: number;
}

/** Escape LIKE wildcards; used together with `ESCAPE '\'` in SQL. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function toSummary(row: DocsRow): DocSummary {
  return {
    id: row.id,
    root: row.rootName,
    path: row.relPath,
    directory: row.directory,
    title: row.title,
    category: row.category as DocSummary['category'],
    tags: Array.isArray(row.tags) ? row.tags : [],
    date: row.date ?? null,
    description: row.description ?? null,
    excerpt: row.excerpt,
    size: row.size,
    mtimeMs: row.mtimeMs,
    indexedAt: row.indexedAt,
  };
}

/**
 * SQL access for the docs library. Listing never selects html/toc/frontmatter
 * so payloads stay small; pagination happens in SQL with a stable ordering.
 */
export class DocsRepository {
  private readonly db: SciworkDb;

  constructor(db: SciworkDb) {
    this.db = db;
  }

  private buildFilters(
    query: Pick<DocListQuery, 'directory' | 'tag' | 'category' | 'repo' | 'folder'>,
  ): SQL[] {
    const filters: SQL[] = [];
    if (query.category !== undefined) {
      filters.push(eq(docs.category, query.category));
    }
    if (query.repo !== undefined) {
      // A document's repository source is its root namespace (`docs.rootName`).
      filters.push(eq(docs.rootName, query.repo));
      if (query.folder !== undefined) {
        // Exact directory: docs directly in the selected repo folder. `folder=''`
        // means the docs root itself (`directory === repo`); nested folders are
        // served by the repository folder tree, not by recursive matching.
        const directory = query.folder === '' ? query.repo : `${query.repo}/${query.folder}`;
        filters.push(eq(docs.directory, directory));
      }
    }
    if (query.directory !== undefined) {
      const directory = query.directory;
      // Prefix semantics on path segment boundaries (same as search filters):
      // selecting `sample/research` also includes `sample/research/sub`.
      filters.push(
        sql`(${docs.directory} = ${directory} OR ${docs.directory} LIKE ${`${escapeLike(directory)}/%`} ESCAPE '\\')`,
      );
    }
    if (query.tag !== undefined) {
      filters.push(
        sql`EXISTS (SELECT 1 FROM json_each(${docs.tags}) AS je WHERE lower(je.value) = lower(${query.tag}))`,
      );
    }
    return filters;
  }

  list(query: DocListQuery): DocListResult {
    const filters = this.buildFilters(query);
    const where = filters.length > 0 ? and(...filters) : undefined;

    const rows = this.db
      .select()
      .from(docs)
      .where(where)
      .orderBy(asc(docs.directory), asc(docs.title), asc(docs.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)
      .all();

    const totalRow = this.db.select({ value: count() }).from(docs).where(where).get();

    return {
      items: rows.map(toSummary),
      total: Number(totalRow?.value ?? 0),
    };
  }

  getById(id: string): DocDetail | undefined {
    const row = this.db.select().from(docs).where(eq(docs.id, id)).get();
    if (!row) {
      return undefined;
    }
    return {
      ...toSummary(row),
      html: row.html,
      toc: Array.isArray(row.toc) ? row.toc : [],
      frontmatter: row.frontmatter,
    };
  }
}

/**
 * Thin adapter around the core search engine (FTS5 trigram + LIKE fallback).
 * Keeping the engine behind a repository port lets the docs module be tested
 * with a deterministic fake while production wires the real SQLite engine.
 */
export class SearchRepository {
  private readonly engine: SearchEngineLike;

  constructor(engine: SearchEngineLike) {
    this.engine = engine;
  }

  search(input: SearchQuery): SearchResponse {
    return this.engine.search(input);
  }
}

/**
 * Port over the core DocRepoManager. All git / filesystem / database work for
 * repository document sources stays in core; this adapter keeps the docs
 * module testable with an in-memory manager fake.
 */
export class RepoRepository {
  private readonly manager: RepoManagerLike;

  constructor(manager: RepoManagerLike) {
    this.manager = manager;
  }

  async list(): Promise<DocRepoView[]> {
    return Promise.resolve(this.manager.list());
  }

  async discover(input: DocRepoDiscoverRequest): Promise<DocRepoDiscoverResponse> {
    return this.manager.discover(input);
  }

  async add(input: DocRepoAddRequest): Promise<DocRepoView> {
    return this.manager.add(input);
  }

  async get(name: string): Promise<DocRepoView | undefined> {
    return Promise.resolve(this.manager.get(name));
  }

  async sync(name: string): Promise<DocRepoSyncResponse> {
    return this.manager.sync(name);
  }

  async remove(name: string): Promise<DocRepoDeleteResponse> {
    return this.manager.remove(name);
  }

  async listSourceRoots(): Promise<RepoSourceRoot[]> {
    return Promise.resolve(this.manager.listSourceRoots());
  }
}
