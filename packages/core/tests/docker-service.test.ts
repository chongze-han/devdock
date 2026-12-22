import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { DevdockConfig } from '@devdock/shared';
import {
  createDockerService,
  getComposeFilePath,
  getDockerEndpoints,
  getRunnerConfigPath,
  renderComposeFile,
} from '../src/docker/index.js';
import { DockerError } from '../src/errors/index.js';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  ADMIN_USERNAME,
  API_TOKEN,
  CONFIGURED_RUNNER_TOKEN,
  GENERATED_RUNNER_TOKEN,
  POSTGRES_PASSWORD,
  TEST_PROJECT,
  FakeFetch,
  closeTestResources,
  composeCalls,
  composeSubcommand,
  createExec,
  execError,
  makeDockerConfig,
  makeEmptyEngine,
  makeRunningEngine,
  makeTempDir,
  ok,
} from './docker-fixtures.js';

function errorLeakText(error: DockerError): string {
  return [
    error.name,
    error.message,
    error.hint ?? '',
    JSON.stringify(error.details),
    String(error),
  ].join('\n');
}

function expectNoSecrets(text: string, secrets: readonly string[]): void {
  for (const secret of secrets) {
    expect(text, `leaked secret ${secret.slice(0, 6)}...`).not.toContain(secret);
  }
}

async function captureDockerError(promise: Promise<unknown>): Promise<DockerError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(DockerError);
    return error as DockerError;
  }
  throw new Error('expected DockerError');
}

function writeComposePlaceholder(config: DevdockConfig, content = 'name: placeholder\n'): string {
  const composePath = getComposeFilePath(config);
  mkdirSync(dirname(composePath), { recursive: true });
  writeFileSync(composePath, content, 'utf8');
  return composePath;
}

afterEach(async () => {
  await closeTestResources();
});

describe('DockerService.environment', () => {
  it('reports installed Docker, a running daemon, Compose and parsed versions', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const env = { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT };
    const { exec, calls } = createExec();
    const service = createDockerService({
      config,
      exec,
      env,
      docker: makeEmptyEngine().engine,
    });
    const result = await service.environment();
    expect(result).toEqual({
      dockerInstalled: true,
      daemonRunning: true,
      composeAvailable: true,
      permissionDenied: false,
      dockerVersion: '27.1.1',
      composeVersion: '2.39.2',
      message: null,
    });
    expect(calls.map((call) => call.args)).toEqual(
      expect.arrayContaining([
        ['--version'],
        ['info', '--format', '{{.ServerVersion}}'],
        ['compose', 'version', '--short'],
      ]),
    );
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.cmd).toBe('docker');
      expect(call.opts?.env).toBe(env);
    }
  });

  it('reports Docker as not installed when the docker command is missing, without throwing from environment/status', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const { exec, calls } = createExec(() => {
      throw execError('spawn docker ENOENT', { code: 'ENOENT' });
    });
    const engine = makeEmptyEngine();
    const service = createDockerService({ config, exec, docker: engine.engine });
    const result = await service.environment();
    expect(result).toMatchObject({
      dockerInstalled: false,
      daemonRunning: false,
      composeAvailable: false,
      permissionDenied: false,
      dockerVersion: null,
      composeVersion: null,
    });
    expect(result.message).toContain('安装');
    expect(result.message).toContain('Docker');

    const status = await service.status();
    expect(status.environment).toEqual(result);
    expect(status.gitea.state).toBe('missing');
    expect(status.runner.state).toBe('missing');
    expect(status.projectName).toBe('devdock');
    expect(status.dockerJobs).toBe(true);
    expect(status.endpoints).toEqual(getDockerEndpoints(config));
    expect(engine.listCalls).toEqual([]);

    const error = await captureDockerError(service.up());
    expect(error.status).toBe(503);
    expect(error.code).toBe('DOCKER_NOT_INSTALLED');
    expect(error.message).toContain('Docker');
    expect(error.hint).toContain('安装');
    expect(calls.every((call) => call.args[0] === '--version')).toBe(true);
  });

  it('distinguishes a stopped daemon from a missing installation', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const { exec } = createExec((args) => {
      if (args[0] === 'info') {
        throw execError(
          'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
        );
      }
      return undefined;
    });
    const engine = makeEmptyEngine();
    const service = createDockerService({ config, exec, docker: engine.engine });
    const result = await service.environment();
    expect(result).toMatchObject({
      dockerInstalled: true,
      daemonRunning: false,
      composeAvailable: true,
      permissionDenied: false,
      dockerVersion: '27.1.1',
      composeVersion: '2.39.2',
    });
    expect(result.message).toContain('daemon');
    expect(result.message).toContain('启动');
    expect(result.message).not.toContain('安装');

    const status = await service.status();
    expect(status.environment).toEqual(result);
    expect(status.gitea.state).toBe('missing');
    expect(status.runner.state).toBe('missing');
    expect(engine.listCalls).toEqual([]);

    const error = await captureDockerError(service.up());
    expect(error.status).toBe(503);
    expect(error.code).toBe('DOCKER_DAEMON_NOT_RUNNING');
    expect(error.message).toContain('daemon');
    expect(error.hint).toContain('启动');
    expect(engine.listCalls).toEqual([]);
  });

  it('reports permission denied when the docker socket is not accessible', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const { exec } = createExec((args) => {
      if (args[0] === 'info') {
        throw execError(
          'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock',
          { stderr: 'Got permission denied while trying to connect to the Docker daemon socket' },
        );
      }
      return undefined;
    });
    const engine = makeEmptyEngine();
    const service = createDockerService({ config, exec, docker: engine.engine });
    const result = await service.environment();
    expect(result).toMatchObject({
      dockerInstalled: true,
      daemonRunning: false,
      composeAvailable: true,
      permissionDenied: true,
    });
    expect(result.message).toContain('权限');
    expect(result.message).toContain('docker 组');
    const status = await service.status();
    expect(status.gitea.state).toBe('missing');
    expect(engine.listCalls).toEqual([]);

    const error = await captureDockerError(service.up());
    expect(error.code).toBe('DOCKER_PERMISSION_DENIED');
    expect(error.hint).toContain('docker 组');
    expect(error.message).toContain('权限');
  });

  it('reports a missing Compose plugin while still seeing Docker and the daemon', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const { exec } = createExec((args) => {
      if (args[0] === 'compose' && args[1] === 'version') {
        throw execError("docker: 'compose' is not a docker command.", {
          exitCode: 1,
          stderr: "docker: 'compose' is not a docker command.",
        });
      }
      return undefined;
    });
    const service = createDockerService({
      config,
      exec,
      docker: makeEmptyEngine().engine,
    });
    const result = await service.environment();
    expect(result).toMatchObject({
      dockerInstalled: true,
      daemonRunning: true,
      composeAvailable: false,
      permissionDenied: false,
      dockerVersion: '27.1.1',
      composeVersion: null,
    });
    expect(result.message).toContain('Compose');
    const error = await captureDockerError(service.up());
    expect(error.code).toBe('DOCKER_COMPOSE_MISSING');
    expect(error.hint).toContain('Compose');
  });
});

