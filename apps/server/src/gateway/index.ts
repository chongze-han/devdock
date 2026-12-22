import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import replyFrom from '@fastify/reply-from';
import { AppError, BadRequestError, PayloadTooLargeError } from '@devdock/core/errors';
import type { DevdockConfig } from '@devdock/shared';
import type { GatewayDeps, ProxyRegistryLike } from '../types/app.js';
import type { ReplyTarget } from '../types/http.js';
import { createLogger } from '../lib/logger.js';
import { resolveRequestId } from '../lib/request-id.js';
import { logRequestOutcome, recordRequestFailure, startRequestTimer } from '../lib/request-meta.js';
import { splitRawUrl } from '../lib/raw-url.js';
import { createBodyLimitStream } from './body-limit.js';
import { mapGatewayError, mapReplyFromError, sendGatewayError } from './errors.js';
import { applyForwardedRequestHeaders, applyForwardedResponseHeaders } from './headers.js';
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

async function proxyRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  registry: ProxyRegistryLike,
  config: DevdockConfig,
): Promise<void> {
  const { pathname, search } = splitRawUrl(request.raw.url ?? request.url);
  const maxBodyBytes = config.gateway.maxBodyBytes;
  const timeoutMs = config.gateway.upstreamTimeoutMs;

  // Enforce the body limit before anything is resolved or forwarded. Fastify's
  // bodyLimit does not apply to our raw-stream parser, so this check is ours.
  const contentLengthHeader = request.headers['content-length'];
  if (contentLengthHeader !== undefined) {
    const declared = Number(contentLengthHeader);
    if (!Number.isFinite(declared) || declared < 0) {
      throw new BadRequestError('Content-Length 请求头非法');
    }
    if (declared > maxBodyBytes) {
      throw new PayloadTooLargeError('请求体超过大小限制');
    }
  }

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
 * over Node http1, and attaches the WebSocket upgrade proxy to its raw server.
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
  // default for every forwarded request (overridden per call below).
  await app.register(replyFrom, {
    http: { requestOptions: { timeout: config.gateway.upstreamTimeoutMs } },
    disableRequestLogging: true,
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

  // Upgrade requests bypass Fastify's HTTP router entirely.
  attachWebSocketProxy(app, { config, registry, logger });

  await app.ready();
  return app;
}
