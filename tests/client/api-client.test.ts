import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  API_TOKEN_STORAGE_KEY,
  AUTH_REQUIRED_EVENT,
  OPEN_TOKEN_DIALOG_EVENT,
  apiRequest,
  fetchAuthorizedAsset,
  getStoredApiToken,
  requestOpenTokenDialog,
  setStoredApiToken,
} from '@client/lib/api';
import { docsListUrl, healthUrl } from '@client/lib/api-url';
import { ApiError, defaultStatusMessage } from '@client/lib/errors';

function jsonResponse(body: unknown, status = 200): Response {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(text),
    blob: () => Promise.resolve(new Blob([text], { type: 'application/json' })),
  } as unknown as Response;
}

function textResponse(text: string, status = 200, contentType = 'text/html'): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(text),
    blob: () => Promise.resolve(new Blob([text], { type: contentType })),
  } as unknown as Response;
}

type FetchHandler = (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>;

function stubFetch(handler: FetchHandler) {
  const fetchMock = vi.fn(handler);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>;
}

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input?.url ?? '';
}

afterEach(() => {
  window.localStorage.clear();
});

describe('token storage helpers', () => {
  it('stores trimmed tokens under devdock.apiToken and clears them', () => {
    expect(getStoredApiToken()).toBe('');
    setStoredApiToken('  abc123  ');
    expect(window.localStorage.getItem(API_TOKEN_STORAGE_KEY)).toBe('abc123');
    expect(getStoredApiToken()).toBe('abc123');
    setStoredApiToken(null);
    expect(window.localStorage.getItem(API_TOKEN_STORAGE_KEY)).toBeNull();
    setStoredApiToken('   ');
    expect(getStoredApiToken()).toBe('');
  });
});

describe('apiRequest', () => {
  it('performs a GET against /api/v1 and parses JSON', async () => {
    const fetchMock = stubFetch(() => jsonResponse({ status: 'ok', name: 'sciwork' }));
    const data = await apiRequest<{ status: string }>('/health');
    expect(data).toEqual({ status: 'ok', name: 'sciwork' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/health');
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(headersOf(init).Accept).toBe('application/json');
    expect(headersOf(init)['x-api-token']).toBeUndefined();
  });

  it('accepts an already-built API URL without double-prefixing', async () => {
    const fetchMock = stubFetch(() => jsonResponse({ items: [] }));
    const url = docsListUrl({ page: 2, pageSize: 20, tag: '线代' });
    await apiRequest(url);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(url);
    expect(requestUrl(fetchMock.mock.calls[0]?.[0])).not.toContain('/api/v1/api/v1');
    expect(healthUrl()).toBe('/api/v1/health');
  });

  it('adds x-api-token from localStorage and lets an explicit token override it', async () => {
    setStoredApiToken('stored-token');
    const fetchMock = stubFetch(() => jsonResponse({ ok: true }));
    await apiRequest('/docs/stats');
    expect(headersOf(fetchMock.mock.calls[0]?.[1])['x-api-token']).toBe('stored-token');

    await apiRequest('/docs/stats', { token: 'explicit-token' });
    expect(headersOf(fetchMock.mock.calls[1]?.[1])['x-api-token']).toBe('explicit-token');

    await apiRequest('/docs/stats', { token: '' });
    expect(headersOf(fetchMock.mock.calls[2]?.[1])['x-api-token']).toBeUndefined();
  });

  it('serialises JSON bodies and sends Content-Type for mutations', async () => {
    const fetchMock = stubFetch(() => jsonResponse({ id: 'r1' }, 201));
    const payload = {
      name: 'dashboard',
      prefix: '/dashboard',
      upstreams: ['http://127.0.0.1:3000'],
    };
    const result = await apiRequest<{ id: string }>('/proxy/routes', {
      method: 'POST',
      body: payload,
    });
    expect(result).toEqual({ id: 'r1' });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify(payload));
    expect(headersOf(init)['Content-Type']).toBe('application/json');
  });

  it('turns error envelopes into ApiError with status, code, details and requestId', async () => {
    stubFetch(() =>
      jsonResponse(
        {
          error: {
            code: 'ROUTE_NAME_CONFLICT',
            message: '路由名称已存在',
            details: { fields: { name: '名称重复' } },
            requestId: 'req-42',
          },
        },
        409,
      ),
    );
    const caught = await apiRequest('/proxy/routes', { method: 'POST', body: {} }).catch(
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(ApiError);
    if (caught instanceof ApiError) {
      expect(caught.status).toBe(409);
      expect(caught.code).toBe('ROUTE_NAME_CONFLICT');
      expect(caught.message).toBe('路由名称已存在');
      expect(caught.details).toEqual({ fields: { name: '名称重复' } });
      expect(caught.requestId).toBe('req-42');
    }
  });

  it('falls back to a safe message for non-JSON error responses (never echoes HTML)', async () => {
    stubFetch(() => textResponse('<html><body>Bad Gateway</body></html>', 502));
    const caught = await apiRequest('/docs').catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiError);
    if (caught instanceof ApiError) {
      expect(caught.status).toBe(502);
      expect(caught.code).toBe('HTTP_502');
      expect(caught.message).toBe(defaultStatusMessage(502));
      expect(caught.message).not.toContain('html');
      expect(caught.details).toBeUndefined();
    }
  });

  it('broadcasts auth-required on 401 and 403 so the shell can prompt for a token', async () => {
    const listener = vi.fn();
    window.addEventListener(AUTH_REQUIRED_EVENT, listener);
    try {
      stubFetch(() =>
        jsonResponse({ error: { code: 'UNAUTHORIZED', message: '需要访问令牌' } }, 401),
      );
      const first = await apiRequest('/docs').catch((error: unknown) => error);
      expect(first).toBeInstanceOf(ApiError);
      expect(listener).toHaveBeenCalledTimes(1);

      stubFetch(() => jsonResponse({ error: { code: 'FORBIDDEN', message: '来源不被允许' } }, 403));
      const second = await apiRequest('/docs').catch((error: unknown) => error);
      expect(second).toBeInstanceOf(ApiError);
      expect(listener).toHaveBeenCalledTimes(2);

      // SSRF rejections are 403 as well but are not token problems.
      stubFetch(() =>
        jsonResponse(
          {
            error: {
              code: 'UPSTREAM_NOT_ALLOWED',
              message: '不允许访问该上游地址',
              details: { reason: '公网地址不在白名单中' },
            },
          },
          403,
        ),
      );
      const third = await apiRequest('/proxy/routes', { method: 'POST', body: {} }).catch(
        (error: unknown) => error,
      );
      expect(third).toBeInstanceOf(ApiError);
      if (third instanceof ApiError) {
        expect(third.status).toBe(403);
        expect(third.code).toBe('UPSTREAM_NOT_ALLOWED');
        expect(third.isAuth).toBe(false);
      }
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(AUTH_REQUIRED_EVENT, listener);
    }
  });

  it('maps network failures to ApiError(status=0, NETWORK_ERROR)', async () => {
    stubFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    const caught = await apiRequest('/health').catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiError);
    if (caught instanceof ApiError) {
      expect(caught.status).toBe(0);
      expect(caught.code).toBe('NETWORK_ERROR');
      expect(caught.message).toContain('无法连接');
    }
  });

  it('rethrows AbortError untouched so React Query can cancel requests', async () => {
    const abortError = new DOMException('Aborted', 'AbortError');
    stubFetch(() => {
      throw abortError;
    });
    await expect(apiRequest('/docs')).rejects.toBe(abortError);
  });

  it('handles 204 and rejects 200 responses that are not valid JSON', async () => {
    stubFetch(
      () => ({ ok: true, status: 204, text: () => Promise.resolve('') }) as unknown as Response,
    );
    await expect(apiRequest('/proxy/routes/x', { method: 'DELETE' })).resolves.toBeUndefined();

    stubFetch(() => textResponse('<html>proxy page</html>', 200));
    const caught = await apiRequest('/docs').catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiError);
    if (caught instanceof ApiError) {
      expect(caught.code).toBe('INVALID_RESPONSE');
      expect(caught.message).toContain('无法解析');
    }
  });
});

