import {
  defaultProxyHealthCheck,
  type ProxyHealthCheck,
  type ProxyRoute,
  type ProxyRouteView,
  type UpstreamHealth,
  type UpstreamHealthStatus,
} from '@shared/index.js';
import { AppError, ForbiddenError, ServiceUnavailableError } from '../errors/index.js';
import { probeHttpUpstream } from './health-probe.js';
import { splitRequestTarget } from './path-safety.js';
import { assertUpstreamAllowed, type UpstreamPolicyOptions } from './upstream-policy.js';

export interface ProxyProbeResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export type ProxyProbe = (url: string, opts: { timeoutMs: number }) => Promise<ProxyProbeResult>;

export type ProxyRegistryLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type ProxyRegistryLogger = (
  level: ProxyRegistryLogLevel,
  message: string,
  fields?: Record<string, unknown>,
) => void;

export interface ProxyRegistryStore {
  list(): ProxyRoute[];
}

export interface ProxyRegistryOptions {
  store: ProxyRegistryStore;
  policy?: UpstreamPolicyOptions;
  probe?: ProxyProbe;
  now?: () => number;
  /** When true, `start()` is called by the constructor. Defaults to false. */
  autoStart?: boolean;
  logger?: ProxyRegistryLogger;
}

export interface ProxyResolveRequest {
  host?: string;
  path: string;
  search?: string;
}

export interface ProxyResolveResult {
  route: ProxyRoute;
  upstream: string;
  targetUrl: string;
}

interface UpstreamState {
  key: string;
  routeId: string;
  upstream: string;
  signature: string;
  health: UpstreamHealth;
  nextCheckAt: number;
}

const MAX_ERROR_LENGTH = 400;

function upstreamKey(routeId: string, upstream: string): string {
  return `${routeId}\u0000${upstream}`;
}

function normalizePrefix(prefix: string): string {
  const trimmed = prefix.trim();
  if (trimmed.length === 0 || trimmed === '/') {
    return '/';
  }
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const stripped = withSlash.replace(/\/+$/, '');
  return stripped.length === 0 ? '/' : stripped;
}

function normalizeHost(host: string | null | undefined): string | null {
  if (host === null || host === undefined) {
    return null;
  }
  const normalized = host.trim().toLowerCase().replace(/\.+$/, '');
  return normalized.length === 0 ? null : normalized;
}

/** Extract a normalized hostname from a `Host` header value (port removed). */
function normalizeRequestHost(host: string | undefined): string | undefined {
  if (host === undefined) {
    return undefined;
  }
  let value = host.trim().toLowerCase();
  if (value.length === 0) {
    return undefined;
  }
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end > 0) {
      value = value.slice(0, end + 1);
    }
  } else {
    const colon = value.indexOf(':');
    if (colon >= 0 && value.indexOf(':', colon + 1) === -1) {
      value = value.slice(0, colon);
    }
  }
  value = value.replace(/\.+$/, '');
  return value.length === 0 ? undefined : value;
}

function normalizeRoute(route: ProxyRoute): ProxyRoute {
  const healthCheck: ProxyHealthCheck = { ...defaultProxyHealthCheck, ...route.healthCheck };
  return {
    ...route,
    name: route.name,
    host: normalizeHost(route.host),
    prefix: normalizePrefix(route.prefix),
    upstreams: [...route.upstreams],
    headers: { ...route.headers },
    healthCheck,
  };
}

function healthSignature(route: ProxyRoute): string {
  const hc = route.healthCheck;
  return JSON.stringify({
    enabled: route.enabled,
    hcEnabled: hc.enabled,
    path: hc.path,
    intervalMs: hc.intervalMs,
    timeoutMs: hc.timeoutMs,
    failThreshold: hc.failThreshold,
    recoverThreshold: hc.recoverThreshold,
    removeUnhealthy: hc.removeUnhealthy,
  });
}

function initialHealth(upstream: string): UpstreamHealth {
  return {
    upstream,
    status: 'unknown',
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    lastCheckedAt: null,
    lastLatencyMs: null,
    lastError: null,
  };
}

