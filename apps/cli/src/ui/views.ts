import type { ContainerStatus, DockerEnvironment, DockerStatus } from '@devdock/shared';
import type { Ui } from './index.js';

/** Mirrors core/shared's Gitea exposure mode union (not exported as a named type by shared). */
export type ExposureMode = 'direct' | 'path' | 'subdomain';

export interface DockerEndpointsLike {
  controlUrl: string;
  gatewayUrl: string;
  giteaUrl: string | null;
  giteaSsh: { host: string; port: number } | null;
  proxyMode: ExposureMode;
}

const CONTAINER_STATE_LABELS: Readonly<Record<ContainerStatus['state'], string>> = {
  running: '运行中',
  exited: '已退出',
  paused: '已暂停',
  restarting: '重启中',
  created: '已创建',
  removing: '移除中',
  dead: 'dead',
  missing: '不存在',
  unknown: '未知',
};

const CONTAINER_HEALTH_LABELS: Readonly<Record<ContainerStatus['health'], string>> = {
  healthy: '健康',
  unhealthy: '异常',
  starting: '启动中',
  none: '—',
  unknown: '未知',
};

export const EXPOSURE_MODE_LABELS: Readonly<Record<ExposureMode, string>> = {
  direct: '直连（不经网关）',
  path: '路径代理（网关 /gitea）',
  subdomain: '子域代理（gitea.<domain>）',
};

/** True when Docker is installed, the daemon runs, Compose exists and access is granted. */
export function dockerEnvironmentReady(env: DockerEnvironment): boolean {
  return env.dockerInstalled && env.daemonRunning && env.composeAvailable && !env.permissionDenied;
}

/** Actionable Chinese issue lines for an unusable Docker environment. */
export function dockerEnvironmentIssueLines(env: DockerEnvironment): string[] {
  const lines: string[] = [];
  if (env.permissionDenied) {
    lines.push(
      '当前用户无权访问 Docker socket：把用户加入 docker 组（sudo usermod -aG docker "$USER"）后重新登录，或调整 socket 权限。',
    );
  }
  if (!env.dockerInstalled) {
    lines.push(
      '未检测到 Docker：请安装 Docker Engine 或 Docker Desktop（WSL 中启用 Docker Desktop 集成）。',
    );
  } else if (!env.daemonRunning) {
    lines.push(
      'Docker daemon 未运行：请启动 Docker（如 sudo systemctl start docker，或启动 Docker Desktop）。',
    );
  }
  if (env.dockerInstalled && env.daemonRunning && !env.composeAvailable) {
    lines.push(
      '未检测到 Docker Compose v2：请安装 docker compose 插件（docker compose version 验证）。',
    );
  }
  if (lines.length === 0 && env.message !== null && env.message.trim().length > 0) {
    lines.push(env.message.trim());
  }
  return lines;
}

export function describeContainer(container: ContainerStatus): string {
  const state = CONTAINER_STATE_LABELS[container.state];
  const health = CONTAINER_HEALTH_LABELS[container.health];
  return health === '—' ? state : `${state} / ${health}`;
}

/** Print the Docker environment check table. */
export function printDockerEnvironment(ui: Ui, env: DockerEnvironment): void {
  ui.table({
    head: ['检查项', '状态', '详情'],
    rows: [
      ['Docker', env.dockerInstalled ? '已安装' : '未安装', env.dockerVersion ?? '—'],
      [
        'Docker daemon',
        env.daemonRunning ? '运行中' : '未运行',
        env.daemonRunning ? '可连接' : '无法连接 Docker socket',
      ],
      ['Docker Compose', env.composeAvailable ? '可用' : '不可用', env.composeVersion ?? '—'],
      [
        'Socket 权限',
        env.permissionDenied ? '无权限' : '正常',
        env.permissionDenied ? '当前用户无法访问 Docker socket' : '—',
      ],
    ],
    maxColumnWidth: 70,
  });
  if (env.message !== null && env.message.trim().length > 0 && dockerEnvironmentReady(env)) {
    ui.dim(`  ${env.message.trim()}`);
  }
}

/** Print the container status table for gitea and runner. */
export function printContainers(ui: Ui, status: DockerStatus): void {
  const row = (container: ContainerStatus): string[] => [
    container.service === 'gitea' ? 'gitea' : 'runner',
    CONTAINER_STATE_LABELS[container.state],
    CONTAINER_HEALTH_LABELS[container.health],
    container.containerId !== null ? container.containerId.slice(0, 12) : '—',
    container.image ?? '—',
    container.statusText.length > 0 ? container.statusText : '—',
  ];
  ui.table({
    head: ['服务', '容器状态', '健康', '容器 ID', '镜像', '状态信息'],
    rows: [row(status.gitea), row(status.runner)],
    maxColumnWidth: 56,
  });
}

/** Print user-facing addresses (control console, gateway, Gitea, SSH). */
export function printEndpoints(ui: Ui, endpoints: DockerEndpointsLike): void {
  const rows: Array<[string, string]> = [
    ['控制台 / Web', endpoints.controlUrl],
    ['网关', endpoints.gatewayUrl],
    ['Gitea Web', endpoints.giteaUrl ?? '未部署（gitea.deploy=false）'],
  ];
  if (endpoints.giteaUrl !== null) {
    rows.push(['Gitea 访问方式', EXPOSURE_MODE_LABELS[endpoints.proxyMode]]);
  }
  if (endpoints.giteaSsh !== null) {
    rows.push(['Gitea SSH', `ssh://git@${endpoints.giteaSsh.host}:${endpoints.giteaSsh.port}`]);
  }
  ui.keyValue(rows);
}

/** Convenience wrapper for DockerEndpoints returned by DockerService/status. */
export function printDockerEndpoints(ui: Ui, endpoints: DockerEndpointsLike): void {
  printEndpoints(ui, endpoints);
}
