import type { ZodType } from 'zod';
import {
  apiErrorEnvelopeSchema,
  docRepoDeleteResponseSchema,
  docRepoDiscoverResponseSchema,
  docRepoListResponseSchema,
  docRepoSyncResponseSchema,
  docRepoViewSchema,
  healthResponseSchema,
  type DocRepoAddRequest,
  type DocRepoDeleteResponse,
  type DocRepoDiscoverRequest,
  type DocRepoDiscoverResponse,
  type DocRepoListResponse,
  type DocRepoSyncResponse,
  type DocRepoView,
  type DevdockConfig,
  type HealthResponse,
} from '@devdock/shared';
import { CliError } from './errors.js';
import { connectHost, formatHostForUrl } from '../prompts/wizard.js';

/** Error raised by the control-API client. `unreachable` means "try local fallback". */
export class ApiRequestError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly details: unknown;
  readonly unreachable: boolean;

  constructor(
    message: string,
    options: {
      status?: number;
      code?: string;
      details?: unknown;
      unreachable?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ApiRequestError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.unreachable = options.unreachable ?? false;
  }
}

export interface ControlApiClientOptions {
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface ApiRequestOptions<T> {
  body?: unknown;
  schema?: ZodType<T>;
  timeoutMs?: number;
}

/** Timeouts for repo operations that invoke git / reindex on the server. */
export const DOC_REPO_READ_TIMEOUT_MS = 15_000;
export const DOC_REPO_DISCOVER_TIMEOUT_MS = 120_000;
export const DOC_REPO_MUTATION_TIMEOUT_MS = 300_000;

/** Base URL of the control API, e.g. http://127.0.0.1:3001/api/v1 */
export function apiBaseUrl(config: Pick<DevdockConfig, 'server'>): string {
  return `http://${formatHostForUrl(connectHost(config.server.host))}:${config.server.port}/api/v1`;
}

export class ControlApiClient {
  readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: ControlApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  get hasToken(): boolean {
    return this.token !== undefined && this.token.length > 0;
  }

