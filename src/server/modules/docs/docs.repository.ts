import { and, asc, count, eq, sql, type SQL } from 'drizzle-orm';
import { docs, type SciworkDb } from '@server/core/db/index.js';
import type {
  DocDetail,
  DocListQuery,
  DocRepoAddRequest,
  DocRepoDeleteResponse,
  DocRepoDiscoverRequest,
  DocRepoDiscoverResponse,
  DocRepoListQuery,
  DocRepoView,
  DocRepoSyncResponse,
  DocSummary,
  RepoCategoryCreateInput,
  RepoCategoryDeleteResponse,
  RepoCategoryListQuery,
  RepoCategoryUpdateInput,
  RepoCategoryView,
  RepoTagCreateInput,
  RepoTagDiscoverResponse,
  RepoTagImportRequest,
  RepoTagImportResponse,
  RepoTagListQuery,
  RepoTagUpdateInput,
  RepoTagView,
  SearchQuery,
  SearchResponse,
  TaxonomyEvent,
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

  private static tagExists(tag: string): SQL {
    return sql`EXISTS (SELECT 1 FROM json_each(${docs.tags}) AS je WHERE lower(je.value) = lower(${tag}))`;
  }

  private buildFilters(
    query: Pick<DocListQuery, 'directory' | 'tag' | 'tags' | 'repo' | 'folder'>,
  ): SQL[] {
    const filters: SQL[] = [];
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
      filters.push(DocsRepository.tagExists(query.tag));
    }
    // Multi-tag filter is AND: each requested tag must exist in docs.tags
    // (case-insensitive, matching the core search filter).
    for (const tag of query.tags ?? []) {
      filters.push(DocsRepository.tagExists(tag));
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

  async list(query: DocRepoListQuery = {}): Promise<DocRepoView[]> {
    return Promise.resolve(this.manager.list(query));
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

  async updateCategory(name: string, categoryId: string | null): Promise<DocRepoView> {
    return Promise.resolve(this.manager.updateCategory(name, categoryId));
  }

  async listCategories(options: RepoCategoryListQuery = {}): Promise<RepoCategoryView[]> {
    return Promise.resolve(this.manager.listCategories(options));
  }

  async createCategory(input: RepoCategoryCreateInput): Promise<RepoCategoryView> {
    return Promise.resolve(this.manager.createCategory(input));
  }

  async updateCategoryDef(id: string, input: RepoCategoryUpdateInput): Promise<RepoCategoryView> {
    return Promise.resolve(this.manager.updateCategoryDef(id, input));
  }

  async deleteCategory(id: string): Promise<RepoCategoryDeleteResponse> {
    return Promise.resolve(this.manager.deleteCategory(id));
  }

  async restoreCategory(id: string): Promise<RepoCategoryView> {
    return Promise.resolve(this.manager.restoreCategory(id));
  }

  async listTags(name: string, options: RepoTagListQuery = {}): Promise<RepoTagView[]> {
    return Promise.resolve(this.manager.listTags(name, options));
  }

  async createTag(name: string, input: RepoTagCreateInput): Promise<RepoTagView> {
    return Promise.resolve(this.manager.createTag(name, input));
  }

  async updateTag(name: string, id: string, input: RepoTagUpdateInput): Promise<RepoTagView> {
    return Promise.resolve(this.manager.updateTag(name, id, input));
  }

  async deleteTag(name: string, id: string): Promise<RepoTagView> {
    return Promise.resolve(this.manager.deleteTag(name, id));
  }

  async restoreTag(name: string, id: string): Promise<RepoTagView> {
    return Promise.resolve(this.manager.restoreTag(name, id));
  }

  async discoverTags(name: string): Promise<RepoTagDiscoverResponse> {
    return Promise.resolve(this.manager.discoverTags(name));
  }

  async importTags(name: string, input: RepoTagImportRequest): Promise<RepoTagImportResponse> {
    return Promise.resolve(this.manager.importTags(name, input));
  }

  async history(name?: string, limit?: number): Promise<TaxonomyEvent[]> {
    return Promise.resolve(this.manager.history(name, limit));
  }

  async listSourceRoots(): Promise<RepoSourceRoot[]> {
    return Promise.resolve(this.manager.listSourceRoots());
  }
}
