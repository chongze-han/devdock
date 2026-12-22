import { stringify as stringifyYaml } from 'yaml';
import type { DevdockConfig } from '@devdock/shared';
import { buildGiteaRootUrl, composeProjectName } from './paths.js';

export interface RenderComposeFileOptions {
  /** Runner registration token written into the generated compose file. */
  runnerToken?: string;
  /**
   * Compose project name. DockerService passes the name derived from its
   * injected env; direct callers default to `composeProjectName(config)`.
   */
  projectName?: string;
}

function formatBindHost(host: string): string {
  const trimmed = host.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed;
  }
  if (trimmed.includes(':')) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

/**
 * Render the Docker Compose file for Gitea (+ act_runner when
 * `runner.deploy` is true).
 *
 * Layout: network `<project>_devdock`; named volumes `gitea_data` and
 * `runner_data` (compose-prefixed to `<project>_gitea_data` etc.); gitea
 * publishes `bindHost:webPort:3000` and `bindHost:sshPort:22`; the runner
 * joins the compose network, mounts its config read-only, and mounts the host
 * Docker socket only when `runner.dockerJobs` is enabled. Secrets are written
 * only into the 0600 compose file (never logged).
 *
 * When `gitea.database.type` is `postgres`, a private `postgres` service is
 * added: it joins the same compose network, publishes no host port, keeps its
 * data in the `postgres_data` named volume and is gated by a `pg_isready`
 * healthcheck. Gitea then uses the postgres-specific `GITEA__database__*`
 * variables instead of the SQLite `PATH`, and `depends_on` the healthy
 * postgres service. SQLite mode renders exactly the previous layout.
 */
export function renderComposeFile(
  config: DevdockConfig,
  options: RenderComposeFileOptions = {},
): string {
  const projectName = options.projectName ?? composeProjectName(config);
  const networkName = `${projectName}_devdock`;
  const gitea = config.gitea;
  const database = gitea.database;
  const runner = config.runner;
  const runnerToken = options.runnerToken ?? runner.registrationToken ?? '';
  const giteaPortHost = formatBindHost(gitea.bindHost);

  const databaseEnvironment: Record<string, string> =
    database.type === 'postgres'
      ? {
          GITEA__database__DB_TYPE: 'postgres',
          GITEA__database__HOST: 'postgres:5432',
          GITEA__database__NAME: database.database,
          GITEA__database__USER: database.username,
          GITEA__database__PASSWD: database.password,
          GITEA__database__SSL_MODE: 'disable',
        }
      : {
          GITEA__database__DB_TYPE: 'sqlite3',
          GITEA__database__PATH: '/data/gitea/gitea.db',
        };

  const giteaEnvironment: Record<string, string> = {
    USER_UID: '1000',
    USER_GID: '1000',
    ...databaseEnvironment,
    GITEA__server__DOMAIN: gitea.domain,
    GITEA__server__SSH_DOMAIN: gitea.domain,
    GITEA__server__SSH_PORT: String(gitea.sshPort),
    GITEA__server__SSH_LISTEN_PORT: '22',
    GITEA__server__HTTP_PORT: '3000',
    GITEA__server__ROOT_URL: buildGiteaRootUrl(config),
    GITEA__security__INSTALL_LOCK: 'true',
    GITEA__service__DISABLE_REGISTRATION: 'true',
    GITEA__actions__ENABLED: 'true',
    GITEA__queue__TYPE: 'level',
  };

  const giteaService: Record<string, unknown> = {
    image: gitea.image,
    restart: 'unless-stopped',
    ports: [`${giteaPortHost}:${gitea.webPort}:3000`, `${giteaPortHost}:${gitea.sshPort}:22`],
    environment: giteaEnvironment,
    volumes: ['gitea_data:/data'],
    networks: ['devdock'],
    ...(database.type === 'postgres'
      ? { depends_on: { postgres: { condition: 'service_healthy' } } }
      : {}),
    healthcheck: {
      test: ['CMD-SHELL', 'curl -fsS http://127.0.0.1:3000/api/healthz || exit 1'],
      interval: '10s',
      timeout: '5s',
      retries: 12,
      start_period: '10s',
    },
  };

  const services: Record<string, unknown> = { gitea: giteaService };

  if (database.type === 'postgres') {
    services.postgres = {
      image: database.image,
      restart: 'unless-stopped',
      environment: {
        POSTGRES_DB: database.database,
        POSTGRES_USER: database.username,
        POSTGRES_PASSWORD: database.password,
      },
      volumes: ['postgres_data:/var/lib/postgresql/data'],
      networks: ['devdock'],
      healthcheck: {
        // Exec form: identifiers are passed as argv (no shell interpolation).
        test: ['CMD', 'pg_isready', '-U', database.username, '-d', database.database],
        interval: '10s',
        timeout: '5s',
        retries: 10,
        start_period: '10s',
      },
    };
  }

  if (runner.deploy) {
    const runnerVolumes = ['runner_data:/data', './runner-config.yaml:/config.yaml:ro'];
    if (runner.dockerJobs) {
      runnerVolumes.push('/var/run/docker.sock:/var/run/docker.sock');
    }
    services.runner = {
      image: runner.image,
      restart: 'unless-stopped',
      environment: {
        GITEA_INSTANCE_URL: 'http://gitea:3000',
        GITEA_RUNNER_REGISTRATION_TOKEN: runnerToken,
        GITEA_RUNNER_NAME: runner.name,
        GITEA_RUNNER_LABELS: runner.labels.join(','),
        CONFIG_FILE: '/config.yaml',
      },
      volumes: runnerVolumes,
      depends_on: {
        gitea: { condition: 'service_healthy' },
      },
      networks: ['devdock'],
    };
  }

  const volumes: Record<string, unknown> = { gitea_data: {} };
  if (database.type === 'postgres') {
    volumes.postgres_data = {};
  }
  if (runner.deploy) {
    volumes.runner_data = {};
  }

  const document = {
    name: projectName,
    services,
    networks: {
      devdock: { name: networkName },
    },
    volumes,
  };
  return stringifyYaml(document, { lineWidth: 0, minContentWidth: 0 });
}
