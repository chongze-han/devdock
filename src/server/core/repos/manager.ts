import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import {
  docRepoAddRequestSchema,
  docRepoDeleteResponseSchema,
  docRepoDiscoverRequestSchema,
  docRepoSyncResponseSchema,
  type DevdockConfig,
  type DocRepoAddRequest,
  type DocRepoDeleteResponse,
  type DocRepoDiscoverRequest,
  type DocRepoDiscoverResponse,
  type DocRepoSyncResponse,
  type DocRepoView,
  type ReindexResponse,
} from '@shared/index.js';
import {
  docRepos,
  docs,
  indexErrors,
  type DevdockDb,
  type DocRepoInsert,
  type DocRepoRow,
} from '../db/index.js';
import { AppError, ConflictError, NotFoundError } from '../errors/index.js';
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
  config: DevdockConfig;
  db: DevdockDb;
  /** Injectable git runner (defaults to the real `git` CLI via execFile). */
  git?: GitExec;
  /** Indexer used after add/sync; absent means docs are not reindexed (counts stay 0/old). */
  indexer?: RepoIndexer;
  now?: () => number;
  logger?: RepoManagerLogger;
  /** Git command timeout; defaults to 120s. */
  timeoutMs?: number;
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
 * Manages repository-backed document sources stored in `doc_repos`.
 *
 * - `discover` only reads the remote (temporary `.discover-*` clone, always removed);
 * - `add` sparse-clones into a staging directory, renames it to
 *   `<dataDir>/repos/<name>`, inserts the row, then reindexes; any failure rolls
 *   back DB rows/docs/errors and the checkout directory;
 * - `sync` updates the checkout via fetch+reset, updates row metadata and
 *   reindexes; failures are recorded in `sync_error` and rethrown;
 * - `remove` deletes docs/index_errors/doc_repos in one transaction and removes
 *   the repository directory;
 * - `list`/`get`/`getView` aggregate folder trees and counts from `docs`.
 */
export class DocRepoManager {
  private readonly config: DevdockConfig;
  private readonly db: DevdockDb;
  private readonly git: GitExec;
  private readonly indexer: RepoIndexer | undefined;
  private readonly now: () => number;
  private readonly logger: RepoManagerLogger | undefined;
  private readonly timeoutMs: number;

  constructor(options: DocRepoManagerOptions) {
    this.config = options.config;
    this.db = options.db;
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
   * otherwise REPO_FOLDER_REQUIRED with candidates). Returns the aggregated view.
   */
  async add(input: DocRepoAddRequest): Promise<DocRepoView> {
    const request = parseRepoRequest(docRepoAddRequestSchema, input);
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

    let moved = false;
    let inserted = false;
    const cleanup = (): void => {
      if (inserted) {
        try {
          this.deleteRepoData(name);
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
   * transaction (FTS triggers follow docs deletes), then remove the checkout
   * directory. Returns the number of removed documents.
   */
  remove(name: string): Promise<DocRepoDeleteResponse> {
    return Promise.resolve().then(() => {
      const row = this.requireRow(name);
      const removedDocs = this.db.transaction((tx) => {
        const existing = tx
          .select({ id: docs.id })
          .from(docs)
          .where(eq(docs.rootName, row.name))
          .all();
        tx.delete(indexErrors).where(eq(indexErrors.rootName, row.name)).run();
        tx.delete(docs).where(eq(docs.rootName, row.name)).run();
        tx.delete(docRepos).where(eq(docRepos.name, row.name)).run();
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
  list(): DocRepoView[] {
    const rows = this.db.select().from(docRepos).all().sort(compareRows);
    if (rows.length === 0) {
      return [];
    }
    const names = new Set(rows.map((row) => row.name));
    const docsByRoot = new Map<string, RepoDocSummary[]>();
    const allDocs = this.db
      .select({
        rootName: docs.rootName,
        relPath: docs.relPath,
        tags: docs.tags,
        category: docs.category,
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
      bucket.push({ relPath: doc.relPath, tags: doc.tags, category: doc.category });
    }
    return rows.map((row) => buildDocRepoView(row, docsByRoot.get(row.name) ?? []));
  }

  /** View for one repository, or undefined when it does not exist. */
  get(name: string): DocRepoView | undefined {
    const row = this.getRow(name);
    if (row === undefined) {
      return undefined;
    }
    return buildDocRepoView(row, this.loadRepoDocs(row.name));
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

  private loadRepoDocs(name: string): RepoDocSummary[] {
    return this.db
      .select({ relPath: docs.relPath, tags: docs.tags, category: docs.category })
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

  private deleteRepoData(name: string): void {
    this.db.transaction((tx) => {
      tx.delete(indexErrors).where(eq(indexErrors.rootName, name)).run();
      tx.delete(docs).where(eq(docs.rootName, name)).run();
      tx.delete(docRepos).where(eq(docRepos.name, name)).run();
    });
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