describe('DockerService.status', () => {
  it('maps running/healthy containers found by compose labels via dockerode', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const project = 'devdock-status';
    const env = { DEVDOCK_COMPOSE_PROJECT: project };
    const running = makeRunningEngine(project);
    const { exec } = createExec();
    const service = createDockerService({
      config,
      exec,
      env,
      docker: running.engine,
    });
    const status = await service.status();
    expect(status.environment).toMatchObject({
      dockerInstalled: true,
      daemonRunning: true,
      composeAvailable: true,
      permissionDenied: false,
      message: null,
    });
    expect(status.projectName).toBe(project);
    expect(status.dockerJobs).toBe(true);
    expect(status.endpoints).toEqual(getDockerEndpoints(config));
    expect(status.gitea).toEqual({
      service: 'gitea',
      state: 'running',
      health: 'healthy',
      statusText: 'Up 8 seconds (healthy)',
      image: 'gitea/gitea:1.26',
      containerId: 'gitea-container',
      startedAt: '2026-01-01T00:00:00Z',
      exitCode: 0,
    });
    expect(status.runner).toEqual({
      service: 'runner',
      state: 'running',
      health: 'none',
      statusText: 'Up 1 second',
      image: 'gitea/act_runner:latest',
      containerId: 'runner-container',
      startedAt: '2026-01-01T00:00:01Z',
      exitCode: 0,
    });
    expect(running.listCalls).toEqual([
      { all: true, filters: { label: [`com.docker.compose.project=${project}`] } },
    ]);
    // Other-project and non-compose containers are ignored.
    expect([...running.inspectCalls].sort()).toEqual(['gitea-container', 'runner-container']);
  });

  it('ignores the private postgres container when mapping gitea/runner status', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { database: { type: 'postgres', password: POSTGRES_PASSWORD } },
    });
    const project = 'devdock-status';
    const env = { DEVDOCK_COMPOSE_PROJECT: project };
    const running = makeRunningEngine(project, { postgres: true });
    const { exec } = createExec();
    const service = createDockerService({ config, exec, env, docker: running.engine });
    const status = await service.status();
    expect(status.gitea.containerId).toBe('gitea-container');
    expect(status.runner.containerId).toBe('runner-container');
    // The postgres container is present in listContainers but never inspected or mapped.
    expect([...running.inspectCalls].sort()).toEqual(['gitea-container', 'runner-container']);
    expect(JSON.stringify(status)).not.toContain('postgres-container');
    expect(JSON.stringify(status)).not.toContain(POSTGRES_PASSWORD);
  });

  it('maps exited/unhealthy containers and missing containers', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const project = 'devdock-status';
    const env = { DEVDOCK_COMPOSE_PROJECT: project };
    const engine = {
      listContainers(): Promise<unknown[]> {
        return Promise.resolve([
          {
            Id: 'gitea-old',
            State: 'exited',
            Status: 'Exited (137) 2 minutes ago',
            Image: 'gitea/gitea:1.26',
            Labels: {
              'com.docker.compose.project': project,
              'com.docker.compose.service': 'gitea',
            },
          },
        ]);
      },
      getContainer(id: string) {
        return {
          inspect(): Promise<unknown> {
            return Promise.resolve({
              Id: id,
              State: {
                Status: 'exited',
                ExitCode: 137,
                StartedAt: '2026-01-01T00:00:00Z',
                Health: { Status: 'unhealthy' },
              },
              Config: { Image: 'gitea/gitea:1.26' },
            });
          },
        };
      },
    };
    const { exec } = createExec();
    const service = createDockerService({ config, exec, env, docker: engine });
    const status = await service.status();
    expect(status.gitea).toEqual({
      service: 'gitea',
      state: 'exited',
      health: 'unhealthy',
      statusText: 'Exited (137) 2 minutes ago',
      image: 'gitea/gitea:1.26',
      containerId: 'gitea-old',
      startedAt: '2026-01-01T00:00:00Z',
      exitCode: 137,
    });
    expect(status.runner).toMatchObject({
      service: 'runner',
      state: 'missing',
      health: 'none',
      statusText: '未创建',
      image: config.runner.image,
      containerId: null,
      startedAt: null,
      exitCode: null,
    });
  });

  it('falls back to summary fields with health unknown when inspect fails', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const project = 'devdock-status';
    const env = { DEVDOCK_COMPOSE_PROJECT: project };
    const engine = {
      listContainers(): Promise<unknown[]> {
        return Promise.resolve([
          {
            Id: 'gitea-summary',
            State: 'running',
            Status: 'Up 1 second',
            Image: 'gitea/gitea:custom',
            Labels: {
              'com.docker.compose.project': project,
              'com.docker.compose.service': 'gitea',
            },
          },
        ]);
      },
      getContainer(): { inspect(): Promise<unknown> } {
        return {
          inspect(): Promise<unknown> {
            return Promise.reject(new Error('socket hang up'));
          },
        };
      },
    };
    const { exec } = createExec();
    const service = createDockerService({ config, exec, env, docker: engine });
    const status = await service.status();
    expect(status.gitea).toEqual({
      service: 'gitea',
      state: 'running',
      health: 'unknown',
      statusText: 'Up 1 second',
      image: 'gitea/gitea:custom',
      containerId: 'gitea-summary',
      startedAt: null,
      exitCode: null,
    });
    expect(status.runner.state).toBe('missing');
  });

  it('does not throw when the dockerode engine fails to list containers', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const engine = {
      listContainers(): Promise<unknown[]> {
        return Promise.reject(new Error('socket hang up'));
      },
      getContainer(): { inspect(): Promise<unknown> } {
        return {
          inspect(): Promise<unknown> {
            return Promise.reject(new Error('socket hang up'));
          },
        };
      },
    };
    const { exec } = createExec();
    const service = createDockerService({ config, exec, docker: engine });
    const status = await service.status();
    expect(status.environment.daemonRunning).toBe(true);
    expect(status.gitea.state).toBe('missing');
    expect(status.runner.state).toBe('missing');
    expect(status.projectName).toBe('devdock');
  });
});

