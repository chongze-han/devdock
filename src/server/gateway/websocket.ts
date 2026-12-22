import { STATUS_CODES } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { MCP_PATH, type DevdockConfig } from '@shared/index.js';
import { resolveRequestId } from '../lib/request-id.js';
import { splitRawUrl } from '../lib/raw-url.js';
import type { ProxyRegistryLike, ResolvedProxyTarget } from '../types/app.js';
import { mapGatewayError, type GatewayErrorInfo } from './errors.js';
import { buildWebSocketHeaders } from './headers.js';

export interface WebSocketProxyOptions {
  config: DevdockConfig;
  registry: ProxyRegistryLike;
  logger: Logger;
}

interface PendingMessage {
  data: RawData;
  isBinary: boolean;
}

/** Close codes that may not be sent on the wire (1005/1006/1015 are synthetic). */
function normalizeCloseCode(code: number): number {
  if (code === 1005 || code === 1006 || code === 1015) {
    return 1000;
  }
  if (code >= 3000 && code <= 4999) {
    return code;
  }
  if (code >= 1000 && code <= 1011 && code !== 1004 && code !== 1005 && code !== 1006) {
    return code;
  }
  return 1000;
}

function closeWebSocket(ws: WebSocket, code: number, reason: Buffer): void {
  if (ws.readyState === WebSocket.OPEN) {
    const safeReason = reason.length > 123 ? reason.subarray(0, 123) : reason;
    try {
      ws.close(code, safeReason);
    } catch {
      ws.terminate();
    }
    return;
  }
  if (ws.readyState === WebSocket.CONNECTING) {
    ws.terminate();
  }
}

/**
 * Forward one message with simple backpressure: pause the source socket until
 * the frame has been flushed to the destination. `ws.pause()`/`resume()` only
 * affect the underlying TCP socket, so this is safe inside a message handler.
 */
function forwardMessage(
  source: WebSocket,
  target: WebSocket,
  data: RawData,
  isBinary: boolean,
): void {
  if (target.readyState !== WebSocket.OPEN) {
    return;
  }
  if (source.readyState === WebSocket.OPEN) {
    source.pause();
  }
  try {
    target.send(data, { binary: isBinary }, (error) => {
      if (error) {
        target.terminate();
        source.terminate();
        return;
      }
      if (source.readyState === WebSocket.OPEN) {
        source.resume();
      }
    });
  } catch {
    target.terminate();
    if (source.readyState === WebSocket.OPEN) {
      source.resume();
    }
  }
}

/** Write a JSON error response to a socket that has not been upgraded yet. */
function rejectUpgrade(socket: Duplex, requestId: string, info: GatewayErrorInfo): void {
  if (socket.destroyed) {
    return;
  }
  const body = JSON.stringify({ error: { code: info.code, message: info.message, requestId } });
  const statusText = STATUS_CODES[info.status] ?? 'Error';
  const response = [
    `HTTP/1.1 ${info.status} ${statusText}`,
    'content-type: application/json; charset=utf-8',
    `content-length: ${Buffer.byteLength(body)}`,
    `x-request-id: ${requestId}`,
    'connection: close',
    '',
    body,
  ].join('\r\n');
  try {
    socket.end(response);
  } catch {
    socket.destroy();
    return;
  }
  // If the peer never reads the rejection, do not keep the socket half-open.
  const timer = setTimeout(() => {
    if (!socket.destroyed) {
      socket.destroy();
    }
  }, 1000);
  timer.unref();
}

/**
 * Attach a transparent WebSocket reverse proxy to `app.server`'s `upgrade`
 * event. Matching, SSRF policy and healthy-upstream selection reuse the same
 * `registry.resolve()` path as HTTP; route headers and X-Forwarded-* / request
 * id are forwarded, subprotocols are negotiated end-to-end and upstream
 * handshake failures are answered with JSON errors before any upgrade.
 */
