import { stringify as stringifyYaml } from 'yaml';
import type { DevdockConfig } from '@devdock/shared';
import { composeProjectName } from './paths.js';

export interface RenderRunnerConfigOptions {
  /** Container network the act_runner uses for job containers. */
  networkName?: string;
}

/**
 * Render the act_runner `config.yaml`. `runner.file` points at `.runner`
 * (kept in the `runner_data` volume); job containers join the compose network
 * and, when `runner.dockerJobs` is enabled, the host Docker socket is used via
 * `container.docker_host: unix:///var/run/docker.sock`.
 */
export function renderRunnerConfig(
  config: DevdockConfig,
  options: RenderRunnerConfigOptions = {},
): string {
  const networkName = options.networkName ?? `${composeProjectName(config)}_devdock`;
  const dockerJobs = config.runner.dockerJobs;
  const container: Record<string, unknown> = {
    network: networkName,
    privileged: false,
    valid_volumes: dockerJobs ? ['**'] : [],
    ...(dockerJobs ? { docker_host: 'unix:///var/run/docker.sock' } : {}),
    force_pull: false,
    force_rebuild: false,
  };
  const document = {
    log: { level: 'info' },
    runner: {
      file: '.runner',
      capacity: 1,
      timeout: '3h',
      insecure: false,
      fetch_timeout: '5s',
      fetch_interval: '2s',
      labels: [...config.runner.labels],
    },
    cache: { enabled: true, dir: '', host: '', port: 0 },
    container,
    host: { workdir_parent: '' },
  };
  return stringifyYaml(document, { lineWidth: 0, minContentWidth: 0 });
}