  private async rawRequest(
    method: string,
    path: string,
    body: unknown,
    timeoutMs: number,
  ): Promise<{ status: number; ok: boolean; text: string }> {
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.token !== undefined && this.token.length > 0) {
      headers['x-api-token'] = this.token;
    }
    let payload: string | undefined;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let response: Response;
    try {
      const init: RequestInit = {
        method,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      };
      if (payload !== undefined) {
        init.body = payload;
      }
      response = await this.fetchImpl(url, init);
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new ApiRequestError(`控制服务响应超时（${url}）`, {
          unreachable: true,
          code: 'TIMEOUT',
          cause: error,
        });
      }
      throw new ApiRequestError(`无法连接控制服务（${url}）`, {
        unreachable: true,
        code: 'UNREACHABLE',
        cause: error,
      });
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new ApiRequestError(`读取控制服务响应失败（${url}）`, {
        unreachable: true,
        code: 'UNREACHABLE',
        cause: error,
      });
    }
    return { status: response.status, ok: response.ok, text };
  }

  /** Perform a request; throws ApiRequestError on transport, HTTP or schema failures. */
  async request<T>(method: string, path: string, options: ApiRequestOptions<T> = {}): Promise<T> {
    const { status, ok, text } = await this.rawRequest(
      method,
      path,
      options.body,
      options.timeoutMs ?? this.timeoutMs,
    );
    let parsed: unknown;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        if (ok) {
          throw new ApiRequestError(`控制服务返回了无法解析的响应（${method} ${path}）`, {
            status,
            code: 'INVALID_RESPONSE',
          });
        }
      }
    }
    if (!ok) {
      const envelope = apiErrorEnvelopeSchema.safeParse(parsed);
      if (envelope.success) {
        throw new ApiRequestError(envelope.data.error.message, {
          status,
          code: envelope.data.error.code,
          details: envelope.data.error.details,
        });
      }
      throw new ApiRequestError(`控制服务返回错误（HTTP ${status}）`, {
        status,
        code: `HTTP_${status}`,
      });
    }
    if (options.schema !== undefined) {
      const result = options.schema.safeParse(parsed);
      if (!result.success) {
        throw new ApiRequestError(`控制服务响应格式不符合预期（${method} ${path}）`, {
          status,
          code: 'INVALID_RESPONSE',
          details: result.error.issues.map((issue) => ({
            path: issue.path.map((segment) => String(segment)).join('.'),
            message: issue.message,
          })),
        });
      }
      return result.data;
    }
    return parsed as T;
  }

  /** Best-effort tokenless health probe; never throws. */
  async health(timeoutMs = 1200): Promise<HealthResponse | null> {
    try {
      return await this.request<HealthResponse>('GET', '/health', {
        schema: healthResponseSchema,
        timeoutMs,
      });
    } catch {
      return null;
    }
  }

  /* ----------------------- docs repositories (v0.4) ----------------------- */

  /** GET /docs/repos → full DocRepoView list (folders/counts/sync info included). */
  async listDocRepos(timeoutMs = DOC_REPO_READ_TIMEOUT_MS): Promise<DocRepoListResponse> {
    return this.request('GET', '/docs/repos', { schema: docRepoListResponseSchema, timeoutMs });
  }

  /** GET /docs/repos/:name → a single repo view (404 → REPO_NOT_FOUND). */
  async getDocRepo(name: string, timeoutMs = DOC_REPO_READ_TIMEOUT_MS): Promise<DocRepoView> {
    return this.request('GET', `/docs/repos/${encodeURIComponent(name)}`, {
      schema: docRepoViewSchema,
      timeoutMs,
    });
  }

  /** POST /docs/repos/discover → candidate folders for a GitHub/Gitea URL. */
  async discoverDocRepo(
    input: DocRepoDiscoverRequest,
    timeoutMs = DOC_REPO_DISCOVER_TIMEOUT_MS,
  ): Promise<DocRepoDiscoverResponse> {
    return this.request('POST', '/docs/repos/discover', {
      body: input,
      schema: docRepoDiscoverResponseSchema,
      timeoutMs,
    });
  }

  /**
   * POST /docs/repos → clone the selected folder, register the repo and index
   * it (long operation: git clone + reindex). Returns the new DocRepoView.
   */
  async addDocRepo(
    input: DocRepoAddRequest,
    timeoutMs = DOC_REPO_MUTATION_TIMEOUT_MS,
  ): Promise<DocRepoView> {
    return this.request('POST', '/docs/repos', {
      body: input,
      schema: docRepoViewSchema,
      timeoutMs,
    });
  }

  /** POST /docs/repos/:name/sync → fetch/reset the checkout and reindex it. */
  async syncDocRepo(
    name: string,
    timeoutMs = DOC_REPO_MUTATION_TIMEOUT_MS,
  ): Promise<DocRepoSyncResponse> {
    return this.request('POST', `/docs/repos/${encodeURIComponent(name)}/sync`, {
      body: {},
      schema: docRepoSyncResponseSchema,
      timeoutMs,
    });
  }

  /** DELETE /docs/repos/:name → remove the repo, its docs and its checkout. */
  async removeDocRepo(
    name: string,
    timeoutMs = DOC_REPO_MUTATION_TIMEOUT_MS,
  ): Promise<DocRepoDeleteResponse> {
    return this.request('DELETE', `/docs/repos/${encodeURIComponent(name)}`, {
      schema: docRepoDeleteResponseSchema,
      timeoutMs,
    });
  }
}

export interface ClientFactoryOptions {
  fetch?: typeof fetch;
  token?: string;
  timeoutMs?: number;
}

export function createControlApiClient(
  config: Pick<DevdockConfig, 'server'>,
  options: ClientFactoryOptions = {},
): ControlApiClient {
  return new ControlApiClient({
    baseUrl: apiBaseUrl(config),
    ...(options.token !== undefined
      ? { token: options.token }
      : config.server.apiToken !== undefined
        ? { token: config.server.apiToken }
        : {}),
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
}

export interface HealthProbeOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * True when a sciwork control API answers its health endpoint at host:port.
 * Used for "is sciwork already running?" checks and init port reuse.
 */
export async function isDevdockRunning(
  host: string,
  port: number,
  options: HealthProbeOptions = {},
): Promise<boolean> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const url = `http://${formatHostForUrl(connectHost(host))}:${port}/api/v1/health`;
  try {
    const response = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 1000),
    });
    if (!response.ok) {
      return false;
    }
    const json: unknown = await response.json();
    return healthResponseSchema.safeParse(json).success;
  } catch {
    return false;
  }
}

