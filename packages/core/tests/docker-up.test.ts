import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  createDockerService,
  getComposeFilePath,
  getDockerEndpoints,
  getRunnerConfigPath,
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
  listenOnPort,
  makeDockerConfig,
  makeEmptyEngine,
  makeRunningEngine,
  makeTempDir,
  makeUpConfig,
  ok,
  type ExecCall,
} from './docker-fixtures.js';

interface ParsedComposeService {
  environment?: Record<string, string>;
  volumes?: string[];
  image?: string;
  ports?: string[];
  depends_on?: Record<string, { condition?: string }>;
  healthcheck?: { test?: string[] };
}

interface ParsedCompose {
  name?: string;
  services?: Record<string, ParsedComposeService>;
  networks?: Record<string, { name?: string }>;
  volumes?: Record<string, unknown>;
}

interface ParsedRunnerConfig {
  runner?: { file?: string };
  container?: { network?: string; docker_host?: string; valid_volumes?: string[] };
}

function parseCompose(text: string): ParsedCompose {
  return parseYaml(text) as ParsedCompose;
}

function adminCalls(calls: ExecCall[]): ExecCall[] {
  return composeCalls(calls).filter((call) => composeSubcommand(call).includes('admin'));
}

function upCalls(calls: ExecCall[]): ExecCall[] {
  return composeCalls(calls).filter((call) => composeSubcommand(call)[0] === 'up');
}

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

afterEach(async () => {
  await closeTestResources();
});