function compareRouteCandidates(a: ProxyRoute, b: ProxyRoute): number {
  const aHasHost = a.host !== null ? 1 : 0;
  const bHasHost = b.host !== null ? 1 : 0;
  if (aHasHost !== bHasHost) {
    return bHasHost - aHasHost;
  }
  const aPrefixLength = a.prefix.length;
  const bPrefixLength = b.prefix.length;
  if (aPrefixLength !== bPrefixLength) {
    return bPrefixLength - aPrefixLength;
  }
  if (a.updatedAt !== b.updatedAt) {
    return b.updatedAt - a.updatedAt;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
}

function prefixMatches(pathname: string, prefix: string): boolean {
  if (prefix === '/') {
    return pathname.startsWith('/');
  }
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** Build the URL probed by the health checker for an upstream + health path. */
export function buildUpstreamHealthUrl(upstream: string, healthPath: string): string {
  const base = upstream.replace(/\/+$/, '');
  const suffix = healthPath.startsWith('/') ? healthPath : `/${healthPath}`;
  return `${base}${suffix}`;
}

/** Build the forwarded target URL, applying optional prefix stripping. */
export function buildProxyTargetUrl(
  upstream: string,
  pathname: string,
  search: string,
  stripPrefix: boolean,
  prefix: string,
): string {
  const base = upstream.replace(/\/+$/, '');
  const normalizedPrefix = normalizePrefix(prefix);
  let forwardPath = pathname;
  if (stripPrefix && normalizedPrefix !== '/') {
    if (pathname === normalizedPrefix) {
      forwardPath = '/';
    } else if (pathname.startsWith(`${normalizedPrefix}/`)) {
      forwardPath = pathname.slice(normalizedPrefix.length);
    }
  }
  if (!forwardPath.startsWith('/')) {
    forwardPath = `/${forwardPath}`;
  }
  return `${base}${forwardPath}${search}`;
}

function sanitizeErrorText(text: string | undefined): string | null {
  if (text === undefined) {
    return null;
  }
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) {
    return null;
  }
  return collapsed.slice(0, MAX_ERROR_LENGTH);
}

function rejectionReason(error: unknown): string {
  if (error instanceof AppError) {
    const details = error.details;
    if (typeof details === 'object' && details !== null && 'reason' in details) {
      const reason = (details as { reason?: unknown }).reason;
      if (typeof reason === 'string' && reason.length > 0) {
        return reason;
      }
    }
    return error.code;
  }
  return 'policy-error';
}

/**
 * In-memory routing/health coordinator over a route store. It reads routes
 * via `refresh()` (also called by `start()` and the constructor), matches
 * incoming requests synchronously, picks healthy upstreams round-robin, and
 * runs a single unref'd scheduler timer while started. `stop()` clears the
 * timer so tests and shutdown paths never hang.
 */
export class ProxyRegistry {
  private readonly store: ProxyRegistryStore;
  private readonly policy: UpstreamPolicyOptions;
  private readonly probe: ProxyProbe;
  private readonly now: () => number;
  private readonly logger: ProxyRegistryLogger | undefined;

  private routes: ProxyRoute[] = [];
  private routesById = new Map<string, ProxyRoute>();
  private states = new Map<string, UpstreamState>();
  private cursors = new Map<string, number>();
  private inFlight = new Map<string, Promise<void>>();
  private timer: NodeJS.Timeout | undefined;
  private started = false;

  constructor(options: ProxyRegistryOptions) {
    this.store = options.store;
    this.policy = options.policy ?? {};
    this.probe = options.probe ?? probeHttpUpstream;
    this.now = options.now ?? Date.now;
    this.logger = options.logger;
    this.refresh();
    if (options.autoStart === true) {
      this.start();
    }
  }

  /** Begin periodic health checking. Idempotent; no timer exists before this. */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.refresh();
    this.log('debug', '代理健康检查已启动', { routes: this.routes.length });
  }

  /** Stop the scheduler timer. In-flight probes may finish but never reschedule. */
  stop(): void {
    this.started = false;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * Re-read the route store and reconcile health state. New routes/upstreams
   * (or changed health-check settings) start as `unknown` and become due
   * immediately; unchanged upstreams keep their accumulated state. Existing
   * callers observe new routes on the next `match`/`resolve` without rebuilding
   * the registry.
   */
  refresh(): void {
    const listed = this.store.list();
    const nextRoutes = listed
      .map((route) => normalizeRoute(route))
      .sort((a, b) => a.createdAt - b.createdAt || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1));
    const nextById = new Map<string, ProxyRoute>();
    for (const route of nextRoutes) {
      nextById.set(route.id, route);
    }
    const now = this.now();
    const nextStates = new Map<string, UpstreamState>();
    for (const route of nextRoutes) {
      const signature = healthSignature(route);
      for (const upstream of route.upstreams) {
        const key = upstreamKey(route.id, upstream);
        const previous = this.states.get(key);
        if (previous !== undefined && previous.signature === signature) {
          nextStates.set(key, previous);
        } else {
          nextStates.set(key, {
            key,
            routeId: route.id,
            upstream,
            signature,
            health: initialHealth(upstream),
            nextCheckAt: now,
          });
        }
      }
    }
    this.routes = nextRoutes;
    this.routesById = nextById;
    this.states = nextStates;
    for (const id of [...this.cursors.keys()]) {
      if (!nextById.has(id)) {
        this.cursors.delete(id);
      }
    }
    this.schedule();
  }

  /**
   * Probe all enabled routes (or one route by id) immediately and await the
   * results. Routes that are disabled or have health checks disabled are
   * skipped. Unchanged health thresholds/counters still apply.
   */
  async checkNow(routeId?: string): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const route of this.routes) {
      if (!route.enabled || !route.healthCheck.enabled) {
        continue;
      }
      if (routeId !== undefined && route.id !== routeId) {
        continue;
      }
      for (const upstream of route.upstreams) {
        const state = this.states.get(upstreamKey(route.id, upstream));
        if (state !== undefined) {
          tasks.push(this.checkState(route, state));
        }
      }
    }
    await Promise.all(tasks);
  }

  /**
   * Match an enabled route for a request. Host-specific routes win over
   * host-less ones; then longest prefix, then most recently updated, then id.
   * `host` may include a port. Invalid paths raise BadRequestError(400,
   * INVALID_PATH).
   */
  match(request: { host?: string; path: string }): ProxyRoute | undefined {
    const { pathname } = splitRequestTarget(request.path, undefined);
    return this.findRoute(request.host, pathname);
  }

  /**
   * Resolve a request to a concrete upstream: match the route, pick the next
   * eligible upstream round-robin, verify the upstream policy for the actual
   * target URL, and build the target URL. Returns null when no route matches.
   */
  async resolve(request: ProxyResolveRequest): Promise<ProxyResolveResult | null> {
    const { pathname, search } = splitRequestTarget(request.path, request.search);
    const route = this.findRoute(request.host, pathname);
    if (route === undefined) {
      return null;
    }
    const healthCheck = route.healthCheck;
    const filterUnhealthy = healthCheck.enabled && healthCheck.removeUnhealthy;
    const count = route.upstreams.length;
    if (count === 0) {
      throw new ServiceUnavailableError(`路由 ${route.name} 没有可用的上游实例`, {
        code: 'NO_HEALTHY_UPSTREAM',
        details: { routeId: route.id, upstreams: [] },
      });
    }
    const previousCursor = this.cursors.get(route.id) ?? 0;
    const cursor = ((previousCursor % count) + count) % count;
    const eligible: number[] = [];
    for (let offset = 0; offset < count; offset += 1) {
      const index = (cursor + offset) % count;
      const upstream = route.upstreams[index];
      if (upstream === undefined) {
        continue;
      }
      if (filterUnhealthy) {
        const state = this.states.get(upstreamKey(route.id, upstream));
        if (state?.health.status === 'unhealthy') {
          continue;
        }
      }
      eligible.push(index);
    }
    if (eligible.length === 0) {
      throw new ServiceUnavailableError(`路由 ${route.name} 当前没有健康的上游实例`, {
        code: 'NO_HEALTHY_UPSTREAM',
        details: {
          routeId: route.id,
          upstreams: route.upstreams.map((upstream) => ({
            upstream,
            status: this.states.get(upstreamKey(route.id, upstream))?.health.status ?? 'unknown',
          })),
        },
      });
    }

    const refusals: Array<{ upstream: string; reason: string }> = [];
    for (const index of eligible) {
      const upstream = route.upstreams[index];
      if (upstream === undefined) {
        continue;
      }
      const targetUrl = buildProxyTargetUrl(
        upstream,
        pathname,
        search,
        route.stripPrefix,
        route.prefix,
      );
      try {
        await assertUpstreamAllowed(targetUrl, this.policy);
      } catch (error) {
        refusals.push({ upstream, reason: rejectionReason(error) });
        continue;
      }
      this.cursors.set(route.id, (index + 1) % count);
      return { route, upstream, targetUrl };
    }

    throw new ForbiddenError(`路由 ${route.name} 的上游目标不在允许范围内`, {
      code: 'UPSTREAM_NOT_ALLOWED',
      details: {
        routeId: route.id,
        routeName: route.name,
        upstreams: route.upstreams,
        refusals,
      },
    });
  }

  /** All routes with a snapshot of their per-upstream health state. */
  listViews(): ProxyRouteView[] {
    return this.routes.map((route) => this.toView(route));
  }

  getView(id: string): ProxyRouteView | undefined {
    const route = this.routesById.get(id);
    return route === undefined ? undefined : this.toView(route);
  }

  private findRoute(host: string | undefined, pathname: string): ProxyRoute | undefined {
    const requestHost = normalizeRequestHost(host);
    let best: ProxyRoute | undefined;
    for (const route of this.routes) {
      if (!route.enabled) {
        continue;
      }
      if (route.host !== null) {
        if (requestHost === undefined || route.host !== requestHost) {
          continue;
        }
      }
      if (!prefixMatches(pathname, route.prefix)) {
        continue;
      }
      if (best === undefined || compareRouteCandidates(route, best) < 0) {
        best = route;
      }
    }
    return best;
  }

  private toView(route: ProxyRoute): ProxyRouteView {
    return {
      ...route,
      upstreams: [...route.upstreams],
      headers: { ...route.headers },
      healthCheck: { ...route.healthCheck },
      health: {
        upstreams: route.upstreams.map((upstream) => {
          const state = this.states.get(upstreamKey(route.id, upstream));
          return state === undefined ? initialHealth(upstream) : { ...state.health };
        }),
      },
    };
  }

  private schedule(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.started) {
      return;
    }
    const now = this.now();
    let earliest: number | undefined;
    for (const route of this.routes) {
      if (!route.enabled || !route.healthCheck.enabled) {
        continue;
      }
      for (const upstream of route.upstreams) {
        const key = upstreamKey(route.id, upstream);
        if (this.inFlight.has(key)) {
          continue;
        }
        const state = this.states.get(key);
        if (state === undefined) {
          continue;
        }
        if (earliest === undefined || state.nextCheckAt < earliest) {
          earliest = state.nextCheckAt;
        }
      }
    }
    if (earliest === undefined) {
      return;
    }
    const delay = Math.max(0, earliest - now);
    const timer = setTimeout(() => {
      if (this.timer === timer) {
        this.timer = undefined;
      }
      void this.tick();
    }, delay);
    timer.unref?.();
    this.timer = timer;
  }

  private async tick(): Promise<void> {
    if (!this.started) {
      return;
    }
    try {
      await this.runDueChecks();
    } catch (error) {
      this.log('error', '代理健康检查调度失败', {
        error: error instanceof Error ? error.message : 'unknown',
      });
    } finally {
      this.schedule();
    }
  }

  private async runDueChecks(): Promise<void> {
    const now = this.now();
    const due: Array<{ route: ProxyRoute; state: UpstreamState }> = [];
    for (const route of this.routes) {
      if (!route.enabled || !route.healthCheck.enabled) {
        continue;
      }
      for (const upstream of route.upstreams) {
        const state = this.states.get(upstreamKey(route.id, upstream));
        if (state !== undefined && state.nextCheckAt <= now && !this.inFlight.has(state.key)) {
          due.push({ route, state });
        }
      }
    }
    await Promise.all(due.map(({ route, state }) => this.checkState(route, state)));
  }

  private checkState(route: ProxyRoute, state: UpstreamState): Promise<void> {
    const existing = this.inFlight.get(state.key);
    if (existing !== undefined) {
      return existing;
    }
    const task = this.performCheck(route, state).finally(() => {
      this.inFlight.delete(state.key);
      this.schedule();
    });
    this.inFlight.set(state.key, task);
    return task;
  }

  private async performCheck(route: ProxyRoute, state: UpstreamState): Promise<void> {
    const healthCheck = route.healthCheck;
    const probeUrl = buildUpstreamHealthUrl(state.upstream, healthCheck.path);
    let ok: boolean;
    let latencyMs = 0;
    let errorText: string | null = null;

    try {
      await assertUpstreamAllowed(probeUrl, this.policy);
      const result = await this.probe(probeUrl, { timeoutMs: healthCheck.timeoutMs });
      ok = result.ok === true;
      latencyMs =
        typeof result.latencyMs === 'number' &&
        Number.isFinite(result.latencyMs) &&
        result.latencyMs >= 0
          ? result.latencyMs
          : 0;
      errorText = ok ? null : (sanitizeErrorText(result.error) ?? '健康检查失败');
    } catch (error) {
      ok = false;
      errorText =
        sanitizeErrorText(error instanceof Error ? error.message : undefined) ??
        '上游目标不在允许范围内';
    }

    // Discard results for routes/upstreams that were removed or reconfigured
    // while the probe was in flight.
    const currentRoute = this.routesById.get(route.id);
    const currentState = this.states.get(state.key);
    if (
      currentRoute === undefined ||
      currentState !== state ||
      healthSignature(currentRoute) !== state.signature
    ) {
      return;
    }
    const currentHealthCheck = currentRoute.healthCheck;
    const checkedAt = Math.max(0, Math.trunc(this.now()));
    const previousStatus: UpstreamHealthStatus = currentState.health.status;
    const health = currentState.health;
    health.lastCheckedAt = checkedAt;
    health.lastLatencyMs = latencyMs;

    if (ok) {
      health.consecutiveSuccesses += 1;
      health.consecutiveFailures = 0;
      health.lastError = null;
      if (health.status === 'unhealthy') {
        if (health.consecutiveSuccesses >= currentHealthCheck.recoverThreshold) {
          health.status = 'healthy';
        }
      } else {
        health.status = 'healthy';
      }
    } else {
      health.consecutiveFailures += 1;
      health.consecutiveSuccesses = 0;
      health.lastError = errorText;
      if (
        health.status !== 'unhealthy' &&
        health.consecutiveFailures >= currentHealthCheck.failThreshold
      ) {
        health.status = 'unhealthy';
      }
    }
    currentState.nextCheckAt = checkedAt + currentHealthCheck.intervalMs;

    if (previousStatus !== health.status) {
      if (health.status === 'healthy') {
        this.log('info', '代理上游恢复健康', {
          routeId: currentRoute.id,
          routeName: currentRoute.name,
          upstream: state.upstream,
          latencyMs,
        });
      } else if (health.status === 'unhealthy') {
        this.log('warn', '代理上游健康检查失败，已标记为不健康', {
          routeId: currentRoute.id,
          routeName: currentRoute.name,
          upstream: state.upstream,
          consecutiveFailures: health.consecutiveFailures,
          error: health.lastError,
        });
      }
    } else if (!ok) {
      this.log('debug', '代理上游健康检查失败', {
        routeId: currentRoute.id,
        routeName: currentRoute.name,
        upstream: state.upstream,
        consecutiveFailures: health.consecutiveFailures,
        error: health.lastError,
      });
    }
  }

  private log(
    level: ProxyRegistryLogLevel,
    message: string,
    fields?: Record<string, unknown>,
  ): void {
    if (this.logger === undefined) {
      return;
    }
    try {
      this.logger(level, message, fields);
    } catch {
      // Logging must never break routing or health tracking.
    }
  }
}
