import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { eq } from 'drizzle-orm';
import {
  docDirectoryFromId,
  reindexResponseSchema,
  type SciworkConfig,
  type DocStats,
  type ReindexError,
  type ReindexResponse,
} from '@shared/index.js';
import { docs, type SciworkDb } from '../db/index.js';
import { NotFoundError } from '../errors/index.js';
import { MARKDOWN_RENDER_VERSION, renderMarkdown } from '../markdown/index.js';
import { resolveDocTags } from '../taxonomy/index.js';
import { scanRoot } from './scan.js';
import { getSqliteClient } from './sqlite.js';
import { collectDocStats } from './stats.js';
import type {
  IndexerLogger,
  IndexerOptions,
  IndexerStatus,
  ScannedFile,
  ScanRootTarget,
} from './types.js';

const MAX_ERROR_LENGTH = 1000;
const META_LAST_INDEXED_AT = 'lastIndexedAt';
const META_RENDER_VERSION_PREFIX = 'renderVersion:';
const ROOT_ERROR_RELPATH = '';
const REPO_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

interface ExistingDocRow {
  id: string;
  rel_path: string;
  content_hash: string;
  mtime_ms: number;
  size: number;
}

interface ErrorIdRow {
  id: string;
}

interface SourceIndexResult {
  indexed: number;
  unchanged: number;
  removed: number;
}

interface StoredError {
  id: string;
  rootName: string;
  relPath: string;
  error: string;
  failedAt: number;
}

/** A row from `doc_repos` plus the derived docs root description. */
interface DocRepoSource {
  name: string;
  title: string;
  folder: string;
  addedAt: number;
}

interface RawRepoRow {
  name?: unknown;
  title?: unknown;
  folder?: unknown;
  added_at?: unknown;
}

interface ReindexCounts {
  startedAt: number;
  runTimestamp: number;
  indexed: number;
  unchanged: number;
  removed: number;
  errors: ReindexError[];
}

function resolveNow(options: IndexerOptions): () => number {
  if (options.now !== undefined) {
    return options.now;
  }
  const clock = options.clock;
  if (typeof clock === 'function') {
    return clock;
  }
  if (clock !== undefined) {
    return () => clock.now();
  }
  return Date.now;
}

function errorMessage(error: unknown): string {
  let raw: string;
  if (error instanceof Error) {
    raw = error.message.trim() === '' ? error.name : error.message;
  } else if (typeof error === 'string') {
    raw = error;
  } else {
    raw = '未知错误';
  }
  const collapsed = raw.replace(/\s+/gu, ' ').trim() || '未知错误';
  return collapsed.length > MAX_ERROR_LENGTH ? collapsed.slice(0, MAX_ERROR_LENGTH) : collapsed;
}

