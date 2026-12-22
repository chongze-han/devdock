import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DevdockConfig } from '@devdock/shared';
import { parseConfig } from '../src/config/index.js';
import type { DockerExec, DockerExecOptions, DockerExecResult } from '../src/docker/index.js';

export const ADMIN_USERNAME = 'devdock-admin';
export const ADMIN_EMAIL = 'admin@devdock.test';
export const ADMIN_PASSWORD = 'Admin-SuperSecret-Passw0rd!';
export const POSTGRES_PASSWORD = 'Pg-SuperSecret-Passw0rd!';
export const API_TOKEN = 'api-super-secret-token-0123456789';
export const CONFIGURED_RUNNER_TOKEN = 'runner-configured-token-abcdef123456';
export const GENERATED_RUNNER_TOKEN = 'runner-generated-token-xyz789000111';
export const TEST_PROJECT = 'devdock-ut';

export const RUNNER_LABELS = ['ubuntu-latest:docker://node:20', 'local:host'];

export interface DockerConfigOverrides {
  dataDir?: string;
  server?: Record<string, unknown>;
  gitea?: Record<string, unknown>;
  runner?: Record<string, unknown>;
  security?: Record<string, unknown>;
}

export function makeDockerConfig(overrides: DockerConfigOverrides = {}): DevdockConfig {
  const raw = {
    dataDir: overrides.dataDir ?? '/tmp/devdock-docker-test-data',
    docs: { roots: [{ name: 'notes', path: '/tmp/devdock-docker-test-notes' }] },
    server: {
      host: '127.0.0.1',
      port: 3101,
      gatewayHost: '127.0.0.1',
      gatewayPort: 8180,
      apiToken: API_TOKEN,
      ...overrides.server,
    },
    gitea: {
      deploy: true,
      webPort: 3000,
      sshPort: 2222,
      bindHost: '127.0.0.1',
      domain: 'localhost',
      admin: {
        username: ADMIN_USERNAME,
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
      },
      exposure: { mode: 'path', pathPrefix: '/gitea' },
      ...overrides.gitea,
    },
    runner: {
      deploy: true,
      dockerJobs: true,
      name: 'devdock-runner',
      labels: [...RUNNER_LABELS],
      autoGenerateToken: true,
      ...overrides.runner,
    },
    security: { allowedUpstreamHosts: [], ...overrides.security },
  };
  return parseConfig(raw, { baseDir: '/tmp' });
}

/** Config with a fresh dataDir and two free Gitea ports (Web + SSH) for `up()` tests. */
export async function makeUpConfig(overrides: DockerConfigOverrides = {}): Promise<DevdockConfig> {
  const dataDir = join(makeTempDir(), 'data');
  const [webPort, sshPort] = await allocateTwoPorts();
  return makeDockerConfig({
    ...overrides,
    dataDir,
    gitea: { webPort, sshPort, ...(overrides.gitea ?? {}) },
  });
}

export function ok(stdout = '', stderr = ''): DockerExecResult {
  return { stdout, stderr };
}

export type ExecError = Error & {
  code?: string;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
};

export function execError(
  message: string,
  extra: { code?: string; exitCode?: number; stdout?: string; stderr?: string } = {},
): ExecError {
  const error = new Error(message) as ExecError;
  if (extra.code !== undefined) {
    error.code = extra.code;
  }
  if (extra.exitCode !== undefined) {
    error.exitCode = extra.exitCode;
  }
  if (extra.stdout !== undefined) {
    error.stdout = extra.stdout;
  }
  if (extra.stderr !== undefined) {
    error.stderr = extra.stderr;
  }
  return error;
}

export interface ExecCall {
  cmd: string;
  args: string[];
  opts?: DockerExecOptions;
}

export const DEFAULT_DOCKER_VERSION = '27.1.1';
export const DEFAULT_COMPOSE_VERSION = '2.39.2';

/**
 * Build a fake `exec` that records calls. The handler may return a custom
 * result or throw; returning `undefined` falls through to healthy environment
 * responses (`docker --version`, `docker info`, `docker compose version`) and
 * then an empty successful result for everything else.
 */
export function createExec(
  handler: (args: string[]) => DockerExecResult | undefined = () => undefined,
): { exec: DockerExec; calls: ExecCall[] } {
  const calls: ExecCall[] = [];
  const exec: DockerExec = (cmd, args, opts) => {
    calls.push({ cmd, args: [...args], ...(opts === undefined ? {} : { opts }) });
    return Promise.resolve().then(() => {
      const custom = handler(args);
      if (custom !== undefined) {
        return custom;
      }
      if (args[0] === '--version') {
        return ok(`Docker version ${DEFAULT_DOCKER_VERSION}, build test\n`);
      }
      if (args[0] === 'info') {
        return ok(`${DEFAULT_DOCKER_VERSION}\n`);
      }
      if (args[0] === 'compose' && args[1] === 'version') {
        return ok(`${DEFAULT_COMPOSE_VERSION}\n`);
      }
      return ok('');
    });
  };
  return { exec, calls };
}

export function composeCalls(calls: ExecCall[]): ExecCall[] {
  return calls.filter((call) => call.args[0] === 'compose' && call.args[1] !== 'version');
}

export function composeSubcommand(call: ExecCall): string[] {
  // docker compose -f <file> -p <project> <args...>
  return call.args.slice(5);
}

const tempDirs: string[] = [];
const netServers: Server[] = [];

export function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'devdock-docker-test-'));
  tempDirs.push(dir);
  return dir;
}

export async function allocatePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('could not allocate a test port');
  }
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  return address.port;
}