export function attachWebSocketProxy(app: FastifyInstance, options: WebSocketProxyOptions): void {
  const { config, registry, logger } = options;

  // selected upstream subprotocol per upgrade request, consumed by handleProtocols
  const selectedProtocols = new WeakMap<IncomingMessage, string | undefined>();
  const upstreamClients = new Set<WebSocket>();

  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    handleProtocols: (protocols, request) => {
      const selected = selectedProtocols.get(request);
      if (selected !== undefined && protocols.has(selected)) {
        return selected;
      }
      return false;
    },
  });
  wss.on('error', (error) => {
    logger.warn({ err: error }, 'websocket server error');
  });

  const upstreamConnectionFailure: GatewayErrorInfo = {
    status: 502,
    code: 'BAD_GATEWAY',
    message: '上游 WebSocket 连接失败',
  };

  async function handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    const requestId = resolveRequestId(request.headers['x-request-id']);
    const startedAt = Date.now();
    const reqLog = logger.child({ requestId });
    const { pathname, search } = splitRawUrl(request.url);
    // Client sockets emit errors on aborts; swallow them until ws takes over.
    socket.on('error', () => undefined);

    // `/mcp` and `/mcp/` are the built-in Streamable HTTP JSON-RPC endpoint.
    // WebSocket upgrades are not supported there and must never fall through to
    // a user proxy route (including a root `/` route).
    if (pathname === MCP_PATH || pathname === `${MCP_PATH}/`) {
      const info: GatewayErrorInfo = {
        status: 405,
        code: 'MCP_WEBSOCKET_NOT_SUPPORTED',
        message: 'MCP 仅支持 HTTP POST（Streamable HTTP），不支持 WebSocket Upgrade',
      };
      rejectUpgrade(socket, requestId, info);
      reqLog.warn(
        { path: pathname, status: info.status, code: info.code },
        'websocket upgrade rejected',
      );
      return;
    }

    let resolved: ResolvedProxyTarget | null;
    try {
      resolved = await registry.resolve({
        host: request.headers.host,
        path: pathname,
        search,
      });
    } catch (error) {
      const info = mapGatewayError(error);
      rejectUpgrade(socket, requestId, info);
      reqLog.warn(
        {
          method: 'GET',
          path: pathname,
          status: info.status,
          durationMs: Date.now() - startedAt,
          code: info.code,
        },
        'websocket upgrade rejected',
      );
      return;
    }

    if (resolved === null) {
      const info: GatewayErrorInfo = {
        status: 404,
        code: 'NO_ROUTE',
        message: '未找到匹配的代理路由',
      };
      rejectUpgrade(socket, requestId, info);
      reqLog.warn(
        {
          method: 'GET',
          path: pathname,
          status: info.status,
          durationMs: Date.now() - startedAt,
          code: info.code,
        },
        'websocket upgrade rejected',
      );
      return;
    }
    if (socket.destroyed) {
      return;
    }
    const target = resolved;

    let targetUrl: URL;
    try {
      targetUrl = new URL(target.targetUrl);
      targetUrl.protocol = targetUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    } catch {
      const info: GatewayErrorInfo = {
        status: 502,
        code: 'BAD_GATEWAY',
        message: '上游 WebSocket 地址无效',
      };
      rejectUpgrade(socket, requestId, info);
      reqLog.warn(
        {
          method: 'GET',
          path: pathname,
          status: info.status,
          durationMs: Date.now() - startedAt,
          code: info.code,
        },
        'websocket upgrade rejected',
      );
      return;
    }

    const protocolHeader = request.headers['sec-websocket-protocol'];
    const protocols =
      typeof protocolHeader === 'string'
        ? protocolHeader
            .split(',')
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0)
        : [];
    const headers = buildWebSocketHeaders(request, target.route, targetUrl.host, requestId);

    const upstream = new WebSocket(targetUrl.href, protocols.length > 0 ? protocols : undefined, {
      headers,
      handshakeTimeout: config.gateway.upstreamTimeoutMs,
      perMessageDeflate: false,
      followRedirects: false,
    });
    upstreamClients.add(upstream);
    upstream.once('close', () => {
      upstreamClients.delete(upstream);
    });

    let downstream: WebSocket | undefined;
    let settled = false;
    let upgraded = false;
    const toDownstream: PendingMessage[] = [];
    const toUpstream: PendingMessage[] = [];

    const reject = (info: GatewayErrorInfo): void => {
      if (settled || upgraded) {
        return;
      }
      settled = true;
      rejectUpgrade(socket, requestId, info);
      reqLog.warn(
        {
          method: 'GET',
          path: pathname,
          status: info.status,
          durationMs: Date.now() - startedAt,
          code: info.code,
        },
        'websocket upgrade rejected',
      );
    };

    upstream.on('unexpected-response', (_upgradeRequest, response) => {
      // Drain so the upstream socket can be reused/closed cleanly.
      response.resume();
      reject({ status: 502, code: 'BAD_GATEWAY', message: '上游 WebSocket 握手失败' });
      upstream.terminate();
    });

    upstream.on('error', (error) => {
      if (!upgraded) {
        reject(upstreamConnectionFailure);
        return;
      }
      reqLog.warn({ err: error, path: pathname }, 'upstream websocket error');
      if (downstream !== undefined && downstream.readyState === WebSocket.OPEN) {
        downstream.terminate();
      }
    });

    upstream.on('close', (code, reason) => {
      if (!upgraded) {
        // e.g. upstream closed the connection before completing the handshake
        reject({ status: 502, code: 'BAD_GATEWAY', message: '上游 WebSocket 握手失败' });
        return;
      }
      if (downstream !== undefined) {
        closeWebSocket(downstream, normalizeCloseCode(code), reason);
      }
    });

    upstream.on('message', (data, isBinary) => {
      if (downstream !== undefined && downstream.readyState === WebSocket.OPEN) {
        forwardMessage(upstream, downstream, data, isBinary);
      } else if (!upgraded) {
        toDownstream.push({ data, isBinary });
      }
    });

    upstream.on('open', () => {
      if (socket.destroyed) {
        upstream.terminate();
        return;
      }
      // Tell the downstream handshake which subprotocol the upstream selected.
      selectedProtocols.set(request, upstream.protocol === '' ? undefined : upstream.protocol);
      try {
        wss.handleUpgrade(request, socket, head, (client) => {
          downstream = client;
          upgraded = true;
          settled = true;
          reqLog.info(
            {
              method: 'GET',
              path: pathname,
              status: 101,
              durationMs: Date.now() - startedAt,
              upstream: target.upstream,
              route: target.route.name,
              subprotocol: upstream.protocol === '' ? undefined : upstream.protocol,
            },
            'websocket proxy connected',
          );

          client.on('message', (data, isBinary) => {
            if (upstream.readyState === WebSocket.OPEN) {
              forwardMessage(client, upstream, data, isBinary);
            } else if (upstream.readyState === WebSocket.CONNECTING) {
              toUpstream.push({ data, isBinary });
            }
          });
          client.on('close', (code, reason) => {
            closeWebSocket(upstream, normalizeCloseCode(code), reason);
          });
          client.on('error', (error) => {
            reqLog.warn({ err: error, path: pathname }, 'downstream websocket error');
            upstream.terminate();
          });

          for (const pending of toDownstream) {
            if (client.readyState === WebSocket.OPEN) {
              forwardMessage(upstream, client, pending.data, pending.isBinary);
            }
          }
          toDownstream.length = 0;
          for (const pending of toUpstream) {
            if (upstream.readyState === WebSocket.OPEN) {
              forwardMessage(client, upstream, pending.data, pending.isBinary);
            }
          }
          toUpstream.length = 0;
        });
      } catch (error) {
        reqLog.warn({ err: error, path: pathname }, 'websocket upgrade failed');
        upstream.terminate();
        reject({ status: 502, code: 'BAD_GATEWAY', message: 'WebSocket 握手失败' });
      }
    });
  }

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    void handleUpgrade(request, socket, head).catch((error: unknown) => {
      logger.warn(
        { err: error instanceof Error ? error : undefined },
        'websocket upgrade handler failed',
      );
      rejectUpgrade(socket, resolveRequestId(request.headers['x-request-id']), {
        status: 500,
        code: 'INTERNAL_ERROR',
        message: '网关内部错误',
      });
    });
  };

  app.server.on('upgrade', onUpgrade);
  app.addHook('onClose', (_instance, done) => {
    app.server.off('upgrade', onUpgrade);
    for (const client of wss.clients) {
      client.terminate();
    }
    for (const upstream of upstreamClients) {
      upstream.terminate();
    }
    upstreamClients.clear();
    try {
      wss.close();
    } catch {
      // already closed
    }
    done();
  });
}
