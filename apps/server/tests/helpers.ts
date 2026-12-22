import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  createServer,
  request as httpRequestFn,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { createDefaultConfig } from '@devdock/core/config';
import { openDatabase, docs, type DatabaseHandle, type DocsInsert } from '@devdock/core/db';
import { ProxyRegistry, ProxyRouteRepository, type ProxyProbe } from '@devdock/core/proxy';
import {
  devdockConfigSchema,
  type DevdockConfig,
  type DocCategory,
  type DocStats,
  type DockerService as DockerServiceName,
  type DockerStatus,
  type ReindexResponse,
  type SearchQuery,
  type SearchResponse,
} from '@devdock/shared';
import type { FastifyInstance } from 'fastify';
import pino, { type Logger } from 'pino';
import { buildApp } from '../src/app.js';
import { buildGateway } from '../src/gateway/index.js';
import type { DockerServiceLike, IndexerLike, SearchEngineLike } from '../src/types/app.js';

export interface TestWorkspace {
  dir: string;
  docsDir: string;
  dataDir: string;
  webDir: string;
  homeDir: string;
  cleanup: () => void;
}

export function createWorkspace(prefix = 'devdock-server-test-'): TestWorkspace {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const docsDir = join(dir, 'docs', 'sample');
  const dataDir = join(dir, 'data');
  const webDir = join(dir, 'web-dist');
  const homeDir = join(dir, 'home');
  mkdirSync(docsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(webDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  return {
    dir,
    docsDir,
    dataDir,
    webDir,
    homeDir,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface ConfigOptions {
  rootName?: string;
  apiToken?: string;
  host?: string;
  port?: number;
  gatewayHost?: string;
  gatewayPort?: number;
  corsOrigins?: string[];
  maxBodyBytes?: number;
  upstreamTimeoutMs?: number;
  allowedUpstreamHosts?: string[];
  watch?: boolean;
}

export function makeConfig(ws: TestWorkspace, options: ConfigOptions = {}): DevdockConfig {
  const base = createDefaultConfig({ cwd: ws.dir, homeDir: ws.homeDir });
  const merged = {
    ...base,
    dataDir: ws.dataDir,
    docs: {
      ...base.docs,
      roots: [{ name: options.rootName ?? 'sample', path: ws.docsDir }],
      watch: options.watch ?? false,
      ignore: [...base.docs.ignore],
    },
    server: {
      ...base.server,
      host: options.host ?? '127.0.0.1',
      port: options.port ?? 39001,
      gatewayHost: options.gatewayHost ?? '127.0.0.1',
      gatewayPort: options.gatewayPort ?? 39002,
      corsOrigins: options.corsOrigins ?? [...base.server.corsOrigins],
      ...(options.apiToken === undefined ? {} : { apiToken: options.apiToken }),
    },
    gateway: {
      ...base.gateway,
      maxBodyBytes: options.maxBodyBytes ?? base.gateway.maxBodyBytes,
      upstreamTimeoutMs: options.upstreamTimeoutMs ?? base.gateway.upstreamTimeoutMs,
    },
    security: {
      ...base.security,
      allowedUpstreamHosts: options.allowedUpstreamHosts ?? [],
    },
  };
  return devdockConfigSchema.parse(merged);
}

// ---------------------------------------------------------------------------
// Log capture
// ---------------------------------------------------------------------------

export interface LogCapture {
  logger: Logger;
  raw: () => string;
  lines: () => Array<Record<string, unknown>>;
}

export function createLogCapture(): LogCapture {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
      chunks.push(chunk.toString('utf8'));
      callback();
    },
  });
  const logger = pino(
    { level: 'trace', base: undefined, serializers: { err: pino.stdSerializers.err } },
    stream,
  );
  const raw = (): string => chunks.join('');
  return {
    logger,
    raw,
    lines: () =>
      raw()
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

// ---------------------------------------------------------------------------
// Fakes for core ports
// ---------------------------------------------------------------------------

export const EMPTY_STATS: DocStats = {
  totalDocs: 0,
  totalTags: 0,
  byCategory: { research: 0, course: 0, literature: 0, book: 0, other: 0 },
  byDirectory: [],
  tags: [],
  lastIndexedAt: null,
  watching: false,
  indexing: false,
  errors: [],
  roots: [],
  dbSizeBytes: 0,
  fts: { tokenizer: 'trigram', minMatchLength: 3, fallback: 'like' },
};

export const EMPTY_REINDEX: ReindexResponse = {
  indexed: 0,
  unchanged: 0,
  removed: 0,
  errors: [],
  total: 0,
  durationMs: 1,
  completedAt: 1700000000000,
};

export interface FakeIndexer extends IndexerLike {
  calls: string[];
  reindexResult: ReindexResponse;
  stats: DocStats;
  failReindex: Error | undefined;
  failStats: Error | undefined;
  watching: boolean;
  watchStarted: boolean;
  watchStopped: boolean;
}

export function createFakeIndexer(
  overrides: { reindexResult?: ReindexResponse; stats?: DocStats } = {},
): FakeIndexer {
  const fake: FakeIndexer = {
    calls: [],
    reindexResult: overrides.reindexResult ?? EMPTY_REINDEX,
    stats: overrides.stats ?? EMPTY_STATS,
    failReindex: undefined,
    failStats: undefined,
    watching: false,
    watchStarted: false,
    watchStopped: false,
    reindex() {
      fake.calls.push('reindex');
      if (fake.failReindex !== undefined) {
        return Promise.reject(fake.failReindex);
      }
      return Promise.resolve(fake.reindexResult);
    },
    startWatching() {
      fake.calls.push('startWatching');
      fake.watchStarted = true;
      fake.watching = true;
      return Promise.resolve();
    },
    stopWatching() {
      fake.calls.push('stopWatching');
      fake.watchStopped = true;
      fake.watching = false;
      return Promise.resolve();
    },
    getStats() {
      fake.calls.push('getStats');
      if (fake.failStats !== undefined) {
        return Promise.reject(fake.failStats);
      }
      return Promise.resolve(fake.stats);
    },
  };
  return fake;
}

export interface FakeSearch extends SearchEngineLike {
  calls: SearchQuery[];
  respond: ((input: SearchQuery) => SearchResponse) | undefined;
}

export function createFakeSearch(): FakeSearch {
  const fake: FakeSearch = {
    calls: [],
    respond: undefined,
    search(input: SearchQuery): SearchResponse {
      fake.calls.push(input);
      if (fake.respond !== undefined) {
        return fake.respond(input);
      }
      const trimmed = input.q.trim();
      return {
        query: input.q,
        mode: trimmed === '' ? 'empty' : 'like',
        items: [],
        total: 0,
        page: input.page,
        pageSize: input.pageSize,
        totalPages: 0,
        tookMs: 0,
      };
    },
  };
  return fake;
}

export function makeDockerStatus(overrides: Partial<DockerStatus> = {}): DockerStatus {
  return {
    environment: {
      dockerInstalled: true,
      daemonRunning: true,
      composeAvailable: true,
      permissionDenied: false,
      dockerVersion: '29.0.0',
      composeVersion: '2.30.0',
      message: null,
    },
    projectName: 'devdock',
    gitea: {
      service: 'gitea',
      state: 'running',
      health: 'healthy',
      statusText: 'Up 10 seconds',
      image: 'gitea/gitea:1.26',
      containerId: 'abc123',
      startedAt: '2026-01-01T00:00:00.000Z',
      exitCode: null,
    },
    runner: {
      service: 'runner',
      state: 'missing',
      health: 'none',
      statusText: 'missing',
      image: null,
      containerId: null,
      startedAt: null,
      exitCode: null,
    },
    endpoints: {
      controlUrl: 'http://127.0.0.1:3001',
      gatewayUrl: 'http://127.0.0.1:8080',
      giteaUrl: 'http://localhost:3000',
      giteaSsh: { host: 'localhost', port: 2222 },
      proxyMode: 'path',
    },
    dockerJobs: true,
    ...overrides,
  };
}

export interface FakeDocker extends DockerServiceLike {
  calls: string[];
  statusResult: DockerStatus;
  notes: string[];
  upError: Error | undefined;
  logsResult: string;
}

export function createFakeDocker(): FakeDocker {
  const fake: FakeDocker = {
    calls: [],
    statusResult: makeDockerStatus(),
    notes: [],
    upError: undefined,
    logsResult: 'gitea log line 1\ngitea log line 2',
    status() {
      fake.calls.push('status');
      return Promise.resolve(fake.statusResult);
    },
    up() {
      fake.calls.push('up');
      if (fake.upError !== undefined) {
        return Promise.reject(fake.upError);
      }
      return Promise.resolve({ status: fake.statusResult, notes: fake.notes });
    },
    down(options) {
      fake.calls.push(`down:${String(options?.removeVolumes ?? false)}`);
      return Promise.resolve();
    },
    restart(services) {
      fake.calls.push(`restart:${(services ?? []).join(',')}`);
      return Promise.resolve();
    },
    logs(service: DockerServiceName, tail?: number) {
      fake.calls.push(`logs:${service}:${String(tail ?? '')}`);
      return Promise.resolve(fake.logsResult);
    },
  };
  return fake;
}

// ---------------------------------------------------------------------------
// Docs fixtures
// ---------------------------------------------------------------------------

export function makeDocRow(overrides: Partial<DocsInsert> & { id: string }): DocsInsert {
  const id = overrides.id;
  const parts = id.split('/');
  const rootName = overrides.rootName ?? parts[0] ?? 'sample';
  const relPath = overrides.relPath ?? parts.slice(1).join('/');
  const lastSlash = id.lastIndexOf('/');
  const directory = overrides.directory ?? (lastSlash > 0 ? id.slice(0, lastSlash) : rootName);
  const title = overrides.title ?? relPath;
  const tags = overrides.tags ?? [];
  const date = overrides.date ?? null;
  const description = overrides.description ?? null;
  const category = (overrides.category ?? 'other') as DocCategory;
  return {
    id,
    rootName,
    relPath,
    directory,
    title,
    category,
    tags,
    date,
    description,
    frontmatter: overrides.frontmatter ?? {
      title,
      tags,
      date,
      category,
      description,
    },
    html: overrides.html ?? `<h1>${title}</h1><p>body of ${id}</p>`,
    toc: overrides.toc ?? [{ id: 'intro', text: 'Intro', level: 2 }],
    excerpt: overrides.excerpt ?? `excerpt for ${title}`,
    bodyText: overrides.bodyText ?? `body of ${title}`,
    contentHash: overrides.contentHash ?? `hash-${id}`,
    mtimeMs: overrides.mtimeMs ?? 1700000000000,
    size: overrides.size ?? 123,
    indexedAt: overrides.indexedAt ?? 1700000000000,
  };
}

export function seedDocs(handle: DatabaseHandle, rows: DocsInsert[]): void {
  if (rows.length > 0) {
    handle.db.insert(docs).values(rows).run();
  }
}

// ---------------------------------------------------------------------------
// App / gateway fixtures
// ---------------------------------------------------------------------------

export interface CreateTestAppOptions extends ConfigOptions {
  webDistDir?: string;
  /** Files (relative path -> content) written to the workspace's web dist dir. */
  webFiles?: Record<string, string>;
  probe?: ProxyProbe;
  indexer?: FakeIndexer;
  search?: FakeSearch;
  docker?: FakeDocker;
  seed?: DocsInsert[];
  logFile?: string;
}

export interface TestApp {
  ws: TestWorkspace;
  config: DevdockConfig;
  handle: DatabaseHandle;
  repo: ProxyRouteRepository;
  registry: ProxyRegistry;
  indexer: FakeIndexer;
  search: FakeSearch;
  docker: FakeDocker;
  logs: LogCapture;
  app: FastifyInstance;
  close: () => Promise<void>;
}

export async function createTestApp(options: CreateTestAppOptions = {}): Promise<TestApp> {
  const ws = createWorkspace();
  const config = makeConfig(ws, options);
  const handle = openDatabase({ path: ':memory:' });
  if (options.seed !== undefined) {
    seedDocs(handle, options.seed);
  }
  const repo = new ProxyRouteRepository(handle.db);
  const registry = new ProxyRegistry({
    store: repo,
    policy: { allowedHosts: config.security.allowedUpstreamHosts },
    probe: options.probe ?? (() => Promise.resolve({ ok: true, latencyMs: 1 })),
    autoStart: false,
  });
  const indexer = options.indexer ?? createFakeIndexer();
  const search = options.search ?? createFakeSearch();
  const docker = options.docker ?? createFakeDocker();
  const logs = createLogCapture();
  if (options.webFiles !== undefined) {
    for (const [relativePath, content] of Object.entries(options.webFiles)) {
      const target = join(ws.webDir, relativePath);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, content);
    }
  }
  const app = await buildApp({
    config,
    db: handle.db,
    indexer,
    searchService: search,
    proxyRepository: repo,
    registry,
    dockerService: docker,
    webDistDir:
      options.webDistDir ??
      (options.webFiles !== undefined ? ws.webDir : join(ws.dir, 'web-missing')),
    logger: logs.logger,
    startedAt: Date.now() - 5000,
  });
  return {
    ws,
    config,
    handle,
    repo,
    registry,
    indexer,
    search,
    docker,
    logs,
    app,
    close: async () => {
      await app.close();
      handle.close();
      ws.cleanup();
    },
  };
}

export interface TestGateway {
  ws: TestWorkspace;
  config: DevdockConfig;
  handle: DatabaseHandle;
  repo: ProxyRouteRepository;
  registry: ProxyRegistry;
  logs: LogCapture;
  gateway: FastifyInstance;
  close: () => Promise<void>;
}

export interface CreateTestGatewayOptions extends ConfigOptions {
  probe?: ProxyProbe;
  maxBodyBytes?: number;
  upstreamTimeoutMs?: number;
}

export async function createTestGateway(
  options: CreateTestGatewayOptions = {},
): Promise<TestGateway> {
  const ws = createWorkspace();
  const config = makeConfig(ws, options);
  const handle = openDatabase({ path: ':memory:' });
  const repo = new ProxyRouteRepository(handle.db);
  const registry = new ProxyRegistry({
    store: repo,
    policy: { allowedHosts: config.security.allowedUpstreamHosts },
    probe: options.probe ?? (() => Promise.resolve({ ok: true, latencyMs: 1 })),
    autoStart: false,
  });
  const logs = createLogCapture();
  const gateway = await buildGateway({ config, registry, logger: logs.logger });
  return {
    ws,
    config,
    handle,
    repo,
    registry,
    logs,
    gateway,
    close: async () => {
      await gateway.close();
      handle.close();
      ws.cleanup();
    },
  };
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

type BodyLike = { body?: string | Buffer; text?: string };

function rawText(response: BodyLike): string {
  if (typeof response.body === 'string') {
    return response.body;
  }
  if (Buffer.isBuffer(response.body)) {
    return response.body.toString('utf8');
  }
  return response.text ?? '';
}

export function json(response: BodyLike): Record<string, unknown> {
  return JSON.parse(rawText(response)) as Record<string, unknown>;
}

export function errorOf(response: BodyLike): {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
} {
  const parsed = json(response) as {
    error?: { code: string; message: string; details?: unknown; requestId?: string };
  };
  if (parsed.error === undefined || typeof parsed.error !== 'object') {
    throw new Error(`expected error envelope, got: ${rawText(response)}`);
  }
  return parsed.error;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Local upstream server + raw HTTP client for gateway tests
// ---------------------------------------------------------------------------

export interface UpstreamRequestRecord {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
}

export interface TestUpstream {
  url: string;
  host: string;
  port: number;
  requests: UpstreamRequestRecord[];
  close: () => Promise<void>;
}

/** Read a full request body from an upstream handler. */
export async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks);
}

/**
 * Start a real local HTTP upstream on an ephemeral loopback port. The handler
 * is invoked for every request; `requests` records method/url/headers so tests
 * can assert exactly what the gateway forwarded.
 */
export async function startUpstream(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<TestUpstream> {
  const requests: UpstreamRequestRecord[] = [];
  const server = createServer((req, res) => {
    requests.push({
      method: req.method ?? '',
      url: req.url ?? '',
      headers: { ...req.headers },
    });
    Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain' });
      }
      if (!res.writableEnded) {
        res.end('upstream handler error');
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    host: `127.0.0.1:${address.port}`,
    port: address.port,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

/** An upstream that echoes what it received (method, url, headers, body hash). */
export function startEchoUpstream(): Promise<TestUpstream> {
  return startUpstream(async (req, res) => {
    const body = await readBody(req);
    const payload = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      bodyLength: body.length,
      bodySha256: createHash('sha256').update(body).digest('hex'),
      bodyText: body.toString('utf8'),
    };
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  });
}

export interface RawHttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  text: string;
}

export interface RawHttpRequestOptions {
  method?: string;
  /** Raw path + query (e.g. `/hello?x=1`); not normalised. */
  path?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Send the body with Transfer-Encoding: chunked and no Content-Length. */
  chunked?: boolean;
  timeoutMs?: number;
}

/**
 * Minimal raw HTTP client: unlike fetch it lets tests send hop-by-hop headers,
 * raw paths/encodings and chunked bodies, and exposes raw response headers.
 */
export function rawHttpRequest(
  baseUrl: string,
  options: RawHttpRequestOptions = {},
): Promise<RawHttpResponse> {
  const target = new URL(baseUrl);
  const method = options.method ?? 'GET';
  const body =
    options.body === undefined
      ? undefined
      : Buffer.isBuffer(options.body)
        ? options.body
        : Buffer.from(options.body);
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (body !== undefined && !options.chunked && headers['content-length'] === undefined) {
    headers['content-length'] = String(body.length);
  }

  return new Promise<RawHttpResponse>((resolve, reject) => {
    const req = httpRequestFn(
      {
        host: target.hostname,
        port: Number(target.port),
        method,
        path: options.path ?? '/',
        headers,
        timeout: options.timeoutMs ?? 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const responseBody = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: responseBody,
            text: responseBody.toString('utf8'),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`rawHttpRequest timed out after ${options.timeoutMs ?? 15_000}ms`));
    });
    req.on('error', reject);
    if (body !== undefined) {
      if (options.chunked) {
        // Write in a couple of chunks to exercise chunked framing.
        const half = Math.max(1, Math.floor(body.length / 2));
        req.write(body.subarray(0, half));
        req.write(body.subarray(half));
        req.end();
      } else {
        req.end(body);
      }
    } else {
      req.end();
    }
  });
}
