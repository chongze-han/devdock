import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import {
  LIMITS,
  docRepoAddRequestSchema,
  docRepoDeleteResponseSchema,
  docRepoDiscoverRequestSchema,
  docRepoListQuerySchema,
  docRepoUpdateRequestSchema,
  docRepoSyncResponseSchema,
  normalizeTaxonomySlug,
  repoCategoryCreateSchema,
  repoCategoryDeleteResponseSchema,
  repoCategoryUpdateSchema,
  repoTagCreateSchema,
  repoTagDiscoverResponseSchema,
  repoTagImportRequestSchema,
  repoTagImportResponseSchema,
  repoTagUpdateSchema,
  taxonomyNameSchema,
  taxonomyHistoryQuerySchema,
  type SciworkConfig,
  type DocRepoAddRequest,
  type DocRepoDeleteResponse,
  type DocRepoDiscoverRequest,
  type DocRepoDiscoverResponse,
  type DocRepoListQuery,
  type DocRepoUpdateRequest,
  type DocRepoSyncResponse,
  type DocRepoView,
  type RepoCategoryCreateInput,
  type RepoCategoryDeleteResponse,
  type RepoCategoryUpdateInput,
  type RepoCategoryView,
  type RepoTagCreateInput,
  type RepoTagDiscoverItem,
  type RepoTagDiscoverResponse,
  type RepoTagImportRequest,
  type RepoTagImportResponse,
  type RepoTagImportSkipped,
  type RepoTagUpdateInput,
  type RepoTagView,
  type TaxonomyEvent,
  type ReindexResponse,
} from '@shared/index.js';
import {
  docRepos,
  docs,
  indexErrors,
  type SciworkDb,
  type DocRepoInsert,
  type DocRepoRow,
} from '../db/index.js';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../errors/index.js';
import { getSqliteClient } from '../indexing/sqlite.js';
import {
  countActiveCategoryRecords,
  countActiveTags,
  createTaxonomyId,
  getCategoryRecord,
  getCategoryRecordBySlug,
  getTagRecord,
  getTagRecordBySlug,
  listCategoryRecords,
  listTagRecords,
  listTaxonomyEvents,
  recordTaxonomyEvent,
  refreshRepoDocsTags,
  tagDocCount,
  tagDocCounts,
  toRepoCategoryView,
  toRepoTagView,
  categoryRepoCount,
  categoryRepoCounts,
  type RepoCategoryRecord,
  type RepoTagRecord,
} from '../taxonomy/index.js';
import { discoverRepo } from './discover.js';
import {
  GIT_TIMEOUT_MS,
  cloneRepoFolder,
  createGitExec,
  redactSensitiveText,
  syncRepoFolder,
  type GitExec,
} from './git.js';
import { parseRepoRequest } from './request.js';
import {
  allocateRepoNameFromTitle,
  applyRepoOverrides,
  buildRepoSourceUrl,
  getRepoDir,
  getRepoDocsPath,
  getReposDir,
  parseRepoUrl,
  titleForFolder,
  validateRepoFolder,
  validateRepoRef,
  type ParsedRepoSource,
  type RepoRefKind,
  type RepoSourceOverrides,
} from './url.js';
import { buildDocRepoView, type RepoDocSummary } from './view.js';

export interface RepoManagerLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** Narrow indexing dependency; a content-layer DocIndexer satisfies it structurally. */
export interface RepoIndexer {
  reindexRepo(name: string): Promise<ReindexResponse>;
}

export interface DocRepoManagerOptions {
  config: SciworkConfig;
  db: SciworkDb;
  /** Injectable git runner (defaults to the real `git` CLI via execFile). */
  git?: GitExec;
  /** Indexer used after add/sync; absent means docs are not reindexed (counts stay 0/old). */
  indexer?: RepoIndexer;
  now?: () => number;
  logger?: RepoManagerLogger;
  /** Git command timeout; defaults to 120s. */
  timeoutMs?: number;
}

interface RawDocTagsRow {
  id?: unknown;
  raw_tags?: unknown;
  tags?: unknown;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return (
    typeof code === 'string' &&
    (code === 'SQLITE_CONSTRAINT_UNIQUE' ||
      code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
      code === 'SQLITE_CONSTRAINT')
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRows(a: DocRepoRow, b: DocRepoRow): number {
  return b.addedAt - a.addedAt || compareText(a.title, b.title) || compareText(a.name, b.name);
}

function errorSummary(error: unknown): string {
  if (error instanceof Error) {
    const message = redactSensitiveText(error.message).replace(/\s+/g, ' ').trim();
    return (message.length > 0 ? message : error.name).slice(0, 400);
  }
  return '未知错误';
}

function repoNotFound(name: string): NotFoundError {
  return new NotFoundError(`文档仓库不存在：${name}`, {
    code: 'REPO_NOT_FOUND',
    details: { name },
  });
}

function categoryNotFound(id: string): NotFoundError {
  return new NotFoundError('仓库分类不存在或已删除', {
    code: 'CATEGORY_NOT_FOUND',
    details: { id },
  });
}

function tagNotFound(repoName: string, id: string): NotFoundError {
  return new NotFoundError('标签不存在', {
    code: 'TAG_NOT_FOUND',
    details: { repoName, id },
  });
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // Corrupt JSON: treat as no tags.
  }
  return [];
}

function emptyReindex(total: number, completedAt: number): ReindexResponse {
  return {
    indexed: 0,
    unchanged: 0,
    removed: 0,
    errors: [],
    total,
    durationMs: 0,
    completedAt,
  };
}

/**
 * Manages repository-backed document sources stored in `doc_repos`, plus the
 * repository category dictionary and per-repository tag definitions.
 *
 * - `discover` only reads the remote (temporary `.discover-*` clone, always removed);
 * - `add` sparse-clones into a staging directory, renames it to
 *   `<dataDir>/repos/<name>`, inserts the row, then reindexes; any failure rolls
 *   back DB rows/docs/errors/tags/events and the checkout directory;
 * - `sync` updates the checkout via fetch+reset, updates row metadata and
 *   reindexes; failures are recorded in `sync_error` and rethrown;
 * - `remove` deletes docs/index_errors/doc_repos in one transaction, records a
 *   `repo_removed` event, keeps `repo_tags`/history, and removes the checkout;
 * - `list`/`get`/`getView` aggregate folder trees and counts from `docs`.
 */
export class DocRepoManager {
  private readonly config: SciworkConfig;
  private readonly db: SciworkDb;
  private readonly sqlite: ReturnType<typeof getSqliteClient>;
  private readonly git: GitExec;
  private readonly indexer: RepoIndexer | undefined;
  private readonly now: () => number;
  private readonly logger: RepoManagerLogger | undefined;
  private readonly timeoutMs: number;

