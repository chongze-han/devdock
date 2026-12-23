import Fastify, { LogController, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { APP_NAME, APP_VERSION } from '@shared/index.js';
import type { AppDeps } from './types/app.js';
import { createLogger } from './lib/logger.js';
import { mapError, sendMappedError } from './lib/http-errors.js';
import { logRequestOutcome, recordRequestFailure, startRequestTimer } from './lib/request-meta.js';
import { resolveRequestId } from './lib/request-id.js';
import { defaultWebDistDir, registerWebHost } from './lib/web.js';
import { registerRequestContext } from './middlewares/request-context.js';
import { registerErrorHandler } from './middlewares/error-handler.js';
import { registerNotFoundHandler } from './middlewares/not-found-handler.js';
import { registerApiRoutes } from './routes.js';
import { createFeatureServices } from './feature-services.js';

/** Control API bodies are tiny JSON documents; 1 MiB is plenty and is checked by Fastify's JSON parser. */
const API_BODY_LIMIT = 1024 * 1024;

/**
 * Build the control API / Web host Fastify instance.
 *
 * - zod validates every request in the controllers (Fastify's AJV validator is
 *   replaced with a pass-through because route schemas are documentation only);
 * - request id + one structured completion log per request;
 * - helmet, configured CORS, Swagger UI at `/api/docs`, JSON errors only;
 * - static Web hosting + SPA fallback when `webDistDir` contains index.html.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const config = deps.config;
  const startedAt = deps.startedAt ?? Date.now();
  const logger = deps.logger ?? createLogger({ level: config.server.logLevel });
  const allowedOrigins = new Set(config.server.corsOrigins);
  // Reuse the shared services when the caller (index.ts / tests) already
  // created them; otherwise assemble the same instances here. The gateway MCP
  // endpoint receives the exact same object from index.ts when both listeners
  // are started together.
  const services =
    deps.services ??
    createFeatureServices({
      config,
      db: deps.db,
      indexer: deps.indexer,
      repoManager: deps.repoManager,
      searchService: deps.searchService,
      proxyRepository: deps.proxyRepository,
      registry: deps.registry,
    });

  // Fastify infers the logger generic from `loggerInstance` (pino's Logger);
  // cast to the default FastifyInstance so the rest of the server can use the
  // standard request/reply/logger types. Runtime behaviour is unchanged.
  const app = Fastify({
    loggerInstance: logger,
    genReqId: (req) => resolveRequestId(req.headers['x-request-id']),
    logController: new LogController({
      disableRequestLogging: true,
      requestIdLogLabel: 'requestId',
    }),
    trustProxy: false,
    bodyLimit: API_BODY_LIMIT,
    // Route params are validated with zod (taxonomy/repo/route ids max 100 chars).
    // Give the router headroom so an overlong :id still reaches the handler and
    // receives a unified 400 VALIDATION_ERROR instead of Fastify's 414.
    routerOptions: { maxParamLength: 1024 },
    // Close idle keep-alive sockets on app.close() so SIGTERM does not hang
    // waiting for browsers/API clients that keep connections open.
    forceCloseConnections: 'idle',
    ...(deps.https === undefined ? {} : { https: deps.https }),
    // Malformed percent-encoding (e.g. /docs/%E0%A4%A) is rejected by the
    // router before any route handler runs; still answer with our JSON error
    // envelope + request id instead of Fastify's default framework error body.
    frameworkErrors: (error, request, reply) => {
      const mapped = mapError(error);
      startRequestTimer(request);
      recordRequestFailure(request, { code: mapped.code, error: mapped.error ?? error });
      sendMappedError(reply, String(request.id), mapped);
      // No route matched, so the route-level onSend logging hook never runs;
      // emit the completion line here (request id comes from the child logger).
      logRequestOutcome(request, reply);
    },
  }) as unknown as FastifyInstance;

  // All request validation is done with the shared zod schemas in controllers.
  // Route `schema` blocks exist only so @fastify/swagger can publish them; a
  // pass-through validator keeps Fastify from coercing/stripping values or
  // emitting AJV-shaped errors that bypass our error envelope.
  app.setValidatorCompiler(() => (data: unknown) => ({ value: data }));
  app.setSerializerCompiler(() => (data: unknown) => JSON.stringify(data));

  // Request id header, timer and completion log (onSend runs for every reply).
  registerRequestContext(app);
  registerErrorHandler(app);

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'"],
        // Localhost is plain HTTP by default; do not force an HTTPS upgrade.
        upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
    // HSTS only makes sense when the server actually speaks TLS.
    hsts: config.server.tls ? { maxAge: 15552000, includeSubDomains: false } : false,
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      // Non-browser clients (curl, same-origin navigations) send no Origin.
      if (origin === undefined || origin === '') {
        callback(null, true);
        return;
      }
      callback(null, allowedOrigins.has(origin));
    },
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'x-api-token', 'authorization', 'x-request-id'],
    exposedHeaders: ['x-request-id'],
    credentials: false,
    maxAge: 600,
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: `${APP_NAME} 控制 API`,
        version: APP_VERSION,
        description:
          'sciwork 本地开发坞控制面：文档库 / 全文搜索 / 代理路由。所有业务端点位于 /api/v1，错误统一为 { error: { code, message, details?, requestId } }。',
      },
      tags: [
        { name: 'system', description: '健康检查' },
        { name: 'docs', description: 'Markdown 文档库与资源' },
        { name: 'repos', description: 'GitHub / Gitea 文档仓库来源、仓库分类与标签管理' },
        { name: 'search', description: '中文全文搜索（FTS5 trigram + LIKE 回退）' },
        { name: 'proxy', description: '动态反向代理路由管理（热生效）' },
      ],
      components: {
        securitySchemes: {
          apiToken: {
            type: 'apiKey',
            in: 'header',
            name: 'x-api-token',
            description:
              '配置 server.apiToken 后，除 /api/v1/health 外的所有端点都需要该令牌或 Authorization: Bearer。',
          },
        },
      },
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/api/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
      defaultModelsExpandDepth: 0,
      displayRequestDuration: true,
    },
    staticCSP: false,
  });

  await registerApiRoutes(app, {
    config,
    db: deps.db,
    indexer: deps.indexer,
    repoManager: deps.repoManager,
    searchService: deps.searchService,
    proxyRepository: deps.proxyRepository,
    registry: deps.registry,
    services,
    startedAt,
  });

  // Static Web + SPA fallback. @fastify/static serves assets/theme-boot.js;
  // index.html (at `/`, `/index.html` and every SPA deep link) is rendered by
  // the not-found handler so `<base href>` can be injected per request
  // (`/` direct vs `${workbenchPath}/` through the gateway). When dist/public
  // is missing this is a no-op and `/` answers with a JSON hint instead.
  const web = await registerWebHost(app, deps.webDistDir ?? defaultWebDistDir());
  registerNotFoundHandler(app, { web, workbenchPath: config.server.workbenchPath });

  await app.ready();
  return app;
}