/** Default short timeout for the "is the control API listening at all?" probe. */
export const CONTROL_PROBE_TIMEOUT_MS = 900;

/**
 * Fast reachability probe used before API-first operations. On some WSL setups
 * connecting to a closed loopback port is silently dropped until the OS
 * timeout, so we must not rely on the OS to fail fast: abort after a short
 * deadline and fall back to the local database instead of appearing hung.
 * Any HTTP response (even 401/404/500) counts as reachable so real API errors
 * are surfaced rather than silently bypassed by the local fallback.
 */
export async function isControlReachable(
  config: Pick<DevdockConfig, 'server'>,
  options: HealthProbeOptions = {},
): Promise<boolean> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const url = `http://${formatHostForUrl(connectHost(config.server.host))}:${config.server.port}/api/v1/health`;
  try {
    const response = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs ?? CONTROL_PROBE_TIMEOUT_MS),
    });
    if (response.ok) {
      // Only treat a 2xx health response as our control API when it matches the
      // shared health contract; another service (or an incompatible sciwork)
      // occupying the port should not receive API writes.
      try {
        const json: unknown = await response.json();
        return healthResponseSchema.safeParse(json).success;
      } catch {
        return false;
      }
    }
    // A non-2xx response still proves something is listening: continue with
    // the API so real auth/validation errors are surfaced instead of falling
    // back silently to the local database.
    try {
      await response.arrayBuffer();
    } catch {
      // ignore
    }
    return true;
  } catch {
    return false;
  }
}

/** Extract a server-provided actionable hint from an error `details` object. */
export function extractErrorHint(details: unknown): string | undefined {
  if (typeof details !== 'object' || details === null) {
    return undefined;
  }
  const hint = (details as { hint?: unknown }).hint;
  return typeof hint === 'string' && hint.trim().length > 0 ? hint : undefined;
}

/** Map an ApiRequestError to an actionable Chinese CliError. */
export function toCliError(error: unknown): CliError {
  if (error instanceof CliError) {
    return error;
  }
  if (error instanceof ApiRequestError) {
    let hint: string | undefined;
    if (error.unreachable) {
      hint =
        '控制服务不可达：确认 server 已启动（`sciwork serve` 或 `sciwork serve --daemon`），并检查配置中的 host/端口。';
    } else if (error.code === 'UPSTREAM_NOT_ALLOWED') {
      hint =
        'SSRF 防护拒绝：upstream 仅允许回环/私有网段、localhost 或 security.allowedUpstreamHosts 白名单内的主机。';
    } else if (error.status === 401 || error.status === 403) {
      hint =
        '控制 API 鉴权失败：检查 server.apiToken 与 `--config` 是否一致（或 DEVDOCK_API_TOKEN）。';
    } else if (error.code === 'ROUTE_PREFIX_RESERVED') {
      hint =
        '前缀为内置工作台保留路径（server.workbenchPath，默认 /devdock 及其子路径）：请改用 /gitea 等前缀；根路径 / 允许作为 host/root 路由。';
    } else if (error.status === 409) {
      hint = '名称冲突：请更换 --name，或先删除同名路由。';
    } else if (error.status === 404) {
      hint = '目标不存在：运行 `sciwork routes list` 查看现有路由。';
    } else if (error.status !== undefined && error.status >= 500) {
      hint = '控制服务内部错误：查看 daemon 日志 <dataDir>/logs/server.log 排查。';
    }
    const serverHint = extractErrorHint(error.details);
    return new CliError(error.message, {
      ...(hint !== undefined || serverHint !== undefined ? { hint: serverHint ?? hint } : {}),
      cause: error,
    });
  }
  if (error instanceof Error) {
    return new CliError(error.message, { cause: error });
  }
  return new CliError(typeof error === 'string' ? error : '请求控制服务失败');
}
