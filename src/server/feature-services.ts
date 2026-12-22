import type { DevdockDb } from '@server/core/db/index.js';
import type { DevdockConfig } from '@shared/index.js';
import {
  DocsRepository,
  RepoRepository,
  SearchRepository,
} from './modules/docs/docs.repository.js';
import { DocsService } from './modules/docs/docs.service.js';
import { ReposService } from './modules/docs/docs.repos.js';
import { SearchService } from './modules/docs/docs.search.js';
import { ProxyService } from './modules/proxy/proxy.service.js';
import type {
  IndexerLike,
  ProxyRegistryLike,
  ProxyRepositoryLike,
  RepoManagerLike,
  SearchEngineLike,
} from './types/app.js';

/**
 * Raw dependencies needed to assemble the unified feature services. These are
 * the same core adapters the HTTP layer used before the single-app merge.
 */
export interface FeatureServiceDeps {
  config: DevdockConfig;
  db: DevdockDb;
  indexer: IndexerLike;
  repoManager: RepoManagerLike;
  searchService: SearchEngineLike;
  proxyRepository: ProxyRepositoryLike;
  registry: ProxyRegistryLike;
}

/**
 * The single set of feature service instances shared by the HTTP control API
 * and the gateway MCP tools. `src/server/index.ts` creates this once per
 * process and passes it to both `buildApp` and `buildGateway`; tests may pass
 * the same object to both builders to guarantee mutation visibility.
 */
export interface FeatureServices {
  docs: DocsService;
  repos: ReposService;
  search: SearchService;
  proxy: ProxyService;
}

/** Assemble DocsService / ReposService / SearchService / ProxyService exactly once. */
export function createFeatureServices(deps: FeatureServiceDeps): FeatureServices {
  const docs = new DocsService({
    repository: new DocsRepository(deps.db),
    indexer: deps.indexer,
    repoManager: deps.repoManager,
  });
  const repos = new ReposService({
    repository: new RepoRepository(deps.repoManager),
  });
  const search = new SearchService({
    repository: new SearchRepository(deps.searchService),
  });
  const proxy = new ProxyService({
    config: deps.config,
    repository: deps.proxyRepository,
    registry: deps.registry,
  });
  return { docs, repos, search, proxy };
}
