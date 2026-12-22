// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ProxyRouteView } from '@shared/index.js';
import {
  emptyRouteFormValues,
  routeToFormValues,
  validateRouteForm,
  type RouteFormErrors,
  type RouteFormValues,
} from '@client/lib/route-form';

function validForm(): RouteFormValues {
  const base = emptyRouteFormValues();
  return {
    ...base,
    name: 'dashboard',
    host: 'dashboard.localhost',
    prefix: '/dashboard',
    upstreams: ['http://127.0.0.1:3000'],
  };
}

function errorsFor(overrides: Partial<RouteFormValues>): RouteFormErrors {
  return validateRouteForm({ ...validForm(), ...overrides }).errors;
}

describe('emptyRouteFormValues', () => {
  it('returns independent copies with schema-compatible defaults', () => {
    const first = emptyRouteFormValues();
    const second = emptyRouteFormValues();
    expect(first.name).toBe('');
    expect(first.prefix).toBe('/');
    expect(first.enabled).toBe(true);
    expect(first.stripPrefix).toBe(false);
    expect(first.upstreams).toEqual(['']);
    expect(first.healthCheck).toMatchObject({
      enabled: true,
      path: '/',
      intervalMs: '15000',
      timeoutMs: '3000',
      failThreshold: '3',
      recoverThreshold: '2',
      removeUnhealthy: true,
    });
    first.upstreams.push('http://127.0.0.1:9999');
    const firstHeader = first.headers[0];
    if (firstHeader) {
      firstHeader.name = 'X-Test';
    }
    expect(second.upstreams).toEqual(['']);
    expect(second.headers).toEqual([{ name: '', value: '' }]);
  });
});

describe('validateRouteForm — happy path', () => {
  it('normalises a complete form into the shared ProxyRouteCreate payload', () => {
    const form: RouteFormValues = {
      ...validForm(),
      name: '  dashboard  ',
      host: '  Dashboard.LocalHost  ',
      prefix: '/dashboard/',
      upstreams: ['http://127.0.0.1:3000/', '', '  http://localhost:3001  '],
      stripPrefix: true,
      headers: [
        { name: ' X-Forwarded-User ', value: ' admin ' },
        { name: '', value: '' },
        { name: 'X-Empty', value: '' },
      ],
      enabled: false,
      healthCheck: {
        enabled: true,
        path: ' /api/healthz ',
        intervalMs: '5000',
        timeoutMs: '1000',
        failThreshold: '2',
        recoverThreshold: '4',
        removeUnhealthy: false,
      },
    };
    const result = validateRouteForm(form);
    expect(result.errors).toEqual({});
    expect(result.payload).toEqual({
      name: 'dashboard',
      host: 'dashboard.localhost',
      prefix: '/dashboard',
      upstreams: ['http://127.0.0.1:3000', 'http://localhost:3001'],
      stripPrefix: true,
      headers: { 'x-forwarded-user': 'admin', 'x-empty': '' },
      enabled: false,
      healthCheck: {
        enabled: true,
        path: '/api/healthz',
        intervalMs: 5000,
        timeoutMs: 1000,
        failThreshold: 2,
        recoverThreshold: 4,
        removeUnhealthy: false,
      },
    });
  });

  it('accepts root prefix, empty host and a single upstream', () => {
    const result = validateRouteForm({
      ...validForm(),
      host: '',
      prefix: '/',
      upstreams: ['https://example.internal:8443/base/'],
    });
    expect(result.errors).toEqual({});
    expect(result.payload?.host).toBeNull();
    expect(result.payload?.prefix).toBe('/');
    expect(result.payload?.upstreams).toEqual(['https://example.internal:8443/base']);
  });

  it('does not validate disabled health-check inputs but still sends valid defaults', () => {
    const result = validateRouteForm({
      ...validForm(),
      healthCheck: {
        enabled: false,
        path: 'not-a-path',
        intervalMs: 'oops',
        timeoutMs: '1',
        failThreshold: '0',
        recoverThreshold: '99',
        removeUnhealthy: false,
      },
    });
    expect(result.errors).toEqual({});
    expect(result.payload?.healthCheck).toEqual({
      enabled: false,
      path: '/',
      intervalMs: 15000,
      timeoutMs: 3000,
      failThreshold: 3,
      recoverThreshold: 2,
      removeUnhealthy: false,
    });
  });
});

