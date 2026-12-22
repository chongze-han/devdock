import {
  proxyRouteCreateSchema,
  type ProxyRoute,
  type ProxyRouteCreate,
  type ProxyRouteView,
} from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { UsageError } from '../lib/errors.js';
import { formatBool } from '../lib/format.js';
import { formatZodError } from '../lib/validation.js';
import { addRoute, isRouteView, listRoutes, removeRoute } from '../lib/routes-service.js';
import { ROUTE_TABLE_HEAD, routeTableRow, type RouteRowInput } from '../lib/format.js';
import { formatTable } from '../ui/table.js';

export interface RoutesListOptions {
  json?: boolean;
}

export interface RoutesAddOptions {
  name?: string;
  prefix?: string;
  host?: string;
  upstream?: string[];
  stripPrefix?: boolean;
  healthCheck?: boolean;
  removeUnhealthy?: boolean;
  header?: string[];
  healthPath?: string;
  json?: boolean;
}

export interface RoutesRemoveOptions {
  json?: boolean;
}

/** Parse repeatable `--header "Name: value"` flags into a headers record. */
export function parseHeaderValues(values: readonly string[] | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  const seen = new Set<string>();
  for (const raw of values ?? []) {
    const separator = raw.indexOf(':');
    if (separator <= 0) {
      throw new UsageError(`--header 格式应为 "Name: value"，收到：${raw}`, {
        hint: '例如 `--header "X-Api-Key: secret"`；可重复多次。',
      });
    }
    const name = raw.slice(0, separator).trim();
    const value = raw.slice(separator + 1).trim();
    if (name.length === 0) {
      throw new UsageError(`--header 的请求头名称不能为空：${raw}`, {
        hint: '例如 `--header "X-Api-Key: secret"`。',
      });
    }
    if (/[\r\n\0]/.test(value)) {
      throw new UsageError(`--header ${name} 的值不能包含换行或控制字符。`);
    }
    const key = name.toLowerCase();
    if (seen.has(key)) {
      throw new UsageError(`--header 重复：${name}`, { hint: '同一个请求头只应出现一次。' });
    }
    seen.add(key);
    headers[name] = value;
  }
  return headers;
}

/**
 * Turn `routes add` flags into a validated ProxyRouteCreate. Shared zod schema
 * enforces name/host/prefix/upstream/header/health-check rules.
 */
export function buildRouteInputFromOptions(options: RoutesAddOptions): ProxyRouteCreate {
  const upstreams = (options.upstream ?? [])
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  if (upstreams.length === 0) {
    throw new UsageError('至少需要一个 --upstream <url>（可重复指定多个上游）。', {
      hint: '例如 `sciwork routes add --name docs --prefix /docs --upstream http://127.0.0.1:4000`。',
    });
  }
  const headers = parseHeaderValues(options.header);
  const name = (options.name ?? '').trim();
  if (name.length === 0) {
    throw new UsageError('--name 不能为空。', {
      hint: '例如 `--name docs`（字母、数字、点、下划线、连字符）。',
    });
  }
  const hostRaw = options.host?.trim();
  const healthCheckEnabled = options.healthCheck !== false;
  const healthPath = (options.healthPath ?? '/').trim();
  const raw = {
    name,
    host: hostRaw !== undefined && hostRaw.length > 0 ? hostRaw : null,
    prefix: options.prefix ?? '/',
    upstreams,
    stripPrefix: options.stripPrefix === true,
    headers,
    healthCheck: {
      enabled: healthCheckEnabled,
      path: healthPath.length > 0 ? healthPath : '/',
      ...(options.removeUnhealthy === false ? { removeUnhealthy: false } : {}),
    },
    enabled: true,
  };
  const parsed = proxyRouteCreateSchema.safeParse(raw);
  if (!parsed.success) {
    throw new UsageError(`路由参数无效：${formatZodError(parsed.error)}`, {
      hint: '检查 --name/--host/--prefix/--upstream/--header/--health-path；--prefix 不能是工作台保留路径（默认 /devdock 及其子路径，根 / 允许）；运行 `sciwork routes add --help` 查看说明。',
    });
  }
  return parsed.data;
}

function toRouteRow(route: ProxyRoute | ProxyRouteView): string[] {
  const row: RouteRowInput = {
    id: route.id,
    name: route.name,
    host: route.host,
    prefix: route.prefix,
    upstreams: route.upstreams,
    stripPrefix: route.stripPrefix,
    healthCheck: route.healthCheck,
    enabled: route.enabled,
    ...(isRouteView(route) ? { health: route.health } : {}),
  };
  return routeTableRow(row);
}

