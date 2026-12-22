/* eslint-disable @typescript-eslint/require-await -- test fakes intentionally model async APIs with synchronous bodies */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ContainerStatus,
  DevdockConfig,
  DockerEnvironment,
  DockerStatus,
  ProxyRouteView,
  ProxyHealthCheck,
} from '@devdock/shared';
import { saveConfig as saveCoreConfig } from '@devdock/core/config';
import { createMemoryIO, type MemoryIO } from '../src/ui/io.js';
import { createRuntime, type CliDeps, type CliRuntime } from '../src/lib/context.js';
import type { DockerLike } from '../src/lib/docker-ops.js';
import {
  buildConfigFromAnswers,
  createDefaultAnswers,
  defaultRandomSource,
  deriveEndpoints,
  type RandomSource,
  type WizardAnswers,
} from '../src/prompts/wizard.js';
import { deriveGiteaRoute } from '../src/prompts/wizard.js';

/** Create a temp directory that tests should remove via `cleanupDir`. */
export function makeTempDir(prefix = 'devdock-cli-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function cleanupDir(dir: string | undefined): void {
  if (dir !== undefined) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Deterministic random source cycling through the given 0..1 fractions. */
export function sequenceRandom(fractions: readonly number[]): RandomSource {
  let index = 0;
  return {
    int(maxExclusive: number): number {
      const fraction = fractions[index % fractions.length] ?? 0;
      index += 1;
      return Math.min(maxExclusive - 1, Math.max(0, Math.floor(fraction * maxExclusive)));
    },
  };
}

export interface TestConfigOptions {
  dir: string;
  dataDir?: string;
  docs?: Array<{ name: string; path: string }>;
  server?: Partial<WizardAnswers['server']>;
  gitea?: Partial<Omit<WizardAnswers['gitea'], 'admin' | 'exposureMode'>> & {
    exposureMode?: WizardAnswers['gitea']['exposureMode'];
    admin?: Partial<WizardAnswers['gitea']['admin']>;
  };
  runner?: Partial<WizardAnswers['runner']>;
  start?: boolean;
  apiToken?: string;
  randomSource?: RandomSource;
}

/** Build a valid config backed by temp dirs (no Docker/server involvement). */
export function makeTestConfig(options: TestConfigOptions): DevdockConfig {
  const homeDir = join(options.dir, 'home');
  const docsDir = join(options.dir, 'docs');
  mkdirSync(docsDir, { recursive: true });
  const answers = createDefaultAnswers({
    cwd: options.dir,
    homeDir,
    env: {},
    exists: (path) => existsSync(path),
    randomSource: options.randomSource ?? defaultRandomSource,
  });
  answers.dataDir = options.dataDir ?? join(options.dir, 'data');
  answers.docsRoots = options.docs ?? [{ name: 'docs', path: docsDir }];
  answers.start = options.start ?? false;
  if (options.server !== undefined) {
    Object.assign(answers.server, options.server);
  }
  if (options.gitea !== undefined) {
    const { admin, exposureMode, ...rest } = options.gitea;
    Object.assign(answers.gitea, rest);
    if (exposureMode !== undefined) {
      answers.gitea.exposureMode = exposureMode;
    }
    if (admin !== undefined) {
      Object.assign(answers.gitea.admin, admin);
    }
  }
  if (answers.gitea.deploy === false && options.runner?.deploy === undefined) {
    answers.runner.deploy = false;
  }
  if (options.runner !== undefined) {
    Object.assign(answers.runner, options.runner);
    if (options.runner.tokenMode === 'paste' && options.runner.registrationToken === undefined) {
      answers.runner.registrationToken = 'test-token-12345678';
    }
  }
  const config = buildConfigFromAnswers(answers, { homeDir });
  if (options.apiToken !== undefined) {
    config.server.apiToken = options.apiToken;
  }
  return config;
}

/** Same as makeTestConfig but also returns the answers that produced it. */
export function makeTestAnswers(overrides: {
  dir: string;
  cwd?: string;
  homeDir?: string;
  existing?: DevdockConfig | null;
  env?: NodeJS.ProcessEnv;
}): WizardAnswers {
  return createDefaultAnswers({
    cwd: overrides.cwd ?? overrides.dir,
    homeDir: overrides.homeDir ?? join(overrides.dir, 'home'),
    env: overrides.env ?? {},
    existing: overrides.existing ?? null,
    exists: (path) => existsSync(path),
  });
}

/** Persist a config file (0600) at `<dir>/config.yaml` and return its path. */
export function writeTestConfig(dir: string, config: DevdockConfig, name = 'config.yaml'): string {
  const configPath = join(dir, name);
  saveCoreConfig(config, configPath);
  return configPath;
}

export const unreachableFetch = (async (): Promise<Response> => {
  throw new TypeError('fetch failed');
}) as unknown as typeof fetch;

/** Build a fetch fake from a handler map: key "METHOD /path" -> Response factory. */
export function fetchFromHandler(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): typeof fetch {
  return async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as { url: string }).url;
    return handler(url, init);
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Body matching the shared healthResponseSchema for fake control APIs. */
export function healthBody(): Record<string, unknown> {
  return {
    status: 'ok',
    name: 'devdock',
    version: '0.2.0',
    uptimeSeconds: 5,
    timestamp: Date.now(),
  };
}

export interface MakeRuntimeOptions extends Omit<CliDeps, 'io'> {
  io?: MemoryIO;
}

export interface TestRuntime {
  runtime: CliRuntime;
  io: MemoryIO;
}

/** Runtime with memory IO, no real network (unreachable fetch), temp cwd/home. */
export function makeRuntime(deps: MakeRuntimeOptions = {}, dir?: string): TestRuntime {
  const io = deps.io ?? createMemoryIO({ interactive: false, color: false, columns: 160 });
  const base = dir ?? process.cwd();
  const runtime = createRuntime({
    cwd: dir ?? base,
    homeDir: join(dir ?? base, 'home'),
    env: {},
    fetch: unreachableFetch,
    ...deps,
    io,
  });
  return { runtime, io };
}

export function makeDockerEnvironment(
  overrides: Partial<DockerEnvironment> = {},
): DockerEnvironment {
  return {
    dockerInstalled: true,
    daemonRunning: true,
    composeAvailable: true,
    permissionDenied: false,
    dockerVersion: '29.0.0',
    composeVersion: '2.30.0',
    message: null,
    ...overrides,
  };
}

export function makeContainer(
  service: 'gitea' | 'runner',
  overrides: Partial<ContainerStatus> = {},
): ContainerStatus {
  return {
    service,
    state: 'running',
    health: service === 'gitea' ? 'healthy' : 'none',
    statusText: 'Up 10 seconds',
    image: service === 'gitea' ? 'gitea/gitea:1.26' : 'gitea/act_runner:latest',
    containerId: service === 'gitea' ? 'aaaaaaaaaaaa1111' : 'bbbbbbbbbbbb2222',
    startedAt: '2026-01-01T00:00:00.000Z',
    exitCode: null,
    ...overrides,
  };
}

export function makeDockerStatus(
  config?: DevdockConfig,
  overrides: Partial<DockerStatus> = {},
): DockerStatus {
  const derived = config !== undefined ? deriveEndpoints(config) : null;
  return {
    environment: makeDockerEnvironment(),
    projectName: 'devdock',
    gitea: makeContainer('gitea'),
    runner: makeContainer('runner'),
    endpoints: {
      controlUrl: derived?.controlUrl ?? 'http://localhost:3001/',
      gatewayUrl: derived?.gatewayUrl ?? 'http://localhost:8080/',
      giteaUrl: derived !== null ? derived.giteaUrl : 'http://localhost:8080/gitea/',
      giteaSsh: derived?.giteaSsh ?? { host: 'localhost', port: 2222 },
      proxyMode: derived?.proxyMode ?? 'path',
    },
    dockerJobs: false,
    ...overrides,
  };
}

export interface FakeDockerOptions {
  environment?: DockerEnvironment;
  status?: DockerStatus;
  up?: DockerLike['up'];
  down?: DockerLike['down'];
  restart?: DockerLike['restart'];
  logs?: DockerLike['logs'];
}

/** Fake DockerLike with a call log; override any method. */
export function createFakeDocker(options: FakeDockerOptions = {}): {
  docker: DockerLike;
  calls: string[];
} {
  const calls: string[] = [];
  const docker: DockerLike = {
    environment: async (): Promise<DockerEnvironment> => {
      calls.push('environment');
      return options.environment ?? makeDockerEnvironment();
    },
    status: async (): Promise<DockerStatus> => {
      calls.push('status');
      return options.status ?? makeDockerStatus();
    },
    up: async (): Promise<{ status: DockerStatus; notes: string[] }> => {
      calls.push('up');
      if (options.up !== undefined) {
        return options.up();
      }
      return { status: options.status ?? makeDockerStatus(), notes: ['Gitea 已就绪'] };
    },
    down: async (downOptions?: { removeVolumes?: boolean }): Promise<void> => {
      calls.push(`down:${String(downOptions?.removeVolumes ?? false)}`);
      if (options.down !== undefined) {
        return options.down(downOptions);
      }
    },
    restart: async (services?: Array<'gitea' | 'runner'>): Promise<void> => {
      calls.push(`restart:${(services ?? ['all']).join(',')}`);
      if (options.restart !== undefined) {
        return options.restart(services);
      }
    },
    logs: async (service: 'gitea' | 'runner', tail?: number): Promise<string> => {
      calls.push(`logs:${service}:${String(tail ?? '')}`);
      if (options.logs !== undefined) {
        return options.logs(service, tail);
      }
      return `log line from ${service}\n`;
    },
  };
  return { docker, calls };
}

export function makeHealthCheck(overrides: Partial<ProxyHealthCheck> = {}): ProxyHealthCheck {
  return {
    enabled: true,
    path: '/api/healthz',
    intervalMs: 15000,
    timeoutMs: 3000,
    failThreshold: 3,
    recoverThreshold: 2,
    removeUnhealthy: true,
    ...overrides,
  };
}

/** A sample ProxyRouteView for API response/list tests. */
export function makeRouteView(overrides: Partial<ProxyRouteView> = {}): ProxyRouteView {
  const id = overrides.id ?? '11111111-2222-3333-4444-555555555555';
  const name = overrides.name ?? 'gitea';
  const upstream = overrides.upstreams?.[0] ?? 'http://127.0.0.1:3000';
  return {
    id,
    name,
    host: null,
    prefix: '/gitea',
    upstreams: [upstream],
    stripPrefix: true,
    headers: {},
    healthCheck: makeHealthCheck(),
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    health: {
      upstreams: [
        {
          upstream,
          status: 'healthy',
          consecutiveFailures: 0,
          consecutiveSuccesses: 2,
          lastCheckedAt: 1000,
          lastLatencyMs: 12,
          lastError: null,
        },
      ],
    },
    ...overrides,
  };
}

/** Build the automatic Gitea route from answers (for tests). */
export function makeGiteaRoute(config: DevdockConfig): ReturnType<typeof deriveGiteaRoute> {
  const answers = makeTestAnswers({ dir: config.dataDir });
  return deriveGiteaRoute({
    gitea: {
      ...answers.gitea,
      deploy: config.gitea.deploy,
      exposureMode: config.gitea.exposure.mode,
      pathPrefix: config.gitea.exposure.pathPrefix,
      webPort: config.gitea.webPort,
      sshPort: config.gitea.sshPort,
      bindHost: config.gitea.bindHost,
      domain: config.gitea.domain,
    },
  });
}

/** Allocate a free TCP port by listening on port 0, then closing. */
export function getFreePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.unref();
    server.once('error', rejectPromise);
    server.listen({ port: 0, host }, () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        rejectPromise(new Error('无法获取空闲端口'));
        return;
      }
      const { port } = address;
      server.close(() => resolvePromise(port));
    });
  });
}

export type { RandomSource };
