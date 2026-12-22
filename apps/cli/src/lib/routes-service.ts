import { isAppError } from '@devdock/core/errors';
import type { ProxyRouteRepository } from '@devdock/core/proxy';
import {
  proxyDeleteResponseSchema,
  proxyRouteViewSchema,
  proxyRoutesResponseSchema,
  routePrefixConflictsWithWorkbench,
  type DevdockConfig,
  type ProxyRoute,
  type ProxyRouteCreate,
  type ProxyRouteView,
} from '@devdock/shared';
import {
  ApiRequestError,
  createControlApiClient,
  isControlReachable,
  toCliError,
  type ControlApiClient,
} from './api-client.js';
import { CliError } from './errors.js';
import { deriveEndpoints, normalizeWorkbenchPath, publicHost } from '../prompts/wizard.js';
import { getDevdockPaths } from './runtime.js';

/**
 * Routes service: the control API is always preferred (it validates SSRF and
 * hot-refreshes the registry). When the server is unreachable we fall back to
 * the shared SQLite database. Heavy modules (`core/db`, `core/proxy`) are
 * imported dynamically so API-first commands stay fast to start.
 */

export type RouteSource = 'api' | 'local';

export interface GatewayInfo {
  host: string;
  port: number;
  baseUrl: string;
}

export interface RoutesSnapshot {
  source: RouteSource;
  gateway: GatewayInfo;
  items: Array<ProxyRoute | ProxyRouteView>;
}

export interface RouteAddResult {
  source: RouteSource;
  route: ProxyRoute | ProxyRouteView;
}

export interface RouteRemoveResult {
  source: RouteSource;
  id: string;
  name: string;
}

export interface RouteServiceDeps {
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Short timeout for the preflight "is the control API reachable?" probe (default 900ms). */
  controlProbeTimeoutMs?: number;
}

function isView(route: ProxyRoute | ProxyRouteView): route is ProxyRouteView {
  return 'health' in route;
}

export function isRouteView(route: ProxyRoute | ProxyRouteView): route is ProxyRouteView {
  return isView(route);
}

function clientFor(config: DevdockConfig, deps: RouteServiceDeps): ControlApiClient {
  return createControlApiClient(config, {
    ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
    timeoutMs: deps.timeoutMs ?? 6000,
  });
}

function normalizedRoutePrefix(prefix: string): string {
  return prefix.length > 1 ? prefix.replace(/\/+$/u, '') : '/';
}

function reservedWorkbenchPrefixError(prefix: string): CliError {
  return new CliError(
    `前缀 ${prefix} 为工作台保留路径（server.workbenchPath）；请改用 /gitea 等前缀`,
    {
      hint: '内置工作台占用 server.workbenchPath 及其子路径（默认 /devdock）；根路径 / 允许作为 host/root 路由，/devdock-extra 等不同前缀也允许。示例：sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000',
    },
  );
}

/**
 * Reject prefixes that would shadow the built-in workbench. Runs before any
 * API call / SQLite write (both API-first and local fallback paths), so the
 * error is always the same Chinese message and nothing is persisted.
 */
export function assertRoutePrefixNotReserved(config: DevdockConfig, prefix: string): void {
  const normalized = normalizedRoutePrefix(prefix);
  if (
    routePrefixConflictsWithWorkbench(
      normalized,
      normalizeWorkbenchPath(config.server.workbenchPath),
    )
  ) {
    throw reservedWorkbenchPrefixError(normalized);
  }
}

export function localGatewayInfo(config: DevdockConfig): GatewayInfo {
  const endpoints = deriveEndpoints(config);
  return {
    host: publicHost(config.server.gatewayHost),
    port: config.server.gatewayPort,
    baseUrl: endpoints.gatewayUrl,
  };
}

async function withLocalRepository<T>(
  config: DevdockConfig,
  fn: (repository: ProxyRouteRepository) => T | Promise<T>,
): Promise<T> {
  const [{ openDatabase }, { ProxyRouteRepository: Repository }] = await Promise.all([
    import('@devdock/core/db'),
    import('@devdock/core/proxy'),
  ]);
  const handle = openDatabase({ path: getDevdockPaths(config).dbPath });
  try {
    return await fn(new Repository(handle.db));
  } finally {
    handle.close();
  }
}

function unreachable(error: unknown): boolean {
  return error instanceof ApiRequestError && error.unreachable;
}

async function controlReachable(config: DevdockConfig, deps: RouteServiceDeps): Promise<boolean> {
  return isControlReachable(config, {
    ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
    timeoutMs: deps.controlProbeTimeoutMs ?? 900,
  });
}

/**
 * List routes: control API first (includes live health); when the server is
 * unreachable, read the proxy_routes table directly from `<dataDir>/devdock.db`.
 */
export async function listRoutes(
  config: DevdockConfig,
  deps: RouteServiceDeps = {},
): Promise<RoutesSnapshot> {
  if (!(await controlReachable(config, deps))) {
    const items = await withLocalRepository(config, (repository) => repository.list());
    return { source: 'local', gateway: localGatewayInfo(config), items };
  }
  const client = clientFor(config, deps);
  try {
    const response = await client.request('GET', '/proxy/routes', {
      schema: proxyRoutesResponseSchema,
    });
    return { source: 'api', gateway: response.gateway, items: response.items };
  } catch (error) {
    if (!unreachable(error)) {
      throw toCliError(error);
    }
  }
  const items = await withLocalRepository(config, (repository) => repository.list());
  return { source: 'local', gateway: localGatewayInfo(config), items };
}