describe('validateRouteForm — basic field validation', () => {
  it('requires a valid route name', () => {
    expect(errorsFor({ name: '' }).name).toBe('请填写路由名称');
    expect(errorsFor({ name: '   ' }).name).toBe('请填写路由名称');
    expect(errorsFor({ name: '-bad' }).name).toContain('只能包含字母');
    expect(errorsFor({ name: 'bad name' }).name).toContain('只能包含字母');
    expect(errorsFor({ name: 'a'.repeat(61) }).name).toContain('不能超过 60');
    expect(validateRouteForm({ ...validForm(), name: 'a'.repeat(60) }).payload).not.toBeNull();
  });

  it('rejects hosts containing a port, scheme, path or invalid characters', () => {
    for (const host of [
      'dashboard.localhost:8080',
      'http://dashboard.localhost',
      'dashboard.localhost/path',
      'bad host',
      '-bad.localhost',
      'bad-.localhost',
      'a'.repeat(254),
    ]) {
      expect(errorsFor({ host }).host, host).toBeDefined();
    }
    expect(validateRouteForm({ ...validForm(), host: '' }).payload?.host).toBeNull();
    expect(validateRouteForm({ ...validForm(), host: 'My-App.Example.COM' }).payload?.host).toBe(
      'my-app.example.com',
    );
  });

  it('validates prefix syntax and strips trailing slashes', () => {
    for (const prefix of [
      '',
      'dashboard',
      '/a?x=1',
      '/a#b',
      '/a\\b',
      '/a//b',
      '/a/../b',
      '/a/./b',
    ]) {
      expect(errorsFor({ prefix }).prefix, prefix).toBeDefined();
    }
    expect(
      validateRouteForm({ ...validForm(), prefix: '/dashboard///' }).errors.prefix,
    ).toBeDefined();
    expect(validateRouteForm({ ...validForm(), prefix: '/dashboard/' }).payload?.prefix).toBe(
      '/dashboard',
    );
    expect(validateRouteForm({ ...validForm(), prefix: '/' }).payload?.prefix).toBe('/');
    expect(
      validateRouteForm({ ...validForm(), prefix: `/a${'b'.repeat(500)}` }).errors.prefix,
    ).toContain('不能超过 500');
  });
});

describe('validateRouteForm — upstreams', () => {
  it('requires at least one non-empty upstream', () => {
    const result = validateRouteForm({ ...validForm(), upstreams: ['', '   '] });
    expect(result.payload).toBeNull();
    expect(result.errors.upstreams).toBe('至少填写一个 upstream 地址');
    expect(validateRouteForm({ ...validForm(), upstreams: [] }).errors.upstreams).toBe(
      '至少填写一个 upstream 地址',
    );
  });

  it('rejects malformed URLs, non-http protocols, credentials, queries and fragments', () => {
    const cases: Array<[string, string]> = [
      ['not a url', '请输入合法'],
      ['ftp://127.0.0.1:3000', 'http:// 或 https://'],
      ['http://user:pass@127.0.0.1:3000', '账号或密码'],
      ['http://127.0.0.1:3000/?a=1', '查询串'],
      ['http://127.0.0.1:3000/#hash', '锚点'],
      ['ws://127.0.0.1:3000', 'http:// 或 https://'],
    ];
    for (const [upstream, message] of cases) {
      const errors = errorsFor({ upstreams: ['http://127.0.0.1:3000', upstream] });
      expect(errors['upstreams.1'], upstream).toContain(message);
      expect(errors.upstreams).toBeUndefined();
    }
  });

  it('flags duplicate upstreams after trimming trailing slashes', () => {
    const errors = errorsFor({
      upstreams: ['http://127.0.0.1:3000/', 'http://127.0.0.1:3000'],
    });
    expect(errors['upstreams.1']).toBe('upstream 不能重复');
    expect(errors.upstreams).toBe('upstream 不能重复');
  });

  it('allows at most eight upstreams', () => {
    const nine = Array.from({ length: 9 }, (_, index) => `http://127.0.0.1:${3000 + index}`);
    const errors = errorsFor({ upstreams: nine });
    expect(errors.upstreams).toContain('最多配置 8 个');
    const eight = nine.slice(0, 8);
    expect(validateRouteForm({ ...validForm(), upstreams: eight }).payload?.upstreams).toHaveLength(
      8,
    );
  });
});

