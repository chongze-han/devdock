import { useState } from 'react';
import type { DockerOperationResponse, DockerService, DockerStatus } from '@devdock/shared';
import {
  useDockerDown,
  useDockerLogs,
  useDockerRestart,
  useDockerStatus,
  useDockerUp,
} from '../api/docker';
import { Banner } from '../components/banner';
import { ConfirmDialog } from '../components/confirm-dialog';
import { ContainerCard } from '../components/container-card';
import { CopyButton } from '../components/copy-button';
import { Icon, type IconName } from '../components/icon';
import { Badge, ErrorState, Skeleton, Spinner } from '../components/ui';
import { useDocumentTitle } from '../hooks/use-document-title';
import { cx } from '../lib/class-names';
import {
  CONTAINER_STATE_META,
  DOCKER_SERVICE_META,
  DOCKER_SERVICE_ORDER,
  environmentItems,
  isContainerPresent,
  isDockerEnvironmentReady,
} from '../lib/docker-labels';
import { getErrorMessage } from '../lib/errors';
import { cleanLogText, formatClock } from '../lib/format';

const LOGS_TAIL = 60;

type DockerAction = 'up' | 'down' | 'restart';
type ProxyMode = DockerStatus['endpoints']['proxyMode'];

interface ActionMeta {
  title: string;
  confirmLabel: string;
  confirmText: string;
  successTitle: string;
  icon: IconName;
  tone: 'primary' | 'danger';
}

const ACTION_META: Record<DockerAction, ActionMeta> = {
  up: {
    title: '启动服务',
    confirmLabel: '启动服务',
    confirmText:
      '将创建并启动 Gitea 与 Runner 容器。首次启动需要拉取镜像并初始化管理员，可能需要 1–3 分钟；期间状态每 5 秒自动刷新，请保持页面打开。',
    successTitle: '启动完成',
    icon: 'play',
    tone: 'primary',
  },
  restart: {
    title: '重启服务',
    confirmLabel: '确认重启',
    confirmText:
      '将重启 Gitea 与 Runner 容器，服务会短暂中断（通常 10–30 秒）。运行中的 Actions 任务可能受影响。',
    successTitle: '重启完成',
    icon: 'restart',
    tone: 'primary',
  },
  down: {
    title: '停止服务',
    confirmLabel: '停止服务',
    confirmText:
      '将停止并移除 Gitea 与 Runner 容器。数据卷会保留，之后再次点击「启动服务」即可恢复；代理路由配置不受影响。',
    successTitle: '停止完成',
    icon: 'stop',
    tone: 'danger',
  },
};

const PROXY_MODE_LABELS: Record<ProxyMode, string> = {
  direct: '直连',
  path: '路径代理',
  subdomain: '子域名代理',
};

function EndpointRow({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="endpoint-row">
      <span className="endpoint-label">{label}</span>
      <div className="endpoint-value-wrap">
        {value ? (
          <>
            <code className="endpoint-value">{value}</code>
            <CopyButton
              text={value}
              iconOnly
              ariaLabel={`复制${label}地址`}
              className="endpoint-copy"
            />
          </>
        ) : (
          <span className="endpoint-value endpoint-value--empty">尚未生成</span>
        )}
      </div>
    </div>
  );
}