describe('DockerService.waitForGitea', () => {
  function makeWaiter(fakeFetch: FakeFetch): {
    service: ReturnType<typeof createDockerService>;
    sleeps: number[];
    getClock: () => number;
  } {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { webPort: 3777, sshPort: 2322 },
    });
    const { exec } = createExec();
    const sleeps: number[] = [];
    let clock = 0;
    const service = createDockerService({
      config,
      exec,
      fetch: fakeFetch.toFetch(),
      sleep: (ms) => {
        sleeps.push(ms);
        clock += ms;
        return Promise.resolve();
      },
      now: () => clock,
    });
    return { service, sleeps, getClock: () => clock };
  }

  it('polls 127.0.0.1:<webPort>/api/healthz and returns on the first 2xx response', async () => {
    const fakeFetch = new FakeFetch();
    const { service, sleeps } = makeWaiter(fakeFetch);
    await service.waitForGitea(5000);
    expect(sleeps).toEqual([]);
    const calls = fakeFetch.healthCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:3777/api/healthz');
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.headers.get('accept')).toBe('application/json');
  });

  it('retries failed responses/network errors with sleep until the health endpoint is ready', async () => {
    const fakeFetch = new FakeFetch();
    fakeFetch.healthStatuses = [503, 'throw', 200];
    const { service, sleeps, getClock } = makeWaiter(fakeFetch);
    await service.waitForGitea(5000);
    expect(fakeFetch.healthCalls()).toHaveLength(3);
    expect(sleeps).toEqual([1000, 1000]);
    expect(getClock()).toBe(2000);
  });

  it('throws GITEA_NOT_READY with a 504 status, hint and last error after the timeout', async () => {
    const fakeFetch = new FakeFetch();
    fakeFetch.healthStatuses = [503];
    const { service, sleeps } = makeWaiter(fakeFetch);
    const error = await captureDockerError(service.waitForGitea(2500));
    expect(error.status).toBe(504);
    expect(error.code).toBe('GITEA_NOT_READY');
    expect(error.message).toContain('超时');
    expect(error.hint).toContain('devdock logs gitea');
    expect(error.hint).toContain('3777');
    expect(error.details).toMatchObject({
      url: 'http://127.0.0.1:3777/api/healthz',
      timeoutMs: 2500,
      lastError: 'HTTP 503',
    });
    expect(fakeFetch.healthCalls()).toHaveLength(3);
    expect(sleeps).toEqual([1000, 1000]);
  });

  it('reports the last network error when the endpoint is unreachable', async () => {
    const fakeFetch = new FakeFetch();
    fakeFetch.healthStatuses = ['throw'];
    const { service } = makeWaiter(fakeFetch);
    const error = await captureDockerError(service.waitForGitea(1500));
    expect(error.code).toBe('GITEA_NOT_READY');
    expect(error.details).toMatchObject({ lastError: 'connect ECONNREFUSED 127.0.0.1' });
    expect(fakeFetch.healthCalls()).toHaveLength(2);
  });
});