export async function allocateTwoPorts(): Promise<[number, number]> {
  const first = await allocatePort();
  let second = await allocatePort();
  while (second === first) {
    second = await allocatePort();
  }
  return [first, second];
}

/** Bind a real TCP listener on the given port (used to simulate port conflicts). */
export async function listenOnPort(port: number): Promise<Server> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  netServers.push(server);
  return server;
}

export async function closeTestResources(): Promise<void> {
  for (const server of netServers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface RecordedFetchCall {
  url: string;
  method: string;
  headers: Headers;
}

/** Scriptable fetch mock for health checks and the runner registration-token API. */
export class FakeFetch {
  calls: RecordedFetchCall[] = [];
  healthStatuses: Array<number | 'throw'> = [200];
  tokenResponse: () => Response = () =>
    new Response(JSON.stringify({ token: GENERATED_RUNNER_TOKEN }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  fetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> {
    return Promise.resolve().then(() => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      this.calls.push({ url, method, headers });
      if (url.endsWith('/api/healthz')) {
        const next =
          this.healthStatuses.length > 1 ? this.healthStatuses.shift() : this.healthStatuses[0];
        if (next === 'throw') {
          throw new Error('connect ECONNREFUSED 127.0.0.1');
        }
        const status = next ?? 200;
        return new Response(status === 200 ? '{}' : 'not ready', { status });
      }
      if (url.endsWith('/api/v1/admin/actions/runners/registration-token')) {
        return this.tokenResponse();
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });
  }

  toFetch(): typeof fetch {
    return this.fetch.bind(this);
  }

  healthCalls(): RecordedFetchCall[] {
    return this.calls.filter((call) => call.url.endsWith('/api/healthz'));
  }

  tokenCalls(): RecordedFetchCall[] {
    return this.calls.filter((call) =>
      call.url.endsWith('/api/v1/admin/actions/runners/registration-token'),
    );
  }
}

export interface RunningEngineFixture {
  engine: unknown;
  listCalls: unknown[];
  inspectCalls: string[];
  summaries: Array<Record<string, unknown>>;
}

/**
 * Fake dockerode-compatible engine reporting running gitea/runner containers
 * for `project`, plus an unrelated project's container (to be ignored).
 */
export function makeRunningEngine(
  project: string,
  options: { postgres?: boolean } = {},
): RunningEngineFixture {
  const summaries: Array<Record<string, unknown>> = [
    {
      Id: 'gitea-container',
      State: 'running',
      Status: 'Up 8 seconds (healthy)',
      Image: 'gitea/gitea:1.26',
      Labels: {
        'com.docker.compose.project': project,
        'com.docker.compose.service': 'gitea',
      },
    },
    {
      Id: 'runner-container',
      State: 'running',
      Status: 'Up 1 second',
      Image: 'gitea/act_runner:latest',
      Labels: {
        'com.docker.compose.project': project,
        'com.docker.compose.service': 'runner',
      },
    },
    {
      Id: 'other-project-gitea',
      State: 'running',
      Status: 'Up 10 minutes',
      Image: 'gitea/gitea:1.26',
      Labels: {
        'com.docker.compose.project': 'some-other-project',
        'com.docker.compose.service': 'gitea',
      },
    },
    {
      Id: 'non-compose',
      State: 'running',
      Status: 'Up 1 hour',
      Image: 'alpine:latest',
      Labels: {},
    },
  ];
  if (options.postgres === true) {
    // A postgres deployment also has a `postgres` container in the project.
    // It appears in listContainers but must never be mapped to gitea/runner.
    summaries.push({
      Id: 'postgres-container',
      State: 'running',
      Status: 'Up 9 seconds (healthy)',
      Image: 'postgres:16-alpine',
      Labels: {
        'com.docker.compose.project': project,
        'com.docker.compose.service': 'postgres',
      },
    });
  }
  const inspectMap: Record<string, unknown> = {
    'gitea-container': {
      Id: 'gitea-container',
      State: {
        Status: 'running',
        Health: { Status: 'healthy' },
        StartedAt: '2026-01-01T00:00:00Z',
        ExitCode: 0,
      },
      Config: { Image: 'gitea/gitea:1.26' },
    },
    'runner-container': {
      Id: 'runner-container',
      State: {
        Status: 'running',
        StartedAt: '2026-01-01T00:00:01Z',
        ExitCode: 0,
      },
      Config: { Image: 'gitea/act_runner:latest' },
    },
  };
  const listCalls: unknown[] = [];
  const inspectCalls: string[] = [];
  const engine = {
    listContainers(options?: unknown): Promise<Array<Record<string, unknown>>> {
      listCalls.push(options);
      return Promise.resolve(summaries);
    },
    getContainer(id: string) {
      return {
        inspect(): Promise<unknown> {
          inspectCalls.push(id);
          const value = inspectMap[id];
          if (value === undefined) {
            return Promise.reject(new Error(`no such container: ${id}`));
          }
          return Promise.resolve(value);
        },
      };
    },
  };
  return { engine, listCalls, inspectCalls, summaries };
}

export function makeEmptyEngine(): { engine: unknown; listCalls: unknown[] } {
  const listCalls: unknown[] = [];
  return {
    engine: {
      listContainers(options?: unknown): Promise<unknown[]> {
        listCalls.push(options);
        return Promise.resolve([]);
      },
      getContainer(id: string) {
        return {
          inspect(): Promise<never> {
            return Promise.reject(new Error(`no such container: ${id}`));
          },
        };
      },
    },
    listCalls,
  };
}
