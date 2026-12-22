import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:net';
import { parse as parseYaml } from 'yaml';
import {
  buildGiteaRootUrl,
  checkPortAvailable,
  composeProjectName,
  findFreePort,
  getComposeFilePath,
  getDockerEndpoints,
  getRunnerConfigPath,
  renderComposeFile,
  renderRunnerConfig,
  resolvePortConflicts,
} from '../src/docker/index.js';
import {
  ADMIN_PASSWORD,
  API_TOKEN,
  CONFIGURED_RUNNER_TOKEN,
  GENERATED_RUNNER_TOKEN,
  POSTGRES_PASSWORD,
  RUNNER_LABELS,
  makeDockerConfig,
} from './docker-fixtures.js';

interface ParsedHealthcheck {
  test?: string[];
  interval?: string;
  timeout?: string;
  retries?: number;
  start_period?: string;
}

interface ParsedService {
  image?: string;
  restart?: string;
  ports?: string[];
  environment?: Record<string, string>;
  volumes?: string[];
  networks?: string[];
  depends_on?: Record<string, { condition?: string }>;
  healthcheck?: ParsedHealthcheck;
}

interface ParsedCompose {
  name?: string;
  services?: Record<string, ParsedService>;
  networks?: Record<string, { name?: string }>;
  volumes?: Record<string, unknown>;
}

interface ParsedRunnerConfig {
  log?: { level?: string };
  runner?: { file?: string; capacity?: number; labels?: string[] };
  container?: {
    network?: string;
    docker_host?: string;
    privileged?: boolean;
    valid_volumes?: string[];
  };
}

function parseCompose(text: string): ParsedCompose {
  return parseYaml(text) as ParsedCompose;
}

function parseRunnerConfig(text: string): ParsedRunnerConfig {
  return parseYaml(text) as ParsedRunnerConfig;
}

function requireService(doc: ParsedCompose, name: string): ParsedService {
  const service = doc.services?.[name];
  if (service === undefined) {
    throw new Error(`compose document is missing service ${name}`);
  }
  return service;
}

function requireEnv(service: ParsedService, key: string): string {
  const value = service.environment?.[key];
  if (value === undefined) {
    throw new Error(`service environment is missing ${key}`);
  }
  return value;
}

const originalProjectEnv = process.env.DEVDOCK_COMPOSE_PROJECT;

beforeEach(() => {
  delete process.env.DEVDOCK_COMPOSE_PROJECT;
});

afterEach(() => {
  if (originalProjectEnv === undefined) {
    delete process.env.DEVDOCK_COMPOSE_PROJECT;
  } else {
    process.env.DEVDOCK_COMPOSE_PROJECT = originalProjectEnv;
  }
});

describe('composeProjectName and compose paths', () => {
  it('defaults to devdock and honors DEVDOCK_COMPOSE_PROJECT from env or process.env', () => {
    const config = makeDockerConfig();
    expect(composeProjectName(config)).toBe('devdock');
    expect(composeProjectName(config, {})).toBe('devdock');
    expect(composeProjectName(config, { DEVDOCK_COMPOSE_PROJECT: '' })).toBe('devdock');
    expect(composeProjectName(config, { DEVDOCK_COMPOSE_PROJECT: '   ' })).toBe('devdock');
    expect(composeProjectName(config, { DEVDOCK_COMPOSE_PROJECT: 'devdock-e2e' })).toBe(
      'devdock-e2e',
    );
    expect(composeProjectName(config, { DEVDOCK_COMPOSE_PROJECT: 'DevDock_Probe-2' })).toBe(
      'devdock_probe-2',
    );
    // Invalid characters are normalized into a valid compose project name.
    expect(composeProjectName(config, { DEVDOCK_COMPOSE_PROJECT: ' My Project! ' })).toBe(
      'my-project',
    );
    expect(composeProjectName(config, { DEVDOCK_COMPOSE_PROJECT: '!!!' })).toBe('devdock');

    process.env.DEVDOCK_COMPOSE_PROJECT = 'env-project';
    expect(composeProjectName(config)).toBe('env-project');
    expect(composeProjectName(config, {})).toBe('devdock');
  });

  it('derives compose file and runner config paths from dataDir', () => {
    const config = makeDockerConfig({ dataDir: '/srv/devdock/data' });
    expect(getComposeFilePath(config)).toBe('/srv/devdock/data/compose/compose.yaml');
    expect(getRunnerConfigPath(config)).toBe('/srv/devdock/data/compose/runner-config.yaml');
    const relative = makeDockerConfig({ dataDir: './data' });
    expect(getComposeFilePath(relative)).toBe('/tmp/data/compose/compose.yaml');
    expect(getRunnerConfigPath(relative)).toBe('/tmp/data/compose/runner-config.yaml');
  });
});