/** `sciwork routes list [--json]`: API-first; local DB fallback when server is unreachable. */
export async function runRoutesList(
  ctx: CliRuntime,
  options: RoutesListOptions = {},
): Promise<number> {
  const { config } = loadCliConfig(ctx);
  const snapshot = await listRoutes(config, { fetch: ctx.fetch });
  const json = options.json === true;
  if (snapshot.source === 'local') {
    ctx.ui.warn(
      '服务未运行，已从本地数据库读取路由（<dataDir>/devdock.db）；运行时健康状态不可用，启动服务后可见。',
    );
  }
  if (json) {
    ctx.ui.json({ source: snapshot.source, gateway: snapshot.gateway, items: snapshot.items });
    return 0;
  }
  ctx.ui.section('代理路由');
  if (snapshot.items.length === 0) {
    ctx.ui.info('暂无代理路由。');
    ctx.ui.dim(
      '  示例：sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000',
    );
  } else {
    ctx.ui.table({
      head: [...ROUTE_TABLE_HEAD],
      rows: snapshot.items.map(toRouteRow),
      maxColumnWidth: 64,
    });
  }
  ctx.ui.blank();
  ctx.ui.dim(
    `  内置工作台：${config.server.workbenchPath}/（不在路由表中）；根路径 / 为网关导航门户；Gitea 等服务请手动 routes add（或 Web /routes），不会自动创建。`,
  );
  ctx.ui.keyValue([
    ['网关地址', snapshot.gateway.baseUrl],
    [
      '数据来源',
      snapshot.source === 'api' ? '控制 API（实时健康状态）' : '本地数据库（服务未运行）',
    ],
  ]);
  ctx.ui.dim(
    '  提示：host 路由用 Host 请求头（或 hosts 解析）访问；路径路由直接拼接在网关地址后。',
  );
  return 0;
}

/** `sciwork routes add`: validate + API-first hot update, local DB fallback with local SSRF check. */
export async function runRoutesAdd(ctx: CliRuntime, options: RoutesAddOptions): Promise<number> {
  const input = buildRouteInputFromOptions(options);
  const { config } = loadCliConfig(ctx);
  const result = await addRoute(config, input, { fetch: ctx.fetch });
  const json = options.json === true;
  if (result.source === 'local') {
    ctx.ui.warn(
      '服务未运行，路由已保存到本地数据库（<dataDir>/devdock.db），启动服务后生效；也可运行 `sciwork serve --daemon` 再执行本命令以热更新。',
    );
  }
  if (json) {
    ctx.ui.json({ source: result.source, route: result.route });
    return 0;
  }
  ctx.ui.success(
    result.source === 'api'
      ? `路由已创建并热更新生效：${input.name}`
      : `路由已保存（服务未运行，启动后生效）：${input.name}`,
  );
  const route = result.route;
  ctx.ui.keyValue([
    ['ID', route.id],
    ['名称', route.name],
    ['Host', route.host ?? '（任意 host）'],
    ['Prefix', route.prefix],
    ['上游', route.upstreams.join(', ')],
    ['Strip Prefix', formatBool(route.stripPrefix)],
    ['健康检查', route.healthCheck.enabled ? `启用（path ${route.healthCheck.path}）` : '关闭'],
    ['数据来源', result.source === 'api' ? '控制 API（已热更新）' : '本地数据库（待服务启动）'],
  ]);
  if (result.source === 'api') {
    ctx.ui.dim(
      `  通过网关访问：路径路由直接拼在网关地址后（根路径 / 是导航门户，内置工作台 ${config.server.workbenchPath}/ 不在路由表中）；host 路由需带对应 Host 头。`,
    );
  }
  return 0;
}

/** `sciwork routes remove <id|name> [--json]`: API-first; local DB fallback. */
export async function runRoutesRemove(
  ctx: CliRuntime,
  target: string,
  options: RoutesRemoveOptions = {},
): Promise<number> {
  const trimmed = (target ?? '').trim();
  if (trimmed.length === 0) {
    throw new UsageError('请提供要删除的路由 id 或名称。', {
      hint: '运行 `sciwork routes list` 查看现有路由，例如 `sciwork routes remove app`。',
    });
  }
  const { config } = loadCliConfig(ctx);
  const result = await removeRoute(config, trimmed, { fetch: ctx.fetch });
  const json = options.json === true;
  if (result.source === 'local') {
    ctx.ui.warn('服务未运行，已从本地数据库删除该路由；服务启动后生效。');
  }
  if (json) {
    ctx.ui.json({ source: result.source, id: result.id, name: result.name, deleted: true });
    return 0;
  }
  ctx.ui.success(
    result.source === 'api'
      ? `路由已删除并热更新：${result.name}（${result.id}）`
      : `路由已从本地数据库删除（服务启动后生效）：${result.name}（${result.id}）`,
  );
  return 0;
}

/** Format a routes table without a Ui (exported for tests of table formatting). */
export function formatRoutesTable(routes: ReadonlyArray<ProxyRoute | ProxyRouteView>): string {
  return formatTable({
    head: [...ROUTE_TABLE_HEAD],
    rows: routes.map(toRouteRow),
    maxColumnWidth: 64,
  });
}
