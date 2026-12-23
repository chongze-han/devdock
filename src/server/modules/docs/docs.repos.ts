import { NotFoundError } from '@server/core/errors/index.js';
import type {
  DocRepoAddRequest,
  DocRepoDeleteResponse,
  DocRepoDiscoverRequest,
  DocRepoDiscoverResponse,
  DocRepoListQuery,
  DocRepoListResponse,
  DocRepoView,
  DocRepoSyncResponse,
  RepoCategoryCreateInput,
  RepoCategoryDeleteResponse,
  RepoCategoryListQuery,
  RepoCategoryListResponse,
  RepoCategoryUpdateInput,
  RepoCategoryView,
  RepoTagCreateInput,
  RepoTagDiscoverResponse,
  RepoTagImportRequest,
  RepoTagImportResponse,
  RepoTagListQuery,
  RepoTagListResponse,
  RepoTagUpdateInput,
  RepoTagView,
  TaxonomyHistoryQuery,
  TaxonomyHistoryResponse,
} from '@shared/index.js';
import type { RepoRepository } from './docs.repository.js';

export interface ReposServiceOptions {
  repository: RepoRepository;
}

/**
 * Repository document-source and taxonomy use cases. The core manager
 * validates URLs/categories/tags, performs sparse clones, writes `doc_repos`,
 * `repo_categories` / `repo_tags` / `taxonomy_events` and triggers per-repo
 * indexing; this service shapes list/response envelopes and turns a missing
 * repository read into the feature's stable 404. Core AppErrors (including
 * REPO_NOT_FOUND / CATEGORY_NOT_FOUND / TAG_NOT_FOUND / conflicts) are
 * propagated unchanged for HTTP and MCP callers.
 */
export class ReposService {
  private readonly repository: RepoRepository;

  constructor(options: ReposServiceOptions) {
    this.repository = options.repository;
  }

  async list(query: DocRepoListQuery = {}): Promise<DocRepoListResponse> {
    return { items: await this.repository.list(query) };
  }

  async discover(input: DocRepoDiscoverRequest): Promise<DocRepoDiscoverResponse> {
    return this.repository.discover(input);
  }

  async add(input: DocRepoAddRequest): Promise<DocRepoView> {
    return this.repository.add(input);
  }

  async get(name: string): Promise<DocRepoView> {
    const view = await this.repository.get(name);
    if (view === undefined) {
      // Same code as the core manager's requireView()/sync()/remove() so API
      // clients (Web/API/MCP) can branch on one "repository not found" code.
      throw new NotFoundError('文档仓库不存在', {
        code: 'REPO_NOT_FOUND',
        details: { name },
      });
    }
    return view;
  }

  async sync(name: string): Promise<DocRepoSyncResponse> {
    return this.repository.sync(name);
  }

  async remove(name: string): Promise<DocRepoDeleteResponse> {
    return this.repository.remove(name);
  }

  // -------------------------------------------------------------------------
  // Repository category dictionary
  // -------------------------------------------------------------------------

  async listCategories(query: RepoCategoryListQuery = {}): Promise<RepoCategoryListResponse> {
    return { items: await this.repository.listCategories(query) };
  }

  async createCategory(input: RepoCategoryCreateInput): Promise<RepoCategoryView> {
    return this.repository.createCategory(input);
  }

  async updateCategoryDef(id: string, input: RepoCategoryUpdateInput): Promise<RepoCategoryView> {
    return this.repository.updateCategoryDef(id, input);
  }

  async deleteCategory(id: string): Promise<RepoCategoryDeleteResponse> {
    return this.repository.deleteCategory(id);
  }

  async restoreCategory(id: string): Promise<RepoCategoryView> {
    return this.repository.restoreCategory(id);
  }

  /** Assign a repository to a category (or clear it with `categoryId: null`). */
  async setRepoCategory(name: string, categoryId: string | null): Promise<DocRepoView> {
    return this.repository.updateCategory(name, categoryId);
  }

  // -------------------------------------------------------------------------
  // Per-repository tag definitions
  // -------------------------------------------------------------------------

  async listTags(name: string, query: RepoTagListQuery = {}): Promise<RepoTagListResponse> {
    return { items: await this.repository.listTags(name, query) };
  }

  async createTag(name: string, input: RepoTagCreateInput): Promise<RepoTagView> {
    return this.repository.createTag(name, input);
  }

  async updateTag(name: string, id: string, input: RepoTagUpdateInput): Promise<RepoTagView> {
    return this.repository.updateTag(name, id, input);
  }

  async deleteTag(name: string, id: string): Promise<RepoTagView> {
    return this.repository.deleteTag(name, id);
  }

  async restoreTag(name: string, id: string): Promise<RepoTagView> {
    return this.repository.restoreTag(name, id);
  }

  async discoverTags(name: string): Promise<RepoTagDiscoverResponse> {
    return this.repository.discoverTags(name);
  }

  async importTags(name: string, input: RepoTagImportRequest): Promise<RepoTagImportResponse> {
    return this.repository.importTags(name, input);
  }

  // -------------------------------------------------------------------------
  // Taxonomy audit history
  // -------------------------------------------------------------------------

  async history(query: TaxonomyHistoryQuery): Promise<TaxonomyHistoryResponse> {
    return { items: await this.repository.history(query.repo, query.limit) };
  }
}