function toNonNegativeTimestamp(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function isInsideOrEqual(base: string, target: string): boolean {
  const rel = relative(base, target);
  if (rel === '') {
    return true;
  }
  if (isAbsolute(rel)) {
    return false;
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

function isStrictlyInside(base: string, target: string): boolean {
  const rel = relative(base, target);
  if (rel === '' || isAbsolute(rel)) {
    return false;
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

/**
 * Normalize the repository `folder` column into a safe relative POSIX path.
 * Empty string / `.` mean the repository root. Returns null when the value is
 * absolute or contains traversal / NUL / empty segments.
 */
function normalizeRepoFolder(folder: string): string | null {
  let normalized = folder
    .trim()
    .replace(/\\/gu, '/')
    .replace(/^\.\/+/u, '')
    .replace(/\/+$/u, '');
  if (normalized === '' || normalized === '.') {
    return '';
  }
  if (normalized.startsWith('/') || normalized.includes('\0')) {
    return null;
  }
  const parts = normalized.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') {
      return null;
    }
  }
  normalized = parts.join('/');
  return normalized;
}

function toRepoSource(row: RawRepoRow | undefined): DocRepoSource | undefined {
  if (row === undefined || typeof row.name !== 'string' || row.name === '') {
    return undefined;
  }
  return {
    name: row.name,
    title: typeof row.title === 'string' && row.title.trim() !== '' ? row.title : row.name,
    folder: typeof row.folder === 'string' ? row.folder : '',
    addedAt: typeof row.added_at === 'number' && Number.isFinite(row.added_at) ? row.added_at : 0,
  };
}

/**
 * Repository-backed document indexer.
 *
 * Document sources are exclusively rows in `doc_repos` (GitHub/Gitea repos
 * imported through the docs feature). There are no local config roots and no
 * filesystem watcher: callers run `reindex()` for a full pass, or
 * `reindexRepo(name)` after adding/syncing one repository. Both share one
 * serial queue.
 *
 * - docs root for a source = `<dataDir>/repos/<name>/<folder>` (folder ''/'.'
 *   means the checkout root); realpath containment is enforced against the
 *   checkout directory so a symlinked folder cannot escape the repository.
 * - unchanged mtime+size files are skipped without reading; changed files are
 *   hash-compared, and only content changes are re-rendered.
 * - per-file failures are isolated and recorded in `index_errors`.
 * - docs rows are upserted/deleted through drizzle; FTS triggers follow.
 */
export class DocIndexer {
  private readonly config: SciworkConfig;
  private readonly db: SciworkDb;
  private readonly sqlite: ReturnType<typeof getSqliteClient>;
  private readonly logger: IndexerLogger | undefined;
  private readonly now: () => number;
  private lastIndexedAt: number | null = null;
  private pending = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: IndexerOptions) {
    this.config = options.config;
    this.db = options.db;
    this.sqlite = getSqliteClient(options.db);
    this.logger = options.logger;
    this.now = resolveNow(options);
    this.lastIndexedAt = this.readLastIndexedAt();
  }

  /**
   * Re-scan every repository source in `doc_repos`. Sources removed from the
   * table (or the whole table being empty) have their docs and errors cleaned.
   * Concurrent calls are serialized: later calls see earlier results.
   */
  reindex(): Promise<ReindexResponse> {
    return this.enqueue(() => this.runReindex());
  }

  /**
   * Re-scan exactly one repository source, leaving other repositories' docs
   * untouched. A missing `doc_repos` row rejects with 404 `REPO_NOT_FOUND`;
   * a missing/unreadable checkout or docs folder is reported as a root-level
   * error inside the resolved `ReindexResponse` (that repo's docs are cleared).
   */
  reindexRepo(name: string): Promise<ReindexResponse> {
    return this.enqueue(() => this.runReindexRepo(name));
  }

  status(): IndexerStatus {
    return {
      indexing: this.pending > 0,
      lastIndexedAt: this.lastIndexedAt,
    };
  }

  getStats(): Promise<DocStats> {
    return Promise.resolve(
      collectDocStats({
        db: this.db,
        lastIndexedAt: this.lastIndexedAt,
        indexing: this.pending > 0,
      }),
    );
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    this.pending += 1;
    const run = this.queue.then(
      () => task(),
      () => task(),
    );
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run.finally(() => {
      this.pending = Math.max(0, this.pending - 1);
    });
  }

  private readRepoSources(): DocRepoSource[] {
    const rows = this.sqlite
      .prepare(
        'SELECT name, title, folder, added_at FROM doc_repos ORDER BY added_at ASC, name ASC',
      )
      .all() as RawRepoRow[];
    const sources: DocRepoSource[] = [];
    for (const row of rows) {
      const source = toRepoSource(row);
      if (source !== undefined) {
        sources.push(source);
      }
    }
    return sources;
  }

  private readRepoSource(name: string): DocRepoSource | undefined {
    const row = this.sqlite
      .prepare('SELECT name, title, folder, added_at FROM doc_repos WHERE name = ?')
      .get(name) as RawRepoRow | undefined;
    return toRepoSource(row);
  }

  private readLastIndexedAt(): number | null {
    try {
      const row = this.sqlite
        .prepare('SELECT value FROM meta WHERE key = ?')
        .get(META_LAST_INDEXED_AT) as { value?: unknown } | undefined;
      if (typeof row?.value === 'string' && row.value.trim() !== '') {
        const parsed = Number.parseInt(row.value, 10);
        if (Number.isFinite(parsed) && parsed >= 0) {
          return parsed;
        }
      }
    } catch {
      // Missing meta row/table should never prevent indexing.
    }
    return null;
  }

  private writeLastIndexedAt(value: number): void {
    this.sqlite
      .prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(META_LAST_INDEXED_AT, String(value));
  }

  private readRendererVersion(repoName: string): string | null {
    try {
      const row = this.sqlite
        .prepare('SELECT value FROM meta WHERE key = ?')
        .get(`${META_RENDER_VERSION_PREFIX}${repoName}`) as { value?: unknown } | undefined;
      return typeof row?.value === 'string' ? row.value : null;
    } catch {
      return null;
    }
  }

  private writeRendererVersion(repoName: string): void {
    this.sqlite
      .prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(`${META_RENDER_VERSION_PREFIX}${repoName}`, MARKDOWN_RENDER_VERSION);
  }

  private countDocs(): number {
    const row = this.sqlite.prepare('SELECT COUNT(*) AS count FROM docs').get() as
      { count?: number } | undefined;
    return typeof row?.count === 'number' && row.count > 0 ? Math.floor(row.count) : 0;
  }

  /**
   * Resolve `<dataDir>/repos/<name>/<folder>` to a canonical docs root. Rejects
   * names/folders that traverse, a checkout or folder symlink that escapes the
   * repos directory / checkout, and missing or non-directory paths.
   */
  private async resolveRepoRoot(source: DocRepoSource): Promise<ScanRootTarget> {
    if (!REPO_NAME_PATTERN.test(source.name)) {
      throw new Error(`仓库名称非法，无法定位检出目录: ${source.name}`);
    }
    const reposDir = resolve(this.config.dataDir, 'repos');
    const checkoutAbs = resolve(reposDir, source.name);
    if (!isStrictlyInside(reposDir, checkoutAbs)) {
      throw new Error(`仓库检出目录越出仓库根目录: ${source.name}`);
    }
    let reposReal: string;
    try {
      reposReal = await realpath(reposDir);
    } catch (error) {
      throw new Error(`仓库检出目录不存在或无法访问: ${source.name}`, { cause: error });
    }
    let checkoutReal: string;
    try {
      checkoutReal = await realpath(checkoutAbs);
    } catch (error) {
      throw new Error(`仓库检出目录不存在或无法访问: ${source.name}`, { cause: error });
    }
    if (!isStrictlyInside(reposReal, checkoutReal)) {
      throw new Error(`仓库检出目录越出仓库根目录: ${source.name}`);
    }
    let checkoutStats;
    try {
      checkoutStats = await stat(checkoutReal);
    } catch (error) {
      throw new Error(`仓库检出目录无法访问: ${source.name}`, { cause: error });
    }
    if (!checkoutStats.isDirectory()) {
      throw new Error(`仓库检出路径不是目录: ${source.name}`);
    }

    const folder = normalizeRepoFolder(source.folder);
    if (folder === null) {
      throw new Error(`仓库文档目录配置非法: ${source.name}`);
    }
    if (folder === '') {
      return { name: source.name, path: checkoutReal };
    }
    const rootAbs = resolve(checkoutReal, ...folder.split('/'));
    if (!isStrictlyInside(checkoutReal, rootAbs)) {
      throw new Error(`仓库文档目录越出仓库检出目录: ${source.name}`);
    }
    let rootReal: string;
    try {
      rootReal = await realpath(rootAbs);
    } catch (error) {
      throw new Error(`仓库文档目录不存在或无法访问: ${source.name}`, { cause: error });
    }
    if (!isInsideOrEqual(checkoutReal, rootReal)) {
      throw new Error(`仓库文档目录越出仓库检出目录: ${source.name}`);
    }
    let rootStats;
    try {
      rootStats = await stat(rootReal);
    } catch (error) {
      throw new Error(`仓库文档目录无法访问: ${source.name}`, { cause: error });
    }
    if (!rootStats.isDirectory()) {
      throw new Error(`仓库文档目录不是目录: ${source.name}`);
    }
    return { name: source.name, path: rootReal };
  }

  private async runReindex(): Promise<ReindexResponse> {
    const startedAt = this.now();
    const runTimestamp = toNonNegativeTimestamp(startedAt);
    const errors: ReindexError[] = [];
    let indexed = 0;
    let unchanged = 0;
    let removed = 0;

    const sources = this.readRepoSources();
    for (const source of sources) {
      const result = await this.indexSource(source, errors, runTimestamp);
      indexed += result.indexed;
      unchanged += result.unchanged;
      removed += result.removed;
    }

    removed += this.removeUnknownSources(sources.map((source) => source.name));
    return this.finishReindex({
      startedAt,
      runTimestamp,
      indexed,
      unchanged,
      removed,
      errors,
    });
  }

  private async runReindexRepo(name: string): Promise<ReindexResponse> {
    const startedAt = this.now();
    const runTimestamp = toNonNegativeTimestamp(startedAt);
    const source = this.readRepoSource(name);
    if (source === undefined) {
      throw new NotFoundError(`文档仓库来源不存在: ${name}`, { code: 'REPO_NOT_FOUND' });
    }
    const errors: ReindexError[] = [];
    const result = await this.indexSource(source, errors, runTimestamp);
    return this.finishReindex({
      startedAt,
      runTimestamp,
      indexed: result.indexed,
      unchanged: result.unchanged,
      removed: result.removed,
      errors,
    });
  }

  private finishReindex(counts: ReindexCounts): ReindexResponse {
    const endedAt = this.now();
    const completedAt = Math.max(
      counts.runTimestamp,
      Number.isFinite(endedAt) ? Math.max(0, Math.floor(endedAt)) : counts.runTimestamp,
    );
    const durationMs = Number.isFinite(endedAt)
      ? Math.max(0, Math.round(endedAt - counts.startedAt))
      : 0;
    this.lastIndexedAt = completedAt;
    this.writeLastIndexedAt(completedAt);

    const total = this.countDocs();
    const response = reindexResponseSchema.parse({
      indexed: counts.indexed,
      unchanged: counts.unchanged,
      removed: counts.removed,
      errors: counts.errors,
      total,
      durationMs,
      completedAt,
    });
    this.logger?.info('索引完成', {
      indexed: counts.indexed,
      unchanged: counts.unchanged,
      removed: counts.removed,
      errors: counts.errors.length,
      total,
      durationMs,
    });
    return response;
  }

  /**
   * Scan one source. Missing/invalid checkout or docs-folder paths are recorded
   * as a root-level error (id = repo name) and the source's stale docs/errors
   * are cleared; a ReindexResponse is still returned to the caller.
   */
  private async indexSource(
    source: DocRepoSource,
    errors: ReindexError[],
    timestamp: number,
  ): Promise<SourceIndexResult> {
    let files: ScannedFile[];
    try {
      const root = await this.resolveRepoRoot(source);
      files = await scanRoot(root, {
        ignore: this.config.docs.ignore,
        maxFileBytes: this.config.docs.maxFileBytes,
      });
    } catch (error) {
      return this.recordRootError(source, error, errors, timestamp);
    }
    return this.indexSourceFiles(source, files, errors, timestamp);
  }

  private recordRootError(
    source: DocRepoSource,
    error: unknown,
    errors: ReindexError[],
    timestamp: number,
  ): SourceIndexResult {
    const message = errorMessage(error);
    let deletedDocs = 0;
    this.sqlite.transaction(() => {
      deletedDocs = this.sqlite
        .prepare('DELETE FROM docs WHERE root_name = ?')
        .run(source.name).changes;
      this.sqlite.prepare('DELETE FROM index_errors WHERE root_name = ?').run(source.name);
      this.upsertError({
        id: source.name,
        rootName: source.name,
        relPath: ROOT_ERROR_RELPATH,
        error: message,
        failedAt: timestamp,
      });
    })();
    errors.push({ id: source.name, error: message, failedAt: timestamp });
    this.logger?.warn('文档仓库索引失败', { repo: source.name, error: message });
    return { indexed: 0, unchanged: 0, removed: deletedDocs };
  }

  private async indexSourceFiles(
    source: DocRepoSource,
    files: readonly ScannedFile[],
    errors: ReindexError[],
    timestamp: number,
  ): Promise<SourceIndexResult> {
    const forceRender = this.readRendererVersion(source.name) !== MARKDOWN_RENDER_VERSION;
    const scannedIds = new Set<string>();
    for (const file of files) {
      scannedIds.add(`${source.name}/${file.relPath}`);
    }
    const existingRows = this.sqlite
      .prepare('SELECT id, rel_path, content_hash, mtime_ms, size FROM docs WHERE root_name = ?')
      .all(source.name) as ExistingDocRow[];
    const existingById = new Map<string, ExistingDocRow>();
    for (const row of existingRows) {
      existingById.set(row.id, row);
    }

    // A successful scan clears the source's previous root-level error.
    this.sqlite.prepare('DELETE FROM index_errors WHERE id = ?').run(source.name);

    // Deleted files: remove docs (FTS follows via trigger) and their errors.
    const removedIds = existingRows.map((row) => row.id).filter((id) => !scannedIds.has(id));
    if (removedIds.length > 0) {
      this.sqlite.transaction(() => {
        const deleteDoc = this.sqlite.prepare('DELETE FROM docs WHERE id = ?');
        const deleteError = this.sqlite.prepare('DELETE FROM index_errors WHERE id = ?');
        for (const id of removedIds) {
          deleteDoc.run(id);
          deleteError.run(id);
        }
      })();
    }

    // Error rows for files that no longer exist are stale as well.
    const errorIdRows = this.sqlite
      .prepare('SELECT id FROM index_errors WHERE root_name = ?')
      .all(source.name) as ErrorIdRow[];
    for (const row of errorIdRows) {
      if (row.id !== source.name && !scannedIds.has(row.id)) {
        this.sqlite.prepare('DELETE FROM index_errors WHERE id = ?').run(row.id);
      }
    }

    let indexed = 0;
    let unchanged = 0;
    for (const file of files) {
      const id = `${source.name}/${file.relPath}`;
      const existing = existingById.get(id);
      if (
        !forceRender &&
        existing !== undefined &&
        existing.mtime_ms === file.mtimeMs &&
        existing.size === file.size
      ) {
        // Fast path: metadata is unchanged. As a safety net for tools that
        // rewrite a file and restore its mtime, verify the inode change time
        // (a stat, not a content read). Only when it moved past the recorded
        // mtime do we fall through to the sha256 comparison.
        let ctimeMs = file.mtimeMs;
        try {
          ctimeMs = (await stat(file.absPath)).ctimeMs;
        } catch {
          ctimeMs = file.mtimeMs;
        }
        if (ctimeMs <= existing.mtime_ms) {
          unchanged += 1;
          continue;
        }
      }
      try {
        const outcome = await this.readAndIndexFile(
          source,
          file,
          id,
          existing,
          timestamp,
          forceRender,
        );
        if (outcome === 'indexed') {
          indexed += 1;
        } else {
          unchanged += 1;
        }
      } catch (error) {
        const message = errorMessage(error);
        this.sqlite.transaction(() => {
          this.sqlite.prepare('DELETE FROM docs WHERE id = ?').run(id);
          this.upsertError({
            id,
            rootName: source.name,
            relPath: file.relPath,
            error: message,
            failedAt: timestamp,
          });
        })();
        errors.push({ id, error: message, failedAt: timestamp });
        this.logger?.warn('索引文件失败', { id, error: message });
      }
    }
    this.writeRendererVersion(source.name);
    return { indexed, unchanged, removed: removedIds.length };
  }

  /**
   * Read + hash + (if changed) render and upsert one file. Returns `indexed`
   * when content was re-rendered/upserted, or `unchanged` when only
   * mtime/size were refreshed after a content-hash match.
   */
  private async readAndIndexFile(
    source: DocRepoSource,
    file: ScannedFile,
    id: string,
    existing: ExistingDocRow | undefined,
    timestamp: number,
    forceRender: boolean,
  ): Promise<'indexed' | 'unchanged'> {
    if (file.size > this.config.docs.maxFileBytes) {
      throw new Error(
        `文件超过大小限制（${file.size} 字节 > ${this.config.docs.maxFileBytes} 字节）`,
      );
    }
    const buffer = await readFile(file.absPath);
    if (buffer.byteLength > this.config.docs.maxFileBytes) {
      throw new Error(
        `文件超过大小限制（${buffer.byteLength} 字节 > ${this.config.docs.maxFileBytes} 字节）`,
      );
    }
    const contentHash = createHash('sha256').update(buffer).digest('hex');
    if (!forceRender && existing !== undefined && existing.content_hash === contentHash) {
      this.sqlite.transaction(() => {
        this.db
          .update(docs)
          .set({ mtimeMs: file.mtimeMs, size: file.size })
          .where(eq(docs.id, id))
          .run();
        this.sqlite.prepare('DELETE FROM index_errors WHERE id = ?').run(id);
      })();
      return 'unchanged';
    }

    const rendered = renderMarkdown({
      content: buffer.toString('utf8'),
      docId: id,
      rootName: source.name,
      relPath: file.relPath,
    });
    const rawTags = rendered.frontmatter.tags;
    this.sqlite.transaction(() => {
      const resolved = resolveDocTags(this.sqlite, source.name, rawTags, timestamp);
      const frontmatter = { ...rendered.frontmatter, tags: resolved.tags };
      const fields = {
        rootName: source.name,
        relPath: file.relPath,
        directory: docDirectoryFromId(id),
        title: rendered.title,
        tags: resolved.tags,
        rawTags,
        date: rendered.frontmatter.date,
        description: rendered.frontmatter.description,
        frontmatter,
        html: rendered.html,
        toc: rendered.toc,
        excerpt: rendered.excerpt,
        bodyText: rendered.bodyText,
        contentHash,
        mtimeMs: file.mtimeMs,
        size: file.size,
        indexedAt: timestamp,
      };
      this.db
        .insert(docs)
        .values({ id, ...fields })
        .onConflictDoUpdate({ target: docs.id, set: fields })
        .run();
      this.sqlite.prepare('DELETE FROM index_errors WHERE id = ?').run(id);
    })();
    return 'indexed';
  }

  private upsertError(error: StoredError): void {
    this.sqlite
      .prepare(
        `INSERT INTO index_errors (id, root_name, rel_path, error, failed_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           root_name = excluded.root_name,
           rel_path = excluded.rel_path,
           error = excluded.error,
           failed_at = excluded.failed_at`,
      )
      .run(error.id, error.rootName, error.relPath, error.error, error.failedAt);
  }

  /**
   * Remove docs/index errors whose `root_name` is not present in `doc_repos`
   * anymore. With no sources, every doc/error row is removed.
   */
  private removeUnknownSources(names: readonly string[]): number {
    let deletedDocs = 0;
    this.sqlite.transaction(() => {
      if (names.length === 0) {
        deletedDocs = this.sqlite.prepare('DELETE FROM docs').run().changes;
        this.sqlite.prepare('DELETE FROM index_errors').run();
        return;
      }
      const placeholders = names.map(() => '?').join(', ');
      deletedDocs = this.sqlite
        .prepare(`DELETE FROM docs WHERE root_name NOT IN (${placeholders})`)
        .run(...names).changes;
      this.sqlite
        .prepare(`DELETE FROM index_errors WHERE root_name NOT IN (${placeholders})`)
        .run(...names);
    })();
    return deletedDocs;
  }
}
