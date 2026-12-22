import { isAppError } from '@server/core/errors/index.js';
import type { ApiErrorEnvelope } from '@shared/index.js';
import type { ReplyTarget } from '../types/http.js';
import { BODY_TOO_LARGE_CODE, BODY_TOO_LARGE_MARKER } from './body-limit.js';

export interface GatewayErrorInfo {
  status: number;
  code: string;
  message: string;
}

interface ErrorLink {
  code?: string;
  message?: string;
  statusCode?: number;
}

function collectErrorChain(error: unknown): ErrorLink[] {
  const chain: ErrorLink[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6; depth += 1) {
    if (typeof current !== 'object' || current === null || seen.has(current)) {
      break;
    }
    seen.add(current);
    const record = current as {
      code?: unknown;
      message?: unknown;
      statusCode?: unknown;
      cause?: unknown;
    };
    const link: ErrorLink = {};
    if (typeof record.code === 'string') {
      link.code = record.code;
    }
    if (typeof record.message === 'string') {
      link.message = record.message;
    }
    if (typeof record.statusCode === 'number') {
      link.statusCode = record.statusCode;
    }
    chain.push(link);
    current = record.cause;
  }
  return chain;
}

export function isBodyTooLargeError(error: unknown): boolean {
  return collectErrorChain(error).some(
    (link) =>
      link.code === BODY_TOO_LARGE_CODE ||
      link.code === 'FST_ERR_CTP_BODY_TOO_LARGE' ||
      (link.message?.includes(BODY_TOO_LARGE_MARKER) ?? false),
  );
}

export function isTimeoutError(error: unknown): boolean {
  return collectErrorChain(error).some(
    (link) => (link.code?.toUpperCase().includes('TIMEOUT') ?? false) || link.statusCode === 504,
  );
}

/**
 * Map a reply-from failure to our gateway error codes. Timeouts (including
 * connect/header timeouts) are 504; body-limit violations produced by our
 * counting stream are 413; every other upstream/connection failure is 502.
 */
export function mapReplyFromError(error: unknown): GatewayErrorInfo {
  if (isBodyTooLargeError(error)) {
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: '请求体超过大小限制' };
  }
  if (isTimeoutError(error)) {
    return { status: 504, code: 'GATEWAY_TIMEOUT', message: '上游服务响应超时' };
  }
  return { status: 502, code: 'BAD_GATEWAY', message: '上游服务不可用' };
}

const GATEWAY_FALLBACK_BY_STATUS: Record<number, GatewayErrorInfo> = {
  400: { status: 400, code: 'BAD_REQUEST', message: '请求无效' },
  404: { status: 404, code: 'NO_ROUTE', message: '未找到匹配的代理路由' },
  413: { status: 413, code: 'PAYLOAD_TOO_LARGE', message: '请求体超过大小限制' },
  415: { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: '不支持的请求类型' },
};

/** Map errors thrown inside the gateway handler (registry AppErrors, Fastify errors). */
export function mapGatewayError(error: unknown): GatewayErrorInfo {
  if (isAppError(error)) {
    const validStatus =
      Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
    const status = validStatus ? error.status : 500;
    const fallback = GATEWAY_FALLBACK_BY_STATUS[status];
    return {
      status,
      code: error.code || fallback?.code || (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST'),
      message:
        error.expose === false && status >= 500
          ? '网关内部错误'
          : error.message || fallback?.message || '请求失败',
    };
  }

  if (isBodyTooLargeError(error)) {
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: '请求体超过大小限制' };
  }

  const statusCode = collectErrorChain(error).find(
    (link) => link.statusCode !== undefined && link.statusCode >= 400 && link.statusCode <= 599,
  )?.statusCode;
  if (statusCode !== undefined && statusCode < 500) {
    const fallback = GATEWAY_FALLBACK_BY_STATUS[statusCode];
    if (fallback) {
      return fallback;
    }
    return { status: statusCode, code: 'BAD_REQUEST', message: '请求无效' };
  }

  return { status: 500, code: 'INTERNAL_ERROR', message: '网关内部错误' };
}

/** Send a JSON gateway error; if headers already went out, only tear down the socket. */
export function sendGatewayError(
  reply: ReplyTarget,
  requestId: string,
  info: GatewayErrorInfo,
): void {
  if (reply.sent || reply.raw.headersSent || reply.raw.writableEnded) {
    if (!reply.raw.destroyed) {
      reply.raw.destroy();
    }
    return;
  }
  const body: ApiErrorEnvelope = {
    error: { code: info.code, message: info.message, requestId },
  };
  reply.header('x-request-id', requestId);
  reply.code(info.status);
  reply.type('application/json; charset=utf-8');
  reply.send(body);
}
