import type { ProxyHealthCheck, ProxyRouteCreate, ProxyRouteView } from '@shared/index.js';

export interface HeaderFormRow {
  name: string;
  value: string;
}

export interface HealthCheckFormValues {
  enabled: boolean;
  path: string;
  intervalMs: string;
  timeoutMs: string;
  failThreshold: string;
  recoverThreshold: string;
  removeUnhealthy: boolean;
}

export interface RouteFormValues {
  name: string;
  host: string;
  prefix: string;
  upstreams: string[];
  stripPrefix: boolean;
  headers: HeaderFormRow[];
  healthCheck: HealthCheckFormValues;
  enabled: boolean;
}

export type RouteFormErrors = Record<string, string>;

export interface RouteValidationResult {
  errors: RouteFormErrors;
  /** Non-null only when the whole form is valid. */
  payload: ProxyRouteCreate | null;
}

export const MAX_UPSTREAMS = 8;
export const MAX_HEADERS = 30;
export const MAX_UPSTREAM_LENGTH = 2048;

/** Must stay in sync with PROXY_RESERVED_REQUEST_HEADERS in @shared/index.js. */
export const RESERVED_REQUEST_HEADERS: readonly string[] = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'expect',
];

const ROUTE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HOST_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const DEFAULT_HEALTH_CHECK: ProxyHealthCheck = {
  enabled: true,
  path: '/',
  intervalMs: 15000,
  timeoutMs: 3000,
  failThreshold: 3,
  recoverThreshold: 2,
  removeUnhealthy: true,
};

export const MAX_INTERVAL_MS = 300_000;
export const MIN_INTERVAL_MS = 1000;
export const MIN_TIMEOUT_MS = 100;
export const MAX_TIMEOUT_MS = 60_000;
export const MAX_THRESHOLD = 20;

export function createEmptyHealthCheckForm(): HealthCheckFormValues {
  return {
    enabled: DEFAULT_HEALTH_CHECK.enabled,
    path: DEFAULT_HEALTH_CHECK.path,
    intervalMs: String(DEFAULT_HEALTH_CHECK.intervalMs),
    timeoutMs: String(DEFAULT_HEALTH_CHECK.timeoutMs),
    failThreshold: String(DEFAULT_HEALTH_CHECK.failThreshold),
    recoverThreshold: String(DEFAULT_HEALTH_CHECK.recoverThreshold),
    removeUnhealthy: DEFAULT_HEALTH_CHECK.removeUnhealthy,
  };
}

export function emptyRouteFormValues(): RouteFormValues {
  return {
    name: '',
    host: '',
    prefix: '/',
    upstreams: [''],
    stripPrefix: false,
    headers: [{ name: '', value: '' }],
    healthCheck: createEmptyHealthCheckForm(),
    enabled: true,
  };
}

/** Convert a server route into editable string-based form values. */
export function routeToFormValues(route: ProxyRouteView): RouteFormValues {
  const headerRows = Object.entries(route.headers).map(([name, value]) => ({ name, value }));
  return {
    name: route.name,
    host: route.host ?? '',
    prefix: route.prefix,
    upstreams: route.upstreams.length > 0 ? [...route.upstreams] : [''],
    stripPrefix: route.stripPrefix,
    headers: headerRows.length > 0 ? headerRows : [{ name: '', value: '' }],
    healthCheck: {
      enabled: route.healthCheck.enabled,
      path: route.healthCheck.path,
      intervalMs: String(route.healthCheck.intervalMs),
      timeoutMs: String(route.healthCheck.timeoutMs),
      failThreshold: String(route.healthCheck.failThreshold),
      recoverThreshold: String(route.healthCheck.recoverThreshold),
      removeUnhealthy: route.healthCheck.removeUnhealthy,
    },
    enabled: route.enabled,
  };
}