describe('DockerService.up happy path', () => {
  it('writes 0600 config, pulls missing images, starts gitea, ensures admin/token and writes the full compose', async () => {
    const upConfig = await makeUpConfig();
    const { webPort, sshPort } = upConfig.gitea;
    const env = { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT };
    const knownImages = new Set<string>([upConfig.runner.image]);
    const pulled: string[] = [];
    let adminCreated = false;
    const { exec, calls } = createExec((args) => {
      if (args[0] === 'image' && args[1] === 'inspect') {
        const image = args[2] ?? '';
        if (knownImages.has(image)) {
          return ok('[]');
        }
        throw execError(`Error response from daemon: No such image: ${image}`, {
          exitCode: 1,
          stderr: `Error: No such image: ${image}`,
        });
      }
      if (args[0] === 'pull') {
        const image = args[1] ?? '';
        pulled.push(image);
        knownImages.add(image);
        return ok(`pulled ${image}`);
      }
      if (args[0] === 'compose' && args.includes('admin') && args.includes('create')) {
        if (!adminCreated) {
          adminCreated = true;
          return ok('created admin user');
        }
        throw execError('user already exists', {
          exitCode: 1,
          stderr: 'CreateUser: user already exists',
        });
      }
      if (args[0] === 'compose' && args.includes('admin') && args.includes('change-password')) {
        return ok('changed password');
      }
      return undefined;
    });
    const running = makeRunningEngine(TEST_PROJECT);
    const fakeFetch = new FakeFetch();
    const sleeps: number[] = [];
    const service = createDockerService({
      config: upConfig,
      exec,
      env,
      docker: running.engine,
      fetch: fakeFetch.toFetch(),
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });

    const result = await service.up();
    const composePath = getComposeFilePath(upConfig);
    const runnerConfigPath = getRunnerConfigPath(upConfig);
    const composeText = readFileSync(composePath, 'utf8');
    const runnerText = readFileSync(runnerConfigPath, 'utf8');
    const compose = parseCompose(composeText);
    const runnerConfig = parseYaml(runnerText) as ParsedRunnerConfig;

    // Files: 0600, only expected names in the compose dir, no temp leftovers.
    expect(existsSync(composePath)).toBe(true);
    expect(existsSync(runnerConfigPath)).toBe(true);
    expect(statSync(composePath).mode & 0o777).toBe(0o600);
    expect(statSync(runnerConfigPath).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(composePath)).sort()).toEqual([
      'compose.yaml',
      'runner-config.yaml',
    ]);

    // Compose content reflects the injected project name and the generated token.
    expect(compose.name).toBe(TEST_PROJECT);
    expect(compose.networks).toEqual({ devdock: { name: `${TEST_PROJECT}_devdock` } });
    expect(Object.keys(compose.volumes ?? {}).sort()).toEqual(['gitea_data', 'runner_data']);
    expect(compose.services?.runner?.environment).toEqual({
      GITEA_INSTANCE_URL: 'http://gitea:3000',
      GITEA_RUNNER_REGISTRATION_TOKEN: GENERATED_RUNNER_TOKEN,
      GITEA_RUNNER_NAME: 'devdock-runner',
      GITEA_RUNNER_LABELS: 'ubuntu-latest:docker://node:20,local:host',
      CONFIG_FILE: '/config.yaml',
    });
    expect(compose.services?.runner?.volumes).toEqual([
      'runner_data:/data',
      './runner-config.yaml:/config.yaml:ro',
      '/var/run/docker.sock:/var/run/docker.sock',
    ]);
    expect(compose.services?.gitea?.environment?.['GITEA__server__ROOT_URL']).toBe(
      'http://localhost:8180/gitea/',
    );
    expect(runnerConfig.runner?.file).toBe('.runner');
    expect(runnerConfig.container).toMatchObject({
      network: `${TEST_PROJECT}_devdock`,
      docker_host: 'unix:///var/run/docker.sock',
    });
    expect(composeText).not.toContain(ADMIN_PASSWORD);
    expect(composeText).not.toContain(API_TOKEN);
    expect(runnerText).not.toContain(ADMIN_PASSWORD);
    expect(runnerText).not.toContain(GENERATED_RUNNER_TOKEN);

    // Images: gitea pulled because inspect failed; runner was already present.
    expect(pulled).toEqual([upConfig.gitea.image]);
    expect(knownImages.has(upConfig.runner.image)).toBe(true);

    // Compose up sequence: gitea first, full stack after admin/token.
    const ups = upCalls(calls);
    expect(ups).toHaveLength(2);
    expect(composeSubcommand(ups[0]!)).toEqual(['up', '-d', 'gitea']);
    expect(composeSubcommand(ups[1]!)).toEqual(['up', '-d', '--remove-orphans']);
    for (const call of ups) {
      expect(call.cmd).toBe('docker');
      expect(call.args.slice(0, 5)).toEqual(['compose', '-f', composePath, '-p', TEST_PROJECT]);
    }
    // Deterministic call order: start gitea before waiting/ensuring, final up after.
    const firstUpIndex = calls.findIndex(
      (call) =>
        call.args[0] === 'compose' && call.args.includes('up') && call.args.includes('gitea'),
    );
    const adminIndex = calls.findIndex((call) => call.args.includes('admin'));
    const finalUpIndex = calls.findIndex(
      (call) => call.args[0] === 'compose' && call.args.includes('--remove-orphans'),
    );
    expect(firstUpIndex).toBeGreaterThan(-1);
    expect(adminIndex).toBeGreaterThan(firstUpIndex);
    expect(finalUpIndex).toBeGreaterThan(adminIndex);
    const tokenFetchIndex = fakeFetch.calls.findIndex((call) => call.method === 'POST');
    expect(tokenFetchIndex).toBeGreaterThan(-1);

    // Admin create command, exactly as Gitea expects.
    const admin = adminCalls(calls);
    expect(admin).toHaveLength(1);
    expect(composeSubcommand(admin[0]!)).toEqual([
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
    ]);
    expect(admin[0]!.args.slice(0, 5)).toEqual(['compose', '-f', composePath, '-p', TEST_PROJECT]);

    // Gitea health polling and registration-token request.
    expect(fakeFetch.healthCalls()).toHaveLength(1);
    const healthCall = fakeFetch.healthCalls()[0]!;
    expect(healthCall.url).toBe(`http://127.0.0.1:${webPort}/api/healthz`);
    expect(healthCall.method).toBe('GET');
    const tokenCalls = fakeFetch.tokenCalls();
    expect(tokenCalls).toHaveLength(1);
    const tokenCall = tokenCalls[0]!;
    expect(tokenCall.url).toBe(
      `http://127.0.0.1:${webPort}/api/v1/admin/actions/runners/registration-token`,
    );
    expect(tokenCall.method).toBe('POST');
    expect(tokenCall.headers.get('content-type')).toBe('application/json');
    expect(tokenCall.headers.get('accept')).toBe('application/json');
    expect(tokenCall.headers.get('authorization')).toBe(
      `Basic ${Buffer.from(`${ADMIN_USERNAME}:${ADMIN_PASSWORD}`, 'utf8').toString('base64')}`,
    );
    expect(sleeps).toEqual([]);

    // Every docker CLI call received the injected env (for compose project resolution).
    for (const call of calls) {
      expect(call.cmd).toBe('docker');
      expect(call.opts?.env).toBe(env);
    }

    // Returned status + notes: no secrets, real container state.
    expect(result.status.projectName).toBe(TEST_PROJECT);
    expect(result.status.endpoints).toEqual(getDockerEndpoints(upConfig));
    expect(result.status.environment).toMatchObject({
      dockerInstalled: true,
      daemonRunning: true,
      composeAvailable: true,
      message: null,
    });
    expect(result.status.gitea).toMatchObject({
      service: 'gitea',
      state: 'running',
      health: 'healthy',
      containerId: 'gitea-container',
      startedAt: '2026-01-01T00:00:00Z',
      exitCode: 0,
    });
    expect(result.status.runner).toMatchObject({
      service: 'runner',
      state: 'running',
      containerId: 'runner-container',
    });
    expect(result.notes.length).toBeGreaterThan(0);
    expect(result.notes.every((note) => typeof note === 'string')).toBe(true);
    expectNoSecrets(result.notes.join('\n'), [ADMIN_PASSWORD, API_TOKEN, GENERATED_RUNNER_TOKEN]);
    expect(service.getProjectName()).toBe(TEST_PROJECT);
    expect(service.getEndpoints()).toEqual(getDockerEndpoints(upConfig));

    // Second up is idempotent: no new pull, cached token (no new token API call),
    // existing admin falls back to change-password. Even with the ports now
    // occupied (as by the running containers), the port check is skipped.
    expect(running.summaries.every((summary) => summary['State'] === 'running')).toBe(true);
    await listenOnPort(webPort);
    await listenOnPort(sshPort);
    const second = await service.up();
    expect(pulled).toEqual([upConfig.gitea.image]);
    expect(fakeFetch.tokenCalls()).toHaveLength(1);
    expect(fakeFetch.healthCalls()).toHaveLength(2);
    const adminsAfter = adminCalls(calls);
    expect(adminsAfter).toHaveLength(3);
    const change = adminsAfter[2]!;
    expect(composeSubcommand(change)).toEqual([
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
    expect(upCalls(calls)).toHaveLength(4);
    expect(second.notes.join('\n')).toContain('跳过端口占用检查');
    expectNoSecrets(second.notes.join('\n'), [ADMIN_PASSWORD, API_TOKEN, GENERATED_RUNNER_TOKEN]);
    expect(
      parseCompose(readFileSync(composePath, 'utf8')).services?.runner?.environment?.[
        'GITEA_RUNNER_REGISTRATION_TOKEN'
      ],
    ).toBe(GENERATED_RUNNER_TOKEN);
    expect(statSync(composePath).mode & 0o777).toBe(0o600);
    expect(statSync(runnerConfigPath).mode & 0o777).toBe(0o600);
  });

  it('uses a configured registration token without calling the token API', async () => {
    const config = await makeUpConfig({
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    const { exec, calls } = createExec();
    const fakeFetch = new FakeFetch();
    const engine = makeEmptyEngine();
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
      docker: engine.engine,
      fetch: fakeFetch.toFetch(),
      sleep: () => Promise.resolve(),
    });
    const result = await service.up();
    expect(fakeFetch.tokenCalls()).toEqual([]);
    expect(fakeFetch.healthCalls()).toHaveLength(1);
    const composeText = readFileSync(getComposeFilePath(config), 'utf8');
    expect(
      parseCompose(composeText).services?.runner?.environment?.['GITEA_RUNNER_REGISTRATION_TOKEN'],
    ).toBe(CONFIGURED_RUNNER_TOKEN);
    expectNoSecrets(result.notes.join('\n'), [ADMIN_PASSWORD, API_TOKEN, CONFIGURED_RUNNER_TOKEN]);
    expect(upCalls(calls)).toHaveLength(2);
    // No token API call, but admin create + health check happened.
    expect(adminCalls(calls)).toHaveLength(1);
    expect(adminCalls(calls)[0]!.args).toContain('create');
  });

  it('deploys gitea only when runner.deploy is false (no runner image, no token API, no runner service)', async () => {
    const config = await makeUpConfig({ runner: { deploy: false } });
    const { exec, calls } = createExec();
    const fakeFetch = new FakeFetch();
    const engine = makeEmptyEngine();
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
      docker: engine.engine,
      fetch: fakeFetch.toFetch(),
      sleep: () => Promise.resolve(),
    });
    const result = await service.up();
    expect(fakeFetch.tokenCalls()).toEqual([]);
    const compose = parseCompose(readFileSync(getComposeFilePath(config), 'utf8'));
    expect(Object.keys(compose.services ?? {})).toEqual(['gitea']);
    expect(compose.services?.runner).toBeUndefined();
    expect(Object.keys(compose.volumes ?? {})).toEqual(['gitea_data']);
    // Runner image inspect never happens.
    const runnerInspect = calls.filter(
      (call) => call.args[0] === 'image' && call.args[2] === config.runner.image,
    );
    expect(runnerInspect).toEqual([]);
    expect(upCalls(calls)).toHaveLength(2);
    expect(adminCalls(calls)).toHaveLength(1);
    expect(result.notes.join('\n')).toContain('未启用 Runner');
    expectNoSecrets(result.notes.join('\n'), [ADMIN_PASSWORD, API_TOKEN]);
  });
});