describe('DockerService.ensureAdmin', () => {
  it('creates the admin first and falls back to change-password when the user already exists', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const env = { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT };
    let created = false;
    const { exec, calls } = createExec((args) => {
      if (args.includes('admin') && args.includes('create')) {
        if (!created) {
          created = true;
          return ok('created admin user');
        }
        throw execError('user already exists', {
          exitCode: 1,
          stdout: 'CreateUser: user already exists',
        });
      }
      if (args.includes('admin') && args.includes('change-password')) {
        return ok('changed password');
      }
      return undefined;
    });
    const service = createDockerService({ config, exec, env });
    await service.ensureAdmin();
    await service.ensureAdmin();
    const admins = calls.filter((call) => call.args.includes('admin'));
    expect(admins).toHaveLength(3);
    expect(admins.map((call) => composeSubcommand(call)[8])).toEqual([
      'create',
      'create',
      'change-password',
    ]);

    const createArgs = [
      'exec',
      '-T',
      '-u',
      'git',
      'gitea',
      'gitea',
      'admin',
      'user',
      'create',
      '--username',
      ADMIN_USERNAME,
      '--password',
      ADMIN_PASSWORD,
      '--email',
      ADMIN_EMAIL,
      '--admin',
      '--must-change-password=false',
    ];
    expect(composeSubcommand(admins[0]!)).toEqual(createArgs);
    expect(composeSubcommand(admins[1]!)).toEqual(createArgs);
    expect(composeSubcommand(admins[2]!)).toEqual([
      'exec',
      '-T',
      '-u',
      'git',
      'gitea',
      'gitea',
      'admin',
      'user',
      'change-password',
      '--username',
      ADMIN_USERNAME,
      '--password',
      ADMIN_PASSWORD,
      '--must-change-password=false',
    ]);
    for (const call of admins) {
      expect(call.cmd).toBe('docker');
      expect(call.args.slice(0, 5)).toEqual([
        'compose',
        '-f',
        getComposeFilePath(config),
        '-p',
        TEST_PROJECT,
      ]);
      expect(call.opts?.env).toBe(env);
    }
  });

  it('raises a redacted GITEA_ADMIN_FAILED error when create fails for a reason other than an existing user', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    const { exec, calls } = createExec((args) => {
      if (args.includes('admin')) {
        throw execError('database is locked', {
          exitCode: 1,
          stderr: `failed password=${ADMIN_PASSWORD} token=${CONFIGURED_RUNNER_TOKEN} api=${API_TOKEN}`,
        });
      }
      return undefined;
    });
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
    });
    const error = await captureDockerError(service.ensureAdmin());
    expect(error.code).toBe('GITEA_ADMIN_FAILED');
    expect(error.message).toContain('创建');
    expect(error.hint).toContain('gitea');
    const text = errorLeakText(error);
    expectNoSecrets(text, [ADMIN_PASSWORD, CONFIGURED_RUNNER_TOKEN, API_TOKEN]);
    expect(text).toContain('***');
    // Only the create attempt ran; change-password is not attempted.
    const admins = calls.filter((call) => call.args.includes('admin'));
    expect(admins).toHaveLength(1);
    expect(composeSubcommand(admins[0]!)[8]).toBe('create');
  });

  it('raises a redacted error when change-password fails', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const { exec, calls } = createExec((args) => {
      if (args.includes('admin') && args.includes('create')) {
        throw execError('user already exists', { exitCode: 1, stderr: 'user already exists' });
      }
      if (args.includes('admin') && args.includes('change-password')) {
        throw execError('cannot update password', {
          exitCode: 1,
          stderr: `failed ${ADMIN_PASSWORD} ${API_TOKEN}`,
        });
      }
      return undefined;
    });
    const service = createDockerService({ config, exec });
    const error = await captureDockerError(service.ensureAdmin());
    expect(error.code).toBe('GITEA_ADMIN_FAILED');
    expect(error.message).toContain('更新');
    const text = errorLeakText(error);
    expectNoSecrets(text, [ADMIN_PASSWORD, API_TOKEN]);
    expect(text).toContain('***');
    expect(calls.filter((call) => call.args.includes('admin'))).toHaveLength(2);
  });

  it('redacts the postgres password from admin failures in postgres mode', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { database: { type: 'postgres', password: POSTGRES_PASSWORD } },
    });
    const { exec } = createExec((args) => {
      if (args.includes('admin')) {
        throw execError('database is locked', {
          exitCode: 1,
          stderr: `could not connect: POSTGRES_PASSWORD=${POSTGRES_PASSWORD} password=${ADMIN_PASSWORD} api=${API_TOKEN}`,
        });
      }
      return undefined;
    });
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
    });
    const error = await captureDockerError(service.ensureAdmin());
    expect(error.code).toBe('GITEA_ADMIN_FAILED');
    const text = errorLeakText(error);
    expectNoSecrets(text, [POSTGRES_PASSWORD, ADMIN_PASSWORD, API_TOKEN]);
    expect(text).toContain('***');
  });

  it('fails with GITEA_ADMIN_MISSING without running docker when no admin is configured', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { deploy: false, admin: undefined },
      runner: { deploy: false },
    });
    const { exec, calls } = createExec();
    const service = createDockerService({ config, exec });
    const error = await captureDockerError(service.ensureAdmin());
    expect(error.code).toBe('GITEA_ADMIN_MISSING');
    expect(error.hint).toContain('gitea.admin');
    expect(calls).toEqual([]);
  });
});

