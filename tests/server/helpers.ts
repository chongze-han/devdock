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
import { createDefaultConfig } from '@server/core/config/index.js';
import {
  openDatabase,
  docs,
  docRepos,
  type DatabaseHandle,
  type DocRepoInsert,
  type DocsInsert,
} from '@server/core/db/index.js';
import { ConflictError, NotFoundError } from '@server/core/errors/index.js';
import { ProxyRegistry, ProxyRouteRepository, type ProxyProbe } from '@server/core/proxy/index.js';
import {
  normalizeTaxonomySlug,
  sciworkConfigSchema,
  taxonomyNameSchema,
  type SciworkConfig,
  type DocRepoAddRequest,
  type DocRepoDeleteResponse,
  type DocRepoDiscoverRequest,
  type DocRepoDiscoverResponse,
  type DocRepoListQuery,
  type DocRepoView,
  type DocRepoSyncResponse,
  type DocStats,
  type ReindexResponse,
  type RepoCategoryCreateInput,
  type RepoCategoryDeleteResponse,
  type RepoCategoryUpdateInput,
  type RepoCategoryView,
  type RepoTagCreateInput,
  type RepoTagDiscoverResponse,
  type RepoTagImportRequest,
  type RepoTagImportResponse,
  type RepoTagListQuery,
  type RepoTagUpdateInput,
  type RepoTagView,
  type SearchQuery,
  type SearchResponse,
  type TaxonomyEvent,
} from '@shared/index.js';
import type { FastifyInstance } from 'fastify';
import pino, { type Logger } from 'pino';
import { buildApp } from '@server/app.js';
import { buildGateway } from '@server/gateway/index.js';
import { createFeatureServices, type FeatureServices } from '@server/feature-services.js';
import type {
  IndexerLike,
  RepoManagerLike,
  RepoSourceRoot,
  SearchEngineLike,
} from '@server/types/app.js';

export interface TestWorkspace {
  dir: string;
  docsDir: string;
  dataDir: string;
  webDir: string;
  homeDir: string;
  cleanup: () => void;
}

export function createWorkspace(prefix = 'sciwork-server-test-'): TestWorkspace {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const dataDir = join(dir, 'data');
  // v0.4: repositories live at `<dataDir>/repos/<name>`; the selected docs
  // folder of the seeded `sample` repository is `docs`, so its source root (and
  // the doc-id namespace) is `<dataDir>/repos/sample/docs` → id `sample/<rel>`.
  const docsDir = join(dataDir, 'repos', 'sample', 'docs');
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
  apiToken?: string;
  host?: string;
  port?: number;
  gatewayHost?: string;
  gatewayPort?: number;
  /** Gateway built-in workbench path (defaults to the shared default `/sciwork`). */
  workbenchPath?: string;
  corsOrigins?: string[];
  maxBodyBytes?: number;
  upstreamTimeoutMs?: number;
  allowedUpstreamHosts?: string[];
}

