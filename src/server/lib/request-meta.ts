import { performance } from 'node:perf_hooks';
import { splitRawUrl } from './raw-url.js';

interface RequestMeta {
  startedAt: number;
  code?: string;
  error?: unknown;
}

/** The logging surface shared by pino and Fastify's child logger. */
export interface FieldsLogger {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}

export interface OutcomeRequest {
  id: string;
  method: string;
  url: string;
  raw: { url?: string };
  log: FieldsLogger;
}

export interface OutcomeReply {
  statusCode: number;
}

/**
 * Per-request bookkeeping for the single completion log line emitted from the
 * `onSend` hook. A WeakMap keeps the Fastify request/reply objects untouched.
 */
const requestMeta = new WeakMap<object, RequestMeta>();

function ensureMeta(request: object): RequestMeta {
  let meta = requestMeta.get(request);
  if (!meta) {
    meta = { startedAt: performance.now() };
    requestMeta.set(request, meta);
  }
  return meta;
}

export function startRequestTimer(request: object): void {
  ensureMeta(request).startedAt = performance.now();
}

export function getRequestDurationMs(request: object): number {
  const meta = requestMeta.get(request);
  const startedAt = meta?.startedAt ?? performance.now();
  return Math.max(0, Math.round(performance.now() - startedAt));
}

export interface RequestFailureInfo {
  code?: string;
  error?: unknown;
}

/** Remember an error/code so the completion log can include it (never the reply body). */
export function recordRequestFailure(request: object, info: RequestFailureInfo): void {
  const meta = ensureMeta(request);
  if (info.code !== undefined) {
    meta.code = info.code;
  }
  if (info.error !== undefined) {
    meta.error = info.error;
  }
}

/**
 * Emit exactly one completion log line per request. 4xx responses are logged at
 * warn level without any stack trace; 5xx responses carry the original error so
 * pino's `err` serializer writes the full stack and cause chain.
 */
export function logRequestOutcome(request: OutcomeRequest, reply: OutcomeReply): void {
  const status = reply.statusCode;
  const durationMs = getRequestDurationMs(request);
  const { pathname } = splitRawUrl(request.raw.url ?? request.url);
  const fields: Record<string, unknown> = {
    method: request.method,
    path: pathname,
    status,
    durationMs,
  };
  const meta = requestMeta.get(request);

  if (status >= 500) {
    let error: Error;
    if (meta?.error instanceof Error) {
      error = meta.error;
    } else {
      const detail = typeof meta?.error === 'string' ? meta.error : undefined;
      error = new Error(detail === undefined ? `HTTP ${status}` : `HTTP ${status}: ${detail}`);
    }
    request.log.error(
      {
        ...fields,
        ...(meta?.code === undefined ? {} : { code: meta.code }),
        err: error,
      },
      'request failed',
    );
    return;
  }

  if (status >= 400) {
    request.log.warn(
      { ...fields, ...(meta?.code === undefined ? {} : { code: meta.code }) },
      'request rejected',
    );
    return;
  }

  request.log.info(fields, 'request completed');
}