describe('validateRouteForm — custom headers', () => {
  it('lowercases names, trims values and allows empty values', () => {
    const result = validateRouteForm({
      ...validForm(),
      headers: [
        { name: 'X-Request-User', value: '  admin  ' },
        { name: 'X-Empty', value: '' },
      ],
    });
    expect(result.errors).toEqual({});
    expect(result.payload?.headers).toEqual({ 'x-request-user': 'admin', 'x-empty': '' });
  });

  it('rejects invalid names, reserved headers, duplicates and control characters', () => {
    expect(
      errorsFor({
        headers: [
          { name: 'Bad Header', value: 'x' },
          { name: 'Host', value: 'evil.local' },
          { name: 'Connection', value: 'close' },
          { name: 'X-Dup', value: '1' },
          { name: 'x-dup', value: '2' },
          { name: 'X-CRLF', value: 'a\r\nb' },
          { name: '', value: 'orphan' },
        ],
      }),
    ).toMatchObject({
      'headers.0.name': '请求头名称包含非法字符',
      'headers.1.name': '不允许覆盖保留请求头：Host',
      'headers.2.name': '不允许覆盖保留请求头：Connection',
      'headers.4.name': '请求头名称重复：x-dup',
      'headers.5.value': '请求头的值不能包含换行或控制字符',
      'headers.6.name': '请填写请求头名称',
    });
    expect(
      errorsFor({ headers: [{ name: 'X-Long', value: 'v'.repeat(2001) }] })['headers.0.value'],
    ).toContain('不能超过 2000');
  });

  it('ignores completely blank rows', () => {
    const result = validateRouteForm({
      ...validForm(),
      headers: [
        { name: '', value: '' },
        { name: '   ', value: '   ' },
      ],
    });
    expect(result.errors).toEqual({});
    expect(result.payload?.headers).toEqual({});
  });
});

