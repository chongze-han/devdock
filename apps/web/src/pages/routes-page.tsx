import { useState } from 'react';
import type { ProxyRouteView, UpstreamHealth, UpstreamHealthStatus } from '@devdock/shared';
import { useDeleteRoute, useProxyRoutes } from '../api/proxy';
import { Banner } from '../components/banner';
import { ConfirmDialog } from '../components/confirm-dialog';
import { CopyButton } from '../components/copy-button';
import { Icon } from '../components/icon';
import { RouteFormModal } from '../components/route-form-modal';
import { EmptyState, ErrorState, Skeleton } from '../components/ui';
import { useDocumentTitle } from '../hooks/use-document-title';
import { cx } from '../lib/class-names';
import { getErrorMessage } from '../lib/errors';
import { formatDateTime, formatLatency, formatNumber } from '../lib/format';

type FormState = { mode: 'create' } | { mode: 'edit'; route: ProxyRouteView };

const UPSTREAM_STATUS_LABELS: Record<UpstreamHealthStatus, string> = {
  healthy: '健康',
  unhealthy: '异常',
  unknown: '未知',
};

function healthForUpstream(route: ProxyRouteView, upstream: string): UpstreamHealth {
  const found = route.health.upstreams.find((item) => item.upstream === upstream);
  if (found) {
    return found;
  }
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

function UpstreamRow({ health }: { health: UpstreamHealth }) {
  return (
    <div className={cx('upstream-item', `upstream-item--${health.status}`)}>
      <div className="upstream-main">
        <span className={cx('health-dot', `health-dot--${health.status}`)} aria-hidden="true" />
        <code className="upstream-url">{health.upstream}</code>
        <span className={cx('health-label', `health-label--${health.status}`)}>
          {UPSTREAM_STATUS_LABELS[health.status]}
        </span>
      </div>
      <div className="upstream-metrics">
        <span className="upstream-metric">
          <Icon name="clock" size={13} /> 延迟 {formatLatency(health.lastLatencyMs)}
        </span>
        <span className="upstream-metric">
          <Icon name="refresh" size={13} />{' '}
          {health.lastCheckedAt ? `检查于 ${formatDateTime(health.lastCheckedAt)}` : '尚未检查'}
        </span>
        {health.consecutiveFailures > 0 ? (
          <span className="upstream-metric upstream-metric--danger">
            连续失败 {health.consecutiveFailures} 次
          </span>
        ) : null}
      </div>
      {health.lastError ? (
        <div className="upstream-error">
          <Icon name="alert" size={13} />
          <span>{health.lastError}</span>
        </div>
      ) : null}
    </div>
  );
}

interface RouteCardProps {
  route: ProxyRouteView;
  onEdit: () => void;
  onDelete: () => void;
}

function RouteCard({ route, onEdit, onDelete }: RouteCardProps) {
  const hc = route.healthCheck;
  const headerEntries = Object.entries(route.headers);
  return (
    <article className={cx('route-card', 'card', !route.enabled && 'route-card--disabled')}>
      <div className="route-head">
        <div className="route-head-main">
          <span className={cx('route-icon', route.host ? 'route-icon--host' : 'route-icon--path')}>
            <Icon name={route.host ? 'globe' : 'route'} size={20} />
          </span>
          <div className="route-heading">
            <div className="route-name-row">
              <h2 className="route-name">{route.name}</h2>
              <span className={cx('badge', route.enabled ? 'badge--green' : 'badge--slate')}>
                <span className="badge-dot" aria-hidden="true" />
                {route.enabled ? '已启用' : '已停用'}
              </span>
              {route.host ? (
                <span className="badge badge--blue">
                  <Icon name="globe" size={12} /> Host 路由
                </span>
              ) : (
                <span className="badge badge--slate">任意主机</span>
              )}
            </div>
            <div className="route-matchline">
              <span className="match-chip">
                <span className="match-chip-label">Host</span>
                <code>{route.host ?? '*'}</code>
              </span>
              <Icon name="arrow-right" size={14} className="match-arrow" />
              <span className="match-chip">
                <span className="match-chip-label">Prefix</span>
                <code>{route.prefix}</code>
              </span>
              {route.stripPrefix ? (
                <span className="match-flag">
                  <Icon name="sparkles" size={12} /> 转发时去掉前缀
                </span>
              ) : null}
            </div>
          </div>
        </div>
        <div className="route-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onEdit}>
            <Icon name="edit" size={15} /> 编辑
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-danger-ghost btn-sm"
            onClick={onDelete}
          >
            <Icon name="trash" size={15} /> 删除
          </button>
        </div>
      </div>

      <div className="route-upstreams-head">
        <span className="route-section-label">上游节点</span>
        <span className="route-section-count">
          {route.upstreams.length} 个 · 健康状态每 5 秒刷新
        </span>
      </div>
      <div className="upstream-list">
        {route.upstreams.map((upstream) => (
          <UpstreamRow key={upstream} health={healthForUpstream(route, upstream)} />
        ))}
      </div>

      <div className="route-foot">
        <span className={cx('route-health-summary', !hc.enabled && 'is-off')}>
          <Icon name={hc.enabled ? 'shield' : 'info'} size={14} />
          {hc.enabled ? (
            <>
              <span className="route-health-label">健康检查</span> <code>{hc.path}</code> · 每{' '}
              {Math.round(hc.intervalMs / 1000)}s · 超时 {hc.timeoutMs}ms · 失败 {hc.failThreshold}{' '}
              次标记异常 · 恢复阈值 {hc.recoverThreshold}
              {hc.removeUnhealthy ? ' · 自动剔除不健康节点' : ' · 不剔除'}
            </>
          ) : (
            '健康检查已关闭（所有节点始终参与轮询）'
          )}
        </span>
        <span className="route-updated">更新于 {formatDateTime(route.updatedAt)}</span>
      </div>

      <details className="route-details">
        <summary>
          详细配置 <Icon name="chevron-down" size={14} />
        </summary>
        <div className="route-details-body">
          <div className="route-detail-block">
            <span className="route-detail-label">自定义请求头</span>
            {headerEntries.length > 0 ? (
              <div className="header-chip-list">
                {headerEntries.map(([name, value]) => (
                  <span className="header-chip" key={name}>
                    <code>{name}</code>
                    <span>{value || '（空）'}</span>
                  </span>
                ))}
              </div>
            ) : (
              <span className="muted">未配置</span>
            )}
          </div>
          <div className="route-detail-grid">
            <div>
              <span className="route-detail-label">路由 ID</span>
              <code className="mono route-detail-id">{route.id}</code>
            </div>
            <div>
              <span className="route-detail-label">前缀处理</span>
              <span>{route.stripPrefix ? '转发时去掉匹配前缀' : '保留完整路径'}</span>
            </div>
            <div>
              <span className="route-detail-label">创建时间</span>
              <span>{formatDateTime(route.createdAt)}</span>
            </div>
            <div>
              <span className="route-detail-label">更新时间</span>
              <span>{formatDateTime(route.updatedAt)}</span>
            </div>
          </div>
        </div>
      </details>
    </article>
  );
}

function RoutesSkeleton() {
  return (
    <div className="routes-skeleton" aria-busy="true" aria-label="正在加载代理路由">
      <div className="gateway-card gateway-card--skeleton">
        <Skeleton width={120} height={16} />
        <Skeleton width="44%" height={30} />
        <Skeleton width="62%" height={14} />
      </div>
      {Array.from({ length: 2 }, (_, index) => (
        <div className="route-card card" key={index}>
          <div className="skeleton-card-top">
            <Skeleton width={170} height={24} />
            <Skeleton width={120} height={30} radius={8} />
          </div>
          <div className="skeleton-card-lines">
            <Skeleton width="72%" height={14} />
            <Skeleton width="90%" height={14} />
            <Skeleton width="52%" height={14} />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * `/routes` — proxy route management. The list refetches every 5 seconds while
 * the page is visible (React Query pauses intervals in background tabs) so
 * upstream health dots, latency and last-check times stay fresh.
 */
export function RoutesPage() {
  useDocumentTitle('代理路由');
  const routesQuery = useProxyRoutes();
  const deleteRoute = useDeleteRoute();
  const [formState, setFormState] = useState<FormState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProxyRouteView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const data = routesQuery.data;
  const routes = data?.items ?? [];
  const enabledCount = routes.filter((route) => route.enabled).length;

  function openCreate(): void {
    setNotice(null);
    setFormState({ mode: 'create' });
  }

  function openEdit(route: ProxyRouteView): void {
    setNotice(null);
    setFormState({ mode: 'edit', route });
  }

  function handleSaved(saved: ProxyRouteView, mode: 'create' | 'edit'): void {
    setFormState(null);
    setNotice(
      mode === 'edit'
        ? `路由「${saved.name}」已更新，网关已热生效。`
        : `路由「${saved.name}」已创建，网关已热生效。`,
    );
  }

  async function handleDelete(): Promise<void> {
    if (!deleteTarget) {
      return;
    }
    const target = deleteTarget;
    await deleteRoute.mutateAsync(target.id);
    setDeleteTarget(null);
    setNotice(`路由「${target.name}」已删除，网关已停止转发匹配该路由的请求。`);
  }

  return (
    <div className="routes-page">
      <header className="page-head">
        <div className="page-head-main">
          <div className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            REVERSE PROXY
          </div>
          <h1 className="page-title">代理路由</h1>
          <p className="page-sub">
            把本地域名或路径转发到本机服务。保存后网关立即热更新，无需重启；健康状态与延迟每 5
            秒自动刷新。
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              void routesQuery.refetch();
            }}
            disabled={routesQuery.isFetching}
          >
            <Icon
              name="refresh"
              size={16}
              className={routesQuery.isFetching ? 'spin' : undefined}
            />
            {routesQuery.isFetching ? '刷新中…' : '刷新'}
          </button>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Icon name="plus" size={16} /> 新建路由
          </button>
        </div>
      </header>

      {notice ? (
        <Banner
          tone="success"
          onClose={() => {
            setNotice(null);
          }}
        >
          {notice}
        </Banner>
      ) : null}

      {routesQuery.isPending ? (
        <RoutesSkeleton />
      ) : routesQuery.isError && !data ? (
        <ErrorState
          error={routesQuery.error}
          title="代理路由加载失败"
          onRetry={() => {
            void routesQuery.refetch();
          }}
        />
      ) : data ? (
        <>
          {routesQuery.isError ? (
            <Banner
              tone="warning"
              title="健康状态刷新失败"
              action={
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    void routesQuery.refetch();
                  }}
                >
                  重试
                </button>
              }
            >
              当前显示的是最近一次成功获取的数据：{getErrorMessage(routesQuery.error)}
            </Banner>
          ) : null}

          <section className="gateway-card" aria-label="网关入口">
            <div className="gateway-main">
              <span className="gateway-icon">
                <Icon name="globe" size={22} />
              </span>
              <div className="gateway-body">
                <div className="gateway-label">
                  网关入口
                  <span className="gateway-live">
                    <span className="status-dot status-dot--ok" /> 监听中
                  </span>
                </div>
                <div className="gateway-url-row">
                  <code className="gateway-url">{data.gateway.baseUrl}</code>
                  <CopyButton text={data.gateway.baseUrl} label="复制地址" />
                </div>
                <div className="gateway-meta">
                  <span>
                    <Icon name="route" size={13} /> {formatNumber(routes.length)} 条路由 ·{' '}
                    {formatNumber(enabledCount)} 条启用
                  </span>
                  <span>
                    <Icon name="server" size={13} /> 监听 {data.gateway.host}:{data.gateway.port}
                  </span>
                </div>
              </div>
            </div>
            <div className="gateway-actions">
              <a
                href={data.gateway.baseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-on-dark btn-sm"
              >
                <Icon name="external" size={15} /> 打开网关
              </a>
            </div>
            <div className="gateway-tip">
              <Icon name="info" size={15} />
              <div>
                <strong>Host 路由提示：</strong>按主机名匹配并忽略端口。例如 host 填{' '}
                <code>dashboard.localhost</code> 后，访问{' '}
                <code>http://dashboard.localhost:{data.gateway.port}</code> 即可命中；未填 host
                的路由匹配任意主机，多条命中时精确 Host 优先，其次最长前缀。
              </div>
            </div>
          </section>

          {routes.length === 0 ? (
            <div className="card">
              <EmptyState
                icon="route"
                title="还没有代理路由"
                description="创建第一条路由，把本地 Web 应用、API 或其他本机服务通过网关暴露出来。"
                action={
                  <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>
                    <Icon name="plus" size={15} /> 新建路由
                  </button>
                }
              />
            </div>
          ) : (
            <div className="route-list">
              {routes.map((route) => (
                <RouteCard
                  key={route.id}
                  route={route}
                  onEdit={() => {
                    openEdit(route);
                  }}
                  onDelete={() => {
                    setNotice(null);
                    setDeleteTarget(route);
                  }}
                />
              ))}
            </div>
          )}

          <p className="page-footnote">
            <Icon name="info" size={14} /> 健康状态由网关定时探测（2xx/3xx
            视为健康）；尚未探测的节点显示为「未知」。自动剔除开启时，全部节点异常会让网关返回 503。
          </p>
        </>
      ) : null}

      {formState ? (
        <RouteFormModal
          route={formState.mode === 'edit' ? formState.route : null}
          onClose={() => {
            setFormState(null);
          }}
          onSaved={handleSaved}
        />
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title={`删除路由「${deleteTarget.name}」？`}
          icon="trash"
          tone="danger"
          confirmLabel="确认删除"
          description={
            <>
              <p>
                删除后网关会立即停止转发匹配 <code>{deleteTarget.host ?? '*'}</code> 与{' '}
                <code>{deleteTarget.prefix}</code> 的请求，此操作不可撤销。
              </p>
              <p className="confirm-hint">
                路由配置将从数据库移除；正在进行的请求可能被中断，但不会影响上游服务本身。
              </p>
            </>
          }
          onClose={() => {
            setDeleteTarget(null);
          }}
          onConfirm={handleDelete}
        />
      ) : null}
    </div>
  );
}
