import { join } from 'node:path';
import type { DevdockConfig, dockerEndpointsSchema } from '@devdock/shared';

/** Output type of the shared `dockerEndpointsSchema` (not exported by shared as an alias). */
export type DockerEndpoints = ReturnType<typeof dockerEndpointsSchema.parse>;

/**
 * Docker Compose project names must match `[a-z0-9][a-z0-9_-]*`. Invalid
 * `DEVDOCK_COMPOSE_PROJECT` values are normalized instead of rejected so an
 * accidental uppercase or punctuation still yields an isolated project.
 */
function sanitizeProjectName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'devdock';
}

/**
 * Compose project name: `DEVDOCK_COMPOSE_PROJECT` (from the injected env when
 * called by DockerService, otherwise `process.env`), defaulting to `devdock`.
 */
export function composeProjectName(
  config: DevdockConfig,
  env: NodeJS.ProcessEnv = process.env,
): string {
  // The config is part of the public contract; the project name itself is
  // intentionally fixed (env override) so separate dataDirs do not silently
  // create different compose projects.
  void config;
  const raw = env.DEVDOCK_COMPOSE_PROJECT?.trim();
  if (raw === undefined || raw.length === 0) {
    return 'devdock';
  }
  return sanitizeProjectName(raw);
}

/** `<dataDir>/compose/compose.yaml` */
export function getComposeFilePath(config: DevdockConfig): string {
  return join(config.dataDir, 'compose', 'compose.yaml');
}

/** `<dataDir>/compose/runner-config.yaml` */
export function getRunnerConfigPath(config: DevdockConfig): string {
  return join(config.dataDir, 'compose', 'runner-config.yaml');
}

function urlHost(host: string): string {
  const trimmed = host.trim();
  if (trimmed === '0.0.0.0') {
    return '127.0.0.1';
  }
  if (trimmed === '::' || trimmed === '[::]') {
    return '[::1]';
  }
  if (trimmed.includes(':') && !trimmed.startsWith('[')) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

/** Gitea ROOT_URL for the configured exposure mode (always has a trailing `/`). */
export function buildGiteaRootUrl(config: DevdockConfig): string {
  const { domain, webPort, exposure } = config.gitea;
  const gatewayPort = config.server.gatewayPort;
  switch (exposure.mode) {
    case 'direct':
      return `http://${domain}:${webPort}/`;
    case 'subdomain':
      return `http://gitea.${domain}:${gatewayPort}/`;
    case 'path':
    default: {
      const prefix = exposure.pathPrefix === '/' ? '' : exposure.pathPrefix.replace(/\/+$/, '');
      return `http://${domain}:${gatewayPort}${prefix}/`;
    }
  }
}

/**
 * Endpoints derived from config. `giteaUrl`/`giteaSsh` are null when Gitea
 * deployment is disabled. Hosts bound to `0.0.0.0`/`::` are exposed as
 * loopback URLs for local access.
 */
export function getDockerEndpoints(config: DevdockConfig): DockerEndpoints {
  const controlUrl = `http://${urlHost(config.server.host)}:${config.server.port}`;
  const gatewayUrl = `http://${urlHost(config.server.gatewayHost)}:${config.server.gatewayPort}`;
  const deployed = config.gitea.deploy;
  return {
    controlUrl,
    gatewayUrl,
    giteaUrl: deployed ? buildGiteaRootUrl(config) : null,
    giteaSsh: deployed ? { host: config.gitea.domain, port: config.gitea.sshPort } : null,
    proxyMode: config.gitea.exposure.mode,
  };
}
