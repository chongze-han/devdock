import { z } from 'zod';
import { PROXY_RESERVED_REQUEST_HEADERS } from './constants.js';

const HOST_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export const proxyRouteNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, '路由名称只能包含字母、数字、点、下划线和连字符');

export const proxyHostSchema = z
  .string()
  .trim()
  .transform((v) => v.toLowerCase())
  .refine((v) => HOST_PATTERN.test(v), 'host 必须是合法主机名（不含协议、端口或路径）');

export const proxyPrefixSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((p) => {
    if (!p.startsWith('/') || p.includes('?') || p.includes('#') || p.includes('\\')) {
      return false;
    }
    if (p.includes('//')) {
      return false;
    }
    return !p.split('/').some((segment) => segment === '.' || segment === '..');
  }, 'prefix 必须以 / 开头，且不能包含 ..、?、#、\\ 或连续斜杠')
  .transform((p) => (p.length > 1 ? p.replace(/\/+$/, '') : '/'));

/**
 * Returns true when a user proxy route would occupy the reserved workbench
 * prefix or a path underneath it. A root (`/`) route is allowed (it can win
 * for the gateway root/host routing), but the built-in workbench route always
 * takes precedence on `workbenchPath` itself.
 */
export function routePrefixConflictsWithWorkbench(prefix: string, workbenchPath: string): boolean {
  const normalized = prefix.length > 1 ? prefix.replace(/\/+$/u, '') : '/';
  if (normalized === '/') {
    return false;
  }
  return normalized === workbenchPath || normalized.startsWith(`${workbenchPath}/`);
}

/** Gateway path where the built-in MCP Streamable HTTP endpoint is mounted. */
export const MCP_PATH = '/mcp' as const;

/**
 * Returns true when a user proxy route would occupy `/mcp` or a path below it.
 * The built-in MCP endpoint (and its trailing-slash form) always wins over user
 * routes, so such prefixes are rejected. Root `/` and host-limited routes with
 * other prefixes stay allowed; `/mcp-extra` is a different prefix.
 */
export function routePrefixConflictsWithMcp(prefix: string): boolean {
  const normalized = prefix.length > 1 ? prefix.replace(/\/+$/u, '') : '/';
  if (normalized === '/') {
    return false;
  }
  return normalized === MCP_PATH || normalized.startsWith(`${MCP_PATH}/`);
}

/**
 * Returns true when a route prefix would collide with any gateway-reserved
 * built-in path: the workbench (`workbenchPath`) or the MCP endpoint (`/mcp`).
 */
export function isReservedProxyPrefix(prefix: string, workbenchPath: string): boolean {
  return (
    routePrefixConflictsWithWorkbench(prefix, workbenchPath) || routePrefixConflictsWithMcp(prefix)
  );
}

/** Shared id schema for proxy-route endpoints and MCP tools. */
export const proxyRouteIdSchema = z.string().trim().min(1).max(100);

export const upstreamUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((raw) => {
    try {
      const url = new URL(raw);
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        url.hostname.length > 0 &&
        url.username === '' &&
        url.password === '' &&
        url.search === '' &&
        url.hash === ''
      );
    } catch {
      return false;
    }
  }, 'upstream 必须是 http/https URL，且不能包含账号密码、查询串或片段')
  .transform((raw) => raw.replace(/\/+$/, ''));

export const proxyUpstreamsSchema = z
  .array(upstreamUrlSchema)
  .min(1)
  .max(8)
  .refine((list) => new Set(list).size === list.length, 'upstream 不能重复');

export const proxyCustomHeadersSchema = z
  .record(z.string(), z.string().max(2000))
  .superRefine((headers, ctx) => {
    if (Object.keys(headers).length > 30) {
      ctx.addIssue({ code: 'custom', message: '自定义请求头最多 30 个' });
      return;
    }
    for (const [name, value] of Object.entries(headers)) {
      if (!HEADER_NAME_PATTERN.test(name)) {
        ctx.addIssue({ code: 'custom', message: `请求头名称非法: ${name}` });
      } else if (PROXY_RESERVED_REQUEST_HEADERS.includes(name.toLowerCase() as never)) {
        ctx.addIssue({ code: 'custom', message: `不允许覆盖保留请求头: ${name}` });
      }
      if (/[\r\n\0]/.test(value)) {
        ctx.addIssue({ code: 'custom', message: `请求头 ${name} 的值包含非法控制字符` });
      }
    }
  })
  .transform((headers) =>
    Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])),
  );

