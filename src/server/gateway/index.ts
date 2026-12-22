import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import replyFrom from '@fastify/reply-from';
import { AppError, BadRequestError, PayloadTooLargeError } from '@server/core/errors/index.js';
import type { DevdockConfig } from '@shared/index.js';
import type { GatewayDeps, ProxyRegistryLike } from '../types/app.js';
import type { ReplyTarget } from '../types/http.js';
import { createLogger } from '../lib/logger.js';
import { resolveRequestId } from '../lib/request-id.js';
import { registerMcpRoutes } from '../mcp/index.js';
import { logRequestOutcome, recordRequestFailure, startRequestTimer } from '../lib/request-meta.js';
import { splitRawUrl } from '../lib/raw-url.js';
import {
  WORKBENCH_TOKEN_REQUIRED_MESSAGE,
  buildWorkbenchTargetUrl,
  hostPortSuffix,
  isWorkbenchApiBlocked,
} from '../lib/workbench.js';
import { createBodyLimitStream } from './body-limit.js';
import { mapGatewayError, mapReplyFromError, sendGatewayError } from './errors.js';
import {
  applyForwardedRequestHeaders,
  applyForwardedResponseHeaders,
  applyWorkbenchRequestHeaders,
} from './headers.js';
import { PORTAL_CSP, renderPortalHtml } from './portal.js';
import { attachWebSocketProxy } from './websocket.js';

export const GATEWAY_HTTP_METHODS = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
] as const;

/**
 * HTTPS agent used for every gateway forward. TLS verification stays strict for
 * all regular upstreams; only when the control service itself runs with TLS
 * (`server.tls`) do we allow a self-signed certificate on the loopback control
 * target (which is the only place the built-in workbench proxy connects to).
 */
class GatewayHttpsAgent extends https.Agent {
  private readonly relaxLoopback: boolean;

  constructor(relaxLoopback: boolean, options: https.AgentOptions) {
    super(options);
    this.relaxLoopback = relaxLoopback;
  }

  override createConnection(
    options: https.RequestOptions,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    if (this.relaxLoopback) {
      const host = String(options.hostname ?? options.host ?? '').toLowerCase();
      if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]') {
        return super.createConnection({ ...options, rejectUnauthorized: false }, callback);
      }
    }
    return super.createConnection(options, callback);
  }
}

/**
 * For requests whose length is not declared (chunked transfer encoding), pipe
 * the raw client stream through a counting pass-through and hand that stream to
 * reply-from via `request.body`. reply-from then forwards chunks while they
 * arrive and never buffers the whole body; exceeding maxBodyBytes aborts the
 * upstream request and surfaces as a 413 through onError.
 */
function prepareChunkedBody(request: FastifyRequest, maxBodyBytes: number): void {
  if (request.headers['content-length'] !== undefined) {
    return;
  }
  if (request.body === undefined || request.body === null) {
    return;
  }
  if (request.body !== request.raw) {
    // Not the untouched raw stream (unexpected parser result); leave it alone.
    return;
  }
  const limiter = createBodyLimitStream(maxBodyBytes);
  // reply-from's pipeline consumes the error; this listener only avoids an
  // unhandled 'error' event if the stream is torn down before the pipeline
  // attaches its handlers.
  limiter.on('error', () => undefined);
  request.raw.pipe(limiter);
  request.body = limiter;
}

/**
 * Enforce the declared Content-Length limit before anything is resolved or
 * forwarded. Fastify's bodyLimit does not apply to our raw-stream parser, so
 * this check is ours. Returns the Content-Length header value (or undefined
 * when the body is chunked / absent).
 */
function enforceDeclaredBodyLimit(
  request: FastifyRequest,
  maxBodyBytes: number,
): string | undefined {
  const contentLengthHeader = request.headers['content-length'];
  if (contentLengthHeader === undefined) {
    return undefined;
  }
  const declared = Number(contentLengthHeader);
  if (!Number.isFinite(declared) || declared < 0) {
    throw new BadRequestError('Content-Length 请求头非法');
  }
  if (declared > maxBodyBytes) {
    throw new PayloadTooLargeError('请求体超过大小限制');
  }
  return contentLengthHeader;
}

/**
 * Built-in workbench proxy: `/devdock/...` → control service `...` on the
 * control port. Never touches the proxy registry (no DB route, no health
 * polling, no round-robin cursor). `server.apiToken` is passed through
 * untouched; when no token is configured the gateway itself blocks
 * `/devdock/api/*` (except the health probe) so a remote client cannot reach
 * the loopback-only control API through the gateway.
 */
function proxyWorkbenchRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  config: DevdockConfig,
  pathname: string,
  search: string,
): void {
  const workbenchPath = config.server.workbenchPath;
  const strippedPath = pathname.slice(workbenchPath.length) || '/';

  if (config.server.apiToken === undefined && isWorkbenchApiBlocked(strippedPath)) {
    throw new AppError(403, 'WORKBENCH_TOKEN_REQUIRED', WORKBENCH_TOKEN_REQUIRED_MESSAGE);
  }

  const maxBodyBytes = config.gateway.maxBodyBytes;
  const contentLengthHeader = enforceDeclaredBodyLimit(request, maxBodyBytes);
  const targetUrl = buildWorkbenchTargetUrl(config, strippedPath, search);
  if (contentLengthHeader === undefined) {
    prepareChunkedBody(request, maxBodyBytes);
  }

  reply.from(targetUrl, {
    timeout: config.gateway.upstreamTimeoutMs,
    rewriteRequestHeaders: (original, headers) =>
      applyWorkbenchRequestHeaders({
        request: original,
        headers,
        workbenchPath,
        targetUrl,
      }),
    rewriteHeaders: (headers, original) =>
      applyForwardedResponseHeaders(headers, original ?? request),
    onError: (failedReply, { error }) => {
      const info = mapReplyFromError(error);
      const failedRequest = failedReply.request;
      recordRequestFailure(failedRequest, { code: info.code, error });
      failedRequest.log.warn(
        {
          code: info.code,
          status: info.status,
          upstream: 'workbench',
          err: error instanceof Error ? error : undefined,
        },
        'gateway upstream error',
      );
      sendGatewayError(failedReply, String(failedRequest.id), info);
    },
  });
}

/** Render the root navigation portal directly from the live registry snapshot. */
function sendPortal(
  request: FastifyRequest,
  reply: FastifyReply,
  config: DevdockConfig,
  registry: ProxyRegistryLike,
): void {
  const html = renderPortalHtml({
    workbenchPath: config.server.workbenchPath,
    routes: registry.listViews(),
    portSuffix: hostPortSuffix(request.headers.host),
  });
  reply
    .code(200)
    .header('content-type', 'text/html; charset=utf-8')
    .header('content-length', String(Buffer.byteLength(html)))
    .header('cache-control', 'no-store')
    .header('content-security-policy', PORTAL_CSP)
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer')
    .header('x-frame-options', 'DENY')
    .send(html);
}

async function proxyRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  registry: ProxyRegistryLike,
  config: DevdockConfig,
): Promise<void> {
  const { pathname, search } = splitRawUrl(request.raw.url ?? request.url);
  const workbenchPath = config.server.workbenchPath;

  // 1) Built-in workbench always wins over user routes (including root `/`
  //    routes): exact path redirects to the trailing-slash directory form,
  //    preserving the raw query string.
  if (pathname === workbenchPath) {
    reply
      .code(308)
      .header('location', `${workbenchPath}/${search}`)
      .header('cache-control', 'no-store')
      .send();
    return;
  }
  if (pathname.startsWith(`${workbenchPath}/`)) {
    proxyWorkbenchRequest(request, reply, config, pathname, search);
    return;
  }

  // 2) Root navigation portal. GET/HEAD `/` (and `/index.html`) render the
  //    portal only when no enabled root route matches this Host; a matching
  //    `/` route still proxies exactly as before. `registry.match()` does not
  //    consume the round-robin cursor and does not touch upstreams.
  const isGetLike = request.method === 'GET' || request.method === 'HEAD';
  if (isGetLike && (pathname === '/' || pathname === '/index.html')) {
    const rootRoute = registry.match({ host: request.headers.host, path: pathname });
    if (rootRoute === undefined) {
      sendPortal(request, reply, config, registry);
      return;
    }
  }

  // 3) Regular user proxy routes.
  const maxBodyBytes = config.gateway.maxBodyBytes;
  const timeoutMs = config.gateway.upstreamTimeoutMs;
  const contentLengthHeader = enforceDeclaredBodyLimit(request, maxBodyBytes);

  // Host/prefix matching, SSRF policy, health selection and target URL building
  // all happen inside the registry (the same logic the WS upgrade uses).
  const resolved = await registry.resolve({
    host: request.headers.host,
    path: pathname,
    search,
  });
  if (resolved === null) {
    throw new AppError(404, 'NO_ROUTE', '未找到匹配的代理路由');
  }
  const { route, targetUrl, upstream } = resolved;

  if (contentLengthHeader === undefined) {
    prepareChunkedBody(request, maxBodyBytes);
  }

  reply.from(targetUrl, {
    timeout: timeoutMs,
    rewriteRequestHeaders: (original, headers) =>
      applyForwardedRequestHeaders({
        request: original,
        headers,
        route,
        targetUrl,
      }),
    rewriteHeaders: (headers, original) =>
      applyForwardedResponseHeaders(headers, original ?? request),
    onError: (failedReply, { error }) => {
      const info = mapReplyFromError(error);
      const failedRequest = failedReply.request;
      recordRequestFailure(failedRequest, { code: info.code, error });
      failedRequest.log.warn(
        {
          code: info.code,
          status: info.status,
          upstream,
          err: error instanceof Error ? error : undefined,
        },
        'gateway upstream error',
      );
      sendGatewayError(failedReply, String(failedRequest.id), info);
    },
  });
}

