import type { DatabaseHandle, SciworkDb } from '@server/core/db/index.js';
import type {
  SciworkConfig,
  DocRepoAddRequest,
  DocRepoDeleteResponse,
  DocRepoDiscoverRequest,
  DocRepoDiscoverResponse,
  DocRepoListQuery,
  DocRepoView,
  DocRepoSyncResponse,
  DocStats,
  ProxyRoute,
  ProxyRouteCreate,
  ProxyRouteView,
  ReindexResponse,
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
import type { Logger } from 'pino';
import type { FeatureServices } from '../feature-services.js';

/**
 * Structural ports for the core services used by the HTTP layer. Keeping them
 * narrow makes it easy to inject fakes in tests while the real core
 * implementations satisfy these shapes structurally.
 */

/** A document source root: one imported repository's selected docs folder. */
export interface RepoSourceRoot {
  name: string;
  path: string;
}

export interface IndexerLike {
  /** Full rebuild over every imported repository in `doc_repos`. */
  reindex(): Promise<ReindexResponse>;
  /** Rebuild a single repository; core throws a 404 AppError when unknown. */
  reindexRepo(name: string): Promise<ReindexResponse>;
  getStats(): Promise<DocStats>;
}

export interface SearchEngineLike {
  search(input: SearchQuery): SearchResponse;
}

/**
 * Port over the core DocRepoManager: GitHub/Gitea repository document sources
 * (discover / add / list / get / sync / remove), the repository category
 * dictionary, per-repository tag definitions, taxonomy history and the dynamic
 * list of source roots used to validate doc details and assets. Read/taxonomy
 * methods may be sync or async in core; the server awaits them through
 * Promise.resolve. Core AppErrors (REPO_NOT_FOUND / CATEGORY_NOT_FOUND /
 * TAG_NOT_FOUND / conflicts) are propagated unchanged to HTTP and MCP.
 */
export interface RepoManagerLike {
  discover(input: DocRepoDiscoverRequest): Promise<DocRepoDiscoverResponse>;
  add(input: DocRepoAddRequest): Promise<DocRepoView>;
  list(query?: DocRepoListQuery): DocRepoView[] | Promise<DocRepoView[]>;
  get(name: string): DocRepoView | undefined | Promise<DocRepoView | undefined>;
  sync(name: string): Promise<DocRepoSyncResponse>;
  remove(name: string): Promise<DocRepoDeleteResponse>;
  updateCategory(name: string, categoryId: string | null): DocRepoView | Promise<DocRepoView>;
  listCategories(options?: RepoCategoryListQuery): RepoCategoryView[] | Promise<RepoCategoryView[]>;
  createCategory(input: RepoCategoryCreateInput): RepoCategoryView | Promise<RepoCategoryView>;
  updateCategoryDef(
    id: string,
    input: RepoCategoryUpdateInput,
  ): RepoCategoryView | Promise<RepoCategoryView>;
  deleteCategory(id: string): RepoCategoryDeleteResponse | Promise<RepoCategoryDeleteResponse>;
  restoreCategory(id: string): RepoCategoryView | Promise<RepoCategoryView>;
  listTags(name: string, options?: RepoTagListQuery): RepoTagView[] | Promise<RepoTagView[]>;
  createTag(name: string, input: RepoTagCreateInput): RepoTagView | Promise<RepoTagView>;
  updateTag(
    name: string,
    id: string,
    input: RepoTagUpdateInput,
  ): RepoTagView | Promise<RepoTagView>;
  deleteTag(name: string, id: string): RepoTagView | Promise<RepoTagView>;
  restoreTag(name: string, id: string): RepoTagView | Promise<RepoTagView>;
  discoverTags(name: string): RepoTagDiscoverResponse | Promise<RepoTagDiscoverResponse>;
  importTags(
    name: string,
    input: RepoTagImportRequest,
  ): RepoTagImportResponse | Promise<RepoTagImportResponse>;
  history(name?: string, limit?: number): TaxonomyEvent[] | Promise<TaxonomyEvent[]>;
  listSourceRoots(): RepoSourceRoot[] | Promise<RepoSourceRoot[]>;
}

export interface ResolvedProxyTarget {
  route: ProxyRoute;
  upstream: string;
  targetUrl: string;
}

export interface ProxyRegistryLike {
  start(): void;
  stop(): void;
  refresh(): void;
  checkNow(routeId?: string): Promise<void>;
  resolve(request: {
    host?: string;
    path: string;
    search?: string;
  }): Promise<ResolvedProxyTarget | null>;
  /** Pure route lookup (no round-robin cursor / health/SSRF work); used by the root portal. */
  match(request: { host?: string; path: string }): ProxyRoute | undefined;
  listViews(): ProxyRouteView[];
  getView(id: string): ProxyRouteView | undefined;
}

export interface ProxyRepositoryLike {
  list(): ProxyRoute[];
  get(id: string): ProxyRoute | undefined;
  getByName(name: string): ProxyRoute | undefined;
  create(input: ProxyRouteCreate, now?: number): ProxyRoute;
  update(id: string, input: ProxyRouteCreate, now?: number): ProxyRoute;
  remove(id: string): boolean;
}

/** TLS credentials shared by both listeners (from config.server.tls). */
export interface TlsCredentials {
  key: Buffer | string;
  cert: Buffer | string;
}

/** Dependencies required to build the control API Fastify instance. */
export interface AppDeps {
  config: SciworkConfig;
  db: SciworkDb;
  indexer: IndexerLike;
  repoManager: RepoManagerLike;
  searchService: SearchEngineLike;
  proxyRepository: ProxyRepositoryLike;
  registry: ProxyRegistryLike;
  /**
   * Shared feature-service instances (docs/repos/search/proxy). When provided
   * the HTTP API reuses them instead of building new ones, so it observes the
   * exact same instances as the gateway MCP tools. Optional for backwards
   * compatibility with direct buildApp callers.
   */
  services?: FeatureServices;
  /** Built Web assets directory (dist/public). Defaults to auto-detection. */
  webDistDir?: string;
  /** Injected pino logger (tests capture logs with this). */
  logger?: Logger;
  /** Timestamp used for health.uptimeSeconds (defaults to Date.now()). */
  startedAt?: number;
  /** When set, the Fastify server is created with HTTPS (key + cert). */
  https?: TlsCredentials;
}

/** Dependencies returned by createDependencies(): AppDeps plus the DB handle. */
export interface ServerDependencies extends AppDeps {
  dbHandle: DatabaseHandle;
  logger: Logger;
}

/** Dependencies required to build the transparent gateway Fastify instance. */
export interface GatewayDeps {
  config: SciworkConfig;
  registry: ProxyRegistryLike;
  /**
   * Shared feature-service instances used by the built-in `/mcp` endpoint.
   * `src/server/index.ts` passes the same object as `buildApp`; when omitted
   * (e.g. legacy gateway-only tests) `/mcp` answers with a JSON-RPC
   * "MCP unavailable" error while all proxy/workbench behavior is unchanged.
   */
  services?: FeatureServices;
  logger?: Logger;
  startedAt?: number;
  /** Same TLS credentials as the control API when config.server.tls is set. */
  https?: TlsCredentials;
}