describe('DockerService.ensureRunnerToken', () => {
  it('returns the configured registration token without any network call', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    const fakeFetch = new FakeFetch();
    const { exec, calls } = createExec();
    const service = createDockerService({
      config,
      exec,
      fetch: fakeFetch.toFetch(),
    });
    await expect(service.ensureRunnerToken()).resolves.toBe(CONFIGURED_RUNNER_TOKEN);
    expect(fakeFetch.calls).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('fails with RUNNER_TOKEN_MISSING when auto-generation is disabled and no token is configured', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { deploy: false, admin: undefined },
      runner: { deploy: false, autoGenerateToken: false },
    });
    const fakeFetch = new FakeFetch();
    const { exec } = createExec();
    const service = createDockerService({ config, exec, fetch: fakeFetch.toFetch() });
    const error = await captureDockerError(service.ensureRunnerToken());
    expect(error.code).toBe('RUNNER_TOKEN_MISSING');
    expect(error.message).toContain('autoGenerateToken');
    expect(error.hint).toContain('runner.registrationToken');
    expect(fakeFetch.calls).toEqual([]);
  });

  it('POSTs the admin API with JSON headers and Basic auth, caches the token and clears it on down()', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { bindHost: '0.0.0.0', webPort: 3999 },
    });
    const env = { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT };
    const fakeFetch = new FakeFetch();
    const { exec, calls } = createExec();
    const service = createDockerService({
      config,
      exec,
      env,
      fetch: fakeFetch.toFetch(),
    });
    await expect(service.ensureRunnerToken()).resolves.toBe(GENERATED_RUNNER_TOKEN);
    await expect(service.ensureRunnerToken()).resolves.toBe(GENERATED_RUNNER_TOKEN);
    expect(fakeFetch.tokenCalls()).toHaveLength(1);
    const tokenCall = fakeFetch.tokenCalls()[0]!;
    expect(tokenCall.url).toBe(
      'http://127.0.0.1:3999/api/v1/admin/actions/runners/registration-token',
    );
    expect(tokenCall.method).toBe('POST');
    expect(tokenCall.headers.get('content-type')).toBe('application/json');
    expect(tokenCall.headers.get('accept')).toBe('application/json');
    expect(tokenCall.headers.get('authorization')).toBe(
      `Basic ${Buffer.from(`${ADMIN_USERNAME}:${ADMIN_PASSWORD}`, 'utf8').toString('base64')}`,
    );
    expect(calls).toEqual([]);

    // down() without a compose file is a no-op but clears the cached token.
    await service.down();
    expect(calls).toEqual([]);
    await expect(service.ensureRunnerToken()).resolves.toBe(GENERATED_RUNNER_TOKEN);
    expect(fakeFetch.tokenCalls()).toHaveLength(2);
  });

  it('maps non-2xx responses to RUNNER_TOKEN_FAILED with a manual-action hint and no credential leak', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const fakeFetch = new FakeFetch();
    fakeFetch.tokenResponse = () =>
      new Response('Unauthorized', { status: 401, headers: { 'content-type': 'text/plain' } });
    const { exec } = createExec();
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
      fetch: fakeFetch.toFetch(),
    });
    const error = await captureDockerError(service.ensureRunnerToken());
    expect(error.code).toBe('RUNNER_TOKEN_FAILED');
    expect(error.message).toContain('HTTP 401');
    expect(error.hint).toContain('Gitea');
    expect(error.hint).toContain('runner.registrationToken');
    expect(error.details).toMatchObject({ status: 401 });
    const text = errorLeakText(error);
    expectNoSecrets(text, [
      ADMIN_PASSWORD,
      API_TOKEN,
      Buffer.from(`${ADMIN_USERNAME}:${ADMIN_PASSWORD}`, 'utf8').toString('base64'),
    ]);
    // Even the failed request carried the documented headers.
    const tokenCall = fakeFetch.tokenCalls()[0]!;
    expect(tokenCall.headers.get('content-type')).toBe('application/json');
    expect(tokenCall.headers.get('authorization')).toContain('Basic ');
  });

  it('maps network failures, invalid JSON and missing token fields to RUNNER_TOKEN_FAILED', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const { exec } = createExec();
    const cases: Array<{ mock: () => Response; expectedMessage?: string }> = [
      {
        mock: () => {
          throw new Error('connect ECONNREFUSED 127.0.0.1:3000');
        },
        expectedMessage: '无法连接',
      },
      {
        mock: () =>
          new Response('not json', { status: 200, headers: { 'content-type': 'text/plain' } }),
        expectedMessage: '解析',
      },
      {
        mock: () =>
          new Response(JSON.stringify({}), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        expectedMessage: 'token',
      },
      {
        mock: () =>
          new Response(JSON.stringify({ token: '   ' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        expectedMessage: 'token',
      },
    ];
    for (const testCase of cases) {
      const fakeFetch = new FakeFetch();
      fakeFetch.tokenResponse = testCase.mock;
      const service = createDockerService({
        config,
        exec,
        env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
        fetch: fakeFetch.toFetch(),
      });
      const error = await captureDockerError(service.ensureRunnerToken());
      expect(error.code).toBe('RUNNER_TOKEN_FAILED');
      expect(error.hint).toContain('runner.registrationToken');
      if (testCase.expectedMessage !== undefined) {
        expect(error.message).toContain(testCase.expectedMessage);
      }
      expectNoSecrets(errorLeakText(error), [ADMIN_PASSWORD, API_TOKEN]);
      expect(fakeFetch.tokenCalls()).toHaveLength(1);
    }
  });

  it('fails with a manual-action hint when no admin account is configured', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { deploy: false, admin: undefined },
      runner: { deploy: false },
    });
    const fakeFetch = new FakeFetch();
    const { exec } = createExec();
    const service = createDockerService({ config, exec, fetch: fakeFetch.toFetch() });
    const error = await captureDockerError(service.ensureRunnerToken());
    expect(error.code).toBe('RUNNER_TOKEN_FAILED');
    expect(error.message).toContain('管理员');
    expect(error.hint).toContain('runner.registrationToken');
    expect(fakeFetch.calls).toEqual([]);
  });
});

