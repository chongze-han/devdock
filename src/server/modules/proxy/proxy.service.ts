import { BadRequestError, NotFoundError } from '@server/core/errors/index.js';
import {
  assertUpstreamAllowed,
  DEFAULT_ALLOWED_HOSTS_DESCRIPTION,
} from '@server/core/proxy/index.js';
import {
  MCP_PATH,
  routePrefixConflictsWithMcp,
  routePrefixConflictsWithWorkbench,
  type DevdockConfig,
  type ProxyRoute,
  type ProxyRouteCreate,
  type ProxyRouteView,
  type ProxyRoutesResponse,
  type ProxyWhitelist,
} from '@shared/index.js';
import type { ProxyRegistryLike, ProxyRepositoryLike } from '../../types/app.js';
import type { ProxyDeleteResponse } from './proxy.schema.js';

export type UpstreamPolicyCheck = (
  upstream: string,
  allowedHosts: readonly string[],
) => Promise<void>;

export interface ProxyServiceOptions {
  config: DevdockConfig;
  repository: ProxyRepositoryLike;
  registry: ProxyRegistryLike;
  /** Injectable for tests; defaults to the core SSRF policy check. */
  assertAllowed?: UpstreamPolicyCheck;
}

const defaultPolicyCheck: UpstreamPolicyCheck = async (upstream, allowedHosts) => {
  await assertUpstreamAllowed(upstream, { allowedHosts: [...allowedHosts] });
};

function unknownHealth(route: ProxyRoute): ProxyRouteView['health'] {
  return {
    upstreams: route.upstreams.map((upstream) => ({
      upstream,
      status: 'unknown' as const,
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      lastCheckedAt: null,
      lastLatencyMs: null,
      lastError: null,
    })),
  };
}

/**
 * Proxy-route management: validates every upstream against the SSRF policy
 * before persisting, then calls `registry.refresh()` so changes are live
 * immediately without restarting the gateway.
 */
export class ProxyService {
  private readonly config: DevdockConfig;
  private readonly repository: ProxyRepositoryLike;
  private readonly registry: ProxyRegistryLike;
  private readonly assertAllowed: UpstreamPolicyCheck;

  constructor(options: ProxyServiceOptions) {
    this.config = options.config;
    this.repository = options.repository;
    this.registry = options.registry;
    this.assertAllowed = options.assertAllowed ?? defaultPolicyCheck;
  }

  private async assertUpstreams(input: ProxyRouteCreate): Promise<void> {
    for (const upstream of input.upstreams) {
      await this.assertAllowed(upstream, this.config.security.allowedUpstreamHosts);
    }
  }

  /**
   * The built-in workbench (config.server.workbenchPath, default `/devdock`)
   * and the MCP endpoint (`/mcp`) are always handled by the gateway before user
   * routes, so a route prefix equal to or below either would be unreachable.
   * Root `/` (and host-limited routes with other prefixes) stays allowed;
   * `/mcp-extra` / `/devdock-extra` are different prefixes. Enforced on create
   * and update. `/mcp` and `/mcp/*` are reserved regardless of the configured
   * workbench path.
   */
  private assertPrefixAllowed(prefix: string): void {
    const workbenchPath = this.config.server.workbenchPath;
    if (routePrefixConflictsWithWorkbench(prefix, workbenchPath)) {
      throw new BadRequestError(
        `路由前缀 ${prefix} 是工作台保留路径（${workbenchPath}），请改用其它前缀（如 /gitea）`,
        {
          code: 'ROUTE_PREFIX_RESERVED',
          details: { workbenchPath, prefix },
        },
      );
    }
    if (routePrefixConflictsWithMcp(prefix)) {
      throw new BadRequestError(
        `路由前缀 ${prefix} 是 MCP 保留路径（${MCP_PATH}），请改用其它前缀（如 /gitea）`,
        {
          code: 'ROUTE_PREFIX_RESERVED',
          details: { workbenchPath, mcpPath: MCP_PATH, prefix },
        },
      );
    }
  }

  private view(route: ProxyRoute): ProxyRouteView {
    const live = this.registry.getView(route.id);
    if (live) {
      return live;
    }
    return { ...route, health: unknownHealth(route) };
  }

  private gatewayInfo(): ProxyRoutesResponse['gateway'] {
    const configuredHost = this.config.server.gatewayHost;
    const port = this.config.server.gatewayPort;
    const wildcardHost =
      configuredHost === '0.0.0.0' || configuredHost === '::' || configuredHost === '[::]';
    const publicHost = wildcardHost ? 'localhost' : configuredHost;
    const hostForUrl =
      publicHost.includes(':') && !publicHost.startsWith('[') ? `[${publicHost}]` : publicHost;
    const scheme = this.config.server.tls ? 'https' : 'http';
    // Omit the default port for the scheme so the default gateway
    // (0.0.0.0:80 → localhost) reports `http://localhost`, matching the portal's
    // portal/workbench URLs; non-default ports are always shown explicitly.
    const defaultPort = scheme === 'https' ? 443 : 80;
    const authority = port === defaultPort ? hostForUrl : `${hostForUrl}:${port}`;
    return {
      host: configuredHost,
      port,
      baseUrl: `${scheme}://${authority}`,
    };
  }

  list(): ProxyRoutesResponse {
    return {
      items: this.registry.listViews(),
      gateway: this.gatewayInfo(),
    };
  }

  get(id: string): ProxyRouteView {
    const live = this.registry.getView(id);
    if (live) {
      return live;
    }
    const route = this.repository.get(id);
    if (!route) {
      throw new NotFoundError('代理路由不存在', { code: 'ROUTE_NOT_FOUND' });
    }
    return this.view(route);
  }

  async create(input: ProxyRouteCreate): Promise<ProxyRouteView> {
    this.assertPrefixAllowed(input.prefix);
    await this.assertUpstreams(input);
    const route = this.repository.create(input);
    this.registry.refresh();
    return this.view(route);
  }

  async update(id: string, input: ProxyRouteCreate): Promise<ProxyRouteView> {
    this.assertPrefixAllowed(input.prefix);
    await this.assertUpstreams(input);
    let route: ProxyRoute;
    try {
      route = this.repository.update(id, input);
    } catch (error) {
      // The core repository throws a plain NotFoundError for a missing id; use
      // the feature's stable ROUTE_NOT_FOUND code consistently across endpoints.
      if (error instanceof NotFoundError) {
        throw new NotFoundError('代理路由不存在', { code: 'ROUTE_NOT_FOUND', cause: error });
      }
      throw error;
    }
    this.registry.refresh();
    return this.view(route);
  }

  remove(id: string): ProxyDeleteResponse {
    const removed = this.repository.remove(id);
    if (!removed) {
      throw new NotFoundError('代理路由不存在', { code: 'ROUTE_NOT_FOUND' });
    }
    this.registry.refresh();
    return { id, deleted: true };
  }

  whitelist(): ProxyWhitelist {
    return {
      allowedUpstreamHosts: [...this.config.security.allowedUpstreamHosts],
      defaults: [...DEFAULT_ALLOWED_HOSTS_DESCRIPTION],
    };
  }
}