describe('renderComposeFile', () => {
  it('renders Gitea and Runner services, network, volumes, ports and healthcheck', () => {
    const config = makeDockerConfig();
    const doc = parseCompose(renderComposeFile(config, { runnerToken: GENERATED_RUNNER_TOKEN }));
    expect(doc.name).toBe('devdock');
    expect(Object.keys(doc.services ?? {}).sort()).toEqual(['gitea', 'runner']);
    expect(doc.networks).toEqual({ devdock: { name: 'devdock_devdock' } });
    expect(Object.keys(doc.volumes ?? {}).sort()).toEqual(['gitea_data', 'runner_data']);

    const gitea = requireService(doc, 'gitea');
    expect(gitea.image).toBe('gitea/gitea:1.26');
    expect(gitea.restart).toBe('unless-stopped');
    expect(gitea.ports).toEqual(['127.0.0.1:3000:3000', '127.0.0.1:2222:22']);
    expect(gitea.volumes).toEqual(['gitea_data:/data']);
    expect(gitea.networks).toEqual(['devdock']);
    expect(gitea.healthcheck?.test?.join(' ')).toContain('curl');
    expect(gitea.healthcheck?.test?.join(' ')).toContain('/api/healthz');
    expect(gitea.healthcheck?.test?.join(' ')).toContain('127.0.0.1:3000');
    expect(gitea.healthcheck?.interval).toBe('10s');
    expect(gitea.healthcheck?.timeout).toBe('5s');
    expect(gitea.healthcheck?.retries).toBeGreaterThan(0);

    expect(gitea.environment).toMatchObject({
      USER_UID: '1000',
      USER_GID: '1000',
      GITEA__database__DB_TYPE: 'sqlite3',
      GITEA__database__PATH: '/data/gitea/gitea.db',
      GITEA__server__DOMAIN: 'localhost',
      GITEA__server__SSH_DOMAIN: 'localhost',
      GITEA__server__SSH_PORT: '2222',
      GITEA__server__SSH_LISTEN_PORT: '22',
      GITEA__server__HTTP_PORT: '3000',
      GITEA__server__ROOT_URL: 'http://localhost:8180/gitea/',
      GITEA__security__INSTALL_LOCK: 'true',
      GITEA__service__DISABLE_REGISTRATION: 'true',
      GITEA__actions__ENABLED: 'true',
      GITEA__queue__TYPE: 'level',
    });

    const runner = requireService(doc, 'runner');
    expect(runner.image).toBe('gitea/act_runner:latest');
    expect(runner.restart).toBe('unless-stopped');
    expect(runner.networks).toEqual(['devdock']);
    expect(runner.environment).toEqual({
      GITEA_INSTANCE_URL: 'http://gitea:3000',
      GITEA_RUNNER_REGISTRATION_TOKEN: GENERATED_RUNNER_TOKEN,
      GITEA_RUNNER_NAME: 'devdock-runner',
      GITEA_RUNNER_LABELS: RUNNER_LABELS.join(','),
      CONFIG_FILE: '/config.yaml',
    });
    expect(runner.volumes).toEqual([
      'runner_data:/data',
      './runner-config.yaml:/config.yaml:ro',
      '/var/run/docker.sock:/var/run/docker.sock',
    ]);
    expect(runner.depends_on).toEqual({ gitea: { condition: 'service_healthy' } });

    // Admin/API secrets never appear in compose; the runner token only appears
    // in the runner environment where compose needs it.
    const text = renderComposeFile(config, { runnerToken: GENERATED_RUNNER_TOKEN });
    expect(text).not.toContain(ADMIN_PASSWORD);
    expect(text).not.toContain(API_TOKEN);
    expect(text).toContain(GENERATED_RUNNER_TOKEN);
  });

  it('renders a private postgres service for postgres mode (defaults, healthcheck, volume, depends_on, no host port)', () => {
    const config = makeDockerConfig({
      gitea: { database: { type: 'postgres', password: POSTGRES_PASSWORD } },
    });
    const text = renderComposeFile(config, { runnerToken: GENERATED_RUNNER_TOKEN });
    const doc = parseCompose(text);

    expect(Object.keys(doc.services ?? {}).sort()).toEqual(['gitea', 'postgres', 'runner']);
    expect(Object.keys(doc.volumes ?? {}).sort()).toEqual([
      'gitea_data',
      'postgres_data',
      'runner_data',
    ]);
    expect(doc.networks).toEqual({ devdock: { name: 'devdock_devdock' } });

    const gitea = requireService(doc, 'gitea');
    expect(gitea.environment).toMatchObject({
      USER_UID: '1000',
      USER_GID: '1000',
      GITEA__database__DB_TYPE: 'postgres',
      GITEA__database__HOST: 'postgres:5432',
      GITEA__database__NAME: 'gitea',
      GITEA__database__USER: 'gitea',
      GITEA__database__PASSWD: POSTGRES_PASSWORD,
      GITEA__database__SSL_MODE: 'disable',
      GITEA__server__ROOT_URL: 'http://localhost:8180/gitea/',
    });
    // No SQLite PATH in postgres mode; gitea waits for healthy postgres.
    expect(gitea.environment?.['GITEA__database__PATH']).toBeUndefined();
    expect(gitea.depends_on).toEqual({ postgres: { condition: 'service_healthy' } });
    // Gitea still publishes its web/ssh ports; postgres is private.
    expect(gitea.ports).toEqual(['127.0.0.1:3000:3000', '127.0.0.1:2222:22']);

    const postgres = requireService(doc, 'postgres');
    expect(postgres.image).toBe('postgres:16-alpine');
    expect(postgres.restart).toBe('unless-stopped');
    expect(postgres.ports).toBeUndefined();
    expect(postgres.environment).toEqual({
      POSTGRES_DB: 'gitea',
      POSTGRES_USER: 'gitea',
      POSTGRES_PASSWORD: POSTGRES_PASSWORD,
    });
    expect(postgres.volumes).toEqual(['postgres_data:/var/lib/postgresql/data']);
    expect(postgres.networks).toEqual(['devdock']);
    expect(postgres.healthcheck?.test).toEqual(['CMD', 'pg_isready', '-U', 'gitea', '-d', 'gitea']);
    expect(postgres.healthcheck?.test?.[0]).not.toBe('CMD-SHELL');
    expect(postgres.healthcheck?.interval).toBe('10s');
    expect(postgres.healthcheck?.timeout).toBe('5s');
    expect(postgres.healthcheck?.retries).toBeGreaterThan(0);
    expect(postgres.healthcheck?.start_period).toBe('10s');
    expect(text).not.toContain('5432:5432');
    expect(text).not.toContain('--no-deps');

    // The runner still waits only for healthy gitea (which waits for postgres).
    expect(requireService(doc, 'runner').depends_on).toEqual({
      gitea: { condition: 'service_healthy' },
    });

    // Admin/API secrets stay out of compose; the postgres password is required in it.
    expect(text).not.toContain(ADMIN_PASSWORD);
    expect(text).not.toContain(API_TOKEN);
    expect(text).toContain(POSTGRES_PASSWORD);
  });

  it('renders custom postgres image/database/username and quotes special-character passwords', () => {
    const password = 'Pg:Secr#t "quote" $pass!';
    const config = makeDockerConfig({
      runner: { deploy: false },
      gitea: {
        database: {
          type: 'postgres',
          image: 'registry.local/postgres:16.4',
          database: 'gitea_ci',
          username: 'gitea_ci_user',
          password,
        },
      },
    });
    const text = renderComposeFile(config);
    const doc = parseCompose(text);

    expect(Object.keys(doc.services ?? {}).sort()).toEqual(['gitea', 'postgres']);
    expect(Object.keys(doc.volumes ?? {}).sort()).toEqual(['gitea_data', 'postgres_data']);

    const postgres = requireService(doc, 'postgres');
    expect(postgres.image).toBe('registry.local/postgres:16.4');
    expect(postgres.ports).toBeUndefined();
    expect(postgres.environment).toEqual({
      POSTGRES_DB: 'gitea_ci',
      POSTGRES_USER: 'gitea_ci_user',
      POSTGRES_PASSWORD: password,
    });
    expect(postgres.healthcheck?.test).toEqual([
      'CMD',
      'pg_isready',
      '-U',
      'gitea_ci_user',
      '-d',
      'gitea_ci',
    ]);

    const gitea = requireService(doc, 'gitea');
    expect(gitea.environment).toMatchObject({
      GITEA__database__DB_TYPE: 'postgres',
      GITEA__database__HOST: 'postgres:5432',
      GITEA__database__NAME: 'gitea_ci',
      GITEA__database__USER: 'gitea_ci_user',
      GITEA__database__PASSWD: password,
      GITEA__database__SSL_MODE: 'disable',
    });
    expect(gitea.environment?.['GITEA__database__PATH']).toBeUndefined();
    expect(gitea.depends_on).toEqual({ postgres: { condition: 'service_healthy' } });
  });

  it('keeps sqlite as the default with no postgres service, volume, depends_on or env', () => {
    const config = makeDockerConfig({ runner: { deploy: false } });
    const text = renderComposeFile(config);
    const doc = parseCompose(text);
    expect(Object.keys(doc.services ?? {})).toEqual(['gitea']);
    expect(doc.services?.postgres).toBeUndefined();
    expect(doc.volumes).toEqual({ gitea_data: {} });
    const gitea = requireService(doc, 'gitea');
    expect(gitea.environment).toMatchObject({
      GITEA__database__DB_TYPE: 'sqlite3',
      GITEA__database__PATH: '/data/gitea/gitea.db',
    });
    expect(gitea.environment?.['GITEA__database__HOST']).toBeUndefined();
    expect(gitea.environment?.['GITEA__database__PASSWD']).toBeUndefined();
    expect(gitea.environment?.['GITEA__database__SSL_MODE']).toBeUndefined();
    expect(gitea.depends_on).toBeUndefined();
    expect(text).not.toContain('postgres');
  });

  it('omits the runner service and runner volume when runner.deploy is false', () => {
    const config = makeDockerConfig({ runner: { deploy: false } });
    const text = renderComposeFile(config);
    const doc = parseCompose(text);
    expect(Object.keys(doc.services ?? {})).toEqual(['gitea']);
    expect(doc.services?.runner).toBeUndefined();
    expect(Object.keys(doc.volumes ?? {})).toEqual(['gitea_data']);
    expect(text).not.toContain('/var/run/docker.sock');
    expect(text).not.toContain('GITEA_RUNNER_REGISTRATION_TOKEN');
    expect(requireEnv(requireService(doc, 'gitea'), 'GITEA__server__ROOT_URL')).toBe(
      'http://localhost:8180/gitea/',
    );
  });

  it('does not mount the Docker socket when dockerJobs is false', () => {
    const config = makeDockerConfig({ runner: { dockerJobs: false } });
    const text = renderComposeFile(config, { runnerToken: 'token-x' });
    const doc = parseCompose(text);
    const runner = requireService(doc, 'runner');
    expect(runner.volumes).not.toContain('/var/run/docker.sock:/var/run/docker.sock');
    expect(runner.volumes).toEqual(['runner_data:/data', './runner-config.yaml:/config.yaml:ro']);
    expect(text).not.toContain('docker.sock');
    // Gitea remains fully rendered.
    expect(requireService(doc, 'gitea').image).toBe('gitea/gitea:1.26');
  });

  it('renders the three ROOT_URL exposure modes', () => {
    const direct = makeDockerConfig({
      gitea: {
        domain: 'dev.local',
        webPort: 3300,
        exposure: { mode: 'direct', pathPrefix: '/ignored' },
      },
    });
    expect(buildGiteaRootUrl(direct)).toBe('http://dev.local:3300/');
    expect(
      requireEnv(
        requireService(parseCompose(renderComposeFile(direct)), 'gitea'),
        'GITEA__server__ROOT_URL',
      ),
    ).toBe('http://dev.local:3300/');

    const pathMode = makeDockerConfig({
      server: { gatewayPort: 9080 },
      gitea: {
        domain: 'dev.local',
        exposure: { mode: 'path', pathPrefix: '/code/' },
      },
    });
    expect(buildGiteaRootUrl(pathMode)).toBe('http://dev.local:9080/code/');
    expect(
      requireEnv(
        requireService(parseCompose(renderComposeFile(pathMode)), 'gitea'),
        'GITEA__server__ROOT_URL',
      ),
    ).toBe('http://dev.local:9080/code/');

    const rootPrefix = makeDockerConfig({
      gitea: { exposure: { mode: 'path', pathPrefix: '/' } },
    });
    expect(buildGiteaRootUrl(rootPrefix)).toBe('http://localhost:8180/');

    const subdomain = makeDockerConfig({
      gitea: {
        domain: 'dev.local',
        exposure: { mode: 'subdomain', pathPrefix: '/gitea' },
      },
    });
    expect(buildGiteaRootUrl(subdomain)).toBe('http://gitea.dev.local:8180/');
    expect(
      requireEnv(
        requireService(parseCompose(renderComposeFile(subdomain)), 'gitea'),
        'GITEA__server__ROOT_URL',
      ),
    ).toBe('http://gitea.dev.local:8180/');
  });

  it('binds ports on the configured bindHost (including wildcard and IPv6 forms)', () => {
    const wildcard = makeDockerConfig({
      gitea: { bindHost: '0.0.0.0', webPort: 3310, sshPort: 2322 },
    });
    expect(requireService(parseCompose(renderComposeFile(wildcard)), 'gitea').ports).toEqual([
      '0.0.0.0:3310:3000',
      '0.0.0.0:2322:22',
    ]);
    const ipv6 = makeDockerConfig({ gitea: { bindHost: '::1' } });
    expect(requireService(parseCompose(renderComposeFile(ipv6)), 'gitea').ports).toEqual([
      '[::1]:3000:3000',
      '[::1]:2222:22',
    ]);
  });

  it('resolves the runner token from options, then config, then an empty placeholder', () => {
    const config = makeDockerConfig({
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    const fromConfig = parseCompose(renderComposeFile(config));
    expect(
      requireEnv(requireService(fromConfig, 'runner'), 'GITEA_RUNNER_REGISTRATION_TOKEN'),
    ).toBe(CONFIGURED_RUNNER_TOKEN);
    const override = parseCompose(
      renderComposeFile(config, { runnerToken: GENERATED_RUNNER_TOKEN }),
    );
    expect(requireEnv(requireService(override, 'runner'), 'GITEA_RUNNER_REGISTRATION_TOKEN')).toBe(
      GENERATED_RUNNER_TOKEN,
    );
    const placeholder = parseCompose(renderComposeFile(makeDockerConfig()));
    expect(
      requireEnv(requireService(placeholder, 'runner'), 'GITEA_RUNNER_REGISTRATION_TOKEN'),
    ).toBe('');
  });

  it('uses custom images, runner name, labels and project name overrides', () => {
    const config = makeDockerConfig({
      gitea: { image: 'registry.local/gitea:custom' },
      runner: {
        image: 'registry.local/act_runner:custom',
        name: 'ci-runner',
        labels: ['gpu:docker://cuda:12', 'fast:host'],
      },
    });
    const doc = parseCompose(
      renderComposeFile(config, { runnerToken: 't', projectName: 'devdock-e2e' }),
    );
    expect(doc.name).toBe('devdock-e2e');
    expect(doc.networks).toEqual({ devdock: { name: 'devdock-e2e_devdock' } });
    expect(requireService(doc, 'gitea').image).toBe('registry.local/gitea:custom');
    const runner = requireService(doc, 'runner');
    expect(runner.image).toBe('registry.local/act_runner:custom');
    expect(runner.environment).toMatchObject({
      GITEA_RUNNER_NAME: 'ci-runner',
      GITEA_RUNNER_LABELS: 'gpu:docker://cuda:12,fast:host',
    });
  });

  it('honors DEVDOCK_COMPOSE_PROJECT for direct render calls', () => {
    process.env.DEVDOCK_COMPOSE_PROJECT = 'devdock-env-proj';
    const config = makeDockerConfig();
    const doc = parseCompose(renderComposeFile(config));
    expect(doc.name).toBe('devdock-env-proj');
    expect(doc.networks?.devdock?.name).toBe('devdock-env-proj_devdock');
  });
});

describe('renderRunnerConfig', () => {
  it('renders runner.file, the compose network and the Docker socket config when dockerJobs is enabled', () => {
    const config = makeDockerConfig();
    const runnerConfig = parseRunnerConfig(renderRunnerConfig(config));
    expect(runnerConfig.log?.level).toBe('info');
    expect(runnerConfig.runner?.file).toBe('.runner');
    expect(runnerConfig.runner?.capacity).toBe(1);
    expect(runnerConfig.runner?.labels).toEqual(RUNNER_LABELS);
    expect(runnerConfig.container).toMatchObject({
      network: 'devdock_devdock',
      docker_host: 'unix:///var/run/docker.sock',
      privileged: false,
      valid_volumes: ['**'],
    });
  });

  it('omits docker_host and valid volumes when dockerJobs is false', () => {
    const runnerConfig = parseRunnerConfig(
      renderRunnerConfig(makeDockerConfig({ runner: { dockerJobs: false } })),
    );
    expect(runnerConfig.runner?.file).toBe('.runner');
    expect(runnerConfig.container?.network).toBe('devdock_devdock');
    expect(runnerConfig.container?.docker_host).toBeUndefined();
    expect(runnerConfig.container?.valid_volumes).toEqual([]);
  });

  it('accepts a custom network name and honors DEVDOCK_COMPOSE_PROJECT for the default', () => {
    const config = makeDockerConfig();
    expect(
      parseRunnerConfig(renderRunnerConfig(config, { networkName: 'devdock-e2e_devdock' }))
        .container?.network,
    ).toBe('devdock-e2e_devdock');
    process.env.DEVDOCK_COMPOSE_PROJECT = 'devdock-env-proj';
    expect(parseRunnerConfig(renderRunnerConfig(config)).container?.network).toBe(
      'devdock-env-proj_devdock',
    );
  });
});

describe('getDockerEndpoints', () => {
  it('returns control/gateway URLs and Gitea endpoints for path exposure', () => {
    const endpoints = getDockerEndpoints(makeDockerConfig());
    expect(endpoints).toEqual({
      controlUrl: 'http://127.0.0.1:3101',
      gatewayUrl: 'http://127.0.0.1:8180',
      giteaUrl: 'http://localhost:8180/gitea/',
      giteaSsh: { host: 'localhost', port: 2222 },
      proxyMode: 'path',
    });
  });

  it('handles direct and subdomain exposure modes', () => {
    const direct = getDockerEndpoints(
      makeDockerConfig({
        gitea: {
          domain: 'dev.local',
          webPort: 3300,
          exposure: { mode: 'direct', pathPrefix: '/gitea' },
        },
      }),
    );
    expect(direct.giteaUrl).toBe('http://dev.local:3300/');
    expect(direct.proxyMode).toBe('direct');

    const subdomain = getDockerEndpoints(
      makeDockerConfig({
        gitea: {
          domain: 'dev.local',
          exposure: { mode: 'subdomain', pathPrefix: '/gitea' },
        },
      }),
    );
    expect(subdomain.giteaUrl).toBe('http://gitea.dev.local:8180/');
    expect(subdomain.proxyMode).toBe('subdomain');
  });

  it('returns null gitea URLs when deployment is disabled', () => {
    const endpoints = getDockerEndpoints(
      makeDockerConfig({
        gitea: { deploy: false, exposure: { mode: 'direct', pathPrefix: '/gitea' } },
        runner: { deploy: false },
      }),
    );
    expect(endpoints.giteaUrl).toBeNull();
    expect(endpoints.giteaSsh).toBeNull();
    expect(endpoints.proxyMode).toBe('direct');
    expect(endpoints.controlUrl).toBe('http://127.0.0.1:3101');
    expect(endpoints.gatewayUrl).toBe('http://127.0.0.1:8180');
  });

  it('maps wildcard bind hosts to loopback URLs and brackets IPv6 hosts', () => {
    const endpoints = getDockerEndpoints(
      makeDockerConfig({
        server: { host: '0.0.0.0', gatewayHost: '::' },
      }),
    );
    expect(endpoints.controlUrl).toBe('http://127.0.0.1:3101');
    expect(endpoints.gatewayUrl).toBe('http://[::1]:8180');

    const ipv6 = getDockerEndpoints(
      makeDockerConfig({
        server: { host: '::1', gatewayHost: '127.0.0.2' },
      }),
    );
    expect(ipv6.controlUrl).toBe('http://[::1]:3101');
    expect(ipv6.gatewayUrl).toBe('http://127.0.0.2:8180');
  });
});

describe('Docker port utilities', () => {
  const servers: Server[] = [];

  async function occupyPort(): Promise<number> {
    const server = createServer();
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('could not allocate a test port');
    }
    return address.port;
  }

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });

  it('checkPortAvailable reports free vs occupied ports and rejects invalid ports', async () => {
    const freePort = await findFreePort(45000, '127.0.0.1');
    expect(await checkPortAvailable(freePort, '127.0.0.1')).toBe(true);
    expect(await checkPortAvailable(freePort)).toBe(true);
    const occupied = await occupyPort();
    expect(await checkPortAvailable(occupied, '127.0.0.1')).toBe(false);
    expect(await checkPortAvailable(occupied)).toBe(false);
    expect(await checkPortAvailable(0)).toBe(false);
    expect(await checkPortAvailable(70000)).toBe(false);
    expect(await checkPortAvailable(1.5)).toBe(false);
  });

  it('findFreePort returns the start port when free and the next free port when occupied', async () => {
    const base = await findFreePort(46000, '127.0.0.1');
    expect(await findFreePort(base, '127.0.0.1')).toBe(base);
    const occupied = await occupyPort();
    const found = await findFreePort(occupied, '127.0.0.1');
    expect(found).toBeGreaterThan(occupied);
    expect(found).not.toBe(occupied);
    expect(await checkPortAvailable(found, '127.0.0.1')).toBe(true);
  });

  it('resolvePortConflicts reports availability and conflict-free suggestions', async () => {
    const webPort = await occupyPort();
    const sshPort = await occupyPort();
    const apiPort = await findFreePort(Math.max(webPort, sshPort) + 1, '127.0.0.1');
    const result = await resolvePortConflicts(
      { web: webPort, api: apiPort, ssh: sshPort },
      '127.0.0.1',
    );
    expect(result.web).toMatchObject({ port: webPort, available: false });
    expect(result.ssh).toMatchObject({ port: sshPort, available: false });
    expect(result.api).toEqual({ port: apiPort, available: true });
    expect(result.api?.suggestion).toBeUndefined();

    const webSuggestion = result.web?.suggestion;
    const sshSuggestion = result.ssh?.suggestion;
    expect(typeof webSuggestion).toBe('number');
    expect(typeof sshSuggestion).toBe('number');
    if (webSuggestion === undefined || sshSuggestion === undefined) {
      throw new Error('expected suggestions for conflicting ports');
    }
    expect(webSuggestion).not.toBe(webPort);
    expect(webSuggestion).not.toBe(sshPort);
    expect(webSuggestion).not.toBe(apiPort);
    expect(sshSuggestion).not.toBe(webPort);
    expect(sshSuggestion).not.toBe(sshPort);
    expect(sshSuggestion).not.toBe(apiPort);
    expect(webSuggestion).not.toBe(sshSuggestion);
    expect(await checkPortAvailable(webSuggestion, '127.0.0.1')).toBe(true);
    expect(await checkPortAvailable(sshSuggestion, '127.0.0.1')).toBe(true);
  });

  it('findFreePort throws a DockerError when no candidate can be found', async () => {
    // 65535 is the last valid port. Hold it (or rely on it already being in
    // use) so findFreePort(65535) has no candidate left.
    const blocker = createServer();
    let listening = false;
    try {
      await new Promise<void>((resolve, reject) => {
        blocker.once('error', reject);
        blocker.listen(65535, '127.0.0.1', () => {
          listening = true;
          resolve();
        });
      });
    } catch {
      // Port 65535 is already occupied by another process; still unavailable.
    }
    try {
      await expect(findFreePort(65535, '127.0.0.1')).rejects.toMatchObject({
        code: 'NO_FREE_PORT',
      });
    } finally {
      if (listening) {
        await new Promise<void>((resolve) => {
          blocker.close(() => resolve());
        });
      }
    }
  });
});
