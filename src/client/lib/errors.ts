export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

export interface ApiErrorInit extends ApiErrorPayload {
  status: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Normalised API error thrown by the fetch client. `status: 0` means network failure. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly requestId: string | undefined;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.requestId = init.requestId;
  }

  get isAuth(): boolean {
    // 403 is also used by the SSRF guard (`UPSTREAM_NOT_ALLOWED`); that is a
    // policy rejection rather than a missing/invalid API token prompt.
    return this.status === 401 || (this.status === 403 && this.code !== 'UPSTREAM_NOT_ALLOWED');
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}

export function defaultStatusMessage(status: number): string {
  switch (status) {
    case 0:
      return '无法连接到 sciwork 服务，请确认服务已启动后重试。';
    case 400:
      return '请求参数有误，请检查后重试。';
    case 401:
      return '需要 API 访问令牌，或当前请求来源不被允许。';
    case 403:
      return '请求被拒绝，请检查访问令牌或服务端安全策略。';
    case 404:
      return '请求的资源不存在。';
    case 409:
      return '与现有资源冲突，请修改后重试。';
    case 413:
      return '请求内容过大。';
    case 429:
      return '请求过于频繁，请稍后重试。';
    case 500:
      return '服务端发生错误，请稍后重试。';
    case 502:
      return '上游服务暂时不可用。';
    case 503:
      return '服务暂时不可用。';
    case 504:
      return '上游服务响应超时。';
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

/**
 * Parse an API error envelope `{ error: { code, message, details?, requestId? } }`.
 * Any non-conforming body (proxy HTML, plain text, empty) falls back to a safe
 * status-based message instead of echoing raw response content.
 */
export function parseApiErrorBody(status: number, body: unknown): ApiErrorPayload {
  const fallbackCode = status === 0 ? 'NETWORK_ERROR' : `HTTP_${status}`;
  if (isRecord(body) && isRecord(body.error)) {
    const envelope = body.error;
    const code =
      typeof envelope.code === 'string' && envelope.code.trim() ? envelope.code : fallbackCode;
    const message =
      typeof envelope.message === 'string' && envelope.message.trim()
        ? envelope.message
        : defaultStatusMessage(status);
    const payload: ApiErrorPayload = { code, message };
    if ('details' in envelope) {
      payload.details = envelope.details;
    }
    if (typeof envelope.requestId === 'string' && envelope.requestId.trim()) {
      payload.requestId = envelope.requestId;
    }
    return payload;
  }
  return { code: fallbackCode, message: defaultStatusMessage(status) };
}

/** Convert an unknown thrown value into an `ApiError` for display. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  if (error instanceof Error) {
    return new ApiError({
      status: 0,
      code: 'UNKNOWN_ERROR',
      message: error.message || '请求失败，请稍后重试。',
    });
  }
  return new ApiError({ status: 0, code: 'UNKNOWN_ERROR', message: '请求失败，请稍后重试。' });
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return '请求失败，请稍后重试。';
}

/** Optional actionable hint supplied by the server (for example an SSRF rejection reason). */
export function getErrorHint(details: unknown): string | null {
  if (!isRecord(details)) {
    return null;
  }
  if (typeof details.hint === 'string' && details.hint.trim()) {
    return details.hint.trim();
  }
  if (typeof details.reason === 'string' && details.reason.trim()) {
    return details.reason.trim();
  }
  return null;
}

function normaliseFieldPath(path: string): string {
  return path.replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '');
}

function collectFieldError(
  target: Record<string, string>,
  rawPath: string,
  rawMessage: string,
): void {
  const path = normaliseFieldPath(rawPath.trim());
  const message = rawMessage.trim();
  if (!path || !message) {
    return;
  }
  target[path] = message;
}

function collectFieldRecord(target: Record<string, string>, record: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string') {
      collectFieldError(target, key, value);
    } else if (Array.isArray(value) && typeof value[0] === 'string') {
      collectFieldError(target, key, value[0]);
    } else if (isRecord(value) && typeof value.message === 'string') {
      collectFieldError(target, key, value.message);
    }
  }
}

function collectIssueList(target: Record<string, string>, issues: unknown[]): void {
  for (const issue of issues) {
    if (!isRecord(issue) || typeof issue.message !== 'string') {
      continue;
    }
    const pathValue = issue.path;
    let path = '';
    if (Array.isArray(pathValue)) {
      path = pathValue
        .map((part) => (typeof part === 'string' || typeof part === 'number' ? String(part) : ''))
        .filter(Boolean)
        .join('.');
    } else if (typeof pathValue === 'string') {
      path = pathValue;
    }
    if (path) {
      collectFieldError(target, path, issue.message);
    }
  }
}

/**
 * Extract `{ fieldPath: message }` from the common server validation detail
 * shapes: `{ fields: {...} }`, `{ fieldErrors: {...} }`, `{ issues: [...] }`
 * or a bare issue array. Unknown shapes yield an empty map.
 */
export function extractFieldErrors(details: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (Array.isArray(details)) {
    collectIssueList(result, details);
    return result;
  }
  if (!isRecord(details)) {
    return result;
  }
  if (isRecord(details.fields)) {
    collectFieldRecord(result, details.fields);
  }
  if (isRecord(details.fieldErrors)) {
    collectFieldRecord(result, details.fieldErrors);
  }
  if (Array.isArray(details.issues)) {
    collectIssueList(result, details.issues);
  }
  if (Array.isArray(details.errors)) {
    collectIssueList(result, details.errors);
  }
  return result;
}
