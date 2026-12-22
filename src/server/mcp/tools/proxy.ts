import { z } from 'zod';
import {
  proxyRouteCreateSchema,
  proxyRouteIdSchema,
  proxyRouteUpdateSchema,
} from '@shared/index.js';
import { defineTool, type McpToolDefinition } from '../transport.js';

const emptyArgsSchema = z.object({}).strict();
const proxyRouteIdArgsSchema = z.object({ id: proxyRouteIdSchema }).strict();

/**
 * Arguments for `update_proxy_route`: the route id plus the complete `route`
 * payload validated with the shared update schema (same shape as the HTTP PUT
 * body). Keeping this a dedicated object gives clients a precise JSON Schema.
 */
export const updateProxyRouteArgsSchema = z
  .object({
    id: proxyRouteIdSchema,
    route: proxyRouteUpdateSchema,
  })
  .strict();

/**
 * Proxy-module MCP tools (6): route CRUD (hot-reloaded immediately), whitelist
 * inspection. Prefix validation (workbench `/devdock`, MCP `/mcp`, SSRF policy)
 * is exactly the same ProxyService used by the HTTP API.
 */
export const PROXY_TOOLS: McpToolDefinition[] = [
  defineTool(
    'list_proxy_routes',
    '列出全部代理路由（含每条 upstream 健康状态）以及网关地址信息。',
    emptyArgsSchema,
    (_input, context) => context.services.proxy.list(),
  ),
  defineTool(
    'get_proxy_route',
    '按路由 id 获取单条代理路由（含健康状态）；不存在时返回业务错误。',
    proxyRouteIdArgsSchema,
    (input, context) => context.services.proxy.get(input.id),
  ),
  defineTool(
    'create_proxy_route',
    '创建代理路由并立即热生效。参数与 HTTP 创建 body 相同：name/prefix/upstreams（至少一个）、stripPrefix、host、headers、healthCheck、enabled。',
    proxyRouteCreateSchema,
    (input, context) => context.services.proxy.create(input),
  ),
  defineTool(
    'update_proxy_route',
    '更新代理路由并立即热生效。参数：{ id, route }，其中 route 是完整的代理路由更新对象（与 HTTP PUT body 相同）。',
    updateProxyRouteArgsSchema,
    (input, context) => context.services.proxy.update(input.id, input.route),
  ),
  defineTool(
    'delete_proxy_route',
    '按路由 id 删除代理路由并立即热生效，返回 { id, deleted: true }。',
    proxyRouteIdArgsSchema,
    (input, context) => context.services.proxy.remove(input.id),
  ),
  defineTool(
    'get_proxy_whitelist',
    '查看 SSRF 白名单配置：allowedUpstreamHosts 与默认允许范围说明。',
    emptyArgsSchema,
    (_input, context) => context.services.proxy.whitelist(),
  ),
];
