/* eslint-disable @typescript-eslint/require-await -- test fakes intentionally model async APIs with synchronous bodies */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APP_VERSION,
  type DocStats,
  type DocRepoView,
  type DevdockConfig,
  type ProxyHealthCheck,
  type ProxyRouteView,
} from '@devdock/shared';
import { saveConfig as saveCoreConfig } from '@devdock/core/config';
import { createMemoryIO, type MemoryIO } from '../src/ui/io.js';
import { createRuntime, type CliDeps, type CliRuntime } from '../src/lib/context.js';
import type { GitExec } from '../src/lib/git-probe.js';
import type { BackgroundServerResult } from '../src/lib/server-control.js';
import { getDevdockPaths } from '../src/lib/runtime.js';
import {
  buildConfigFromAnswers,
  createDefaultAnswers,
  deriveEndpoints,
  type WizardAnswers,
} from '../src/prompts/wizard.js';

/** Create a temp directory that tests should remove via `cleanupDir`. */
export function makeTempDir(prefix = 'devdock-cli-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function cleanupDir(dir: string | undefined): void {
  if (dir !== undefined) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface TestConfigOptions {
  dir: string;
  dataDir?: string;
  server?: Partial<WizardAnswers['server']>;
  /** Optional docs tuning (v0.4: only ignore/maxFileBytes; no roots/watch). */
  docs?: { ignore?: string[]; maxFileBytes?: number };
  start?: boolean;
  apiToken?: string;
}

/** Build a valid v0.4.0 config backed by temp dirs (no docs roots/watch). */
export function makeTestConfig(options: TestConfigOptions): DevdockConfig {
  const homeDir = join(options.dir, 'home');
  const answers = createDefaultAnswers({
    cwd: options.dir,
    homeDir,
    env: {},
  });
  answers.dataDir = options.dataDir ?? join(options.dir, 'data');
  answers.start = options.start ?? false;
  if (options.server !== undefined) {
    Object.assign(answers.server, options.server);
  }
  const config = buildConfigFromAnswers(answers, { homeDir });
  if (options.apiToken !== undefined) {
    config.server.apiToken = options.apiToken;
  }
  if (options.docs?.ignore !== undefined) {
    config.docs.ignore = [...options.docs.ignore];
  }
  if (options.docs?.maxFileBytes !== undefined) {
    config.docs.maxFileBytes = options.docs.maxFileBytes;
  }
  return config;
}

/** Default wizard answers for a temp dir (used by init tests). */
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
  });
}

/** Persist a config file (0600) at `<dir>/<name>` and return its path. */
export function writeTestConfig(dir: string, config: DevdockConfig, name = 'config.yaml'): string {
  const configPath = join(dir, name);
  saveCoreConfig(config, configPath);
  return configPath;
}

export const unreachableFetch = (async (): Promise<Response> => {
  throw new TypeError('fetch failed');
}) as unknown as typeof fetch;

/** Build a fetch fake from a handler: (url, init) -> Response. */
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
    name: 'sciwork',
    version: APP_VERSION,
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

/** Fake `git` runner for init/doctor probes and docs-import tests. */
export function fakeGit(version = '2.43.0'): GitExec {
  return async (args) => {
    if (args[0] === '--version') {
      return { stdout: `git version ${version}\n`, stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };
}

/** A git runner that simulates a missing git executable. */
export function missingGit(): GitExec {
  return async () => {
    throw new Error('git missing');
  };
}

/** Build the BackgroundServerResult shape a fake daemon hook should return. */
export function daemonResultFor(
  config: DevdockConfig,
  status: 'started' | 'already-running' = 'started',
  pid = 4321,
): BackgroundServerResult {
  const endpoints = deriveEndpoints(config);
  const paths = getDevdockPaths(config);
  return {
    status,
    pid,
    controlUrl: endpoints.controlUrl,
    gatewayUrl: endpoints.gatewayUrl,
    logFile: paths.serverLogFile,
    pidFile: paths.pidFile,
    reused: status === 'already-running',
  };
}

export function makeHealthCheck(overrides: Partial<ProxyHealthCheck> = {}): ProxyHealthCheck {
  return {
    enabled: true,
    path: '/',
    intervalMs: 15000,
    timeoutMs: 3000,
    failThreshold: 3,
    recoverThreshold: 2,
    removeUnhealthy: true,
    ...overrides,
  };
}

/** A DocStats fixture for `devdock status` tests. */
export function makeDocStats(overrides: Partial<DocStats> = {}): DocStats {
  return {
    totalDocs: 3,
    totalTags: 2,
    byCategory: { research: 1, course: 1, literature: 0, book: 0, other: 1 },
    byDirectory: [{ value: 'docs', count: 3 }],
    tags: [
      { value: 'test', count: 2 },
      { value: 'cli', count: 1 },
    ],
    lastIndexedAt: 1_700_000_000_000,
    indexing: false,
    errors: [],
    repos: [
      { name: 'handbook', title: '团队手册', docCount: 3 },
      { name: 'notes', title: '课程笔记', docCount: 0 },
    ],
    dbSizeBytes: 4096,
    fts: { tokenizer: 'trigram', minMatchLength: 3, fallback: 'like' },
    ...overrides,
  };
}

/** A DocRepoView fixture for docs API / status tests (v0.4 repository model). */
export function makeDocRepoView(overrides: Partial<DocRepoView> = {}): DocRepoView {
  const name = overrides.name ?? 'handbook';
  const title = overrides.title ?? '团队手册';
  const folder = overrides.folder ?? 'docs';
  const owner = overrides.owner ?? 'acme';
  return {
    name,
    title,
    description: '',
    provider: 'github',
    host: 'github.com',
    owner,
    repo: overrides.repo ?? name,
    folder,
    sourceUrl: `https://github.com/${owner}/${overrides.repo ?? name}`,
    ref: null,
    addedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_100_000,
    lastSyncedAt: 1_700_000_200_000,
    lastCommit: 'abcdef1234567890abcdef1234567890abcdef12',
    syncError: null,
    counts: {
      docs: 3,
      folders: 2,
      tags: 4,
      categories: { research: 0, course: 0, literature: 0, book: 0, other: 3 },
    },
    folders: [
      { path: 'guide', name: 'guide', parent: null, docCount: 1, directDocs: 1 },
      { path: 'guide/advanced', name: 'advanced', parent: 'guide', docCount: 1, directDocs: 1 },
    ],
    rootDocs: 1,
    ...overrides,
  };
}

/** A sample ProxyRouteView for API response/list tests (generic reverse proxy route). */
export function makeRouteView(overrides: Partial<ProxyRouteView> = {}): ProxyRouteView {
  const id = overrides.id ?? '11111111-2222-3333-4444-555555555555';
  const name = overrides.name ?? 'docs';
  const upstream = overrides.upstreams?.[0] ?? 'http://127.0.0.1:4000';
  return {
    id,
    name,
    host: null,
    prefix: '/docs',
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
