import type { FastifyInstance } from 'fastify';
import { API_PREFIX, APP_NAME, APP_VERSION, type HealthResponse } from '@shared/index.js';
import type { AppDeps } from './types/app.js';
import { createFeatureServices, type FeatureServices } from './feature-services.js';
import { registerDocsRoutes } from './modules/docs/docs.routes.js';
import { registerProxyRoutes } from './modules/proxy/proxy.routes.js';
import { registerLocalOnlyGuard } from './middlewares/local-only-guard.js';

export type ApiRouteDeps = Pick<
  AppDeps,
  'config' | 'db' | 'indexer' | 'repoManager' | 'searchService' | 'proxyRepository' | 'registry'
> & {
  startedAt: number;
  /** Shared feature services; when omitted they are assembled from the raw deps. */
  services?: FeatureServices;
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
 * Mount every control API route under `/api/v1` (health included). All request
 * validation happens in the module controllers via the shared zod schemas;
 * Fastify's schema validators are disabled instance-wide, so route schemas are
 * documentation only.
 *
 * The unified feature services (`docs`, `repos`, `search`, `proxy`) are shared
 * with the gateway MCP endpoint: `src/server/index.ts` (and `buildApp` when no
 * services are supplied) assembles them once through `createFeatureServices`.
 */
export async function registerApiRoutes(app: FastifyInstance, deps: ApiRouteDeps): Promise<void> {
  const services =
    deps.services ??
    createFeatureServices({
      config: deps.config,
      db: deps.db,
      indexer: deps.indexer,
      repoManager: deps.repoManager,
      searchService: deps.searchService,
      proxyRepository: deps.proxyRepository,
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
            description: '免 token、免本机校验；supervisor 与健康检查用它判断服务就绪。',
          },
        },
        (_request, reply) => {
          reply.code(200).send(buildHealthResponse(deps.startedAt));
        },
      );

      // Merged docs module: `/docs/repos*` MUST be registered before the
      // `/docs/*` wildcard (handled inside registerDocsRoutes: repos → docs →
      // search) so a repository path is never interpreted as a document id.
      registerDocsRoutes(api, {
        docs: services.docs,
        repos: services.repos,
        search: services.search,
        workbenchPath: deps.config.server.workbenchPath,
      });
      registerProxyRoutes(api, { service: services.proxy });
      done();
    },
    { prefix: API_PREFIX },
  );
}
