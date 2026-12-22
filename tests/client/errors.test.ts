// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  ApiError,
  defaultStatusMessage,
  extractFieldErrors,
  getErrorHint,
  getErrorMessage,
  parseApiErrorBody,
  toApiError,
} from '@client/lib/errors';

describe('ApiError', () => {
  it('exposes status, code, message, details, requestId and helper flags', () => {
    const error = new ApiError({
      status: 404,
      code: 'DOC_NOT_FOUND',
      message: '文档不存在',
      details: { id: 'sample/a.md' },
      requestId: 'req-1',
    });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ApiError');
    expect(error.status).toBe(404);
    expect(error.code).toBe('DOC_NOT_FOUND');
    expect(error.message).toBe('文档不存在');
    expect(error.details).toEqual({ id: 'sample/a.md' });
    expect(error.requestId).toBe('req-1');
    expect(error.isNotFound).toBe(true);
    expect(error.isAuth).toBe(false);

    expect(new ApiError({ status: 401, code: 'UNAUTHORIZED', message: 'x' }).isAuth).toBe(true);
    expect(new ApiError({ status: 403, code: 'FORBIDDEN', message: 'x' }).isAuth).toBe(true);
    // SSRF rejections use 403 too, but must not trigger the API-token prompt.
    expect(new ApiError({ status: 403, code: 'UPSTREAM_NOT_ALLOWED', message: 'x' }).isAuth).toBe(
      false,
    );
  });
});

describe('parseApiErrorBody', () => {
  it('parses the standard error envelope', () => {
    expect(
      parseApiErrorBody(409, {
        error: {
          code: 'ROUTE_NAME_CONFLICT',
          message: '路由名称已存在',
          details: { name: 'dashboard' },
          requestId: 'req-abc',
        },
      }),
    ).toEqual({
      code: 'ROUTE_NAME_CONFLICT',
      message: '路由名称已存在',
      details: { name: 'dashboard' },
      requestId: 'req-abc',
    });
  });

  it('falls back to status-based defaults when the body is missing or non-conforming', () => {
    expect(parseApiErrorBody(502, { error: {} })).toEqual({
      code: 'HTTP_502',
      message: defaultStatusMessage(502),
    });
    expect(parseApiErrorBody(404, null)).toEqual({
      code: 'HTTP_404',
      message: defaultStatusMessage(404),
    });
    expect(parseApiErrorBody(500, '<html>Internal error</html>')).toEqual({
      code: 'HTTP_500',
      message: defaultStatusMessage(500),
    });
    expect(parseApiErrorBody(400, { error: { code: '', message: '   ' } })).toEqual({
      code: 'HTTP_400',
      message: defaultStatusMessage(400),
    });
    expect(parseApiErrorBody(0, undefined).code).toBe('NETWORK_ERROR');
  });

  it('ignores non-string requestId values and handles error payloads that are not records', () => {
    const parsed = parseApiErrorBody(400, {
      error: { code: 'X', message: '错误', requestId: 123, details: null },
    });
    expect(parsed.requestId).toBeUndefined();
    expect(parsed.details).toBeNull();
    expect(parseApiErrorBody(400, { error: 'boom' }).code).toBe('HTTP_400');
  });
});

describe('toApiError / messages / hints', () => {
  it('passes ApiError through and wraps other thrown values', () => {
    const apiError = new ApiError({ status: 403, code: 'FORBIDDEN', message: '拒绝访问' });
    expect(toApiError(apiError)).toBe(apiError);

    const wrapped = toApiError(new Error('boom'));
    expect(wrapped).toBeInstanceOf(ApiError);
    expect(wrapped.status).toBe(0);
    expect(wrapped.code).toBe('UNKNOWN_ERROR');
    expect(wrapped.message).toBe('boom');

    expect(toApiError('oops').message).toBe('请求失败，请稍后重试。');
    expect(getErrorMessage(apiError)).toBe('拒绝访问');
    expect(getErrorMessage(new Error('nope'))).toBe('nope');
    expect(getErrorMessage(42)).toBe('请求失败，请稍后重试。');
  });

  it('extracts hints from details.hint or details.reason only', () => {
    expect(getErrorHint({ hint: '  请检查上游服务状态  ' })).toBe('请检查上游服务状态');
    expect(getErrorHint({ reason: '私有地址不在白名单中' })).toBe('私有地址不在白名单中');
    expect(getErrorHint({ hint: '  ', reason: '原因' })).toBe('原因');
    expect(getErrorHint({ hint: 123 })).toBeNull();
    expect(getErrorHint('text')).toBeNull();
    expect(getErrorHint(null)).toBeNull();
  });
});

describe('extractFieldErrors', () => {
  it('supports { fields: {...} } with string, string[] and { message } values', () => {
    expect(
      extractFieldErrors({
        fields: {
          name: '名称重复',
          'upstreams[0]': '地址非法',
          host: ['host 非法', 'other'],
          prefix: { message: '前缀非法' },
          ignored: 42,
        },
      }),
    ).toEqual({
      name: '名称重复',
      'upstreams.0': '地址非法',
      host: 'host 非法',
      prefix: '前缀非法',
    });
  });

  it('supports { issues: [...] }, { fieldErrors: {...} }, { errors: [...] } and bare issue arrays', () => {
    expect(
      extractFieldErrors({
        issues: [
          { path: ['healthCheck', 'timeoutMs'], message: '超时过长' },
          { path: 'headers[1].name', message: '请求头非法' },
          { path: ['upstreams', 2], message: 'upstream 非法' },
          { message: '没有路径的 issue 被忽略' },
          { path: ['noMessage'], message: '' },
          'not-an-object',
        ],
      }),
    ).toEqual({
      'healthCheck.timeoutMs': '超时过长',
      'headers.1.name': '请求头非法',
      'upstreams.2': 'upstream 非法',
    });
    expect(extractFieldErrors({ fieldErrors: { host: 'bad host' } })).toEqual({ host: 'bad host' });
    expect(extractFieldErrors([{ path: 'name', message: '必填' }])).toEqual({ name: '必填' });
    expect(extractFieldErrors({ errors: [{ path: ['prefix'], message: 'bad' }] })).toEqual({
      prefix: 'bad',
    });
  });

  it('returns an empty map for unknown or empty shapes', () => {
    expect(extractFieldErrors(undefined)).toEqual({});
    expect(extractFieldErrors('nope')).toEqual({});
    expect(
      extractFieldErrors({
        fieldErrors: { name: 'x' },
        issues: [{ path: 'prefix', message: 'y' }],
      }),
    ).toEqual({
      name: 'x',
      prefix: 'y',
    });
  });
});