function ServicesSkeleton() {
  return (
    <div className="services-skeleton" aria-busy="true" aria-label="正在加载服务状态">
      <div className="services-top-grid">
        <div className="card">
          <Skeleton width="36%" height={20} />
          <div className="skeleton-card-lines">
            <Skeleton width="100%" height={16} />
            <Skeleton width="94%" height={16} />
            <Skeleton width="88%" height={16} />
            <Skeleton width="70%" height={16} />
          </div>
        </div>
        <div className="card">
          <Skeleton width="32%" height={20} />
          <div className="skeleton-card-lines">
            <Skeleton width="100%" height={18} />
            <Skeleton width="100%" height={18} />
            <Skeleton width="82%" height={18} />
          </div>
        </div>
      </div>
      <div className="container-grid">
        <div className="card">
          <Skeleton width="42%" height={24} />
          <div className="skeleton-card-lines">
            <Skeleton width="100%" height={14} />
            <Skeleton width="86%" height={14} />
            <Skeleton width="72%" height={14} />
          </div>
        </div>
        <div className="card">
          <Skeleton width="42%" height={24} />
          <div className="skeleton-card-lines">
            <Skeleton width="100%" height={14} />
            <Skeleton width="86%" height={14} />
            <Skeleton width="72%" height={14} />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * `/services` — Docker environment, Gitea/Runner containers, start/stop/restart
 * actions and a live tail of container logs. Status and logs poll every 5s and
 * pause automatically while the tab is hidden (default React Query behaviour).
 */
export function ServicesPage() {
  useDocumentTitle('服务');
  const statusQuery = useDockerStatus();
  const status = statusQuery.data;
  const environment = status?.environment;
  const ready = environment ? isDockerEnvironmentReady(environment) : false;
  const [logService, setLogService] = useState<DockerService>('gitea');
  const [pendingAction, setPendingAction] = useState<DockerAction | null>(null);
  const [notice, setNotice] = useState<{ title: string; text: string } | null>(null);

  const logsQuery = useDockerLogs(logService, LOGS_TAIL, { enabled: ready });
  const upMutation = useDockerUp();
  const downMutation = useDockerDown();
  const restartMutation = useDockerRestart();
  const actionBusy = upMutation.isPending || downMutation.isPending || restartMutation.isPending;

  const hasContainers = status
    ? isContainerPresent(status.gitea) || isContainerPresent(status.runner)
    : false;
  const openGiteaUrl = status?.endpoints.giteaUrl ?? null;
  const logText = logsQuery.data ? cleanLogText(logsQuery.data.logs) : '';

  function startAction(action: DockerAction): void {
    setNotice(null);
    setPendingAction(action);
  }

  async function runAction(): Promise<void> {
    if (!pendingAction) {
      return;
    }
    const action = pendingAction;
    let result: DockerOperationResponse;
    if (action === 'up') {
      result = await upMutation.mutateAsync();
    } else if (action === 'down') {
      result = await downMutation.mutateAsync();
    } else {
      result = await restartMutation.mutateAsync();
    }
    setPendingAction(null);
    setNotice({
      title: ACTION_META[action].successTitle,
      text: result.message || '操作已完成，服务状态已更新。',
    });
  }

  const pendingMeta = pendingAction ? ACTION_META[pendingAction] : null;

  return (
    <div className="services-page">
      <header className="page-head">
        <div className="page-head-main">
          <div className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            DOCKER · SERVICES
          </div>
          <h1 className="page-title">服务</h1>
          <p className="page-sub">
            管理本机 Docker 中的 Gitea 与 Actions Runner，查看运行状态、环境检查与最近日志。
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              void statusQuery.refetch();
            }}
          >
            <Icon
              name="refresh"
              size={16}
              className={statusQuery.isFetching ? 'spin' : undefined}
            />
            {statusQuery.isFetching ? '刷新中…' : '刷新状态'}
          </button>
          {openGiteaUrl ? (
            <a
              href={openGiteaUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary"
            >
              <Icon name="external" size={16} /> 打开 Gitea
            </a>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled
              title="Gitea 地址尚未就绪，请先启动服务"
            >
              <Icon name="external" size={16} /> 打开 Gitea
            </button>
          )}
        </div>
      </header>

      {notice ? (
        <Banner
          tone="success"
          title={notice.title}
          onClose={() => {
            setNotice(null);
          }}
        >
          {notice.text}
        </Banner>
      ) : null}

      {statusQuery.isPending ? (
        <ServicesSkeleton />
      ) : statusQuery.isError && !status ? (
        <ErrorState
          error={statusQuery.error}
          title="服务状态加载失败"
          onRetry={() => {
            void statusQuery.refetch();
          }}
        />
      ) : status && environment ? (
        <>
          {statusQuery.isError ? (
            <Banner
              tone="warning"
              title="状态刷新失败"
              action={
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    void statusQuery.refetch();
                  }}
                >
                  重试
                </button>
              }
            >
              当前显示的是最近一次成功获取的数据：{getErrorMessage(statusQuery.error)}
            </Banner>
          ) : null}

          <div className="sync-bar">
            <span className="sync-item">
              <span className="status-dot status-dot--ok" /> 自动刷新 · 每 5 秒（页面不可见时暂停）
            </span>
            {statusQuery.dataUpdatedAt > 0 ? (
              <span className="sync-item">
                <Icon name="clock" size={13} /> 最近更新 {formatClock(statusQuery.dataUpdatedAt)}
              </span>
            ) : null}
            {statusQuery.isFetching ? (
              <span className="fetching-hint">
                <Spinner size="sm" label="刷新中" /> 刷新中…
              </span>
            ) : null}
          </div>

          {!ready ? (
            <Banner
              tone="warning"
              title="Docker 环境未就绪"
              action={
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    void statusQuery.refetch();
                  }}
                >
                  <Icon name="refresh" size={14} /> 重新检测
                </button>
              }
            >
              {environment.message || 'Docker 尚未就绪，请检查下方环境项并修复后重试。'}
              环境恢复后，服务操作与日志会自动可用。
            </Banner>
          ) : null}

          <div className="services-top-grid">
            <section className="card env-card">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">
                    <span className="panel-icon">
                      <Icon name="server" size={17} />
                    </span>
                    运行环境
                  </h2>
                  <p className="panel-desc">
                    Docker Engine / Daemon / Compose 与 socket 权限检测结果。
                  </p>
                </div>
                <Badge tone={ready ? 'green' : 'amber'} dot>
                  {ready ? '环境就绪' : '环境未就绪'}
                </Badge>
              </div>
              <div className="env-grid">
                {environmentItems(environment).map((item) => (
                  <div
                    className={cx('env-item', item.ok ? 'env-item--ok' : 'env-item--bad')}
                    key={item.key}
                  >
                    <span className="env-icon">
                      <Icon name={item.ok ? 'check-circle' : 'circle-x'} size={17} />
                    </span>
                    <div className="env-text">
                      <span className="env-label">{item.label}</span>
                      <span className="env-detail">{item.detail}</span>
                    </div>
                    <span className="env-state">{item.ok ? '正常' : '未就绪'}</span>
                  </div>
                ))}
              </div>
              {environment.message ? (
                <p className="env-message">
                  <Icon name="info" size={14} /> {environment.message}
                </p>
              ) : null}
              <div className="env-foot">
                <span>
                  Compose 项目：<code>{status.projectName}</code>
                </span>
                <span>
                  Runner Docker 作业：<strong>{status.dockerJobs ? '已启用' : '未启用'}</strong>
                </span>
              </div>
            </section>

            <section className="card endpoints-card">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">
                    <span className="panel-icon">
                      <Icon name="link" size={17} />
                    </span>
                    访问入口
                  </h2>
                  <p className="panel-desc">控制台、网关与 Gitea 的访问地址，可直接复制或打开。</p>
                </div>
              </div>
              <div className="endpoint-list">
                <EndpointRow label="控制台" value={status.endpoints.controlUrl} />
                <EndpointRow label="网关" value={status.endpoints.gatewayUrl} />
                <EndpointRow label="Gitea" value={status.endpoints.giteaUrl} />
                {status.endpoints.giteaSsh ? (
                  <EndpointRow
                    label="Gitea SSH"
                    value={`${status.endpoints.giteaSsh.host}:${status.endpoints.giteaSsh.port}`}
                  />
                ) : null}
              </div>
              <div className="endpoint-foot">
                <Badge tone="slate">
                  代理模式 · {PROXY_MODE_LABELS[status.endpoints.proxyMode]}
                </Badge>
                {openGiteaUrl ? (
                  <a
                    href={openGiteaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secondary btn-sm"
                  >
                    <Icon name="external" size={15} /> 打开 Gitea
                  </a>
                ) : (
                  <span className="muted">启动服务后生成 Gitea 地址</span>
                )}
              </div>
            </section>
          </div>

          <div className="container-grid">
            {DOCKER_SERVICE_ORDER.map((service) => (
              <ContainerCard
                key={service}
                container={service === 'gitea' ? status.gitea : status.runner}
                dockerJobs={status.dockerJobs}
              />
            ))}
          </div>

          <section className="card action-card">
            <div className="action-head">
              <div>
                <h2 className="panel-title">
                  <span className="panel-icon">
                    <Icon name="sparkles" size={17} />
                  </span>
                  服务操作
                </h2>
                <p className="panel-desc">
                  启动会创建容器并等待 Gitea
                  就绪；停止仅移除容器、保留数据卷。所有操作都会二次确认，执行期间请勿关闭页面。
                </p>
              </div>
              {!ready ? (
                <span className="action-hint action-hint--warn">
                  <Icon name="alert" size={14} /> Docker 环境未就绪，操作已禁用
                </span>
              ) : null}
            </div>
            <div className="action-buttons">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  startAction('up');
                }}
                disabled={!ready || actionBusy}
              >
                <Icon name="play" size={16} /> 启动服务
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  startAction('restart');
                }}
                disabled={!ready || !hasContainers || actionBusy}
                title={hasContainers ? '重启 Gitea 与 Runner' : '容器尚未创建，无法重启'}
              >
                <Icon name="restart" size={16} /> 重启
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-danger-ghost"
                onClick={() => {
                  startAction('down');
                }}
                disabled={!ready || !hasContainers || actionBusy}
                title={hasContainers ? '停止并移除容器（保留数据卷）' : '容器尚未创建，无需停止'}
              >
                <Icon name="stop" size={16} /> 停止
              </button>
              {ready && !hasContainers ? (
                <span className="action-note">容器尚未创建，点击「启动服务」开始。</span>
              ) : null}
              {!ready ? (
                <span className="action-note">
                  请先修复 Docker 环境，再执行启动 / 重启 / 停止。
                </span>
              ) : null}
            </div>
          </section>

          <section className="card logs-card">
            <div className="logs-head">
              <div>
                <h2 className="panel-title">
                  <span className="panel-icon">
                    <Icon name="terminal" size={17} />
                  </span>
                  最近日志
                </h2>
                <p className="panel-desc">
                  调用 Docker logs tail 获取最近 {LOGS_TAIL} 行；每 5
                  秒自动刷新（页面不可见时暂停）。
                </p>
              </div>
              <div className="logs-controls">
                <div className="log-tabs" role="tablist" aria-label="选择日志所属服务">
                  {DOCKER_SERVICE_ORDER.map((service) => {
                    const container = service === 'gitea' ? status.gitea : status.runner;
                    const tone = CONTAINER_STATE_META[container.state].tone;
                    return (
                      <button
                        type="button"
                        role="tab"
                        key={service}
                        aria-selected={logService === service}
                        className={cx('log-tab', logService === service && 'active')}
                        onClick={() => {
                          setLogService(service);
                        }}
                      >
                        {DOCKER_SERVICE_META[service].label}
                        <span className={cx('tab-dot', `tab-dot--${tone}`)} aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    void logsQuery.refetch();
                  }}
                  disabled={!ready || logsQuery.isFetching}
                >
                  <Icon
                    name="refresh"
                    size={15}
                    className={logsQuery.isFetching ? 'spin' : undefined}
                  />
                  {logsQuery.isFetching ? '拉取中…' : '刷新日志'}
                </button>
              </div>
            </div>
            <div className="logs-meta">
              <span>
                服务：<strong>{DOCKER_SERVICE_META[logService].label}</strong>
              </span>
              <span>tail {LOGS_TAIL}</span>
              {logsQuery.dataUpdatedAt > 0 && ready ? (
                <span>更新于 {formatClock(logsQuery.dataUpdatedAt)}</span>
              ) : null}
              {ready && logsQuery.isFetching ? (
                <span className="fetching-hint">
                  <Spinner size="sm" label="拉取日志" /> 拉取中…
                </span>
              ) : null}
            </div>
            {!ready ? (
              <div className="logs-placeholder">
                <Icon name="terminal" size={24} />
                <p>Docker 环境未就绪，暂无日志可显示。启动 Docker 后会自动加载。</p>
              </div>
            ) : logsQuery.isPending ? (
              <div
                className="logs-view logs-view--skeleton"
                aria-busy="true"
                aria-label="正在加载日志"
              >
                <Skeleton width="86%" height={12} />
                <Skeleton width="72%" height={12} />
                <Skeleton width="92%" height={12} />
                <Skeleton width="64%" height={12} />
                <Skeleton width="80%" height={12} />
                <Skeleton width="48%" height={12} />
              </div>
            ) : logsQuery.isError && !logsQuery.data ? (
              <div className="logs-error">
                <ErrorState
                  compact
                  error={logsQuery.error}
                  title="日志加载失败"
                  onRetry={() => {
                    void logsQuery.refetch();
                  }}
                />
              </div>
            ) : (
              <>
                {logsQuery.isError ? (
                  <div className="logs-inline-error" role="alert">
                    <Icon name="alert" size={14} /> 日志刷新失败，显示最近一次内容：
                    {getErrorMessage(logsQuery.error)}
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => {
                        void logsQuery.refetch();
                      }}
                    >
                      重试
                    </button>
                  </div>
                ) : null}
                <pre
                  className="logs-view"
                  tabIndex={0}
                  aria-label={`${DOCKER_SERVICE_META[logService].label} 最近日志`}
                >
                  {logText || '（暂无日志输出）'}
                </pre>
              </>
            )}
          </section>
        </>
      ) : null}

      {pendingAction && pendingMeta ? (
        <ConfirmDialog
          title={pendingMeta.title}
          icon={pendingMeta.icon}
          tone={pendingMeta.tone}
          confirmLabel={pendingMeta.confirmLabel}
          description={pendingMeta.confirmText}
          onClose={() => {
            setPendingAction(null);
          }}
          onConfirm={runAction}
        />
      ) : null}
    </div>
  );
}
