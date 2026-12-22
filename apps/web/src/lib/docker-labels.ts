import type { ContainerStatus, DockerEnvironment, DockerService } from '@devdock/shared';

type ContainerState = ContainerStatus['state'];
type ContainerHealth = ContainerStatus['health'];

export type Tone = 'green' | 'amber' | 'red' | 'slate' | 'blue' | 'teal' | 'purple';

export const CONTAINER_STATE_META: Record<ContainerState, { label: string; tone: Tone }> = {
  running: { label: '运行中', tone: 'green' },
  exited: { label: '已退出', tone: 'red' },
  paused: { label: '已暂停', tone: 'amber' },
  restarting: { label: '重启中', tone: 'amber' },
  created: { label: '已创建', tone: 'blue' },
  removing: { label: '移除中', tone: 'amber' },
  dead: { label: '已终止', tone: 'red' },
  missing: { label: '未创建', tone: 'slate' },
  unknown: { label: '未知', tone: 'slate' },
};

export const CONTAINER_HEALTH_META: Record<ContainerHealth, { label: string; tone: Tone }> = {
  healthy: { label: '健康', tone: 'green' },
  unhealthy: { label: '异常', tone: 'red' },
  starting: { label: '启动中', tone: 'amber' },
  none: { label: '无健康检查', tone: 'slate' },
  unknown: { label: '健康未知', tone: 'slate' },
};

export const DOCKER_SERVICE_META: Record<DockerService, { label: string; role: string }> = {
  gitea: { label: 'Gitea', role: '代码托管 · Git · Actions 调度' },
  runner: { label: 'Runner', role: 'Actions 任务执行器' },
};

export const DOCKER_SERVICE_ORDER: readonly DockerService[] = ['gitea', 'runner'];

export interface EnvironmentItem {
  key: 'dockerInstalled' | 'daemonRunning' | 'composeAvailable' | 'permissionDenied';
  label: string;
  ok: boolean;
  detail: string;
}

export function environmentItems(env: DockerEnvironment): EnvironmentItem[] {
  return [
    {
      key: 'dockerInstalled',
      label: 'Docker Engine',
      ok: env.dockerInstalled,
      detail: env.dockerInstalled
        ? env.dockerVersion
          ? `v${env.dockerVersion.replace(/^v/, '')}`
          : '已安装'
        : '未检测到',
    },
    {
      key: 'daemonRunning',
      label: 'Docker Daemon',
      ok: env.daemonRunning,
      detail: env.daemonRunning ? '运行中' : '未运行',
    },
    {
      key: 'composeAvailable',
      label: 'Docker Compose',
      ok: env.composeAvailable,
      detail: env.composeAvailable
        ? env.composeVersion
          ? `v${env.composeVersion.replace(/^v/, '')}`
          : '可用'
        : '不可用',
    },
    {
      key: 'permissionDenied',
      label: 'Socket 权限',
      ok: !env.permissionDenied,
      detail: env.permissionDenied ? '无访问权限' : '正常',
    },
  ];
}

/** True when Docker is usable enough to run compose operations. */
export function isDockerEnvironmentReady(env: DockerEnvironment): boolean {
  return env.dockerInstalled && env.daemonRunning && env.composeAvailable && !env.permissionDenied;
}

export function isContainerPresent(container: { state: ContainerState }): boolean {
  return container.state !== 'missing';
}
