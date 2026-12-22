import { createServer } from 'node:net';
import type { DevdockConfig, DockerStatus } from '@devdock/shared';
import {
  PORT_KEYS,
  PORT_LABELS,
  activePortKeys,
  connectHost,
  portHosts,
  portsFromAnswers,
  suggestPorts,
  type PortKey,
  type PortMap,
  type PortSuggestion,
  type WizardAnswers,
} from '../prompts/wizard.js';
import { isDevdockRunning } from './api-client.js';
import { CliError } from './errors.js';

/**
 * Check whether a TCP port is free to bind on the given host. Returns false on
 * EADDRINUSE/EACCES and any other bind error (treated as "not available").
 */
export function checkPortAvailableLocal(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const server = createServer();
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      server.removeAllListeners();
      try {
        server.close();
      } catch {
        // already closed
      }
      resolvePromise(value);
    };
    server.unref();
    server.once('error', () => {
      finish(false);
    });
    try {
      server.listen({ port, host, exclusive: true }, () => {
        server.close(() => {
          finish(true);
        });
      });
    } catch {
      finish(false);
    }
  });
}

export type PortCheck = (port: number, host: string) => Promise<boolean>;
export type RunningProbe = (host: string, port: number) => Promise<boolean>;

export interface ResolvePortPlanOptions {
  answers: Pick<WizardAnswers, 'server' | 'gitea' | 'runner'>;
  existing?: DevdockConfig | null;
  dockerStatus?: DockerStatus | null;
  check?: PortCheck;
  running?: RunningProbe;
  fetch?: typeof fetch;
  maxPort?: number;
}

export interface ResolvedPortPlan {
  ports: PortMap;
  conflicts: PortSuggestion[];
  /** Ports kept because the current devdock installation already uses them. */
  reused: PortKey[];
  notices: string[];
}

/**
 * Probe desired ports and build a conflict-free plan. Ports owned by the
 * already-running devdock installation (same config) are reused instead of
 * being reported as conflicts; everything else gets a free suggestion.
 */
export async function resolvePortPlan(options: ResolvePortPlanOptions): Promise<ResolvedPortPlan> {
  const answers = options.answers;
  const existing = options.existing ?? null;
  const dockerStatus = options.dockerStatus ?? null;
  const keys = activePortKeys(answers);
  const desired = portsFromAnswers(answers);
  const hosts = portHosts(answers);
  const check = options.check ?? checkPortAvailableLocal;
  const running =
    options.running ??
    ((host: string, port: number) => isDevdockRunning(host, port, { fetch: options.fetch }));
  const maxPort = options.maxPort ?? 65535;

  const available: Partial<Record<PortKey, boolean>> = {};
  for (const key of keys) {
    let ok = false;
    try {
      ok = await check(desired[key], hosts[key]);
    } catch {
      ok = false;
    }
    available[key] = ok;
  }
  const busy = new Set<number>();
  for (const key of keys) {
    if (available[key] !== true) {
      busy.add(desired[key]);
    }
  }
  const reused: PortKey[] = [];
  const notices: string[] = [];

  // Control API: reuse only when this exact config was already serving there.
  if (
    keys.includes('control') &&
    busy.has(desired.control) &&
    existing !== null &&
    existing.server.port === desired.control &&
    (await running(connectHost(hosts.control), desired.control))
  ) {
    busy.delete(desired.control);
    reused.push('control');
    notices.push(
      `检测到已有 devdock 服务在端口 ${desired.control} 运行（当前配置），沿用控制台端口。`,
    );
    if (
      keys.includes('gateway') &&
      busy.has(desired.gateway) &&
      existing.server.gatewayPort === desired.gateway
    ) {
      busy.delete(desired.gateway);
      reused.push('gateway');
      notices.push(`网关端口 ${desired.gateway} 已被现有 devdock 占用，沿用该端口。`);
    }
  }

  // Gitea ports: reuse when the existing project's Gitea container is running.
  const giteaRunning =
    dockerStatus?.gitea.state === 'running' || dockerStatus?.gitea.state === 'restarting';
  if (existing !== null && existing.gitea.deploy && giteaRunning) {
    if (
      keys.includes('giteaWeb') &&
      busy.has(desired.giteaWeb) &&
      desired.giteaWeb === existing.gitea.webPort
    ) {
      busy.delete(desired.giteaWeb);
      reused.push('giteaWeb');
      notices.push(`现有 Gitea 容器正在使用 Web 端口 ${desired.giteaWeb}，沿用该端口。`);
    }
    if (
      keys.includes('giteaSsh') &&
      busy.has(desired.giteaSsh) &&
      desired.giteaSsh === existing.gitea.sshPort
    ) {
      busy.delete(desired.giteaSsh);
      reused.push('giteaSsh');
      notices.push(`现有 Gitea 容器正在使用 SSH 端口 ${desired.giteaSsh}，沿用该端口。`);
    }
  }

  const plan = suggestPorts(desired, busy, { keys, maxPort });

  // suggestPorts is pure and only knows about already-probed ports; verify the
  // suggested candidates are really free right now and shift them if not.
  const blocked = new Set<number>([...PORT_KEYS.map((key) => desired[key]), ...busy]);
  const chosen = new Set<number>(PORT_KEYS.map((key) => plan.ports[key]));
  for (const conflict of plan.conflicts) {
    const key = conflict.key;
    const host = hosts[key];
    const current = plan.ports[key];
    chosen.delete(current);
    let candidate = current;
    let ok = false;
    while (!ok) {
      if (candidate > maxPort) {
        throw new CliError(`无法为「${PORT_LABELS[key]}」找到空闲端口（从 ${current} 起）`, {
          hint: '请释放被占用的端口，或手动修改配置中的端口后重试。',
        });
      }
      let live = false;
      try {
        live = await check(candidate, host);
      } catch {
        live = false;
      }
      ok = live && !blocked.has(candidate) && !chosen.has(candidate);
      if (!ok) {
        candidate += 1;
      }
    }
    plan.ports[key] = candidate;
    chosen.add(candidate);
    conflict.to = candidate;
  }

  return { ports: plan.ports, conflicts: plan.conflicts, reused, notices };
}