export const proxyHealthCheckSchema = z
  .object({
    enabled: z.boolean().default(true),
    path: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine((p) => p.startsWith('/') && !/[\r\n\0]/.test(p), '健康检查路径必须以 / 开头')
      .default('/'),
    intervalMs: z.number().int().min(1000).max(300000).default(15000),
    timeoutMs: z.number().int().min(100).max(60000).default(3000),
    failThreshold: z.number().int().min(1).max(20).default(3),
    recoverThreshold: z.number().int().min(1).max(20).default(2),
    removeUnhealthy: z.boolean().default(true),
  })
  .strict()
  .superRefine((hc, ctx) => {
    if (hc.timeoutMs >= hc.intervalMs) {
      ctx.addIssue({ code: 'custom', message: '健康检查 timeoutMs 必须小于 intervalMs' });
    }
  });

export type ProxyHealthCheck = z.infer<typeof proxyHealthCheckSchema>;

export const defaultProxyHealthCheck: ProxyHealthCheck = {
  enabled: true,
  path: '/',
  intervalMs: 15000,
  timeoutMs: 3000,
  failThreshold: 3,
  recoverThreshold: 2,
  removeUnhealthy: true,
};

export const proxyRouteCreateSchema = z
  .object({
    name: proxyRouteNameSchema,
    host: z.union([proxyHostSchema, z.literal(''), z.null()]).optional(),
    prefix: proxyPrefixSchema.default('/'),
    upstreams: proxyUpstreamsSchema,
    stripPrefix: z.boolean().default(false),
    headers: proxyCustomHeadersSchema.default({}),
    healthCheck: proxyHealthCheckSchema.optional(),
    enabled: z.boolean().default(true),
  })
  .strict();

export type ProxyRouteCreateInput = z.input<typeof proxyRouteCreateSchema>;
export type ProxyRouteCreate = z.output<typeof proxyRouteCreateSchema>;

export const proxyRouteUpdateSchema = proxyRouteCreateSchema;
export type ProxyRouteUpdateInput = ProxyRouteCreateInput;

export const proxyRouteSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string(),
  host: z.string().nullable(),
  prefix: z.string(),
  upstreams: z.array(z.string()),
  stripPrefix: z.boolean(),
  headers: z.record(z.string(), z.string()),
  healthCheck: proxyHealthCheckSchema,
  enabled: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type ProxyRoute = z.infer<typeof proxyRouteSchema>;

export const upstreamHealthStatusSchema = z.enum(['unknown', 'healthy', 'unhealthy']);
export type UpstreamHealthStatus = z.infer<typeof upstreamHealthStatusSchema>;

export const upstreamHealthSchema = z.object({
  upstream: z.string(),
  status: upstreamHealthStatusSchema,
  consecutiveFailures: z.number().int().nonnegative(),
  consecutiveSuccesses: z.number().int().nonnegative(),
  lastCheckedAt: z.number().int().nonnegative().nullable(),
  lastLatencyMs: z.number().nonnegative().nullable(),
  lastError: z.string().nullable(),
});

export type UpstreamHealth = z.infer<typeof upstreamHealthSchema>;

export const proxyRouteHealthSchema = z.object({
  upstreams: z.array(upstreamHealthSchema),
});

export type ProxyRouteHealth = z.infer<typeof proxyRouteHealthSchema>;

export const proxyRouteViewSchema = proxyRouteSchema.extend({
  health: proxyRouteHealthSchema,
});

export type ProxyRouteView = z.infer<typeof proxyRouteViewSchema>;

export const proxyRoutesResponseSchema = z.object({
  items: z.array(proxyRouteViewSchema),
  gateway: z.object({
    host: z.string(),
    port: z.number().int().min(1).max(65535),
    baseUrl: z.string(),
  }),
});

export type ProxyRoutesResponse = z.infer<typeof proxyRoutesResponseSchema>;

export const proxyDeleteResponseSchema = z.object({
  id: z.string(),
  deleted: z.literal(true),
});

export type ProxyDeleteResponse = z.infer<typeof proxyDeleteResponseSchema>;

export const proxyWhitelistSchema = z.object({
  allowedUpstreamHosts: z.array(z.string()),
  defaults: z.array(z.string()),
});

export type ProxyWhitelist = z.infer<typeof proxyWhitelistSchema>;