describe('DockerService.down', () => {
  it('is a no-op without a compose file and does not invoke docker', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const { exec, calls } = createExec();
    const service = createDockerService({ config, exec });
    await service.down();
    await service.down({ removeVolumes: true });
    expect(calls).toEqual([]);
  });

  it('runs compose down, keeping volumes by default and passing --volumes only when requested', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const composePath = writeComposePlaceholder(config);
    const env = { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT };
    const { exec, calls } = createExec();
    const service = createDockerService({ config, exec, env });
    await service.down();
    let downs = composeCalls(calls).filter((call) => composeSubcommand(call)[0] === 'down');
    expect(downs).toHaveLength(1);
    expect(downs[0]!.args.slice(0, 5)).toEqual(['compose', '-f', composePath, '-p', TEST_PROJECT]);
    expect(composeSubcommand(downs[0]!)).toEqual(['down', '--remove-orphans']);
    expect(composeSubcommand(downs[0]!)).not.toContain('--volumes');

    await service.down({ removeVolumes: true });
    downs = composeCalls(calls).filter((call) => composeSubcommand(call)[0] === 'down');
    expect(downs).toHaveLength(2);
    expect(composeSubcommand(downs[1]!)).toEqual(['down', '--remove-orphans', '--volumes']);
  });

  it('fails with DockerError when the docker command is unavailable and a compose file exists', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    writeComposePlaceholder(config);
    const { exec, calls } = createExec(() => {
      throw execError('spawn docker ENOENT', { code: 'ENOENT' });
    });
    const service = createDockerService({ config, exec });
    const error = await captureDockerError(service.down());
    expect(error.code).toBe('DOCKER_NOT_INSTALLED');
    expect(error.hint).toContain('安装');
    expect(composeCalls(calls)).toEqual([]);
  });

  it('redacts secrets from compose down failures', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    writeComposePlaceholder(config);
    const { exec } = createExec((args) => {
      if (args[0] === 'compose' && args.includes('down')) {
        throw execError('compose down failed', {
          exitCode: 1,
          stderr: `permission denied ${ADMIN_PASSWORD} ${CONFIGURED_RUNNER_TOKEN} ${API_TOKEN}`,
        });
      }
      return undefined;
    });
    const service = createDockerService({ config, exec });
    const error = await captureDockerError(service.down());
    expect(error.code).toBe('DOCKER_COMPOSE_FAILED');
    expect(error.message).toContain('停止 devdock 服务失败');
    expect(error.hint).toContain('docker 组');
    const text = errorLeakText(error);
    expectNoSecrets(text, [ADMIN_PASSWORD, CONFIGURED_RUNNER_TOKEN, API_TOKEN]);
    expect(text).toContain('***');
  });

  it('lets compose down remove the private postgres service and removes its volume only with --volumes', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { database: { type: 'postgres', password: POSTGRES_PASSWORD } },
      runner: { deploy: false },
    });
    const composePath = writeComposePlaceholder(config, renderComposeFile(config));
    const compose = parseYaml(readFileSync(composePath, 'utf8')) as {
      services?: Record<string, unknown>;
      volumes?: Record<string, unknown>;
    };
    // The compose file itself declares postgres + postgres_data, so `docker compose down`
    // (and `down --volumes`) covers both the container and its named volume.
    expect(Object.keys(compose.services ?? {}).sort()).toEqual(['gitea', 'postgres']);
    expect(Object.keys(compose.volumes ?? {}).sort()).toEqual(['gitea_data', 'postgres_data']);

    const env = { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT };
    const { exec, calls } = createExec();
    const service = createDockerService({ config, exec, env });
    await service.down();
    await service.down({ removeVolumes: true });
    const downs = composeCalls(calls).filter((call) => composeSubcommand(call)[0] === 'down');
    // Without --volumes the postgres_data volume survives; with it compose removes it.
    expect(downs.map((call) => composeSubcommand(call))).toEqual([
      ['down', '--remove-orphans'],
      ['down', '--remove-orphans', '--volumes'],
    ]);
    for (const call of downs) {
      expect(call.args.slice(0, 5)).toEqual(['compose', '-f', composePath, '-p', TEST_PROJECT]);
    }
  });

  it('redacts the postgres password from compose down and log failures', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { database: { type: 'postgres', password: POSTGRES_PASSWORD } },
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    writeComposePlaceholder(config);
    const { exec } = createExec((args) => {
      if (args[0] === 'compose' && (args.includes('down') || args.includes('logs'))) {
        throw execError('compose failed', {
          exitCode: 1,
          stderr: `permission denied POSTGRES_PASSWORD=${POSTGRES_PASSWORD} password=${ADMIN_PASSWORD} token=${CONFIGURED_RUNNER_TOKEN} api=${API_TOKEN}`,
        });
      }
      return undefined;
    });
    const service = createDockerService({ config, exec });

    const downError = await captureDockerError(service.down());
    expect(downError.code).toBe('DOCKER_COMPOSE_FAILED');
    const downText = errorLeakText(downError);
    expectNoSecrets(downText, [
      POSTGRES_PASSWORD,
      ADMIN_PASSWORD,
      CONFIGURED_RUNNER_TOKEN,
      API_TOKEN,
    ]);
    expect(downText).toContain('***');

    const logError = await captureDockerError(service.logs('gitea'));
    expect(logError.code).toBe('DOCKER_COMPOSE_FAILED');
    const logText = errorLeakText(logError);
    expectNoSecrets(logText, [
      POSTGRES_PASSWORD,
      ADMIN_PASSWORD,
      CONFIGURED_RUNNER_TOKEN,
      API_TOKEN,
    ]);
    expect(logText).toContain('***');
  });
});

