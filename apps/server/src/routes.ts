import type { FastifyInstance } from 'fastify';
import { API_PREFIX, APP_NAME, APP_VERSION, type HealthResponse } from '@devdock/shared';
import type { AppDeps } from './types/app.js';
import { DocsRepository } from './features/docs/docs.repository.js';
import { DocsService } from './features/docs/docs.service.js';
import { registerDocsRoutes } from './features/docs/docs.routes.js';
import { SearchRepository } from './features/search/search.repository.js';
import { SearchService } from './features/search/search.service.js';
import { registerSearchRoutes } from './features/search/search.routes.js';
import { ProxyService } from './features/proxy/proxy.service.js';
import { registerProxyRoutes } from './features/proxy/proxy.routes.js';
import { RepoRepository } from './features/repos/repos.repository.js';
import { ReposService } from './features/repos/repos.service.js';
import { registerReposRoutes } from './features/repos/repos.routes.js';
import { registerLocalOnlyGuard } from './middlewares/local-only-guard.js';

export type ApiRouteDeps = Pick<
  AppDeps,
  'config' | 'db' | 'indexer' | 'repoManager' | 'searchService' | 'proxyRepository' | 'registry'
> & {
  startedAt: number;
};

export function buildHealthResponse(startedAt: number, now: number = Date.now()): HealthResponse {
  return {
    status: 'ok',
    name: APP_NAME,
    version: APP_VERSION,
    uptimeSeconds: Math.max(0, Math.floor((now - startedAt) / 1000)),
    timestamp: now,
  };
}

/**
 * Assemble the feature services and mount every control API route under
 * `/api/v1` (health included). All request validation happens in the feature
 * controllers via the shared zod schemas; Fastify's schema validators are
 * disabled instance-wide, so route schemas are documentation only.
 */
export async function registerApiRoutes(app: FastifyInstance, deps: ApiRouteDeps): Promise<void> {
  const docsService = new DocsService({
    repository: new DocsRepository(deps.db),
    indexer: deps.indexer,
    repoManager: deps.repoManager,
  });
  const reposService = new ReposService({
    repository: new RepoRepository(deps.repoManager),
  });
  const searchService = new SearchService({
    repository: new SearchRepository(deps.searchService),
  });
  const proxyService = new ProxyService({
    config: deps.config,
    repository: deps.proxyRepository,
    registry: deps.registry,
  });

  await app.register(
    (api, _options, done) => {
      // Scoped to the `/api/v1` plugin: runs after helmet/cors onRequest hooks
      // (so auth failures still carry security + CORS headers) and applies to
      // every control API route except `/health`.
      registerLocalOnlyGuard(api, { apiToken: deps.config.server.apiToken });

      api.get(
        '/health',
        {
          schema: {
            tags: ['system'],
            summary: '健康检查',
            description: '免 token、免本机校验；CLI serve 与 supervisor 用它判断服务就绪。',
          },
        },
        (_request, reply) => {
          reply.code(200).send(buildHealthResponse(deps.startedAt));
        },
      );

      // `/docs/repos*` MUST be registered before the `/docs/*` wildcard so a
      // repository path is never interpreted as a document id.
      registerReposRoutes(api, { service: reposService });
      registerDocsRoutes(api, {
        service: docsService,
        workbenchPath: deps.config.server.workbenchPath,
      });
      registerSearchRoutes(api, { service: searchService });
      registerProxyRoutes(api, { service: proxyService });
      done();
    },
    { prefix: API_PREFIX },
  );
}
