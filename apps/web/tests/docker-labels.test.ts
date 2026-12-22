// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ContainerStatus, DockerEnvironment } from '@devdock/shared';
import {
  CONTAINER_HEALTH_META,
  CONTAINER_STATE_META,
  DOCKER_SERVICE_META,
  DOCKER_SERVICE_ORDER,
  environmentItems,
  isContainerPresent,
  isDockerEnvironmentReady,
} from '../src/lib/docker-labels';

const readyEnv: DockerEnvironment = {
  dockerInstalled: true,
  daemonRunning: true,
  composeAvailable: true,
  permissionDenied: false,
  dockerVersion: '29.10.2',
  composeVersion: 'v5.8.1',
  message: null,
};

describe('docker labels and state maps', () => {
  it('covers every container state and health value with a label and tone', () => {
    const states = Object.keys(CONTAINER_STATE_META);
    expect(states).toHaveLength(9);
    for (const meta of Object.values(CONTAINER_STATE_META)) {
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.tone.length).toBeGreaterThan(0);
    }
    expect(CONTAINER_STATE_META.running).toEqual({ label: '运行中', tone: 'green' });
    expect(CONTAINER_STATE_META.missing.tone).toBe('slate');

    const healths = Object.keys(CONTAINER_HEALTH_META);
    expect(healths).toHaveLength(5);
    expect(CONTAINER_HEALTH_META.healthy.label).toBe('健康');
    expect(CONTAINER_HEALTH_META.unhealthy.tone).toBe('red');
  });

  it('maps services in display order', () => {
    expect(DOCKER_SERVICE_ORDER).toEqual(['gitea', 'runner']);
    expect(DOCKER_SERVICE_META.gitea.label).toBe('Gitea');
    expect(DOCKER_SERVICE_META.runner.label).toBe('Runner');
  });

  it('detects present containers', () => {
    const base: Pick<ContainerStatus, 'state'> = { state: 'missing' };
    expect(isContainerPresent(base)).toBe(false);
    expect(isContainerPresent({ state: 'running' })).toBe(true);
    expect(isContainerPresent({ state: 'exited' })).toBe(true);
  });
});

describe('Docker environment helpers', () => {
  it('reports a fully ready environment', () => {
    expect(isDockerEnvironmentReady(readyEnv)).toBe(true);
    expect(environmentItems(readyEnv)).toEqual([
      { key: 'dockerInstalled', label: 'Docker Engine', ok: true, detail: 'v29.10.2' },
      { key: 'daemonRunning', label: 'Docker Daemon', ok: true, detail: '运行中' },
      { key: 'composeAvailable', label: 'Docker Compose', ok: true, detail: 'v5.8.1' },
      { key: 'permissionDenied', label: 'Socket 权限', ok: true, detail: '正常' },
    ]);
  });

  it('reports each missing prerequisite and disables operations', () => {
    const noDocker: DockerEnvironment = {
      ...readyEnv,
      dockerInstalled: false,
      dockerVersion: null,
      composeAvailable: false,
      composeVersion: null,
      daemonRunning: false,
      message: '请安装 Docker',
    };
    expect(isDockerEnvironmentReady(noDocker)).toBe(false);
    const items = environmentItems(noDocker);
    expect(items.find((item) => item.key === 'dockerInstalled')).toMatchObject({
      ok: false,
      detail: '未检测到',
    });
    expect(items.find((item) => item.key === 'daemonRunning')).toMatchObject({
      ok: false,
      detail: '未运行',
    });
    expect(items.find((item) => item.key === 'composeAvailable')).toMatchObject({
      ok: false,
      detail: '不可用',
    });
    expect(items.find((item) => item.key === 'permissionDenied')?.ok).toBe(true);
  });

  it('treats denied socket permission as not ready', () => {
    const denied: DockerEnvironment = {
      ...readyEnv,
      permissionDenied: true,
      message: '无权限访问 Docker socket',
    };
    expect(isDockerEnvironmentReady(denied)).toBe(false);
    const socketItem = environmentItems(denied).find((item) => item.key === 'permissionDenied');
    expect(socketItem).toMatchObject({ ok: false, detail: '无访问权限' });
  });

  it('falls back to generic details when versions are missing', () => {
    const items = environmentItems({ ...readyEnv, dockerVersion: null, composeVersion: null });
    expect(items.find((item) => item.key === 'dockerInstalled')?.detail).toBe('已安装');
    expect(items.find((item) => item.key === 'composeAvailable')?.detail).toBe('可用');
  });
});
