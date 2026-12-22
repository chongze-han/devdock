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
import { DockerRepository } from './features/docker/docker.repository.js';
import { DockerService } from './features/docker/docker.service.js';
import { registerDockerRoutes } from './features/docker/docker.routes.js';
import { registerLocalOnlyGuard } from './middlewares/local-only-guard.js';

export type ApiRouteDeps = Pick<
  AppDeps,
  'config' | 'db' | 'indexer' | 'searchService' | 'proxyRepository' | 'registry' | 'dockerService'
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
 * Compose the feature services and mount every control API route under
 * `/api/v1` (health included). All request validation happens in the feature
 * controllers via the shared zod schemas; Fastify's schema validators are
 * disabled instance-wide, so route schemas are documentation only.
 */
export async function registerApiRoutes(app: FastifyInstance, deps: ApiRouteDeps): Promise<void> {
  const docsService = new DocsService({
    repository: new DocsRepository(deps.db),
    indexer: deps.indexer,
    roots: deps.config.docs.roots,
  });
  const searchService = new SearchService({
    repository: new SearchRepository(deps.searchService),
  });
  const proxyService = new ProxyService({
    config: deps.config,
    repository: deps.proxyRepository,
    registry: deps.registry,
  });
  const dockerService = new DockerService({
    repository: new DockerRepository(deps.dockerService),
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

      registerDocsRoutes(api, { service: docsService });
      registerSearchRoutes(api, { service: searchService });
      registerProxyRoutes(api, { service: proxyService });
      registerDockerRoutes(api, { service: dockerService });
      done();
    },
    { prefix: API_PREFIX },
  );
}