  constructor(options: DocRepoManagerOptions) {
    this.config = options.config;
    this.db = options.db;
    this.sqlite = getSqliteClient(options.db);
    this.git = options.git ?? createGitExec();
    this.indexer = options.indexer;
    this.now = options.now ?? Date.now;
    this.logger = options.logger;
    this.timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
  }

  /** Discover docs-folder candidates from the remote repository (read-only). */
  async discover(input: DocRepoDiscoverRequest): Promise<DocRepoDiscoverResponse> {
    const request = parseRepoRequest(docRepoDiscoverRequestSchema, input);
    return discoverRepo({
      ...request,
      dataDir: this.config.dataDir,
      git: this.git,
      timeoutMs: this.timeoutMs,
    });
  }

  /**
   * Add a repository as a document source. Folder precedence: explicit
   * `folder` > URL path hint > discovery (root docs, then a unique candidate,
   * otherwise REPO_FOLDER_REQUIRED with candidates). `categoryId` is validated
   * before any git/disk work; `autoRegisterTags` defaults to true. Returns the
   * aggregated view.
   */
  async add(input: DocRepoAddRequest): Promise<DocRepoView> {
    const request = parseRepoRequest(docRepoAddRequestSchema, input);
    const categoryId = request.categoryId ?? null;
    const autoRegisterTags = request.autoRegisterTags ?? true;
    let category: RepoCategoryRecord | null = null;
    if (categoryId !== null) {
      category = this.requireActiveCategory(categoryId);
    }
    let source = parseRepoUrl(request.url);
    const overrides: RepoSourceOverrides = {};
    if (request.folder !== undefined) {
      overrides.folder = validateRepoFolder(request.folder);
    }
    if (request.ref !== undefined) {
      overrides.ref = validateRepoRef(request.ref);
    }
    if (overrides.folder !== undefined || overrides.ref !== undefined) {
      source = applyRepoOverrides(source, overrides);
    }

    // Explicit folder / URL path hint first; discover only when neither exists.
    let folder = source.pathHint;
    if (folder === null) {
      const discovered = await discoverRepo({
        url: request.url,
        ...(request.ref === undefined ? {} : { ref: request.ref }),
        dataDir: this.config.dataDir,
        git: this.git,
        timeoutMs: this.timeoutMs,
      });
      const candidates = discovered.candidates;
      const rootDocs = candidates.find((candidate) => candidate.path.toLowerCase() === 'docs');
      if (rootDocs !== undefined) {
        folder = rootDocs.path;
      } else if (candidates.length === 1 && candidates[0] !== undefined) {
        folder = candidates[0].path;
      } else {
        throw new AppError(
          400,
          'REPO_FOLDER_REQUIRED',
          candidates.length === 0
            ? '未在仓库中发现包含 Markdown 文档的 docs 文件夹，请显式指定 folder。'
            : `仓库中有 ${candidates.length} 个可选的文档文件夹，请显式指定 folder。`,
          { details: { candidates } },
        );
      }
    }
    const normalizedFolder = validateRepoFolder(folder);

    const title = (request.title ?? titleForFolder(normalizedFolder, source.repo)).slice(0, 120);
    const description = request.description ?? '';
    const duplicate = this.findDuplicateRow(source.cloneUrl, normalizedFolder, source.ref);
    if (duplicate !== undefined) {
      throw new ConflictError(`同一仓库的文档文件夹已添加：${duplicate.name}`, {
        code: 'REPO_ALREADY_EXISTS',
        details: { name: duplicate.name },
      });
    }

    const reposDir = resolve(getReposDir(this.config.dataDir));
    const taken = this.collectTakenNames(reposDir);
    const name = allocateRepoNameFromTitle(title, source.repo, taken);
    const repoDir = getRepoDir(this.config.dataDir, name);
    const stagingDir = join(reposDir, `.staging-${name}-${randomBytes(6).toString('hex')}`);
    const refKind: RepoRefKind | null =
      source.ref === null
        ? null
        : source.provider === 'github'
          ? 'tree'
          : source.refKind === 'tag'
            ? 'tag'
            : 'branch';
    const storedSourceUrl = buildRepoSourceUrl({
      ...source,
      refKind,
      pathHint: normalizedFolder,
    });

    // A removed repository keeps its repo_tags and taxonomy events for audit.
    // If a later add reuses the same name and fails, rollback must only delete
    // rows created by this attempt, not preserved history from earlier repos.
    const baselineTagIds = new Set(
      (
        this.sqlite.prepare('SELECT id FROM repo_tags WHERE repo_name = ?').all(name) as Array<{
          id: string;
        }>
      ).map((row) => row.id),
    );
    const baselineEventIds = new Set(
      (
        this.sqlite
          .prepare('SELECT id FROM taxonomy_events WHERE repo_name = ?')
          .all(name) as Array<{ id: string }>
      ).map((row) => row.id),
    );
    let moved = false;
    let inserted = false;
    const cleanup = (): void => {
      if (inserted) {
        try {
          this.deleteRepoData(name, baselineTagIds, baselineEventIds);
        } catch (error) {
          this.log('error', '回滚文档仓库记录失败', { name, error: errorSummary(error) });
        }
        inserted = false;
      }
      if (moved) {
        try {
          rmSync(repoDir, { recursive: true, force: true });
        } catch {
          // Best-effort rollback of the checkout directory.
        }
        moved = false;
      }
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of the staging directory.
      }
    };

    try {
      mkdirSync(reposDir, { recursive: true, mode: 0o700 });
      const cloned = await cloneRepoFolder({
        cloneUrl: source.cloneUrl,
        ref: source.ref,
        folder: normalizedFolder,
        repoDir: stagingDir,
        git: this.git,
        timeoutMs: this.timeoutMs,
      });
      if (existsSync(repoDir)) {
        throw new ConflictError(`目标仓库目录已存在：${repoDir}`, {
          code: 'REPO_ALREADY_EXISTS',
          details: { name, path: repoDir },
        });
      }
      try {
        renameSync(stagingDir, repoDir);
        moved = true;
      } catch (error) {
        if (existsSync(repoDir)) {
          throw new ConflictError(`目标仓库目录已存在：${repoDir}`, {
            code: 'REPO_ALREADY_EXISTS',
            details: { name, path: repoDir },
          });
        }
        throw error;
      }

      const timestamp = this.timestamp();
      const row: DocRepoInsert = {
        name,
        title,
        description,
        provider: source.provider,
        host: source.host,
        owner: source.owner,
        repo: source.repo,
        prefix: source.prefix,
        cloneUrl: source.cloneUrl,
        sourceUrl: storedSourceUrl,
        ref: source.ref,
        folder: normalizedFolder,
        categoryId,
        autoRegisterTags,
        addedAt: timestamp,
        updatedAt: timestamp,
        lastSyncedAt: timestamp,
        lastCommit: cloned.commit,
        syncError: null,
      };
      try {
        this.db.insert(docRepos).values(row).run();
        inserted = true;
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictError(`仓库名称已存在：${name}`, {
            code: 'REPO_ALREADY_EXISTS',
            details: { name },
          });
        }
        throw error;
      }

