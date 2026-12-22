import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { IncomingHttpHeaders as Http2IncomingHttpHeaders } from 'node:http2';
import type { ProxyRoute } from '@shared/index.js';

export type ProxyHeaders = IncomingHttpHeaders | Http2IncomingHttpHeaders;

/**
 * Minimal request shape satisfied by both our typed FastifyRequest and the
 * looser RawServerBase request that reply-from passes to its rewrite hooks.
 */
export interface ForwardableRequest {
  id: string;
  headers: ProxyHeaders;
  ip?: string;
  socket: { remoteAddress?: string; encrypted?: boolean };
}

/**
 * Hop-by-hop headers (RFC 7230 §6.1) plus the non-standard proxy-connection.
 * reply-from already strips these before calling our rewrite hooks; doing it
 * again is cheap and keeps the guarantee if reply-from internals change.
 */
const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
] as const;

function headerString(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value.length === 0 ? undefined : value.join(', ');
  }
  return value;
}

/** Header names listed in a `Connection` header must also be treated as hop-by-hop. */
export function connectionListedHeaders(headers: ProxyHeaders): string[] {
  const connection = headerString(headers.connection);
  if (connection === undefined) {
    return [];
  }
  return connection
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name.length > 0 && name !== 'close' && name !== 'keep-alive');
}

function stripHopByHop(headers: ProxyHeaders): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = { ...(headers as IncomingHttpHeaders) };
  for (const name of HOP_BY_HOP_HEADERS) {
    delete out[name];
  }
  for (const name of connectionListedHeaders(headers)) {
    delete out[name];
  }
  return out;
}

function isEncryptedSocket(request: ForwardableRequest): boolean {
  return request.socket.encrypted === true;
}

export interface ForwardRequestHeaderInput {
  request: ForwardableRequest;
  headers: ProxyHeaders;
  route: ProxyRoute;
  targetUrl: string;
}

/**
 * Build the headers sent upstream. `headers` comes from reply-from with
 * hop-by-hop headers already removed; the client's original `Host` is
 * preserved so upstreams that build absolute URLs or validate Origin against
 * Host (e.g. Gitea CSRF checks) see the public authority. Falls back to the
 * upstream host only when the client sent no Host. Adds route headers plus
 * forwarding metadata; mandatory forwarding headers (x-request-id /
 * X-Forwarded-*) win over custom route headers with the same name so tracing
 * stays trustworthy.
 */
export function applyForwardedRequestHeaders(
  input: ForwardRequestHeaderInput,
): IncomingHttpHeaders {
  const { request, route, targetUrl } = input;
  const out = stripHopByHop(input.headers);

  for (const [name, value] of Object.entries(route.headers)) {
    out[name.toLowerCase()] = value;
  }

  const remoteAddress = request.socket.remoteAddress ?? request.ip;
  const incomingXff = headerString(request.headers['x-forwarded-for']);
  out['x-forwarded-for'] =
    incomingXff !== undefined && incomingXff !== ''
      ? `${incomingXff}, ${remoteAddress}`
      : remoteAddress;
  out['x-forwarded-proto'] = isEncryptedSocket(request) ? 'https' : 'http';
  const originalHost = headerString(request.headers.host);
  if (originalHost !== undefined) {
    out['x-forwarded-host'] = originalHost;
    out.host = originalHost;
  }
  out['x-request-id'] = String(request.id);

  // Fall back to the upstream authority only when the client sent no Host so
  // Node never forwards the gateway's own host.
  if (out.host === undefined) {
    try {
      out.host = new URL(targetUrl).host;
    } catch {
      // Invalid target URLs are rejected earlier by registry.resolve().
    }
  }
  return out;
}

export interface WorkbenchRequestHeaderInput {
  request: ForwardableRequest;
  headers: ProxyHeaders;
  /** Configured workbench path; the gateway always overwrites the marker header with this. */
  workbenchPath: string;
  targetUrl: string;
}

/**
 * Request headers for the built-in workbench proxy (gateway → control service).
 * Keeps credentials (x-api-token / Authorization) and all normal headers, strips
 * hop-by-hop headers, appends X-Forwarded-*, sets the request id, and always
 * overwrites `x-sciwork-workbench-path` with the configured value so a client
 * can never inject an arbitrary HTML base into the control service.
 */
export function applyWorkbenchRequestHeaders(
  input: WorkbenchRequestHeaderInput,
): IncomingHttpHeaders {
  const { request, workbenchPath, targetUrl } = input;
  const out = stripHopByHop(input.headers);

  // Drop any client-supplied marker in any casing before setting the trusted one.
  for (const name of Object.keys(out)) {
    if (name.toLowerCase() === 'x-sciwork-workbench-path') {
      delete out[name];
    }
  }

  const remoteAddress = request.socket.remoteAddress ?? request.ip;
  const incomingXff = headerString(request.headers['x-forwarded-for']);
  out['x-forwarded-for'] =
    incomingXff !== undefined && incomingXff !== ''
      ? `${incomingXff}, ${remoteAddress}`
      : remoteAddress;
  out['x-forwarded-proto'] = isEncryptedSocket(request) ? 'https' : 'http';
  const originalHost = headerString(request.headers.host);
  if (originalHost !== undefined) {
    out['x-forwarded-host'] = originalHost;
  }
  out['x-request-id'] = String(request.id);
  out['x-sciwork-workbench-path'] = workbenchPath;

  // reply-from sets `host` to the control service authority; keep it (fallback
  // only if it was lost so Node never sends the gateway's own Host upstream).
  if (out.host === undefined) {
    try {
      out.host = new URL(targetUrl).host;
    } catch {
      // targetUrl is built from validated config values.
    }
  }
  return out;
}

/** Response headers: strip hop-by-hop leftovers and guarantee x-request-id. */
export function applyForwardedResponseHeaders(
  headers: ProxyHeaders,
  request: { id: string },
): IncomingHttpHeaders {
  const out = stripHopByHop(headers);
  out['x-request-id'] = String(request.id);
  return out;
}

/** Headers the WS client performs itself or that must not be forwarded verbatim. */
const WS_HANDSHAKE_HEADERS = new Set([
  'host',
  'connection',
  'upgrade',
  'content-length',
  'transfer-encoding',
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
]);

/**
 * Build the upstream WebSocket handshake headers from the client's upgrade
 * request: custom route headers + X-Forwarded-* + x-request-id, original Host
 * preserved (falling back to the upstream host), subprotocols forwarded
 * separately by the ws client.
 */
export function buildWebSocketHeaders(
  request: IncomingMessage,
  route: ProxyRoute,
  targetHost: string,
  requestId: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || WS_HANDSHAKE_HEADERS.has(lower)) {
      continue;
    }
    out[lower] = Array.isArray(value) ? value.join(', ') : value;
  }

  out.host = request.headers.host ?? targetHost;
  for (const [name, value] of Object.entries(route.headers)) {
    out[name.toLowerCase()] = value;
  }

  const remoteAddress = request.socket.remoteAddress ?? '';
  const incomingXff = out['x-forwarded-for'];
  out['x-forwarded-for'] =
    incomingXff !== undefined && incomingXff !== ''
      ? `${incomingXff}, ${remoteAddress}`
      : remoteAddress;
  const encrypted = (request.socket as { encrypted?: boolean }).encrypted === true;
  out['x-forwarded-proto'] = encrypted ? 'https' : 'http';
  if (request.headers.host !== undefined) {
    out['x-forwarded-host'] = request.headers.host;
  }
  out['x-request-id'] = requestId;
  return out;
}