describe('DockerService.up with postgres database', () => {
  it('pulls postgres, starts it through gitea depends_on, keeps it in the full compose and keeps secrets out of notes', async () => {
    const upConfig = await makeUpConfig({
      gitea: { database: { type: 'postgres', password: POSTGRES_PASSWORD } },
    });
    const env = { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT };
    const knownImages = new Set<string>([upConfig.runner.image]);
    const pulled: string[] = [];
    const { exec, calls } = createExec((args) => {
      if (args[0] === 'image' && args[1] === 'inspect') {
        const image = args[2] ?? '';
        if (knownImages.has(image)) {
          return ok('[]');
        }
        throw execError(`Error response from daemon: No such image: ${image}`, {
          exitCode: 1,
          stderr: `Error: No such image: ${image}`,
        });
      }
      if (args[0] === 'pull') {
        const image = args[1] ?? '';
        pulled.push(image);
        knownImages.add(image);
        return ok(`pulled ${image}`);
      }
      if (args[0] === 'compose' && args.includes('admin') && args.includes('create')) {
        return ok('created admin user');
      }
      return undefined;
    });
    const running = makeRunningEngine(TEST_PROJECT, { postgres: true });
    const fakeFetch = new FakeFetch();
    const service = createDockerService({
      config: upConfig,
      exec,
      env,
      docker: running.engine,
      fetch: fakeFetch.toFetch(),
      sleep: () => Promise.resolve(),
    });

    const result = await service.up();
    const composePath = getComposeFilePath(upConfig);
    const composeText = readFileSync(composePath, 'utf8');
    const compose = parseCompose(composeText);

    // The missing postgres image is pulled next to gitea; the runner image was present.
    expect(pulled).toEqual([upConfig.gitea.image, 'postgres:16-alpine']);
    expect(pulled).not.toContain(upConfig.runner.image);

    // Compose on disk: postgres service + volume + gitea dependency, no host port.
    expect(Object.keys(compose.services ?? {}).sort()).toEqual(['gitea', 'postgres', 'runner']);
    expect(Object.keys(compose.volumes ?? {}).sort()).toEqual([
      'gitea_data',
      'postgres_data',
      'runner_data',
    ]);
    const gitea = compose.services?.gitea;
    expect(gitea?.environment).toMatchObject({
      GITEA__database__DB_TYPE: 'postgres',
      GITEA__database__HOST: 'postgres:5432',
      GITEA__database__NAME: 'gitea',
      GITEA__database__USER: 'gitea',
      GITEA__database__PASSWD: POSTGRES_PASSWORD,
      GITEA__database__SSL_MODE: 'disable',
    });
    expect(gitea?.environment?.['GITEA__database__PATH']).toBeUndefined();
    expect(gitea?.depends_on).toEqual({ postgres: { condition: 'service_healthy' } });
    const postgres = compose.services?.postgres;
    expect(postgres?.image).toBe('postgres:16-alpine');
    expect(postgres?.environment).toEqual({
      POSTGRES_DB: 'gitea',
      POSTGRES_USER: 'gitea',
      POSTGRES_PASSWORD: POSTGRES_PASSWORD,
    });
    expect(postgres?.ports).toBeUndefined();
    expect(postgres?.volumes).toEqual(['postgres_data:/var/lib/postgresql/data']);
    expect(postgres?.healthcheck?.test).toEqual([
      'CMD',
      'pg_isready',
      '-U',
      'gitea',
      '-d',
      'gitea',
    ]);
    expect(composeText).not.toContain(ADMIN_PASSWORD);
    expect(composeText).not.toContain(API_TOKEN);
    expect(composeText).toContain(POSTGRES_PASSWORD);
    expect(statSync(composePath).mode & 0o777).toBe(0o600);

    // First up targets gitea only (compose starts its healthy postgres dependency);
    // there is no --no-deps, and the final full up keeps postgres as well.
    const ups = upCalls(calls);
    expect(ups).toHaveLength(2);
    expect(composeSubcommand(ups[0]!)).toEqual(['up', '-d', 'gitea']);
    expect(composeSubcommand(ups[1]!)).toEqual(['up', '-d', '--remove-orphans']);
    expect(calls.some((call) => call.args.includes('--no-deps'))).toBe(false);
    const firstUpIndex = calls.findIndex(
      (call) =>
        call.args[0] === 'compose' && call.args.includes('up') && call.args.includes('gitea'),
    );
    const adminIndex = calls.findIndex((call) => call.args.includes('admin'));
    const finalUpIndex = calls.findIndex(
      (call) => call.args[0] === 'compose' && call.args.includes('--remove-orphans'),
    );
    expect(firstUpIndex).toBeGreaterThan(-1);
    expect(adminIndex).toBeGreaterThan(firstUpIndex);
    expect(finalUpIndex).toBeGreaterThan(adminIndex);
    expect(fakeFetch.healthCalls()).toHaveLength(1);
    expect(adminCalls(calls)).toHaveLength(1);
    expect(adminCalls(calls)[0]!.args).toContain('create');

    // The postgres container is never mapped to gitea/runner in the returned status.
    expect(result.status.gitea.containerId).toBe('gitea-container');
    expect(result.status.runner.containerId).toBe('runner-container');
    expect([...running.inspectCalls].sort()).toEqual(['gitea-container', 'runner-container']);
    expect(result.notes.join('\n')).toContain('Postgres 已就绪');
    expect(result.notes.join('\n')).toContain('Postgres 镜像已就绪');
    expectNoSecrets(result.notes.join('\n'), [
      ADMIN_PASSWORD,
      API_TOKEN,
      GENERATED_RUNNER_TOKEN,
      POSTGRES_PASSWORD,
    ]);
  });

  it('redacts the postgres password from compose up and admin failures', async () => {
    const cases: Array<{ failOn: 'compose' | 'admin'; expectedCode: string }> = [
      { failOn: 'compose', expectedCode: 'DOCKER_COMPOSE_FAILED' },
      { failOn: 'admin', expectedCode: 'GITEA_ADMIN_FAILED' },
    ];
    for (const testCase of cases) {
      const config = await makeUpConfig({
        gitea: { database: { type: 'postgres', password: POSTGRES_PASSWORD } },
        runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
      });
      const { exec } = createExec((args) => {
        if (
          testCase.failOn === 'compose' &&
          args[0] === 'compose' &&
          args.includes('up') &&
          args.includes('gitea') &&
          !args.includes('--remove-orphans')
        ) {
          throw execError('compose failed', {
            exitCode: 1,
            stderr: `permission denied POSTGRES_PASSWORD=${POSTGRES_PASSWORD} password=${ADMIN_PASSWORD} token=${CONFIGURED_RUNNER_TOKEN} api=${API_TOKEN}`,
          });
        }
        if (testCase.failOn === 'admin' && args.includes('admin')) {
          throw execError('database is locked', {
            exitCode: 1,
            stderr: `could not connect POSTGRES_PASSWORD=${POSTGRES_PASSWORD} password=${ADMIN_PASSWORD}`,
          });
        }
        return undefined;
      });
      const service = createDockerService({
        config,
        exec,
        env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
        docker: makeEmptyEngine().engine,
        fetch: new FakeFetch().toFetch(),
        sleep: () => Promise.resolve(),
      });
      const error = await captureDockerError(service.up());
      expect(error.code).toBe(testCase.expectedCode);
      const text = errorLeakText(error);
      expectNoSecrets(text, [
        POSTGRES_PASSWORD,
        ADMIN_PASSWORD,
        CONFIGURED_RUNNER_TOKEN,
        API_TOKEN,
      ]);
      expect(text).toContain('***');
      // Errors never echo the generated compose file (where the password lives).
      expect(text).not.toContain('GITEA__database__PASSWD');
    }
  });
});