describe('DockerService.restart', () => {
  it('restarts all services or only the requested ones (deduplicated)', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    writeComposePlaceholder(config);
    const env = { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT };
    const { exec, calls } = createExec();
    const service = createDockerService({ config, exec, env });

    await service.restart();
    await service.restart(['gitea']);
    await service.restart(['runner', 'gitea', 'runner']);
    await service.restart([]);

    const restarts = composeCalls(calls).filter((call) => composeSubcommand(call)[0] === 'restart');
    expect(restarts.map((call) => composeSubcommand(call))).toEqual([
      ['restart'],
      ['restart', 'gitea'],
      ['restart', 'runner', 'gitea'],
      ['restart'],
    ]);
    for (const call of restarts) {
      expect(call.args.slice(0, 5)).toEqual([
        'compose',
        '-f',
        getComposeFilePath(config),
        '-p',
        TEST_PROJECT,
      ]);
      expect(call.opts?.env).toBe(env);
    }
  });

  it('rejects restarting the runner when runner.deploy is false', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      runner: { deploy: false },
    });
    writeComposePlaceholder(config);
    const { exec, calls } = createExec();
    const service = createDockerService({ config, exec });
    const error = await captureDockerError(service.restart(['runner']));
    expect(error.code).toBe('DOCKER_SERVICE_DISABLED');
    expect(error.hint).toContain('runner.deploy');
    expect(calls).toEqual([]);
  });

  it('fails with DOCKER_NOT_DEPLOYED when no compose file exists', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const { exec, calls } = createExec();
    const service = createDockerService({ config, exec });
    const error = await captureDockerError(service.restart());
    expect(error.code).toBe('DOCKER_NOT_DEPLOYED');
    expect(error.hint).toContain('devdock up');
    expect(calls).toEqual([]);
  });
});

