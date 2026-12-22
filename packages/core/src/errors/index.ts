export interface AppErrorOptions {
  code?: string;
  details?: unknown;
  cause?: unknown;
  expose?: boolean;
}

/**
 * Unified application error. HTTP features map this to a structured JSON body;
 * the CLI formats `message` and `details` for terminals.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly expose: boolean;

  constructor(status: number, code: string, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.status = status;
    this.code = options.code ?? code;
    this.details = options.details;
    this.expose = options.expose ?? true;
  }
}

export class BadRequestError extends AppError {
  constructor(message = '请求参数错误', options: AppErrorOptions = {}) {
    super(400, 'BAD_REQUEST', message, options);
  }
}

export class ValidationError extends AppError {
  constructor(message = '输入校验失败', options: AppErrorOptions = {}) {
    super(400, 'VALIDATION_ERROR', message, options);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = '未授权访问', options: AppErrorOptions = {}) {
    super(401, 'UNAUTHORIZED', message, options);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = '禁止访问', options: AppErrorOptions = {}) {
    super(403, 'FORBIDDEN', message, options);
  }
}

export class NotFoundError extends AppError {
  constructor(message = '资源不存在', options: AppErrorOptions = {}) {
    super(404, 'NOT_FOUND', message, options);
  }
}

export class ConflictError extends AppError {
  constructor(message = '资源冲突', options: AppErrorOptions = {}) {
    super(409, 'CONFLICT', message, options);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = '请求体超过大小限制', options: AppErrorOptions = {}) {
    super(413, 'PAYLOAD_TOO_LARGE', message, options);
  }
}

export class BadGatewayError extends AppError {
  constructor(message = '上游服务不可用', options: AppErrorOptions = {}) {
    super(502, 'BAD_GATEWAY', message, options);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = '服务暂不可用', options: AppErrorOptions = {}) {
    super(503, 'SERVICE_UNAVAILABLE', message, options);
  }
}

export class GatewayTimeoutError extends AppError {
  constructor(message = '上游服务响应超时', options: AppErrorOptions = {}) {
    super(504, 'GATEWAY_TIMEOUT', message, options);
  }
}

export class ConfigError extends AppError {
  constructor(message = '配置无效', options: AppErrorOptions = {}) {
    super(500, 'CONFIG_INVALID', message, options);
  }
}

export interface DockerErrorOptions extends AppErrorOptions {
  status?: number;
  hint?: string;
}

export class DockerError extends AppError {
  readonly hint: string | undefined;

  constructor(message: string, options: DockerErrorOptions = {}) {
    super(
      options.status ?? 503,
      options.code ?? 'DOCKER_ERROR',
      message,
      options.details === undefined && options.hint !== undefined
        ? { ...options, details: { hint: options.hint } }
        : options,
    );
    this.name = 'DockerError';
    this.hint = options.hint;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function isNotFoundError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const record = error as { statusCode?: unknown; code?: unknown; status?: unknown };
  return record.statusCode === 404 || record.status === 404 || record.code === 'ENOENT';
}
