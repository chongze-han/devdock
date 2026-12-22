import type { ProxyRouteView, UpstreamHealth } from '@devdock/shared';
import { truncateDisplay } from '../ui/table.js';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[unitIndex] ?? 'KB'}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local-time timestamp like 2026-01-02 03:04:05. */
export function formatTimestamp(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return '—';
  }
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m${seconds}s`;
}

/** Shorten a long identifier for tables while keeping a recognizable prefix. */
export function shortId(id: string, length = 8): string {
  return id.length <= length ? id : `${id.slice(0, length)}…`;
}

function describeUpstreamHealth(health: UpstreamHealth): string {
  let text = health.status;
  if (health.lastLatencyMs !== null) {
    text += ` ${Math.round(health.lastLatencyMs)}ms`;
  }
  if (health.lastError !== null && health.lastError.length > 0) {
    text += ` (${truncateDisplay(health.lastError.replace(/\s+/g, ' '), 36)})`;
  }
  return text;
}

export type RuntimeHealthState = 'healthy' | 'unhealthy' | 'degraded' | 'unknown';

export function runtimeHealthState(view: Pick<ProxyRouteView, 'health'>): RuntimeHealthState {
  const upstreams = view.health.upstreams;
  if (upstreams.length === 0) {
    return 'unknown';
  }
  const healthy = upstreams.filter((item) => item.status === 'healthy').length;
  const unhealthy = upstreams.filter((item) => item.status === 'unhealthy').length;
  if (unhealthy > 0) {
    return healthy > 0 ? 'degraded' : 'unhealthy';
  }
  return healthy === upstreams.length ? 'healthy' : 'unknown';
}

export function healthStateLabel(state: RuntimeHealthState): string {
  switch (state) {
    case 'healthy':
      return '正常';
    case 'unhealthy':
      return '异常';
    case 'degraded':
      return '部分异常';
    case 'unknown':
      return '未知';
  }
}

/** One-line runtime health summary used in the routes table. */
export function summarizeRouteHealth(view: Pick<ProxyRouteView, 'health'>): string {
  if (view.health.upstreams.length === 0) {
    return '—';
  }
  return view.health.upstreams.map(describeUpstreamHealth).join('; ');
}

export function formatBool(value: boolean): string {
  return value ? '是' : '否';
}

/** Build the route table rows shared by `routes list` (API and local fallback). */
export interface RouteRowInput {
  id: string;
  name: string;
  host: string | null;
  prefix: string;
  upstreams: readonly string[];
  stripPrefix: boolean;
  healthCheck: { enabled: boolean };
  health?: ProxyRouteView['health'];
  enabled?: boolean;
}

export const ROUTE_TABLE_HEAD = [
  'ID',
  '名称',
  'Host',
  'Prefix',
  '上游 Upstreams',
  'Strip',
  '健康检查',
  '运行时健康',
] as const;

export function routeTableRow(route: RouteRowInput): string[] {
  const runtime =
    route.health !== undefined
      ? `${healthStateLabel(runtimeHealthState({ health: route.health }))} · ${summarizeRouteHealth({ health: route.health })}`
      : '—（服务未运行）';
  return [
    route.id,
    `${route.name}${route.enabled === false ? '（已禁用）' : ''}`,
    route.host ?? '（任意）',
    route.prefix,
    route.upstreams.join(', '),
    formatBool(route.stripPrefix),
    route.healthCheck.enabled ? '启用' : '关闭',
    runtime,
  ];
}