function mapUpstreamFailure(error: unknown, upstream: string): CliError {
  if (isAppError(error)) {
    return new CliError(`upstream 不被允许：${upstream}（${error.message}）`, {
      hint: 'SSRF 防护：仅允许回环/私有网段、localhost 或 security.allowedUpstreamHosts 白名单内的主机。',
      cause: error,
    });
  }
  return new CliError(`upstream 校验失败：${upstream}`, {
    hint: error instanceof Error ? error.message : undefined,
    cause: error,
  });
}

function mapLocalRepositoryError(error: unknown, name: string): CliError {
  if (error instanceof CliError) {
    return error;
  }
  if (isAppError(error)) {
    if (error.code === 'CONFLICT') {
      return new CliError(`路由名称已存在：${name}`, {
        hint: '请更换 --name，或先运行 `sciwork routes remove <name>` 删除同名路由。',
        cause: error,
      });
    }
    if (error.code === 'NOT_FOUND') {
      return new CliError(error.message, {
        hint: '运行 `sciwork routes list` 查看现有路由。',
        cause: error,
      });
    }
    return new CliError(error.message, { cause: error });
  }
  return new CliError(error instanceof Error ? error.message : '写入本地路由数据库失败', {
    cause: error,
  });
}

async function assertUpstreamsAllowed(
  config: DevdockConfig,
  input: ProxyRouteCreate,
): Promise<void> {
  const { assertUpstreamAllowed } = await import('@devdock/core/proxy');
  for (const upstream of input.upstreams) {
    try {
      await assertUpstreamAllowed(upstream, { allowedHosts: config.security.allowedUpstreamHosts });
    } catch (error) {
      throw mapUpstreamFailure(error, upstream);
    }
  }
}

/**
 * Add a route. The control API is preferred (it validates SSRF and refreshes
 * the registry immediately). When unreachable, validate locally and write via
 * ProxyRouteRepository into the same SQLite DB; the route takes effect on the
 * next server start.
 */
export async function addRoute(
  config: DevdockConfig,
  input: ProxyRouteCreate,
  deps: RouteServiceDeps = {},
): Promise<RouteAddResult> {
  // Reserved workbench prefix check must happen before probing/API/DB so no
  // request is sent and no route is written on conflict.
  assertRoutePrefixNotReserved(config, input.prefix);
  if (!(await controlReachable(config, deps))) {
    await assertUpstreamsAllowed(config, input);
    try {
      const route = await withLocalRepository(config, (repository) => repository.create(input));
      return { source: 'local', route };
    } catch (error) {
      throw mapLocalRepositoryError(error, input.name);
    }
  }
  const client = clientFor(config, deps);
  try {
    const route = await client.request('POST', '/proxy/routes', {
      body: input,
      schema: proxyRouteViewSchema,
    });
    return { source: 'api', route };
  } catch (error) {
    if (
      error instanceof ApiRequestError &&
      (error.code === 'ROUTE_PREFIX_RESERVED' || /保留路径|reserved/i.test(error.message))
    ) {
      throw reservedWorkbenchPrefixError(normalizedRoutePrefix(input.prefix));
    }
    if (!unreachable(error)) {
      throw toCliError(error);
    }
  }
  await assertUpstreamsAllowed(config, input);
  try {
    const route = await withLocalRepository(config, (repository) => repository.create(input));
    return { source: 'local', route };
  } catch (error) {
    throw mapLocalRepositoryError(error, input.name);
  }
}

/**
 * Remove a route by id or name. The API only deletes by id, so resolve names
 * via the list endpoint first; the local fallback resolves via the repository.
 */
export async function removeRoute(
  config: DevdockConfig,
  target: string,
  deps: RouteServiceDeps = {},
): Promise<RouteRemoveResult> {
  const removeLocally = (): Promise<RouteRemoveResult> =>
    withLocalRepository(config, (repository) => {
      const found = repository.get(target) ?? repository.getByName(target);
      if (found === undefined) {
        throw new CliError(`未找到路由：${target}`, {
          hint: '运行 `sciwork routes list` 查看现有路由的 id / name。',
        });
      }
      try {
        repository.remove(found.id);
      } catch (error) {
        throw mapLocalRepositoryError(error, found.name);
      }
      return { source: 'local' as const, id: found.id, name: found.name };
    });
  if (!(await controlReachable(config, deps))) {
    return removeLocally();
  }
  const client = clientFor(config, deps);
  try {
    const response = await client.request('GET', '/proxy/routes', {
      schema: proxyRoutesResponseSchema,
    });
    const match =
      response.items.find((item) => item.id === target) ??
      response.items.find((item) => item.name === target);
    if (match === undefined) {
      throw new CliError(`未找到路由：${target}`, {
        hint: '运行 `sciwork routes list` 查看现有路由的 id / name。',
      });
    }
    await client.request('DELETE', `/proxy/routes/${encodeURIComponent(match.id)}`, {
      schema: proxyDeleteResponseSchema,
    });
    return { source: 'api', id: match.id, name: match.name };
  } catch (error) {
    if (!unreachable(error)) {
      throw toCliError(error);
    }
  }
  return removeLocally();
}