describe('DockerService.logs', () => {
  it('returns compose logs with a plain-text tail and clamps the tail argument', async () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const composePath = writeComposePlaceholder(config);
    const env = { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT };
    const { exec, calls } = createExec((args) => {
      if (args[0] === 'compose' && args.includes('logs')) {
        return ok('line one\nline two\n', 'warning: ignored stderr');
      }
      return undefined;
    });
    const service = createDockerService({ config, exec, env });
    await expect(service.logs('gitea')).resolves.toBe('line one\nline two\n');
    await service.logs('runner', 250);
    await service.logs('gitea', 0);
    await service.logs('gitea', 99999);
    await service.logs('gitea', Number.NaN);

    const logCalls = composeCalls(calls).filter((call) => composeSubcommand(call)[0] === 'logs');
    expect(logCalls.map((call) => composeSubcommand(call))).toEqual([
      ['logs', '--no-color', '--tail', '100', 'gitea'],
      ['logs', '--no-color', '--tail', '250', 'runner'],
      ['logs', '--no-color', '--tail', '1', 'gitea'],
      ['logs', '--no-color', '--tail', '2000', 'gitea'],
      ['logs', '--no-color', '--tail', '100', 'gitea'],
    ]);
    for (const call of logCalls) {
      expect(call.args.slice(0, 5)).toEqual(['compose', '-f', composePath, '-p', TEST_PROJECT]);
      expect(call.opts?.env).toBe(env);
    }
  });

  it('redacts secrets from gitea/runner log output in postgres mode', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { database: { type: 'postgres', password: POSTGRES_PASSWORD } },
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    writeComposePlaceholder(config);
    const { exec, calls } = createExec((args) => {
      if (args[0] === 'compose' && args.includes('logs')) {
        return ok(
          `line one ${POSTGRES_PASSWORD}\nline two ${ADMIN_PASSWORD} ${CONFIGURED_RUNNER_TOKEN} ${API_TOKEN}\n`,
        );
      }
      return undefined;
    });
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
    });
    const output = await service.logs('gitea', 30);
    expect(output).toContain('line one ***');
    expect(output).toContain('line two *** *** ***');
    expectNoSecrets(output, [
      POSTGRES_PASSWORD,
      ADMIN_PASSWORD,
      CONFIGURED_RUNNER_TOKEN,
      API_TOKEN,
    ]);
    // Only gitea/runner are log targets; postgres is never passed to `compose logs`.
    const logCalls = composeCalls(calls).filter((call) => composeSubcommand(call)[0] === 'logs');
    expect(logCalls.map((call) => composeSubcommand(call))).toEqual([
      ['logs', '--no-color', '--tail', '30', 'gitea'],
    ]);
  });

  it('rejects runner logs when the runner is not deployed and requires an existing compose file', async () => {
    const disabledConfig = makeDockerConfig({
      dataDir: makeTempDir(),
      runner: { deploy: false },
    });
    writeComposePlaceholder(disabledConfig);
    const first = createExec();
    const disabledService = createDockerService({ config: disabledConfig, exec: first.exec });
    const runnerError = await captureDockerError(disabledService.logs('runner'));
    expect(runnerError.code).toBe('DOCKER_SERVICE_DISABLED');
    expect(first.calls).toEqual([]);

    const missingConfig = makeDockerConfig({ dataDir: makeTempDir() });
    const second = createExec();
    const missingService = createDockerService({ config: missingConfig, exec: second.exec });
    const missingError = await captureDockerError(missingService.logs('gitea'));
    expect(missingError.code).toBe('DOCKER_NOT_DEPLOYED');
    expect(second.calls).toEqual([]);
  });

  it('maps compose logs failures to DockerError and redacts secrets', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    writeComposePlaceholder(config);
    const { exec } = createExec((args) => {
      if (args[0] === 'compose' && args.includes('logs')) {
        throw execError('compose logs failed', {
          exitCode: 1,
          stderr: `permission denied ${ADMIN_PASSWORD} ${CONFIGURED_RUNNER_TOKEN} ${API_TOKEN}`,
        });
      }
      return undefined;
    });
    const service = createDockerService({ config, exec });
    const error = await captureDockerError(service.logs('gitea', 50));
    expect(error.code).toBe('DOCKER_COMPOSE_FAILED');
    expect(error.message).toContain('读取 gitea 日志失败');
    expect(error.hint).toContain('docker 组');
    const text = errorLeakText(error);
    expectNoSecrets(text, [ADMIN_PASSWORD, CONFIGURED_RUNNER_TOKEN, API_TOKEN]);
    expect(text).toContain('***');
    expect(error.details).toMatchObject({
      command: 'docker compose logs',
      exitCode: 1,
    });
  });
});

describe('DockerService construction helpers', () => {
  it('createDockerService returns a DockerService exposing endpoints and project name', () => {
    const config = makeDockerConfig({ dataDir: makeTempDir() });
    const service = createDockerService({
      config,
      exec: createExec().exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
      docker: makeEmptyEngine().engine,
    });
    expect(service.getEndpoints()).toEqual(getDockerEndpoints(config));
    expect(service.getProjectName()).toBe(TEST_PROJECT);
    expect(existsSync(getRunnerConfigPath(config))).toBe(false);
  });
});