function normalizeUpstream(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function validateUpstream(raw: string): string | null {
  const value = raw.trim();
  if (!value) {
    return 'upstream 不能为空';
  }
  if (value.length > MAX_UPSTREAM_LENGTH) {
    return 'upstream 地址不能超过 2048 个字符';
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return '请输入合法的 http/https URL，例如 http://127.0.0.1:3000';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'upstream 仅支持 http:// 或 https:// 协议';
  }
  if (!url.hostname) {
    return 'upstream 缺少主机名';
  }
  if (url.username !== '' || url.password !== '') {
    return 'upstream 不能包含账号或密码';
  }
  if (url.search !== '' || url.hash !== '') {
    return 'upstream 不能包含查询串（?）或锚点（#）';
  }
  return null;
}

function parseInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Client-side validation mirroring `proxyRouteCreateSchema` (plus a few
 * friendlier messages). Returns field-keyed errors (`name`, `upstreams.0`,
 * `headers.1.name`, `healthCheck.timeoutMs`, …) and a normalised payload only
 * when there are zero errors. The server remains authoritative (SSRF, duplicates).
 */
export function validateRouteForm(values: RouteFormValues): RouteValidationResult {
  const errors: RouteFormErrors = {};

  // ---- basic fields -------------------------------------------------------
  const name = values.name.trim();
  if (!name) {
    errors.name = '请填写路由名称';
  } else if (name.length > 60) {
    errors.name = '路由名称不能超过 60 个字符';
  } else if (!ROUTE_NAME_PATTERN.test(name)) {
    errors.name = '名称只能包含字母、数字、点、下划线和连字符，且以字母或数字开头';
  }

  const host = values.host.trim().toLowerCase();
  if (host && !HOST_PATTERN.test(host)) {
    errors.host = 'host 只能填写主机名（不含协议、端口或路径），例如 dashboard.localhost';
  }

  const rawPrefix = values.prefix.trim();
  let prefix = rawPrefix;
  if (!rawPrefix) {
    errors.prefix = '请填写路径前缀，例如 / 或 /dashboard';
  } else if (rawPrefix.length > 500) {
    errors.prefix = '路径前缀不能超过 500 个字符';
  } else if (!rawPrefix.startsWith('/')) {
    errors.prefix = '路径前缀必须以 / 开头';
  } else if (/[?#\\]/.test(rawPrefix) || rawPrefix.includes('//')) {
    errors.prefix = '路径前缀不能包含 ?、#、\\ 或连续斜杠';
  } else if (rawPrefix.split('/').some((segment) => segment === '.' || segment === '..')) {
    errors.prefix = '路径前缀不能包含 . 或 .. 路径段';
  } else {
    prefix = rawPrefix.length > 1 ? rawPrefix.replace(/\/+$/, '') : '/';
  }

  // ---- upstreams ----------------------------------------------------------
  const upstreams: string[] = [];
  const seenUpstreams = new Map<string, number>();
  const nonEmptyUpstreams = values.upstreams
    .map((raw, index) => ({ raw, index }))
    .filter(({ raw }) => raw.trim() !== '');
  if (nonEmptyUpstreams.length > MAX_UPSTREAMS) {
    errors.upstreams = `最多配置 ${MAX_UPSTREAMS} 个 upstream`;
  }
  let duplicateUpstreamFound = false;
  for (const { raw, index } of nonEmptyUpstreams) {
    const problem = validateUpstream(raw);
    if (problem) {
      errors[`upstreams.${index}`] = problem;
      continue;
    }
    const normalized = normalizeUpstream(raw);
    if (seenUpstreams.has(normalized)) {
      errors[`upstreams.${index}`] = 'upstream 不能重复';
      duplicateUpstreamFound = true;
      continue;
    }
    seenUpstreams.set(normalized, index);
    upstreams.push(normalized);
  }
  if (nonEmptyUpstreams.length === 0) {
    errors.upstreams = '至少填写一个 upstream 地址';
  } else if (duplicateUpstreamFound) {
    errors.upstreams = 'upstream 不能重复';
  }

  // ---- custom headers -----------------------------------------------------
  const headers: Record<string, string> = {};
  const nonEmptyHeaders = values.headers
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.name.trim() !== '' || row.value.trim() !== '');
  if (nonEmptyHeaders.length > MAX_HEADERS) {
    errors.headers = `自定义请求头最多 ${MAX_HEADERS} 个`;
  }
  for (const { row, index } of nonEmptyHeaders) {
    const headerName = row.name.trim();
    const headerValue = row.value.trim();
    if (!headerName) {
      errors[`headers.${index}.name`] = '请填写请求头名称';
      continue;
    }
    if (!HEADER_NAME_PATTERN.test(headerName)) {
      errors[`headers.${index}.name`] = '请求头名称包含非法字符';
      continue;
    }
    const lowerName = headerName.toLowerCase();
    if (RESERVED_REQUEST_HEADERS.includes(lowerName)) {
      errors[`headers.${index}.name`] = `不允许覆盖保留请求头：${headerName}`;
      continue;
    }
    if (/[\r\n\0]/.test(row.value)) {
      errors[`headers.${index}.value`] = '请求头的值不能包含换行或控制字符';
      continue;
    }
    if (row.value.length > 2000) {
      errors[`headers.${index}.value`] = '请求头的值不能超过 2000 个字符';
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(headers, lowerName)) {
      errors[`headers.${index}.name`] = `请求头名称重复：${headerName}`;
      continue;
    }
    headers[lowerName] = headerValue;
  }

  // ---- health check -------------------------------------------------------
  const hc = values.healthCheck;
  let healthCheck: ProxyHealthCheck;
  if (!hc.enabled) {
    // Disabled health checks keep valid defaults so the request always matches
    // the shared schema, regardless of values left in the disabled inputs.
    healthCheck = { ...DEFAULT_HEALTH_CHECK, enabled: false, removeUnhealthy: hc.removeUnhealthy };
  } else {
    healthCheck = {
      enabled: true,
      path: hc.path.trim(),
      intervalMs: DEFAULT_HEALTH_CHECK.intervalMs,
      timeoutMs: DEFAULT_HEALTH_CHECK.timeoutMs,
      failThreshold: DEFAULT_HEALTH_CHECK.failThreshold,
      recoverThreshold: DEFAULT_HEALTH_CHECK.recoverThreshold,
      removeUnhealthy: hc.removeUnhealthy,
    };
    if (!healthCheck.path) {
      errors['healthCheck.path'] = '请填写健康检查路径，例如 / 或 /api/healthz';
    } else if (!healthCheck.path.startsWith('/')) {
      errors['healthCheck.path'] = '健康检查路径必须以 / 开头';
    } else if (healthCheck.path.length > 500) {
      errors['healthCheck.path'] = '健康检查路径不能超过 500 个字符';
    } else if (/[\r\n\0]/.test(healthCheck.path)) {
      errors['healthCheck.path'] = '健康检查路径不能包含换行或控制字符';
    }

    const interval = parseInteger(hc.intervalMs);
    if (interval === null || interval < MIN_INTERVAL_MS || interval > MAX_INTERVAL_MS) {
      errors['healthCheck.intervalMs'] = '检查间隔需为 1000–300000 的整数（毫秒）';
    } else {
      healthCheck.intervalMs = interval;
    }
    const timeout = parseInteger(hc.timeoutMs);
    if (timeout === null || timeout < MIN_TIMEOUT_MS || timeout > MAX_TIMEOUT_MS) {
      errors['healthCheck.timeoutMs'] = '超时时间需为 100–60000 的整数（毫秒）';
    } else {
      healthCheck.timeoutMs = timeout;
    }
    const failThreshold = parseInteger(hc.failThreshold);
    if (failThreshold === null || failThreshold < 1 || failThreshold > MAX_THRESHOLD) {
      errors['healthCheck.failThreshold'] = '失败阈值需为 1–20 的整数';
    } else {
      healthCheck.failThreshold = failThreshold;
    }
    const recoverThreshold = parseInteger(hc.recoverThreshold);
    if (recoverThreshold === null || recoverThreshold < 1 || recoverThreshold > MAX_THRESHOLD) {
      errors['healthCheck.recoverThreshold'] = '恢复阈值需为 1–20 的整数';
    } else {
      healthCheck.recoverThreshold = recoverThreshold;
    }
    if (
      !errors['healthCheck.intervalMs'] &&
      !errors['healthCheck.timeoutMs'] &&
      healthCheck.timeoutMs >= healthCheck.intervalMs
    ) {
      errors['healthCheck.timeoutMs'] = '超时时间必须小于检查间隔';
    }
  }

  if (Object.keys(errors).length > 0) {
    return { errors, payload: null };
  }

  return {
    errors,
    payload: {
      name,
      host: host === '' ? null : host,
      prefix,
      upstreams,
      stripPrefix: values.stripPrefix,
      headers,
      healthCheck,
      enabled: values.enabled,
    },
  };
}
