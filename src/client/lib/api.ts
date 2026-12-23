import { buildApiUrl, API_BASE_PATH } from './api-url';
import { withBasePath } from './base-path';
import { ApiError, parseApiErrorBody } from './errors';

export const API_TOKEN_STORAGE_KEY = 'sciwork.apiToken';
export const AUTH_REQUIRED_EVENT = 'sciwork:auth-required';
export const OPEN_TOKEN_DIALOG_EVENT = 'sciwork:open-token-dialog';
export const API_TOKEN_CHANGED_EVENT = 'sciwork:api-token-changed';

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Override the stored token (used by tests); defaults to localStorage. */
  token?: string;
}

export function getStoredApiToken(): string {
  try {
    if (typeof window === 'undefined') {
      return '';
    }
    return window.localStorage.getItem(API_TOKEN_STORAGE_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

export function setStoredApiToken(token: string | null): void {
  try {
    if (typeof window === 'undefined') {
      return;
    }
    const trimmed = token?.trim() ?? '';
    if (trimmed) {
      window.localStorage.setItem(API_TOKEN_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(API_TOKEN_STORAGE_KEY);
    }
    window.dispatchEvent(new Event(API_TOKEN_CHANGED_EVENT));
  } catch {
    // localStorage can be unavailable (private mode / blocked storage); the
    // console still works for loopback access without a token.
  }
}

/** Subscribe to token changes (same-tab custom event + cross-tab `storage`). */
export function subscribeApiToken(listener: () => void): () => void {
  window.addEventListener(API_TOKEN_CHANGED_EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(API_TOKEN_CHANGED_EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}

export function notifyAuthRequired(status: number): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<{ status: number }>(AUTH_REQUIRED_EVENT, { detail: { status } }),
    );
  }
}

export function requestOpenTokenDialog(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OPEN_TOKEN_DIALOG_EVENT));
  }
}

function resolveRequestUrl(path: string): string {
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(path) || path.startsWith('//')) {
    return path;
  }
  const apiBase = withBasePath(API_BASE_PATH);
  // Already final API URLs (base-prefixed healthUrl(), docsListUrl(), ...).
  if (path === apiBase || path.startsWith(`${apiBase}/`) || path.startsWith(`${apiBase}?`)) {
    return path;
  }
  // Root-relative API paths passed directly (`/api/v1/...`) also follow the
  // runtime base so they never escape `/sciwork/` behind the gateway.
  if (
    path === API_BASE_PATH ||
    path.startsWith(`${API_BASE_PATH}/`) ||
    path.startsWith(`${API_BASE_PATH}?`)
  ) {
    return withBasePath(path);
  }
  return buildApiUrl(path);
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function networkError(): ApiError {
  return new ApiError({
    status: 0,
    code: 'NETWORK_ERROR',
    message: '无法连接到 sciwork 服务，请确认服务已启动后重试。',
  });
}

/**
 * Single fetch wrapper for `/api/v1` (runtime-base aware):
 * - adds `x-api-token` when a token is stored (or explicitly provided)
 * - parses `{error:{code,message,details,requestId}}` into `ApiError`
 * - maps network failures to `ApiError(status=0)` and rethrows abort errors
 * - broadcasts 401/403 so the shell can prompt for an API token
 */
export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { method = 'GET', body, signal } = options;
  const token = options.token ?? getStoredApiToken();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers['x-api-token'] = token;
  }

  let response: Response;
  try {
    response = await fetch(resolveRequestUrl(path), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw networkError();
  }

  if (response.status === 204) {
    return undefined as T;
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw networkError();
  }

  let parsed: unknown;
  let parseFailed = false;
  if (text.trim() !== '') {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parseFailed = true;
    }
  }

  if (!response.ok) {
    const payload = parseApiErrorBody(response.status, parsed);
    const apiError = new ApiError({ status: response.status, ...payload });
    if (apiError.isAuth) {
      notifyAuthRequired(apiError.status);
    }
    throw apiError;
  }

  if (parseFailed) {
    throw new ApiError({
      status: response.status,
      code: 'INVALID_RESPONSE',
      message: '服务端返回了无法解析的数据，请确认服务版本是否匹配。',
    });
  }
  if (parsed === undefined) {
    return undefined as T;
  }
  return parsed as T;
}

/**
 * Fetch a same-origin document asset (image) with the stored API token.
 *
 * `<img src="/api/v1/assets/...">` (or `/sciwork/api/v1/assets/...` behind the
 * gateway) cannot carry custom headers, so when `server.apiToken` is enabled
 * the document reader fetches local images via this helper and swaps their
 * `src` to an object URL. Root-form asset paths are resolved through the
 * runtime base; already base-prefixed / absolute URLs pass through unchanged.
 * Returns the blob; callers own (and must revoke) any object URL they create.
 */
export async function fetchAuthorizedAsset(
  url: string,
  token: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const requestUrl = withBasePath(url);
  const headers: Record<string, string> = { Accept: '*/*' };
  if (token) {
    headers['x-api-token'] = token;
  }
  let response: Response;
  try {
    response = await fetch(requestUrl, { headers, signal });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw networkError();
  }
  if (!response.ok) {
    let parsed: unknown;
    try {
      const text = await response.text();
      parsed = text.trim() ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      parsed = undefined;
    }
    const payload = parseApiErrorBody(response.status, parsed);
    const apiError = new ApiError({ status: response.status, ...payload });
    if (apiError.isAuth) {
      notifyAuthRequired(apiError.status);
    }
    throw apiError;
  }
  try {
    return await response.blob();
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw networkError();
  }
}
