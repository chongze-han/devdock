import type { ContainerStatus } from '@devdock/shared';
import { cx } from '../lib/class-names';
import {
  CONTAINER_HEALTH_META,
  CONTAINER_STATE_META,
  DOCKER_SERVICE_META,
} from '../lib/docker-labels';
import { formatIsoDateTime } from '../lib/format';
import { Icon, type IconName } from './icon';
import { Badge } from './ui';

const SERVICE_ICONS: Record<ContainerStatus['service'], IconName> = {
  gitea: 'server',
  runner: 'terminal',
};

export interface ContainerCardProps {
  container: ContainerStatus;
  dockerJobs: boolean;
}

export function ContainerCard({ container, dockerJobs }: ContainerCardProps) {
  const serviceMeta = DOCKER_SERVICE_META[container.service];
  const stateMeta = CONTAINER_STATE_META[container.state];
  const healthMeta = CONTAINER_HEALTH_META[container.health];
  const showHealth = container.health !== 'none';
  const isMissing = container.state === 'missing';

  return (
    <article className={cx('container-card', 'card', `container-card--${stateMeta.tone}`)}>
      <div className="container-head">
        <div className="container-title">
          <span className={cx('container-icon', `container-icon--${container.service}`)}>
            <Icon name={SERVICE_ICONS[container.service]} size={22} />
          </span>
          <div>
            <h2 className="container-name">{serviceMeta.label}</h2>
            <p className="container-role">{serviceMeta.role}</p>
          </div>
        </div>
        <div className="container-pills">
          <Badge tone={stateMeta.tone} dot>
            {stateMeta.label}
          </Badge>
          {showHealth ? (
            <Badge tone={healthMeta.tone} dot>
              {healthMeta.label}
            </Badge>
          ) : null}
        </div>
      </div>
      <p className="container-status-text">
        {container.statusText || (isMissing ? '容器尚未创建' : '暂无状态描述')}
      </p>
      <dl className="container-meta">
        <div className="meta-row">
          <dt>镜像</dt>
          <dd className="mono">{container.image ?? '—'}</dd>
        </div>
        <div className="meta-row">
          <dt>容器 ID</dt>
          <dd className="mono" title={container.containerId ?? undefined}>
            {container.containerId ? container.containerId.slice(0, 12) : '—'}
          </dd>
        </div>
        <div className="meta-row">
          <dt>启动时间</dt>
          <dd>{formatIsoDateTime(container.startedAt)}</dd>
        </div>
        {container.exitCode !== null ? (
          <div className="meta-row">
            <dt>退出码</dt>
            <dd className={cx(container.exitCode !== 0 && 'text-danger')}>{container.exitCode}</dd>
          </div>
        ) : null}
        {container.service === 'runner' ? (
          <div className="meta-row">
            <dt>Docker 作业</dt>
            <dd>
              {dockerJobs ? (
                <Badge tone="amber">已启用</Badge>
              ) : (
                <span className="muted">未启用（host 模式）</span>
              )}
            </dd>
          </div>
        ) : null}
      </dl>
      {container.service === 'runner' && dockerJobs ? (
        <div className="container-warning">
          <Icon name="shield" size={15} />
          <span>已挂载 docker.sock：Runner 可控制宿主机 Docker，请仅在可信仓库中使用。</span>
        </div>
      ) : null}
    </article>
  );
}