describe('validateRouteForm — health check', () => {
  it('validates the path', () => {
    expect(
      errorsFor({ healthCheck: { ...validForm().healthCheck, path: '' } })['healthCheck.path'],
    ).toBe('请填写健康检查路径，例如 / 或 /api/healthz');
    expect(
      errorsFor({ healthCheck: { ...validForm().healthCheck, path: 'api/health' } })[
        'healthCheck.path'
      ],
    ).toContain('以 / 开头');
    expect(
      errorsFor({ healthCheck: { ...validForm().healthCheck, path: '/x'.repeat(300) } })[
        'healthCheck.path'
      ],
    ).toContain('不能超过 500');
  });

  it('validates integer ranges for interval, timeout and thresholds', () => {
    const hc = validForm().healthCheck;
    expect(
      errorsFor({ healthCheck: { ...hc, intervalMs: '999' } })['healthCheck.intervalMs'],
    ).toContain('1000–300000');
    expect(
      errorsFor({ healthCheck: { ...hc, intervalMs: '300001' } })['healthCheck.intervalMs'],
    ).toContain('1000–300000');
    expect(
      errorsFor({ healthCheck: { ...hc, intervalMs: 'abc' } })['healthCheck.intervalMs'],
    ).toBeDefined();
    expect(
      errorsFor({ healthCheck: { ...hc, intervalMs: '1500.5' } })['healthCheck.intervalMs'],
    ).toBeDefined();
    expect(
      errorsFor({ healthCheck: { ...hc, timeoutMs: '99' } })['healthCheck.timeoutMs'],
    ).toContain('100–60000');
    expect(
      errorsFor({ healthCheck: { ...hc, timeoutMs: '60001' } })['healthCheck.timeoutMs'],
    ).toContain('100–60000');
    expect(
      errorsFor({ healthCheck: { ...hc, failThreshold: '0' } })['healthCheck.failThreshold'],
    ).toContain('1–20');
    expect(
      errorsFor({ healthCheck: { ...hc, failThreshold: '21' } })['healthCheck.failThreshold'],
    ).toContain('1–20');
    expect(
      errorsFor({ healthCheck: { ...hc, recoverThreshold: '0' } })['healthCheck.recoverThreshold'],
    ).toContain('1–20');
    expect(
      errorsFor({ healthCheck: { ...hc, recoverThreshold: '21' } })['healthCheck.recoverThreshold'],
    ).toContain('1–20');
  });

  it('requires timeoutMs to be strictly smaller than intervalMs', () => {
    const hc = validForm().healthCheck;
    const equal = errorsFor({ healthCheck: { ...hc, intervalMs: '5000', timeoutMs: '5000' } });
    expect(equal['healthCheck.timeoutMs']).toBe('超时时间必须小于检查间隔');
    expect(equal['healthCheck.intervalMs']).toBeUndefined();
    const bigger = errorsFor({ healthCheck: { ...hc, intervalMs: '2000', timeoutMs: '3000' } });
    expect(bigger['healthCheck.timeoutMs']).toBe('超时时间必须小于检查间隔');
    const ok = validateRouteForm({
      ...validForm(),
      healthCheck: { ...hc, intervalMs: '1000', timeoutMs: '999' },
    });
    expect(ok.errors).toEqual({});
    expect(ok.payload?.healthCheck?.timeoutMs).toBe(999);
  });
});

describe('routeToFormValues', () => {
  const view: ProxyRouteView = {
    id: 'route-1',
    name: 'dashboard',
    host: 'dashboard.localhost',
    prefix: '/dashboard',
    upstreams: ['http://127.0.0.1:3000', 'http://127.0.0.1:3001'],
    stripPrefix: false,
    headers: { 'x-forwarded-user': 'admin' },
    healthCheck: {
      enabled: true,
      path: '/api/healthz',
      intervalMs: 5000,
      timeoutMs: 1000,
      failThreshold: 2,
      recoverThreshold: 4,
      removeUnhealthy: true,
    },
    enabled: true,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    health: { upstreams: [] },
  };

  it('maps a server view into editable string values and back to a payload', () => {
    const form = routeToFormValues(view);
    expect(form).toMatchObject({
      name: 'dashboard',
      host: 'dashboard.localhost',
      prefix: '/dashboard',
      upstreams: ['http://127.0.0.1:3000', 'http://127.0.0.1:3001'],
      stripPrefix: false,
      headers: [{ name: 'x-forwarded-user', value: 'admin' }],
      enabled: true,
      healthCheck: {
        enabled: true,
        path: '/api/healthz',
        intervalMs: '5000',
        timeoutMs: '1000',
        failThreshold: '2',
        recoverThreshold: '4',
        removeUnhealthy: true,
      },
    });
    const result = validateRouteForm(form);
    expect(result.errors).toEqual({});
    expect(result.payload).toEqual({
      name: 'dashboard',
      host: 'dashboard.localhost',
      prefix: '/dashboard',
      upstreams: ['http://127.0.0.1:3000', 'http://127.0.0.1:3001'],
      stripPrefix: false,
      headers: { 'x-forwarded-user': 'admin' },
      enabled: true,
      healthCheck: view.healthCheck,
    });
  });

  it('maps null host and empty headers to editable placeholders', () => {
    const form = routeToFormValues({ ...view, host: null, headers: {} });
    expect(form.host).toBe('');
    expect(form.headers).toEqual([{ name: '', value: '' }]);
    expect(validateRouteForm(form).payload?.host).toBeNull();
  });
});