describe('DockerService.up failures', () => {
  it('refuses to run when gitea.deploy is false (before touching Docker)', async () => {
    const config = makeDockerConfig({
      dataDir: makeTempDir(),
      gitea: { deploy: false, admin: undefined },
      runner: { deploy: false },
    });
    const { exec, calls } = createExec();
    const service = createDockerService({ config, exec });
    const error = await captureDockerError(service.up());
    expect(error.status).toBe(503);
    expect(error.code).toBe('DOCKER_DEPLOY_DISABLED');
    expect(error.message.length).toBeGreaterThan(0);
    expect(error.hint).toContain('gitea.deploy');
    expect(calls).toEqual([]);
    expect(existsSync(getComposeFilePath(config))).toBe(false);
  });

  it('checks gitea ports before writing compose files or touching images/containers', async () => {
    const config = await makeUpConfig();
    const blocker = await listenOnPort(config.gitea.webPort);
    expect(blocker.listening).toBe(true);
    const { exec, calls } = createExec();
    const engine = makeEmptyEngine();
    const fakeFetch = new FakeFetch();
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
      docker: engine.engine,
      fetch: fakeFetch.toFetch(),
      sleep: () => Promise.resolve(),
    });
    const error = await captureDockerError(service.up());
    expect(error).toBeInstanceOf(DockerError);
    expect(error.status).toBe(409);
    expect(error.code).toBe('DOCKER_PORT_CONFLICT');
    expect(error.message).toContain(String(config.gitea.webPort));
    expect(error.hint).toContain('gitea.webPort');
    expect(error.details).toEqual({
      port: config.gitea.webPort,
      host: config.gitea.bindHost,
      field: 'gitea.webPort',
    });
    expect(composeCalls(calls)).toEqual([]);
    expect(calls.some((call) => call.args[0] === 'image' || call.args[0] === 'pull')).toBe(false);
    expect(fakeFetch.calls).toEqual([]);
    expect(existsSync(getComposeFilePath(config))).toBe(false);
    expect(existsSync(getRunnerConfigPath(config))).toBe(false);
  });

  it('raises a redacted DockerError when pulling an image fails', async () => {
    const config = await makeUpConfig({
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    const { exec, calls } = createExec((args) => {
      if (args[0] === 'image' && args[1] === 'inspect') {
        throw execError('No such image', { exitCode: 1, stderr: 'Error: No such image' });
      }
      if (args[0] === 'pull') {
        throw execError('pull failed', {
          exitCode: 1,
          stderr: `network error password=${ADMIN_PASSWORD} token=${CONFIGURED_RUNNER_TOKEN} api=${API_TOKEN}`,
        });
      }
      return undefined;
    });
    const engine = makeEmptyEngine();
    const fakeFetch = new FakeFetch();
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
      docker: engine.engine,
      fetch: fakeFetch.toFetch(),
      sleep: () => Promise.resolve(),
    });
    const error = await captureDockerError(service.up());
    expect(error.code).toBe('DOCKER_IMAGE_PULL_FAILED');
    expect(error.message).toContain(config.gitea.image);
    expect(error.hint).toContain('docker pull');
    const text = errorLeakText(error);
    expectNoSecrets(text, [ADMIN_PASSWORD, CONFIGURED_RUNNER_TOKEN, API_TOKEN]);
    expect(text).toContain('***');
    expect(text).not.toContain('Basic ');
    expect(upCalls(calls)).toEqual([]);
    expect(fakeFetch.calls).toEqual([]);
  });

  it('maps compose up failures to a Chinese DockerError with redacted stderr', async () => {
    const config = await makeUpConfig({
      runner: { registrationToken: CONFIGURED_RUNNER_TOKEN, autoGenerateToken: false },
    });
    const { exec, calls } = createExec((args) => {
      if (
        args[0] === 'compose' &&
        args.includes('up') &&
        args.includes('gitea') &&
        !args.includes('--remove-orphans')
      ) {
        throw execError('compose failed', {
          exitCode: 1,
          stderr: `permission denied while trying to connect to the Docker daemon socket password=${ADMIN_PASSWORD} token=${CONFIGURED_RUNNER_TOKEN} api=${API_TOKEN}`,
        });
      }
      return undefined;
    });
    const engine = makeEmptyEngine();
    const fakeFetch = new FakeFetch();
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
      docker: engine.engine,
      fetch: fakeFetch.toFetch(),
      sleep: () => Promise.resolve(),
    });
    const error = await captureDockerError(service.up());
    expect(error.code).toBe('DOCKER_COMPOSE_FAILED');
    expect(error.message).toContain('启动 Gitea 容器失败');
    expect(error.hint).toContain('docker 组');
    expect(error.details).toMatchObject({ command: 'docker compose up', exitCode: 1 });
    const text = errorLeakText(error);
    expectNoSecrets(text, [ADMIN_PASSWORD, CONFIGURED_RUNNER_TOKEN, API_TOKEN]);
    expect(text).toContain('***');
    expect(text).not.toContain('Basic ');
    const admins = adminCalls(calls);
    expect(admins).toEqual([]);
    expect(fakeFetch.calls).toEqual([]);
  });
});

describe('DockerService.up file writing', () => {
  it('creates nested compose directories and overwrites files without leaving temp files', async () => {
    const config = await makeUpConfig();
    const composePath = getComposeFilePath(config);
    mkdirSync(dirname(composePath), { recursive: true });
    const { exec } = createExec();
    const engine = makeEmptyEngine();
    const fakeFetch = new FakeFetch();
    const service = createDockerService({
      config,
      exec,
      env: { DEVDOCK_COMPOSE_PROJECT: TEST_PROJECT },
      docker: engine.engine,
      fetch: fakeFetch.toFetch(),
      sleep: () => Promise.resolve(),
    });
    await service.up();
    await service.up();
    const names = readdirSync(dirname(composePath));
    expect(names).toEqual(expect.arrayContaining(['compose.yaml', 'runner-config.yaml']));
    expect(names.filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(names).toHaveLength(2);
    expect(statSync(composePath).mode & 0o777).toBe(0o600);
    expect(statSync(getRunnerConfigPath(config)).mode & 0o777).toBe(0o600);
  });
});