export function makeConfig(ws: TestWorkspace, options: ConfigOptions = {}): SciworkConfig {
  const base = createDefaultConfig({ cwd: ws.dir, homeDir: ws.homeDir });
  const merged = {
    ...base,
    dataDir: ws.dataDir,
    docs: {
      ...base.docs,
      ignore: [...base.docs.ignore],
    },
    server: {
      ...base.server,
      host: options.host ?? '127.0.0.1',
      port: options.port ?? 39001,
      gatewayHost: options.gatewayHost ?? '127.0.0.1',
      gatewayPort: options.gatewayPort ?? 39002,
      workbenchPath: options.workbenchPath ?? base.server.workbenchPath,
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
  return sciworkConfigSchema.parse(merged);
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
  byDirectory: [],
  tags: [],
  lastIndexedAt: null,
  indexing: false,
  errors: [],
  repos: [],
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
    reindex() {
      fake.calls.push('reindex');
      if (fake.failReindex !== undefined) {
        return Promise.reject(fake.failReindex);
      }
      return Promise.resolve(fake.reindexResult);
    },
    reindexRepo(name: string) {
      fake.calls.push(`reindexRepo:${name}`);
      if (fake.failReindex !== undefined) {
        return Promise.reject(fake.failReindex);
      }
      return Promise.resolve(fake.reindexResult);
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
  return {
    id,
    rootName,
    relPath,
    directory,
    title,
    tags,
    rawTags: overrides.rawTags ?? tags,
    date,
    description,
    frontmatter: overrides.frontmatter ?? {
      title,
      tags,
      date,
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
// Repository document-source fixtures
// ---------------------------------------------------------------------------

/** Insertable `doc_repos` row for a seeded repository (checkout at <dataDir>/repos/<name>). */
export function makeDocRepoRow(
  overrides: Partial<DocRepoInsert> & { name: string },
): DocRepoInsert {
  const name = overrides.name;
  const folder = overrides.folder ?? 'docs';
  return {
    name,
    title: overrides.title ?? `Repo ${name}`,
    description: overrides.description ?? '',
    provider: overrides.provider ?? 'github',
    host: overrides.host ?? 'github.com',
    owner: overrides.owner ?? 'octo',
    repo: overrides.repo ?? name,
    prefix: overrides.prefix ?? '',
    cloneUrl: overrides.cloneUrl ?? `https://github.com/octo/${name}.git`,
    sourceUrl: overrides.sourceUrl ?? `https://github.com/octo/${name}/tree/main/${folder}`,
    ref: overrides.ref ?? null,
    folder,
    categoryId: overrides.categoryId ?? null,
    autoRegisterTags: overrides.autoRegisterTags ?? true,
    addedAt: overrides.addedAt ?? 1700000000000,
    updatedAt: overrides.updatedAt ?? 1700000000000,
    lastSyncedAt: overrides.lastSyncedAt ?? 1700000000000,
    lastCommit: overrides.lastCommit ?? 'abcdef1234567890',
    syncError: overrides.syncError ?? null,
  };
}

export function seedDocRepos(handle: DatabaseHandle, rows: DocRepoInsert[]): void {
  if (rows.length > 0) {
    handle.db.insert(docRepos).values(rows).run();
  }
}

/**
 * Register the workspace's `sample` repository in the persistent SQLite DB at
 * `<dataDir>/sciwork.db` (before a real server process starts). Its checkout is
 * `<dataDir>/repos/sample` and docs root `ws.docsDir` (`.../docs`), so the real
 * indexer indexes files written under `ws.docsDir` as `sample/<rel>`.
 */
export function seedWorkspaceRepo(ws: TestWorkspace): void {
  const handle = openDatabase({ path: join(ws.dataDir, 'sciwork.db') });
  try {
    seedDocRepos(handle, [
      makeDocRepoRow({ name: 'sample', title: 'Sample Docs', folder: 'docs' }),
    ]);
  } finally {
    handle.close();
  }
}

/** Build a schema-valid DocRepoView for manager fakes and API assertions. */
export function makeRepoView(
  overrides: Partial<DocRepoView> & Pick<DocRepoView, 'name'>,
): DocRepoView {
  const name = overrides.name;
  return {
    name,
    title: overrides.title ?? `Repo ${name}`,
    description: overrides.description ?? '',
    provider: overrides.provider ?? 'github',
    host: overrides.host ?? 'github.com',
    owner: overrides.owner ?? 'octo',
    repo: overrides.repo ?? name,
    folder: overrides.folder ?? 'docs',
    sourceUrl: overrides.sourceUrl ?? `https://github.com/octo/${name}`,
    ref: overrides.ref ?? null,
    addedAt: overrides.addedAt ?? 1700000000000,
    updatedAt: overrides.updatedAt ?? 1700000000000,
    lastSyncedAt: overrides.lastSyncedAt ?? 1700000000000,
    lastCommit: overrides.lastCommit ?? 'abcdef1234567890',
    syncError: overrides.syncError ?? null,
    category: overrides.category ?? null,
    autoRegisterTags: overrides.autoRegisterTags ?? true,
    counts: overrides.counts ?? {
      docs: 0,
      folders: 0,
      tags: 0,
    },
    folders: overrides.folders ?? [],
    rootDocs: overrides.rootDocs ?? 0,
  };
}

export const EMPTY_DISCOVER: DocRepoDiscoverResponse = {
  provider: 'github',
  host: 'github.com',
  owner: 'octo',
  repo: 'notes',
  sourceUrl: 'https://github.com/octo/notes',
  ref: null,
  candidates: [],
};

export interface FakeRepoManager extends RepoManagerLike {
  calls: Array<{ method: string; args: unknown[] }>;
  repos: DocRepoView[];
  roots: RepoSourceRoot[];
  categories: RepoCategoryView[];
  tags: Record<string, RepoTagView[]>;
  events: TaxonomyEvent[];
  discoverResult: DocRepoDiscoverResponse;
  discoverTagsResult: RepoTagDiscoverResponse;
  discoverHandler:
    ((input: DocRepoDiscoverRequest) => Promise<DocRepoDiscoverResponse>) | undefined;
  addHandler: ((input: DocRepoAddRequest) => Promise<DocRepoView>) | undefined;
  syncHandler: ((name: string) => Promise<DocRepoSyncResponse>) | undefined;
  removeHandler: ((name: string) => Promise<DocRepoDeleteResponse>) | undefined;
  getHandler:
    ((name: string) => DocRepoView | undefined | Promise<DocRepoView | undefined>) | undefined;
}

export interface FakeRepoManagerOptions {
  repos?: DocRepoView[];
  roots?: RepoSourceRoot[];
  discoverResult?: DocRepoDiscoverResponse;
  categories?: RepoCategoryView[];
  tags?: Record<string, RepoTagView[]>;
  events?: TaxonomyEvent[];
  discoverTagsResult?: RepoTagDiscoverResponse;
}

/** Default category dictionary mirroring the v3 migration seed in core. */
const DEFAULT_CATEGORIES: readonly RepoCategoryView[] = [
  {
    id: 'repo-cat-research',
    slug: 'research',
    name: '科研仓库',
    color: '#0969da',
    sortOrder: 0,
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
    repoCount: 0,
  },
  {
    id: 'repo-cat-software',
    slug: 'software',
    name: '软件仓库',
    color: '#8250df',
    sortOrder: 1,
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
    repoCount: 0,
  },
  {
    id: 'repo-cat-course',
    slug: 'course',
    name: '课程笔记仓库',
    color: '#1a7f37',
    sortOrder: 2,
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
    repoCount: 0,
  },
];

function fakeRepoMissing(name: string): NotFoundError {
  return new NotFoundError('文档仓库不存在', { code: 'REPO_NOT_FOUND', details: { name } });
}

function fakeCategoryMissing(id: string): NotFoundError {
  return new NotFoundError('仓库分类不存在或已删除', {
    code: 'CATEGORY_NOT_FOUND',
    details: { id },
  });
}

function fakeTagMissing(repoName: string, id: string): NotFoundError {
  return new NotFoundError('标签不存在', { code: 'TAG_NOT_FOUND', details: { repoName, id } });
}

/**
 * In-memory DocRepoManager fake. It mirrors core's sync/async shapes and error
 * codes where it matters (404 REPO_NOT_FOUND / CATEGORY_NOT_FOUND /
 * TAG_NOT_FOUND, 409 conflicts), while handlers can be overridden per test to
 * simulate AppError failures.
 */
export function createFakeRepoManager(options: FakeRepoManagerOptions = {}): FakeRepoManager {
  let clock = 1700000000000;
  let sequence = 0;
  const tick = (): number => {
    clock += 1;
    return clock;
  };
  const nextId = (prefix: string): string => `${prefix}-${(sequence += 1)}`;

  const fake: FakeRepoManager = {
    calls: [],
    repos: options.repos ?? [],
    roots: options.roots ?? [],
    categories: (options.categories ?? DEFAULT_CATEGORIES).map((category) => ({ ...category })),
    tags: options.tags ?? {},
    events: options.events ?? [],
    discoverResult: options.discoverResult ?? EMPTY_DISCOVER,
    discoverTagsResult: options.discoverTagsResult ?? { unknown: [] },
    discoverHandler: undefined,
    addHandler: undefined,
    syncHandler: undefined,
    removeHandler: undefined,
    getHandler: undefined,

    list(query: DocRepoListQuery = {}) {
      fake.calls.push({ method: 'list', args: [query] });
      if (query.category === undefined) {
        return fake.repos;
      }
      const category = fake.categories.find(
        (item) => item.slug === query.category && item.deletedAt === null,
      );
      if (category === undefined) {
        return [];
      }
      return fake.repos.filter((view) => view.category?.id === category.id);
    },
    get(name: string) {
      fake.calls.push({ method: 'get', args: [name] });
      if (fake.getHandler !== undefined) {
        return fake.getHandler(name);
      }
      return fake.repos.find((view) => view.name === name);
    },
    discover(input: DocRepoDiscoverRequest) {
      fake.calls.push({ method: 'discover', args: [input] });
      if (fake.discoverHandler !== undefined) {
        return fake.discoverHandler(input);
      }
      return Promise.resolve(fake.discoverResult);
    },
    add(input: DocRepoAddRequest) {
      fake.calls.push({ method: 'add', args: [input] });
      if (fake.addHandler !== undefined) {
        return fake.addHandler(input);
      }
      let category: RepoCategoryView | null = null;
      if (input.categoryId !== undefined && input.categoryId !== null) {
        const found = fake.categories.find(
          (item) => item.id === input.categoryId && item.deletedAt === null,
        );
        if (found === undefined) {
          return Promise.reject(fakeCategoryMissing(input.categoryId));
        }
        category = found;
      }
      const name =
        input.title !== undefined
          ? input.title
              .toLowerCase()
              .replace(/[^a-z0-9._-]+/g, '-')
              .replace(/^-+|-+$/g, '')
              .slice(0, 40) || 'repo'
          : (input.url.split('/').filter(Boolean).at(-1) ?? 'repo')
              .replace(/\.git$/, '')
              .slice(0, 40);
      const view = makeRepoView({
        name,
        title: input.title ?? `Repo ${name}`,
        description: input.description ?? '',
        folder: input.folder ?? 'docs',
        sourceUrl: input.url,
        ref: input.ref ?? null,
        category,
        autoRegisterTags: input.autoRegisterTags ?? true,
      });
      fake.repos.push(view);
      return Promise.resolve(view);
    },
    sync(name: string) {
      fake.calls.push({ method: 'sync', args: [name] });
      if (fake.syncHandler !== undefined) {
        return fake.syncHandler(name);
      }
      const repo = fake.repos.find((view) => view.name === name);
      if (repo === undefined) {
        return Promise.reject(fakeRepoMissing(name));
      }
      return Promise.resolve({ repo, reindex: EMPTY_REINDEX });
    },
    remove(name: string) {
      fake.calls.push({ method: 'remove', args: [name] });
      if (fake.removeHandler !== undefined) {
        return fake.removeHandler(name);
      }
      const index = fake.repos.findIndex((view) => view.name === name);
      if (index < 0) {
        return Promise.reject(fakeRepoMissing(name));
      }
      fake.repos.splice(index, 1);
      return Promise.resolve({ name, deleted: true, removedDocs: 0 });
    },

    // --- Repository category dictionary ----------------------------------

    updateCategory(name: string, categoryId: string | null) {
      fake.calls.push({ method: 'updateCategory', args: [name, categoryId] });
      const index = fake.repos.findIndex((view) => view.name === name);
      if (index < 0) {
        throw fakeRepoMissing(name);
      }
      const repo = fake.repos[index]!;
      if (categoryId === null) {
        const next: DocRepoView = { ...repo, category: null, updatedAt: tick() };
        fake.repos[index] = next;
        recordEvent({
          repoName: name,
          entityType: 'repo',
          entityId: name,
          action: 'repo_category_cleared',
          summary: `清空仓库分类：${name}`,
          details: {},
        });
        return next;
      }
      const category = fake.categories.find(
        (item) => item.id === categoryId && item.deletedAt === null,
      );
      if (category === undefined) {
        throw fakeCategoryMissing(categoryId);
      }
      // Assign first so the returned view's category repoCount includes this repo,
      // matching core's requireView() after the UPDATE.
      const assigned: DocRepoView = {
        ...repo,
        category: { ...category, repoCount: 0 },
        updatedAt: tick(),
      };
      fake.repos[index] = assigned;
      const next: DocRepoView = { ...assigned, category: categoryWithCount(category) };
      fake.repos[index] = next;
      recordEvent({
        repoName: name,
        entityType: 'repo',
        entityId: name,
        action: 'repo_category_assigned',
        summary: `设置仓库分类：${category.name}`,
        details: { categoryId: category.id, previousCategoryId: repo.category?.id ?? null },
      });
      return next;
    },
    listCategories(query = {}) {
      fake.calls.push({ method: 'listCategories', args: [query] });
      return fake.categories
        .filter((category) => query.includeDeleted === true || category.deletedAt === null)
        .map(categoryWithCount);
    },
    createCategory(input: RepoCategoryCreateInput) {
      fake.calls.push({ method: 'createCategory', args: [input] });
      const slug = normalizeTaxonomySlug(input.name);
      const conflict = findCategoryConflict(input.name, slug);
      if (conflict !== undefined) {
        throw new ConflictError(`仓库分类已存在：${conflict.name}`, {
          code: 'CATEGORY_ALREADY_EXISTS',
          details: {
            id: conflict.id,
            name: conflict.name,
            slug: conflict.slug,
            deletedAt: conflict.deletedAt,
          },
        });
      }
      const now = tick();
      const sortOrder =
        input.sortOrder ??
        Math.max(-1, ...fake.categories.map((category) => category.sortOrder)) + 1;
      const created: RepoCategoryView = {
        id: nextId('repo-cat'),
        slug,
        name: input.name,
        color: input.color === undefined ? null : input.color,
        sortOrder,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        repoCount: 0,
      };
      fake.categories.push(created);
      recordEvent({
        repoName: null,
        entityType: 'repo_category',
        entityId: created.id,
        action: 'repo_category_created',
        summary: `创建仓库分类：${created.name}`,
        details: { id: created.id, name: created.name, slug: created.slug },
      });
      return created;
    },
    updateCategoryDef(id: string, input: RepoCategoryUpdateInput) {
      fake.calls.push({ method: 'updateCategoryDef', args: [id, input] });
      const index = fake.categories.findIndex((category) => category.id === id);
      const existing = index < 0 ? undefined : fake.categories[index];
      if (existing === undefined || existing.deletedAt !== null) {
        throw fakeCategoryMissing(id);
      }
      if (input.name === undefined && input.color === undefined && input.sortOrder === undefined) {
        return categoryWithCount(existing);
      }
      const nextName = input.name ?? existing.name;
      const nextSlug = input.name === undefined ? existing.slug : normalizeTaxonomySlug(input.name);
      if (input.name !== undefined) {
        const conflict = findCategoryConflict(nextName, nextSlug, existing.id);
        if (conflict !== undefined) {
          throw new ConflictError(`仓库分类已存在：${conflict.name}`, {
            code: 'CATEGORY_ALREADY_EXISTS',
            details: {
              id: conflict.id,
              name: conflict.name,
              slug: conflict.slug,
              deletedAt: conflict.deletedAt,
            },
          });
        }
      }
      const updated: RepoCategoryView = {
        ...existing,
        name: nextName,
        slug: nextSlug,
        color: input.color === undefined ? existing.color : input.color,
        sortOrder: input.sortOrder ?? existing.sortOrder,
        updatedAt: tick(),
      };
      fake.categories[index] = updated;
      if (updated.slug !== existing.slug || updated.name !== existing.name) {
        fake.repos = fake.repos.map((repo) =>
          repo.category?.id === updated.id ? { ...repo, category: updated } : repo,
        );
      }
      recordEvent({
        repoName: null,
        entityType: 'repo_category',
        entityId: updated.id,
        action: 'repo_category_updated',
        summary: `更新仓库分类：${updated.name}`,
        details: { id: updated.id, previous: existing, next: updated },
      });
      return categoryWithCount(updated);
    },
    deleteCategory(id: string): RepoCategoryDeleteResponse {
      fake.calls.push({ method: 'deleteCategory', args: [id] });
      const index = fake.categories.findIndex((category) => category.id === id);
      const existing = index < 0 ? undefined : fake.categories[index];
      if (existing === undefined) {
        throw fakeCategoryMissing(id);
      }
      if (existing.deletedAt !== null) {
        return { id, deleted: true, clearedRepos: 0 };
      }
      const now = tick();
      let clearedRepos = 0;
      fake.repos = fake.repos.map((repo) => {
        if (repo.category?.id !== id) {
          return repo;
        }
        clearedRepos += 1;
        return { ...repo, category: null, updatedAt: now };
      });
      fake.categories[index] = { ...existing, deletedAt: now, updatedAt: now };
      recordEvent({
        repoName: null,
        entityType: 'repo_category',
        entityId: id,
        action: 'repo_category_deleted',
        summary: `删除仓库分类：${existing.name}`,
        details: { id, name: existing.name, slug: existing.slug, clearedRepos },
      });
      return { id, deleted: true, clearedRepos };
    },
    restoreCategory(id: string) {
      fake.calls.push({ method: 'restoreCategory', args: [id] });
      const index = fake.categories.findIndex((category) => category.id === id);
      const existing = index < 0 ? undefined : fake.categories[index];
      if (existing === undefined) {
        throw fakeCategoryMissing(id);
      }
      if (existing.deletedAt === null) {
        return categoryWithCount(existing);
      }
      const restored: RepoCategoryView = { ...existing, deletedAt: null, updatedAt: tick() };
      fake.categories[index] = restored;
      recordEvent({
        repoName: null,
        entityType: 'repo_category',
        entityId: restored.id,
        action: 'repo_category_restored',
        summary: `恢复仓库分类：${restored.name}`,
        details: { id: restored.id, name: restored.name, slug: restored.slug },
      });
      return categoryWithCount(restored);
    },

    // --- Per-repository tag definitions ----------------------------------

    listTags(name: string, query: RepoTagListQuery = {}) {
      fake.calls.push({ method: 'listTags', args: [name, query] });
      requireRepo(name);
      const list = tagList(name);
      return query.includeDeleted === true ? list : list.filter((tag) => tag.deletedAt === null);
    },
    createTag(name: string, input: RepoTagCreateInput) {
      fake.calls.push({ method: 'createTag', args: [name, input] });
      requireRepo(name);
      const list = tagList(name);
      const slug = normalizeTaxonomySlug(input.name);
      const existing = list.find((tag) => tag.slug === slug);
      if (existing !== undefined) {
        throw new ConflictError(`标签已存在：${existing.name}`, {
          code: 'TAG_ALREADY_EXISTS',
          details: {
            id: existing.id,
            repoName: name,
            slug,
            deletedAt: existing.deletedAt,
          },
        });
      }
      const now = tick();
      const created: RepoTagView = {
        id: nextId('repo-tag'),
        repoName: name,
        slug,
        name: input.name,
        color: input.color === undefined ? null : input.color,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        docCount: 0,
      };
      list.push(created);
      recordEvent({
        repoName: name,
        entityType: 'repo_tag',
        entityId: created.id,
        action: 'repo_tag_created',
        summary: `创建标签：${created.name}`,
        details: { id: created.id, repoName: name, name: created.name, slug: created.slug },
      });
      return created;
    },
    updateTag(name: string, id: string, input: RepoTagUpdateInput) {
      fake.calls.push({ method: 'updateTag', args: [name, id, input] });
      requireRepo(name);
      const list = tagList(name);
      const index = list.findIndex((tag) => tag.id === id);
      const existing = index < 0 ? undefined : list[index];
      if (existing === undefined || existing.deletedAt !== null) {
        throw fakeTagMissing(name, id);
      }
      if (input.name === undefined && input.color === undefined) {
        return existing;
      }
      const nextName = input.name ?? existing.name;
      const nextSlug = input.name === undefined ? existing.slug : normalizeTaxonomySlug(input.name);
      if (input.name !== undefined) {
        const conflict = list.find((tag) => tag.slug === nextSlug && tag.id !== existing.id);
        if (conflict !== undefined) {
          throw new ConflictError(`标签已存在：${conflict.name}`, {
            code: 'TAG_ALREADY_EXISTS',
            details: {
              id: conflict.id,
              repoName: name,
              slug: nextSlug,
              deletedAt: conflict.deletedAt,
            },
          });
        }
      }
      const updated: RepoTagView = {
        ...existing,
        name: nextName,
        slug: nextSlug,
        color: input.color === undefined ? existing.color : input.color,
        updatedAt: tick(),
      };
      list[index] = updated;
      recordEvent({
        repoName: name,
        entityType: 'repo_tag',
        entityId: updated.id,
        action: 'repo_tag_updated',
        summary: `更新标签：${updated.name}`,
        details: { id: updated.id, repoName: name },
      });
      return updated;
    },
    deleteTag(name: string, id: string) {
      fake.calls.push({ method: 'deleteTag', args: [name, id] });
      requireRepo(name);
      const list = tagList(name);
      const index = list.findIndex((tag) => tag.id === id);
      const existing = index < 0 ? undefined : list[index];
      if (existing === undefined) {
        throw fakeTagMissing(name, id);
      }
      if (existing.deletedAt !== null) {
        return existing;
      }
      const now = tick();
      const deleted: RepoTagView = { ...existing, deletedAt: now, updatedAt: now, docCount: 0 };
      list[index] = deleted;
      recordEvent({
        repoName: name,
        entityType: 'repo_tag',
        entityId: deleted.id,
        action: 'repo_tag_deleted',
        summary: `删除标签：${deleted.name}`,
        details: { id: deleted.id, repoName: name },
      });
      return deleted;
    },
    restoreTag(name: string, id: string) {
      fake.calls.push({ method: 'restoreTag', args: [name, id] });
      requireRepo(name);
      const list = tagList(name);
      const index = list.findIndex((tag) => tag.id === id);
      const existing = index < 0 ? undefined : list[index];
      if (existing === undefined) {
        throw fakeTagMissing(name, id);
      }
      if (existing.deletedAt === null) {
        return existing;
      }
      const restored: RepoTagView = { ...existing, deletedAt: null, updatedAt: tick() };
      list[index] = restored;
      recordEvent({
        repoName: name,
        entityType: 'repo_tag',
        entityId: restored.id,
        action: 'repo_tag_restored',
        summary: `恢复标签：${restored.name}`,
        details: { id: restored.id, repoName: name },
      });
      return restored;
    },
    discoverTags(name: string) {
      fake.calls.push({ method: 'discoverTags', args: [name] });
      requireRepo(name);
      return fake.discoverTagsResult;
    },
    importTags(name: string, input: RepoTagImportRequest): RepoTagImportResponse {
      fake.calls.push({ method: 'importTags', args: [name, input] });
      requireRepo(name);
      const list = tagList(name);
      const created: RepoTagView[] = [];
      const skipped: RepoTagImportResponse['skipped'] = [];
      const seen = new Set<string>();
      for (const raw of input.names) {
        const display = raw.trim();
        if (display === '' || !taxonomyNameSchema.safeParse(display).success) {
          skipped.push({ name: raw, reason: 'invalid_name' });
          continue;
        }
        const slug = normalizeTaxonomySlug(display);
        if (seen.has(slug)) {
          skipped.push({ name: display, reason: 'duplicate' });
          continue;
        }
        seen.add(slug);
        const existing = list.find((tag) => tag.slug === slug);
        if (existing !== undefined) {
          skipped.push({
            name: display,
            reason: existing.deletedAt === null ? 'already_exists' : 'tombstone_exists',
          });
          continue;
        }
        const now = tick();
        const tag: RepoTagView = {
          id: nextId('repo-tag'),
          repoName: name,
          slug,
          name: display,
          color: null,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          docCount: 0,
        };
        list.push(tag);
        created.push(tag);
        recordEvent({
          repoName: name,
          entityType: 'repo_tag',
          entityId: tag.id,
          action: 'repo_tag_imported',
          summary: `导入标签：${tag.name}`,
          details: { id: tag.id, repoName: name, name: tag.name, slug: tag.slug },
        });
      }
      return { created, skipped };
    },

    history(name?: string, limit?: number) {
      fake.calls.push({ method: 'history', args: [name, limit] });
      const events =
        name === undefined ? fake.events : fake.events.filter((event) => event.repoName === name);
      return events.slice(0, limit ?? 50);
    },

    listSourceRoots() {
      return fake.roots;
    },
  };

  function requireRepo(name: string): DocRepoView {
    const repo = fake.repos.find((view) => view.name === name);
    if (repo === undefined) {
      throw fakeRepoMissing(name);
    }
    return repo;
  }

  function tagList(name: string): RepoTagView[] {
    const existing = fake.tags[name];
    if (existing !== undefined) {
      return existing;
    }
    const created: RepoTagView[] = [];
    fake.tags[name] = created;
    return created;
  }

  function categoryWithCount(category: RepoCategoryView): RepoCategoryView {
    return {
      ...category,
      repoCount: fake.repos.filter((repo) => repo.category?.id === category.id).length,
    };
  }

  function findCategoryConflict(
    name: string,
    slug: string,
    excludeId?: string,
  ): RepoCategoryView | undefined {
    return fake.categories.find(
      (category) =>
        category.id !== excludeId &&
        (category.slug === slug ||
          normalizeTaxonomySlug(category.name) === slug ||
          category.name === name),
    );
  }

  function recordEvent(event: Omit<TaxonomyEvent, 'id' | 'createdAt'>): void {
    fake.events.unshift({
      ...event,
      id: nextId('tax-event'),
      createdAt: tick(),
    });
  }

  return fake;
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
  /** Custom repository manager fake (defaults to one exposing the `sample` docs root). */
  repoManager?: FakeRepoManager;
  /** Source roots returned by the default fake manager (default: `sample` → ws.docsDir). */
  roots?: RepoSourceRoot[];
  /** Explicit doc_repos rows; by default a row is derived per seeded docs root that is a real source root. */
  seedRepos?: DocRepoInsert[];
  seed?: DocsInsert[];
  logFile?: string;
}

export interface TestApp {
  ws: TestWorkspace;
  config: SciworkConfig;
  handle: DatabaseHandle;
  repo: ProxyRouteRepository;
  registry: ProxyRegistry;
  repoManager: FakeRepoManager;
  indexer: FakeIndexer;
  search: FakeSearch;
  logs: LogCapture;
  app: FastifyInstance;
  /** Unified feature services shared by the HTTP API (and passable to buildGateway for MCP tests). */
  services: FeatureServices;
  startedAt: number;
  close: () => Promise<void>;
}

export async function createTestApp(options: CreateTestAppOptions = {}): Promise<TestApp> {
  const ws = createWorkspace();
  const config = makeConfig(ws, options);
  const handle = openDatabase({ path: ':memory:' });
  const seedRows = options.seed ?? [];
  const defaultRoots: RepoSourceRoot[] = options.roots ?? [{ name: 'sample', path: ws.docsDir }];
  const repoManager = options.repoManager ?? createFakeRepoManager({ roots: defaultRoots });
  const roots = options.repoManager !== undefined ? repoManager.roots : defaultRoots;

  // Document fixtures always come with their repository registration so a
  // seeded doc's root is a real imported source root (unless a test explicitly
  // passes `seedRepos` to model an inconsistent/legacy database).
  const repoRows: DocRepoInsert[] =
    options.seedRepos ??
    Array.from(new Set(seedRows.map((row) => row.rootName ?? row.id.split('/')[0] ?? '')))
      .filter((name) => name.length > 0 && roots.some((root) => root.name === name))
      .map((name) => makeDocRepoRow({ name }));
  seedDocRepos(handle, repoRows);
  if (seedRows.length > 0) {
    seedDocs(handle, seedRows);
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
  const logs = createLogCapture();
  if (options.webFiles !== undefined) {
    for (const [relativePath, content] of Object.entries(options.webFiles)) {
      const target = join(ws.webDir, relativePath);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, content);
    }
  }
  const startedAt = Date.now() - 5000;
  // Build the unified feature services ONCE; the HTTP API uses these exact
  // instances and MCP tests pass the same object to buildGateway.
  const services = createFeatureServices({
    config,
    db: handle.db,
    indexer,
    repoManager,
    searchService: search,
    proxyRepository: repo,
    registry,
  });
  const app = await buildApp({
    config,
    db: handle.db,
    indexer,
    repoManager,
    searchService: search,
    proxyRepository: repo,
    registry,
    services,
    webDistDir:
      options.webDistDir ??
      (options.webFiles !== undefined ? ws.webDir : join(ws.dir, 'web-missing')),
    logger: logs.logger,
    startedAt,
  });
  return {
    ws,
    config,
    handle,
    repo,
    registry,
    repoManager,
    indexer,
    search,
    logs,
    app,
    services,
    startedAt,
    close: async () => {
      await app.close();
      handle.close();
      ws.cleanup();
    },
  };
}

export interface TestGateway {
  ws: TestWorkspace;
  config: SciworkConfig;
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
