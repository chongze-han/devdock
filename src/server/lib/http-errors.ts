import type { FastifyReply } from 'fastify';
import { isAppError } from '@server/core/errors/index.js';
import type { ApiErrorEnvelope } from '@shared/index.js';
import { ZodError } from 'zod';
import { summarizeZodError } from './validation.js';

export interface MappedError {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  /** Original error kept for the 5xx completion log (never serialised to clients). */
  error?: unknown;
}

const STATUS_FALLBACKS: Record<number, { code: string; message: string }> = {
  400: { code: 'BAD_REQUEST', message: '请求参数错误' },
  401: { code: 'UNAUTHORIZED', message: '未授权访问' },
  403: { code: 'FORBIDDEN', message: '禁止访问' },
  404: { code: 'NOT_FOUND', message: '资源不存在' },
  405: { code: 'METHOD_NOT_ALLOWED', message: '请求方法不允许' },
  408: { code: 'REQUEST_TIMEOUT', message: '请求超时' },
  409: { code: 'CONFLICT', message: '资源冲突' },
  413: { code: 'PAYLOAD_TOO_LARGE', message: '请求体超过大小限制' },
  415: { code: 'UNSUPPORTED_MEDIA_TYPE', message: '不支持的 Content-Type' },
  429: { code: 'TOO_MANY_REQUESTS', message: '请求过于频繁' },
};

const KNOWN_FASTIFY_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  FST_ERR_CTP_BODY_TOO_LARGE: {
    status: 413,
    code: 'PAYLOAD_TOO_LARGE',
    message: '请求体超过大小限制',
  },
  FST_ERR_CTP_EMPTY_JSON_BODY: {
    status: 400,
    code: 'INVALID_JSON',
    message: '请求体不能为空，需要合法的 JSON',
  },
  FST_ERR_CTP_INVALID_JSON_BODY: {
    status: 400,
    code: 'INVALID_JSON',
    message: '请求体不是合法的 JSON',
  },
  FST_ERR_CTP_INVALID_MEDIA_TYPE: {
    status: 415,
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: '不支持的 Content-Type',
  },
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: {
    status: 400,
    code: 'BAD_REQUEST',
    message: 'Content-Length 与实际请求体长度不一致',
  },
  FST_ERR_VALIDATION: {
    status: 400,
    code: 'VALIDATION_ERROR',
    message: '输入校验失败',
  },
  FST_ERR_ROUTE_MISSING_CONTENT_TYPE: {
    status: 400,
    code: 'BAD_REQUEST',
    message: '缺少 Content-Type 请求头',
  },
  FST_ERR_BAD_URL: {
    status: 400,
    code: 'BAD_REQUEST',
    message: 'URL 编码非法或请求路径无效',
  },
};

function fallbackForStatus(status: number): { code: string; message: string } {
  return (
    STATUS_FALLBACKS[status] ?? {
      code: status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
      message: status >= 500 ? '服务器内部错误' : '请求参数错误',
    }
  );
}

function clampStatus(status: number): number {
  if (!Number.isFinite(status) || status < 400 || status > 599) {
    return 500;
  }
  return Math.trunc(status);
}

interface ErrorShape {
  code?: unknown;
  statusCode?: unknown;
  status?: unknown;
  validation?: unknown;
  message?: unknown;
}

function asErrorShape(error: unknown): ErrorShape | undefined {
  return typeof error === 'object' && error !== null ? error : undefined;
}

function numericStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599
    ? value
    : undefined;
}

/**
 * Map any thrown value to the unified HTTP error shape. This is the only place
 * that decides what error information may reach a client: 5xx values that are
 * not curated AppErrors always become a generic INTERNAL_ERROR without details.
 */
export function mapError(error: unknown): MappedError {
  if (isAppError(error)) {
    const status = clampStatus(error.status);
    const expose = error.expose !== false;
    const fallback = fallbackForStatus(status);
    const message = status >= 500 && !expose ? '服务器内部错误' : error.message || fallback.message;
    const mapped: MappedError = {
      status,
      code: error.code || fallback.code,
      message,
      error,
    };
    if (error.details !== undefined && (expose || status < 500)) {
      mapped.details = error.details;
    }
    return mapped;
  }

  if (error instanceof ZodError) {
    return {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: '输入校验失败',
      details: summarizeZodError(error),
      error,
    };
  }

  if (error instanceof SyntaxError) {
    return {
      status: 400,
      code: 'INVALID_JSON',
      message: '请求体不是合法的 JSON',
      error,
    };
  }

  const shape = asErrorShape(error);
  if (shape) {
    const rawCode = typeof shape.code === 'string' ? shape.code : '';
    const known = KNOWN_FASTIFY_ERRORS[rawCode];
    if (known) {
      return { ...known, error };
    }
    const status = numericStatus(shape.statusCode) ?? numericStatus(shape.status);
    if (status !== undefined && status < 500) {
      const fallback = fallbackForStatus(status);
      return { status, code: fallback.code, message: fallback.message, error };
    }
    // Fastify's own 404/405 style errors carry a status code and a message. Keep
    // the status but use our stable code/message translation.
    if (status !== undefined) {
      const fallback = fallbackForStatus(status);
      return { status, code: fallback.code, message: fallback.message, error };
    }
  }

  return { status: 500, code: 'INTERNAL_ERROR', message: '服务器内部错误', error };
}

export function errorEnvelope(requestId: string, mapped: MappedError): ApiErrorEnvelope {
  const body: ApiErrorEnvelope['error'] = {
    code: mapped.code,
    message: mapped.message,
    ...(mapped.details === undefined ? {} : { details: mapped.details }),
    requestId,
  };
  return { error: body };
}

/** Send a mapped error as JSON. Never leaks stack traces or raw internal errors. */
export function sendMappedError(reply: FastifyReply, requestId: string, mapped: MappedError): void {
  if (reply.sent || reply.raw.headersSent || reply.raw.writableEnded) {
    if (!reply.raw.destroyed) {
      reply.raw.destroy();
    }
    return;
  }
  void reply
    .header('x-request-id', requestId)
    .code(mapped.status)
    .type('application/json; charset=utf-8')
    .send(errorEnvelope(requestId, mapped));
}