/**
 * Build the transparent gateway: a separate Fastify instance that does not use
 * CORS/helmet/body parsing, forwards streaming bodies through @fastify/reply-from
 * over Node http1, proxies `/devdock` to the control service, renders the root
 * service portal, and attaches the WebSocket upgrade proxy to its raw server.
 */
export async function buildGateway(deps: GatewayDeps): Promise<FastifyInstance> {
  const { config, registry } = deps;
  const logger = deps.logger ?? createLogger({ level: config.server.logLevel });

  // See app.ts: cast away the pino-Logger generic inferred from loggerInstance.
  const app = Fastify({
    loggerInstance: logger,
    genReqId: (req) => resolveRequestId(req.headers['x-request-id']),
    logController: new LogController({
      disableRequestLogging: true,
      requestIdLogLabel: 'requestId',
    }),
    trustProxy: false,
    bodyLimit: config.gateway.maxBodyBytes,
    exposeHeadRoutes: false,
    forceCloseConnections: 'idle',
    ...(deps.https === undefined ? {} : { https: deps.https }),
    frameworkErrors: (error, request, reply) => {
      const info = mapGatewayError(error);
      startRequestTimer(request);
      recordRequestFailure(request, { code: info.code, error });
      // frameworkErrors replies use a broader FastifyReply generic; the shape
      // still matches ReplyTarget (header/code/type/send/raw).
      sendGatewayError(reply as unknown as ReplyTarget, String(request.id), info);
      // Router-level rejection: the route onSend hook never runs.
      logRequestOutcome(request, reply);
    },
  }) as unknown as FastifyInstance;

  // Remove all body parsers and register a wildcard parser that returns the raw
  // payload stream without consuming it. request.body === request.raw, so
  // reply-from pipes the original stream (and keeps content-length framing).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (_request, payload, done) => {
    done(null, payload);
  });

  app.addHook('onRequest', (request, reply, done) => {
    startRequestTimer(request);
    reply.header('x-request-id', String(request.id));
    done();
  });

  app.addHook('onSend', (request, reply, payload, done) => {
    logRequestOutcome(request, reply);
    done(null, payload);
  });

  app.setErrorHandler((error, request, reply) => {
    const info = mapGatewayError(error);
    recordRequestFailure(request, { code: info.code, error });
    sendGatewayError(reply, String(request.id), info);
  });

  app.setNotFoundHandler((request, reply) => {
    const info = { status: 404, code: 'NO_ROUTE', message: '未找到匹配的代理路由' };
    recordRequestFailure(request, { code: info.code });
    sendGatewayError(reply, String(request.id), info);
  });

  // Node http1 transport (not undici): reply-from's http1 path removes the
  // socket timeout once a text/event-stream response arrives, so SSE streams
  // are not cut by an idle body timeout. http.requestOptions.timeout is the
  // default for every forwarded request (overridden per call below). Custom
  // agents keep TLS strict for user upstreams but relax self-signed certs on
  // the loopback control target when server.tls is enabled.
  const agentOptions: http.AgentOptions = {
    keepAlive: true,
    keepAliveMsecs: 60 * 1000,
    maxSockets: 2048,
    maxFreeSockets: 2048,
  };
  await app.register(replyFrom, {
    http: {
      requestOptions: { timeout: config.gateway.upstreamTimeoutMs },
      agents: {
        'http:': new http.Agent(agentOptions),
        'https:': new GatewayHttpsAgent(config.server.tls !== undefined, agentOptions),
      },
    },
    disableRequestLogging: true,
  });

  // Built-in MCP endpoint at `/mcp` and `/mcp/`. These static routes MUST be
  // registered before the catch-all proxy routes (`/` and `/*`) so neither a
  // root `/` user route nor any other user proxy route can intercept them.
  // `/mcp` (POST JSON-RPC, stateless Streamable HTTP; non-POST → 405 JSON-RPC)
  // uses the shared feature services directly — never the proxy registry.
  registerMcpRoutes(app, {
    config,
    services: deps.services,
    startedAt: deps.startedAt ?? Date.now(),
  });

  // IMPORTANT: reply.from() answers asynchronously. This handler must be a
  // synchronous function that returns undefined (not an async function): for an
  // async handler Fastify would see the resolved `undefined` while headers are
  // still unsent and auto-send an empty 200, clobbering the proxied response.
  // Errors are routed to the same gateway error shape in the catch below.
  const handler = (request: FastifyRequest, reply: FastifyReply): void => {
    void proxyRequest(request, reply, registry, config).catch((error: unknown) => {
      const info = mapGatewayError(error);
      recordRequestFailure(request, { code: info.code, error });
      sendGatewayError(reply, String(request.id), info);
    });
  };

  for (const url of ['/', '/*']) {
    app.route({
      method: [...GATEWAY_HTTP_METHODS],
      url,
      handler,
    });
  }

  // Upgrade requests bypass Fastify's HTTP router entirely. The built-in
  // workbench has no WebSocket endpoint; upgrades only match user routes.
  attachWebSocketProxy(app, { config, registry, logger });

  await app.ready();
  return app;
}