      this.recordEvent({
        repoName: name,
        entityType: 'repo',
        entityId: name,
        action: 'repo_added',
        summary: `添加文档仓库：${name}`,
        details: {
          name,
          title,
          folder: normalizedFolder,
          provider: source.provider,
          owner: source.owner,
          repo: source.repo,
          categoryId,
          autoRegisterTags,
        },
        createdAt: timestamp,
      });
      if (category !== null) {
        this.recordEvent({
          repoName: name,
          entityType: 'repo',
          entityId: name,
          action: 'repo_category_assigned',
          summary: `设置仓库分类：${category.name}`,
          details: {
            categoryId: category.id,
            categoryName: category.name,
            categorySlug: category.slug,
            previousCategoryId: null,
          },
          createdAt: timestamp,
        });
      }

      try {
        if (this.indexer !== undefined) {
          await this.indexer.reindexRepo(name);
        }
      } catch (error) {
        throw new AppError(
          500,
          'REPO_INDEX_FAILED',
          `文档仓库索引失败，已回滚添加操作：${errorSummary(error)}`,
          {
            details: {
              name,
              hint: '请检查 dataDir 的写入权限、磁盘空间与索引日志后重试。',
            },
          },
        );
      }

      const view = this.get(name);
      if (view === undefined) {
        throw new AppError(500, 'REPO_ADD_FAILED', '添加后无法读取文档仓库视图。', {
          details: { name, hint: '请重试；若仍失败请检查数据库状态。' },
        });
      }
      this.log('info', '文档仓库已添加', {
        name,
        provider: source.provider,
        owner: source.owner,
        repo: source.repo,
        folder: normalizedFolder,
      });
      return view;
    } catch (error) {
      cleanup();
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError(500, 'REPO_ADD_FAILED', `添加文档仓库失败：${errorSummary(error)}`, {
        details: {
          name,
          hint: '请检查 dataDir 的写入权限与磁盘空间，或查看服务日志后重试。',
        },
      });
    }
  }

  /**
   * Fetch the remote ref (or default branch) into the existing checkout,
   * verify the selected folder still contains Markdown, update row metadata,
   * and reindex. On failure the redacted message is stored in `syncError` and
   * the AppError is rethrown; indexed data is not deleted.
   */
  async sync(name: string): Promise<DocRepoSyncResponse> {
    const row = this.requireRow(name);
    const repoDir = getRepoDir(this.config.dataDir, row.name);
    try {
      if (!existsSync(repoDir)) {
        throw new AppError(409, 'REPO_DIR_MISSING', `本地仓库目录不存在，无法同步：${repoDir}`, {
          details: {
            name: row.name,
            hint: '本地仓库目录可能已被删除或移动：请移除该仓库后重新添加，或恢复目录后重试。',
          },
        });
      }
      const result = await syncRepoFolder({
        repoDir,
        ref: row.ref,
        folder: row.folder,
        git: this.git,
        timeoutMs: this.timeoutMs,
      });
      const timestamp = this.timestamp();
      this.db
        .update(docRepos)
        .set({
          lastSyncedAt: timestamp,
          lastCommit: result.commit ?? row.lastCommit ?? null,
          syncError: null,
          updatedAt: timestamp,
        })
        .where(eq(docRepos.name, row.name))
        .run();

      let reindex: ReindexResponse;
      try {
        reindex = await this.reindexRepo(row.name);
      } catch (error) {
        throw new AppError(500, 'REPO_INDEX_FAILED', `同步后索引失败：${errorSummary(error)}`, {
          details: {
            name: row.name,
            hint: '仓库文件已更新，但索引失败；可稍后重试同步或重建索引。',
          },
        });
      }
      const view = this.get(row.name);
      if (view === undefined) {
        throw repoNotFound(row.name);
      }
      const response = docRepoSyncResponseSchema.parse({ repo: view, reindex });
      this.log('info', '文档仓库已同步', {
        name: row.name,
        updated: result.updated,
        commit: result.commit,
      });
      return response;
    } catch (error) {
      const appError =
        error instanceof AppError
          ? error
          : new AppError(502, 'REPO_SYNC_FAILED', `同步文档仓库失败：${errorSummary(error)}`, {
              details: {
                name: row.name,
                hint: '请检查网络、仓库地址与 git 凭据后重试。',
              },
            });
      this.setSyncError(row.name, appError.message);
      this.log('warn', '文档仓库同步失败', {
        name: row.name,
        error: redactSensitiveText(appError.message).slice(0, 300),
      });
      throw appError;
    }
  }

  /**
   * Remove a repository: delete its docs/index_errors/doc_repos rows in one
   * transaction (FTS triggers follow docs deletes), record a `repo_removed`
   * audit event with a tag snapshot (repo_tags and taxonomy history are kept
   * for audit), then remove the checkout directory.
   */
  remove(name: string): Promise<DocRepoDeleteResponse> {
    return Promise.resolve().then(() => {
      const row = this.requireRow(name);
      const docCounts = tagDocCounts(this.sqlite, row.name);
      const tagSnapshot = listTagRecords(this.sqlite, row.name, true).map((tag) => ({
        id: tag.id,
        slug: tag.slug,
        name: tag.name,
        color: tag.color,
        deletedAt: tag.deletedAt,
        docCount: docCounts.get(tag.slug) ?? 0,
      }));
      const timestamp = this.timestamp();
      const removedDocs = this.db.transaction((tx) => {
        const existing = tx
          .select({ id: docs.id })
          .from(docs)
          .where(eq(docs.rootName, row.name))
          .all();
        tx.delete(indexErrors).where(eq(indexErrors.rootName, row.name)).run();
        tx.delete(docs).where(eq(docs.rootName, row.name)).run();
        tx.delete(docRepos).where(eq(docRepos.name, row.name)).run();
        this.recordEvent({
          repoName: row.name,
          entityType: 'repo',
          entityId: row.name,
          action: 'repo_removed',
          summary: `移除文档仓库：${row.name}`,
          details: {
            name: row.name,
            title: row.title,
            provider: row.provider,
            folder: row.folder,
            removedDocs: existing.length,
            tags: tagSnapshot,
          },
          createdAt: timestamp,
        });
        return existing.length;
      });
      const repoDir = getRepoDir(this.config.dataDir, row.name);
      try {
        rmSync(repoDir, { recursive: true, force: true });
      } catch (error) {
        this.log('warn', '清理文档仓库目录失败', { name: row.name, error: errorSummary(error) });
        throw new AppError(
          500,
          'REPO_REMOVE_FAILED',
          `仓库记录与文档已删除，但清理仓库目录失败：${repoDir}`,
          {
            details: {
              name: row.name,
              hint: '请手动删除该目录后重试；仓库记录已经删除。',
            },
          },
        );
      }
      this.log('info', '文档仓库已移除', { name: row.name, removedDocs });
      return docRepoDeleteResponseSchema.parse({ name: row.name, deleted: true, removedDocs });
    });
  }

  /** All repositories with aggregated folders/counts, newest first. */
  list(query: { category?: string } = {}): DocRepoView[] {
    const parsed: DocRepoListQuery = parseRepoRequest(docRepoListQuerySchema, query);
    const rows = this.db.select().from(docRepos).all().sort(compareRows);
    if (rows.length === 0) {
      return [];
    }
    let filteredRows = rows;
    if (parsed.category !== undefined) {
      const category = getCategoryRecordBySlug(this.sqlite, parsed.category);
      if (category === undefined || category.deletedAt !== null) {
        return [];
      }
      filteredRows = rows.filter((row) => row.categoryId === category.id);
      if (filteredRows.length === 0) {
        return [];
      }
    }
    const names = new Set(filteredRows.map((row) => row.name));
    const docsByRoot = new Map<string, RepoDocSummary[]>();
    const allDocs = this.db
      .select({
        rootName: docs.rootName,
        relPath: docs.relPath,
        tags: docs.tags,
      })
      .from(docs)
      .all();
    for (const doc of allDocs) {
      if (!names.has(doc.rootName)) {
        continue;
      }
      let bucket = docsByRoot.get(doc.rootName);
      if (bucket === undefined) {
        bucket = [];
        docsByRoot.set(doc.rootName, bucket);
      }
      bucket.push({ relPath: doc.relPath, tags: doc.tags });
    }
    const categoryRecords = new Map<string, RepoCategoryRecord>();
    for (const record of listCategoryRecords(this.sqlite, true)) {
      categoryRecords.set(record.id, record);
    }
    const repoCounts = categoryRepoCounts(this.sqlite);
    return filteredRows.map((row) => {
      const record = row.categoryId === null ? undefined : categoryRecords.get(row.categoryId);
      const categoryView =
        record === undefined || record.deletedAt !== null
          ? null
          : toRepoCategoryView(record, repoCounts.get(record.id) ?? 0);
      return buildDocRepoView(row, docsByRoot.get(row.name) ?? [], {
        category: categoryView,
        activeTagCount: countActiveTags(this.sqlite, row.name),
      });
    });
  }

  /** View for one repository, or undefined when it does not exist. */
  get(name: string): DocRepoView | undefined {
    const row = this.getRow(name);
    if (row === undefined) {
      return undefined;
    }
    return this.buildViewForRow(row, this.loadRepoDocs(row.name));
  }

  /** Alias of {@link get}; returns undefined when the repository is missing. */
  getView(name: string): DocRepoView | undefined {
    return this.get(name);
  }

  /** View for one repository; throws 404 REPO_NOT_FOUND when missing. */
  requireView(name: string): DocRepoView {
    const view = this.get(name);
    if (view === undefined) {
      throw repoNotFound(name);
    }
    return view;
  }

  /** Update the single category assigned to a repository (or clear it). */
  updateCategory(name: string, categoryId: string | null): DocRepoView {
    const row = this.requireRow(name);
    const parsed: DocRepoUpdateRequest = parseRepoRequest(docRepoUpdateRequestSchema, {
      categoryId,
    });
    const category =
      parsed.categoryId === null ? null : this.requireActiveCategory(parsed.categoryId);
    // Idempotent: assigning the current category must not add audit noise.
    if ((row.categoryId ?? null) === (category?.id ?? null)) {
      return this.buildViewForRow(row, this.loadRepoDocs(row.name));
    }
    const timestamp = this.timestamp();
    this.sqlite.transaction(() => {
      this.sqlite
        .prepare('UPDATE doc_repos SET category_id = ?, updated_at = ? WHERE name = ?')
        .run(parsed.categoryId, timestamp, row.name);
      if (category !== null) {
        this.recordEvent({
          repoName: row.name,
          entityType: 'repo',
          entityId: row.name,
          action: 'repo_category_assigned',
          summary: `设置仓库分类：${category.name}`,
          details: {
            categoryId: category.id,
            categoryName: category.name,
            categorySlug: category.slug,
            previousCategoryId: row.categoryId,
          },
          createdAt: timestamp,
        });
      } else {
        this.recordEvent({
          repoName: row.name,
          entityType: 'repo',
          entityId: row.name,
          action: 'repo_category_cleared',
          summary: `清空仓库分类：${row.name}`,
          details: { previousCategoryId: row.categoryId },
          createdAt: timestamp,
        });
      }
    })();
    return this.requireView(row.name);
  }

  // -------------------------------------------------------------------------
  // Repository category dictionary CRUD
  // -------------------------------------------------------------------------

  listCategories(options: { includeDeleted?: boolean } = {}): RepoCategoryView[] {
    const records = listCategoryRecords(this.sqlite, options.includeDeleted === true);
    const counts = categoryRepoCounts(this.sqlite);
    return records.map((record) => toRepoCategoryView(record, counts.get(record.id) ?? 0));
  }

  createCategory(input: RepoCategoryCreateInput): RepoCategoryView {
    const parsed = parseRepoRequest(repoCategoryCreateSchema, input);
    const slug = normalizeTaxonomySlug(parsed.name);
    if (slug === '') {
      throw new ValidationError('仓库分类名称无效', { details: { name: parsed.name } });
    }
    if (countActiveCategoryRecords(this.sqlite) >= LIMITS.repoCategoriesMax) {
      throw new AppError(
        400,
        'CATEGORY_LIMIT_EXCEEDED',
        `仓库分类数量不能超过 ${LIMITS.repoCategoriesMax} 个`,
      );
    }
    const existing = this.findCategoryConflict(parsed.name, slug);
    if (existing !== undefined) {
      throw new ConflictError(`仓库分类已存在：${existing.name}`, {
        code: 'CATEGORY_ALREADY_EXISTS',
        details: {
          id: existing.id,
          name: existing.name,
          slug: existing.slug,
          deletedAt: existing.deletedAt,
        },
      });
    }
    const timestamp = this.timestamp();
    const id = createTaxonomyId('repo-cat');
    const color = parsed.color === undefined ? null : parsed.color;
    const sortOrder = parsed.sortOrder ?? this.nextCategorySortOrder();
    this.sqlite.transaction(() => {
      this.sqlite
        .prepare(
          `INSERT INTO repo_categories
            (id, slug, name, color, sort_order, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(id, slug, parsed.name, color, sortOrder, timestamp, timestamp);
      this.recordEvent({
        repoName: null,
        entityType: 'repo_category',
        entityId: id,
        action: 'repo_category_created',
        summary: `创建仓库分类：${parsed.name}`,
        details: { id, name: parsed.name, slug, color, sortOrder },
        createdAt: timestamp,
      });
    })();
    return toRepoCategoryView(
      {
        id,
        slug,
        name: parsed.name,
        color,
        sortOrder,
        createdAt: timestamp,
        updatedAt: timestamp,
        deletedAt: null,
      },
      0,
    );
  }

  updateCategoryDef(id: string, input: RepoCategoryUpdateInput): RepoCategoryView {
    const parsed = parseRepoRequest(repoCategoryUpdateSchema, input);
    const record = getCategoryRecord(this.sqlite, id);
    if (record === undefined || record.deletedAt !== null) {
      throw categoryNotFound(id);
    }
    if (parsed.name === undefined && parsed.color === undefined && parsed.sortOrder === undefined) {
      return toRepoCategoryView(record, categoryRepoCount(this.sqlite, record.id));
    }
    const nextName = parsed.name ?? record.name;
    const nextSlug = parsed.name !== undefined ? normalizeTaxonomySlug(parsed.name) : record.slug;
    if (nextSlug === '') {
      throw new ValidationError('仓库分类名称无效', { details: { name: nextName } });
    }
    if (parsed.name !== undefined) {
      const conflict = this.findCategoryConflict(nextName, nextSlug, record.id);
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
    const nextColor = parsed.color === undefined ? record.color : parsed.color;
    const nextSortOrder = parsed.sortOrder ?? record.sortOrder;
    const timestamp = this.timestamp();
    this.sqlite.transaction(() => {
      this.sqlite
        .prepare(
          `UPDATE repo_categories
           SET name = ?, slug = ?, color = ?, sort_order = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextName, nextSlug, nextColor, nextSortOrder, timestamp, record.id);
      this.recordEvent({
        repoName: null,
        entityType: 'repo_category',
        entityId: record.id,
        action: 'repo_category_updated',
        summary: `更新仓库分类：${nextName}`,
        details: {
          id: record.id,
          previous: {
            name: record.name,
            slug: record.slug,
            color: record.color,
            sortOrder: record.sortOrder,
          },
          next: { name: nextName, slug: nextSlug, color: nextColor, sortOrder: nextSortOrder },
        },
        createdAt: timestamp,
      });
    })();
    const updated: RepoCategoryRecord = {
      ...record,
      name: nextName,
      slug: nextSlug,
      color: nextColor,
      sortOrder: nextSortOrder,
      updatedAt: timestamp,
    };
    return toRepoCategoryView(updated, categoryRepoCount(this.sqlite, record.id));
  }

  deleteCategory(id: string): RepoCategoryDeleteResponse {
    const record = getCategoryRecord(this.sqlite, id);
    if (record === undefined) {
      throw categoryNotFound(id);
    }
    if (record.deletedAt !== null) {
      return repoCategoryDeleteResponseSchema.parse({ id, deleted: true, clearedRepos: 0 });
    }
    const timestamp = this.timestamp();
    let clearedRepos = 0;
    this.sqlite.transaction(() => {
      const affectedRows = this.sqlite
        .prepare('SELECT name FROM doc_repos WHERE category_id = ? ORDER BY name ASC')
        .all(record.id) as Array<{ name?: unknown }>;
      const affected: string[] = [];
      for (const row of affectedRows) {
        if (typeof row.name === 'string') {
          affected.push(row.name);
        }
      }
      const updateResult = this.sqlite
        .prepare('UPDATE doc_repos SET category_id = NULL, updated_at = ? WHERE category_id = ?')
        .run(timestamp, record.id);
      clearedRepos = updateResult.changes;
      this.sqlite
        .prepare('UPDATE repo_categories SET deleted_at = ?, updated_at = ? WHERE id = ?')
        .run(timestamp, timestamp, record.id);
      this.recordEvent({
        repoName: null,
        entityType: 'repo_category',
        entityId: record.id,
        action: 'repo_category_deleted',
        summary: `删除仓库分类：${record.name}`,
        details: {
          id: record.id,
          name: record.name,
          slug: record.slug,
          clearedRepos,
          repos: affected,
        },
        createdAt: timestamp,
      });
      for (const repoName of affected) {
        this.recordEvent({
          repoName,
          entityType: 'repo',
          entityId: repoName,
          action: 'repo_category_cleared',
          summary: `清空仓库分类：${repoName}`,
          details: {
            categoryId: record.id,
            categoryName: record.name,
            categorySlug: record.slug,
          },
          createdAt: timestamp,
        });
      }
    })();
    return repoCategoryDeleteResponseSchema.parse({ id, deleted: true, clearedRepos });
  }

  restoreCategory(id: string): RepoCategoryView {
    const record = getCategoryRecord(this.sqlite, id);
    if (record === undefined) {
      throw categoryNotFound(id);
    }
    if (record.deletedAt === null) {
      return toRepoCategoryView(record, categoryRepoCount(this.sqlite, record.id));
    }
    if (countActiveCategoryRecords(this.sqlite) >= LIMITS.repoCategoriesMax) {
      throw new AppError(
        400,
        'CATEGORY_LIMIT_EXCEEDED',
        `仓库分类数量不能超过 ${LIMITS.repoCategoriesMax} 个`,
      );
    }
    const timestamp = this.timestamp();
    this.sqlite.transaction(() => {
      this.sqlite
        .prepare('UPDATE repo_categories SET deleted_at = NULL, updated_at = ? WHERE id = ?')
        .run(timestamp, record.id);
      this.recordEvent({
        repoName: null,
        entityType: 'repo_category',
        entityId: record.id,
        action: 'repo_category_restored',
        summary: `恢复仓库分类：${record.name}`,
        details: { id: record.id, name: record.name, slug: record.slug },
        createdAt: timestamp,
      });
    })();
    const updated: RepoCategoryRecord = { ...record, deletedAt: null, updatedAt: timestamp };
    return toRepoCategoryView(updated, categoryRepoCount(this.sqlite, record.id));
  }

  // -------------------------------------------------------------------------
  // Per-repository tag definitions CRUD
  // -------------------------------------------------------------------------

  listTags(name: string, options: { includeDeleted?: boolean } = {}): RepoTagView[] {
    const row = this.requireRow(name);
    const records = listTagRecords(this.sqlite, row.name, options.includeDeleted === true);
    const counts = tagDocCounts(this.sqlite, row.name);
    return records.map((record) => toRepoTagView(record, counts.get(record.slug) ?? 0));
  }

  createTag(name: string, input: RepoTagCreateInput): RepoTagView {
    const row = this.requireRow(name);
    const parsed = parseRepoRequest(repoTagCreateSchema, input);
    const slug = normalizeTaxonomySlug(parsed.name);
    if (slug === '') {
      throw new ValidationError('标签名称无效', { details: { name: parsed.name } });
    }
    if (countActiveTags(this.sqlite, row.name) >= LIMITS.repoTagsMax) {
      throw new AppError(
        400,
        'TAG_LIMIT_EXCEEDED',
        `每个仓库的标签数量不能超过 ${LIMITS.repoTagsMax} 个`,
        { details: { repoName: row.name } },
      );
    }
    const existing = getTagRecordBySlug(this.sqlite, row.name, slug);
    if (existing !== undefined) {
      throw new ConflictError(`标签已存在：${existing.name}`, {
        code: 'TAG_ALREADY_EXISTS',
        details: {
          id: existing.id,
          repoName: row.name,
          slug,
          deletedAt: existing.deletedAt,
        },
      });
    }
    const timestamp = this.timestamp();
    const id = createTaxonomyId('repo-tag');
    const color = parsed.color === undefined ? null : parsed.color;
    const record: RepoTagRecord = {
      id,
      repoName: row.name,
      slug,
      name: parsed.name,
      color,
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
    };
    this.sqlite.transaction(() => {
      this.sqlite
        .prepare(
          `INSERT INTO repo_tags
            (id, repo_name, slug, name, color, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          record.id,
          record.repoName,
          record.slug,
          record.name,
          record.color,
          timestamp,
          timestamp,
        );
      this.recordEvent({
        repoName: row.name,
        entityType: 'repo_tag',
        entityId: record.id,
        action: 'repo_tag_created',
        summary: `创建标签：${record.name}`,
        details: { id: record.id, repoName: row.name, name: record.name, slug: record.slug, color },
        createdAt: timestamp,
      });
    })();
    refreshRepoDocsTags(this.sqlite, row.name, timestamp);
    return toRepoTagView(record, tagDocCount(this.sqlite, row.name, record.slug));
  }

  updateTag(name: string, id: string, input: RepoTagUpdateInput): RepoTagView {
    const row = this.requireRow(name);
    const parsed = parseRepoRequest(repoTagUpdateSchema, input);
    const existing = getTagRecord(this.sqlite, row.name, id);
    if (existing === undefined || existing.deletedAt !== null) {
      throw tagNotFound(row.name, id);
    }
    if (parsed.name === undefined && parsed.color === undefined) {
      return toRepoTagView(existing, tagDocCount(this.sqlite, row.name, existing.slug));
    }
    const nextName = parsed.name ?? existing.name;
    const nextSlug = parsed.name !== undefined ? normalizeTaxonomySlug(parsed.name) : existing.slug;
    if (nextSlug === '') {
      throw new ValidationError('标签名称无效', { details: { name: nextName } });
    }
    if (nextSlug !== existing.slug) {
      const conflict = getTagRecordBySlug(this.sqlite, row.name, nextSlug);
      if (conflict !== undefined && conflict.id !== existing.id) {
        throw new ConflictError(`标签已存在：${conflict.name}`, {
          code: 'TAG_ALREADY_EXISTS',
          details: {
            id: conflict.id,
            repoName: row.name,
            slug: nextSlug,
            deletedAt: conflict.deletedAt,
          },
        });
      }
    }
    const nextColor = parsed.color === undefined ? existing.color : parsed.color;
    const timestamp = this.timestamp();
    this.sqlite.transaction(() => {
      this.sqlite
        .prepare(
          `UPDATE repo_tags
           SET name = ?, slug = ?, color = ?, updated_at = ?
           WHERE repo_name = ? AND id = ?`,
        )
        .run(nextName, nextSlug, nextColor, timestamp, row.name, existing.id);
      this.recordEvent({
        repoName: row.name,
        entityType: 'repo_tag',
        entityId: existing.id,
        action: 'repo_tag_updated',
        summary: `更新标签：${nextName}`,
        details: {
          id: existing.id,
          repoName: row.name,
          previous: { name: existing.name, slug: existing.slug, color: existing.color },
          next: { name: nextName, slug: nextSlug, color: nextColor },
        },
        createdAt: timestamp,
      });
    })();
    refreshRepoDocsTags(this.sqlite, row.name, timestamp);
    const updated: RepoTagRecord = {
      ...existing,
      name: nextName,
      slug: nextSlug,
      color: nextColor,
      updatedAt: timestamp,
    };
    return toRepoTagView(updated, tagDocCount(this.sqlite, row.name, updated.slug));
  }

  deleteTag(name: string, id: string): RepoTagView {
    const row = this.requireRow(name);
    const existing = getTagRecord(this.sqlite, row.name, id);
    if (existing === undefined) {
      throw tagNotFound(row.name, id);
    }
    if (existing.deletedAt !== null) {
      return toRepoTagView(existing, tagDocCount(this.sqlite, row.name, existing.slug));
    }
    const timestamp = this.timestamp();
    this.sqlite.transaction(() => {
      this.sqlite
        .prepare(
          'UPDATE repo_tags SET deleted_at = ?, updated_at = ? WHERE repo_name = ? AND id = ?',
        )
        .run(timestamp, timestamp, row.name, existing.id);
      this.recordEvent({
        repoName: row.name,
        entityType: 'repo_tag',
        entityId: existing.id,
        action: 'repo_tag_deleted',
        summary: `删除标签：${existing.name}`,
        details: {
          id: existing.id,
          repoName: row.name,
          name: existing.name,
          slug: existing.slug,
        },
        createdAt: timestamp,
      });
    })();
    refreshRepoDocsTags(this.sqlite, row.name, timestamp);
    const updated: RepoTagRecord = { ...existing, deletedAt: timestamp, updatedAt: timestamp };
    return toRepoTagView(updated, tagDocCount(this.sqlite, row.name, updated.slug));
  }

  restoreTag(name: string, id: string): RepoTagView {
    const row = this.requireRow(name);
    const existing = getTagRecord(this.sqlite, row.name, id);
    if (existing === undefined) {
      throw tagNotFound(row.name, id);
    }
    if (existing.deletedAt === null) {
      return toRepoTagView(existing, tagDocCount(this.sqlite, row.name, existing.slug));
    }
    if (countActiveTags(this.sqlite, row.name) >= LIMITS.repoTagsMax) {
      throw new AppError(
        400,
        'TAG_LIMIT_EXCEEDED',
        `每个仓库的标签数量不能超过 ${LIMITS.repoTagsMax} 个`,
        { details: { repoName: row.name } },
      );
    }
    const timestamp = this.timestamp();
    this.sqlite.transaction(() => {
      this.sqlite
        .prepare(
          'UPDATE repo_tags SET deleted_at = NULL, updated_at = ? WHERE repo_name = ? AND id = ?',
        )
        .run(timestamp, row.name, existing.id);
      this.recordEvent({
        repoName: row.name,
        entityType: 'repo_tag',
        entityId: existing.id,
        action: 'repo_tag_restored',
        summary: `恢复标签：${existing.name}`,
        details: {
          id: existing.id,
          repoName: row.name,
          name: existing.name,
          slug: existing.slug,
        },
        createdAt: timestamp,
      });
    })();
    refreshRepoDocsTags(this.sqlite, row.name, timestamp);
    const updated: RepoTagRecord = { ...existing, deletedAt: null, updatedAt: timestamp };
    return toRepoTagView(updated, tagDocCount(this.sqlite, row.name, updated.slug));
  }

  discoverTags(name: string): RepoTagDiscoverResponse {
    const row = this.requireRow(name);
    const knownSlugs = new Set(
      listTagRecords(this.sqlite, row.name, true).map((record) => record.slug),
    );
    const rows = this.sqlite
      .prepare('SELECT id, raw_tags, tags FROM docs WHERE root_name = ? ORDER BY id ASC')
      .all(row.name) as RawDocTagsRow[];
    const unknown = new Map<string, RepoTagDiscoverItem>();
    for (const docRow of rows) {
      const rawTags = parseStringArray(docRow.raw_tags);
      const tags = rawTags.length > 0 ? rawTags : parseStringArray(docRow.tags);
      const seenInDoc = new Set<string>();
      for (const rawTag of tags) {
        const display = rawTag.trim();
        if (display === '') {
          continue;
        }
        const slug = normalizeTaxonomySlug(display);
        if (slug === '' || knownSlugs.has(slug) || seenInDoc.has(slug)) {
          continue;
        }
        seenInDoc.add(slug);
        const current = unknown.get(slug);
        if (current === undefined) {
          unknown.set(slug, { name: display, slug, docCount: 1 });
        } else {
          current.docCount += 1;
        }
      }
    }
    const items = [...unknown.values()].sort(
      (a, b) => b.docCount - a.docCount || compareText(a.slug, b.slug),
    );
    return repoTagDiscoverResponseSchema.parse({ unknown: items });
  }

  importTags(name: string, input: RepoTagImportRequest): RepoTagImportResponse {
    const row = this.requireRow(name);
    const parsed = parseRepoRequest(repoTagImportRequestSchema, input);
    const existingBySlug = new Map(
      listTagRecords(this.sqlite, row.name, true).map((record) => [record.slug, record]),
    );
    let activeCount = countActiveTags(this.sqlite, row.name);
    const seenInRequest = new Set<string>();
    const createdRecords: RepoTagRecord[] = [];
    const skipped: RepoTagImportSkipped[] = [];
    const timestamp = this.timestamp();
    this.sqlite.transaction(() => {
      for (const rawName of parsed.names) {
        const display = rawName.trim();
        if (display === '' || !taxonomyNameSchema.safeParse(display).success) {
          skipped.push({ name: rawName, reason: 'invalid_name' });
          continue;
        }
        const slug = normalizeTaxonomySlug(display);
        if (seenInRequest.has(slug)) {
          skipped.push({ name: display, reason: 'duplicate' });
          continue;
        }
        seenInRequest.add(slug);
        const existing = existingBySlug.get(slug);
        if (existing !== undefined) {
          skipped.push({
            name: display,
            reason: existing.deletedAt === null ? 'already_exists' : 'tombstone_exists',
          });
          continue;
        }
        if (activeCount >= LIMITS.repoTagsMax) {
          skipped.push({ name: display, reason: 'limit_exceeded' });
          continue;
        }
        const id = createTaxonomyId('repo-tag');
        const record: RepoTagRecord = {
          id,
          repoName: row.name,
          slug,
          name: display,
          color: null,
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null,
        };
        this.sqlite
          .prepare(
            `INSERT INTO repo_tags
              (id, repo_name, slug, name, color, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)`,
          )
          .run(record.id, record.repoName, record.slug, record.name, timestamp, timestamp);
        existingBySlug.set(slug, record);
        activeCount += 1;
        createdRecords.push(record);
        this.recordEvent({
          repoName: row.name,
          entityType: 'repo_tag',
          entityId: record.id,
          action: 'repo_tag_imported',
          summary: `导入标签：${record.name}`,
          details: { id: record.id, repoName: row.name, name: record.name, slug: record.slug },
          createdAt: timestamp,
        });
      }
    })();
    if (createdRecords.length > 0) {
      refreshRepoDocsTags(this.sqlite, row.name, timestamp);
    }
    const counts = tagDocCounts(this.sqlite, row.name);
    return repoTagImportResponseSchema.parse({
      created: createdRecords.map((record) => toRepoTagView(record, counts.get(record.slug) ?? 0)),
      skipped,
    });
  }

  /** Newest-first taxonomy audit history, optionally filtered by repository. */
  history(name?: string, limit?: number): TaxonomyEvent[] {
    const parsed = parseRepoRequest(taxonomyHistoryQuerySchema, {
      ...(name !== undefined ? { repo: name } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return listTaxonomyEvents(this.sqlite, {
      ...(parsed.repo !== undefined ? { repoName: parsed.repo } : {}),
      limit: parsed.limit,
    });
  }

  /** Absolute selected docs folder path for a repository (existence not checked). */
  resolveDocsPath(name: string): string {
    const row = this.requireRow(name);
    return getRepoDocsPath(this.config.dataDir, row.name, row.folder);
  }

  /**
   * Source roots for docs/assets: every repository's selected docs folder
   * (`<dataDir>/repos/<name>/<folder>`), even when its checkout directory is
   * temporarily missing. Synchronous; sorted by name.
   */
  listSourceRoots(): Array<{ name: string; path: string }> {
    const rows = this.db
      .select({ name: docRepos.name, folder: docRepos.folder })
      .from(docRepos)
      .all()
      .sort((a, b) => compareText(a.name, b.name));
    return rows.map((row) => ({
      name: row.name,
      path: getRepoDocsPath(this.config.dataDir, row.name, row.folder),
    }));
  }

  private timestamp(): number {
    return Math.max(0, Math.trunc(this.now()));
  }

  private recordEvent(
    input: Omit<Parameters<typeof recordTaxonomyEvent>[1], 'createdAt'> & { createdAt?: number },
  ): void {
    recordTaxonomyEvent(this.sqlite, {
      ...input,
      createdAt: input.createdAt ?? this.timestamp(),
    });
  }

  private getRow(name: string): DocRepoRow | undefined {
    return this.db.select().from(docRepos).where(eq(docRepos.name, name)).get();
  }

  private requireRow(name: string): DocRepoRow {
    const row = this.getRow(name);
    if (row === undefined) {
      throw repoNotFound(name);
    }
    return row;
  }

  private requireActiveCategory(id: string): RepoCategoryRecord {
    const record = getCategoryRecord(this.sqlite, id);
    if (record === undefined || record.deletedAt !== null) {
      throw categoryNotFound(id);
    }
    return record;
  }

  private findCategoryConflict(
    name: string,
    slug: string,
    excludeId?: string,
  ): RepoCategoryRecord | undefined {
    const normalizedName = normalizeTaxonomySlug(name);
    for (const record of listCategoryRecords(this.sqlite, true)) {
      if (record.id === excludeId) {
        continue;
      }
      if (record.slug === slug || normalizeTaxonomySlug(record.name) === normalizedName) {
        return record;
      }
    }
    return undefined;
  }

  private nextCategorySortOrder(): number {
    const row = this.sqlite
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM repo_categories')
      .get() as { max_sort?: unknown } | undefined;
    const current =
      typeof row?.max_sort === 'number' && Number.isFinite(row.max_sort)
        ? Math.trunc(row.max_sort)
        : -1;
    return Math.max(0, current + 1);
  }

  private buildViewForRow(row: DocRepoRow, repoDocs: RepoDocSummary[]): DocRepoView {
    let category: RepoCategoryView | null = null;
    if (row.categoryId !== null) {
      const record = getCategoryRecord(this.sqlite, row.categoryId);
      if (record !== undefined && record.deletedAt === null) {
        category = toRepoCategoryView(record, categoryRepoCount(this.sqlite, record.id));
      }
    }
    return buildDocRepoView(row, repoDocs, {
      category,
      activeTagCount: countActiveTags(this.sqlite, row.name),
      includeFiles: true,
    });
  }

  private loadRepoDocs(name: string): RepoDocSummary[] {
    return this.db
      .select({ id: docs.id, relPath: docs.relPath, title: docs.title, tags: docs.tags })
      .from(docs)
      .where(eq(docs.rootName, name))
      .all();
  }

  private findDuplicateRow(
    cloneUrl: string,
    folder: string,
    ref: string | null,
  ): DocRepoRow | undefined {
    return this.db
      .select()
      .from(docRepos)
      .all()
      .find(
        (row) =>
          row.cloneUrl === cloneUrl && row.folder === folder && (row.ref ?? null) === (ref ?? null),
      );
  }

  private collectTakenNames(reposDir: string): string[] {
    const names = this.db
      .select({ name: docRepos.name })
      .from(docRepos)
      .all()
      .map((row) => row.name);
    try {
      for (const entry of readdirSync(reposDir)) {
        if (entry.startsWith('.') || entry.endsWith('.source.json')) {
          continue;
        }
        names.push(entry);
      }
    } catch {
      // Missing repos directory: no on-disk names to avoid yet.
    }
    return names;
  }

  private async reindexRepo(name: string): Promise<ReindexResponse> {
    if (this.indexer !== undefined) {
      return this.indexer.reindexRepo(name);
    }
    const completedAt = this.timestamp();
    const rows = this.db.select({ id: docs.id }).from(docs).where(eq(docs.rootName, name)).all();
    return emptyReindex(rows.length, completedAt);
  }

  /**
   * Rollback helper for failed `add`: removes the repository row plus any
   * docs/errors and taxonomy rows/events created during the failed attempt.
   * Pre-existing tag/event ids are preserved so a failed re-add with the same
   * name cannot erase history retained by an earlier `remove`.
   * `remove` intentionally does NOT use this helper (it preserves tags/history).
   */
  private deleteRepoData(
    name: string,
    baselineTagIds: ReadonlySet<string>,
    baselineEventIds: ReadonlySet<string>,
  ): void {
    this.sqlite.transaction(() => {
      const currentTags = this.sqlite
        .prepare('SELECT id FROM repo_tags WHERE repo_name = ?')
        .all(name) as Array<{ id: string }>;
      for (const row of currentTags) {
        if (!baselineTagIds.has(row.id)) {
          this.sqlite.prepare('DELETE FROM repo_tags WHERE id = ?').run(row.id);
        }
      }
      const currentEvents = this.sqlite
        .prepare('SELECT id FROM taxonomy_events WHERE repo_name = ?')
        .all(name) as Array<{ id: string }>;
      for (const row of currentEvents) {
        if (!baselineEventIds.has(row.id)) {
          this.sqlite.prepare('DELETE FROM taxonomy_events WHERE id = ?').run(row.id);
        }
      }
      this.sqlite.prepare('DELETE FROM index_errors WHERE root_name = ?').run(name);
      this.sqlite.prepare('DELETE FROM docs WHERE root_name = ?').run(name);
      this.sqlite.prepare('DELETE FROM doc_repos WHERE name = ?').run(name);
    })();
  }

  private setSyncError(name: string, message: string): void {
    const cleaned =
      redactSensitiveText(message).replace(/\s+/g, ' ').trim().slice(0, 500) || '同步失败';
    try {
      this.db.update(docRepos).set({ syncError: cleaned }).where(eq(docRepos.name, name)).run();
    } catch (error) {
      this.log('error', '写入同步错误信息失败', { name, error: errorSummary(error) });
    }
  }

  private log(
    level: 'info' | 'warn' | 'error',
    message: string,
    fields?: Record<string, unknown>,
  ): void {
    if (this.logger === undefined) {
      return;
    }
    try {
      this.logger[level](message, fields);
    } catch {
      // Logging must never break repository management.
    }
  }
}

/** Factory for the repository manager (same class, DI-friendly call style). */
export function createDocRepoManager(options: DocRepoManagerOptions): DocRepoManager {
  return new DocRepoManager(options);
}

/** Re-exported for convenience when consumers type parsed sources. */
export type { ParsedRepoSource };