describe('fetchAuthorizedAsset', () => {
  it('fetches an image with x-api-token and returns a blob', async () => {
    const fetchMock = stubFetch(
      () =>
        ({
          ok: true,
          status: 200,
          blob: () => Promise.resolve(new Blob(['png-bytes'], { type: 'image/png' })),
          text: () => Promise.resolve(''),
        }) as unknown as Response,
    );
    const blob = await fetchAuthorizedAsset('/api/v1/assets/sample/arch.png', 'my-token');
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('image/png');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/assets/sample/arch.png');
    expect(headersOf(fetchMock.mock.calls[0]?.[1])['x-api-token']).toBe('my-token');
  });

  it('notifies auth-required and throws ApiError when the asset endpoint returns 401', async () => {
    const listener = vi.fn();
    window.addEventListener(AUTH_REQUIRED_EVENT, listener);
    try {
      stubFetch(() =>
        jsonResponse({ error: { code: 'UNAUTHORIZED', message: '需要访问令牌' } }, 401),
      );
      const caught = await fetchAuthorizedAsset(
        '/api/v1/assets/sample/arch.png',
        'bad-token',
      ).catch((error: unknown) => error);
      expect(caught).toBeInstanceOf(ApiError);
      if (caught instanceof ApiError) {
        expect(caught.status).toBe(401);
        expect(caught.code).toBe('UNAUTHORIZED');
      }
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(AUTH_REQUIRED_EVENT, listener);
    }
  });

  it('maps network failures and rethrows aborts', async () => {
    stubFetch(() => {
      throw new TypeError('offline');
    });
    const caught = await fetchAuthorizedAsset('/api/v1/assets/a.png', 't').catch(
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(ApiError);
    if (caught instanceof ApiError) {
      expect(caught.code).toBe('NETWORK_ERROR');
    }

    const abortError = new DOMException('Aborted', 'AbortError');
    stubFetch(() => {
      throw abortError;
    });
    await expect(fetchAuthorizedAsset('/api/v1/assets/a.png', 't')).rejects.toBe(abortError);
  });
});

describe('token dialog event', () => {
  it('requestOpenTokenDialog dispatches the open-dialog event', () => {
    const listener = vi.fn();
    window.addEventListener(OPEN_TOKEN_DIALOG_EVENT, listener);
    try {
      requestOpenTokenDialog();
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(OPEN_TOKEN_DIALOG_EVENT, listener);
    }
  });
});
