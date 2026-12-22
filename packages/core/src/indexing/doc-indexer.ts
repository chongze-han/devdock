import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { FSWatcher } from 'chokidar';
import { watch } from 'chokidar';
import { eq } from 'drizzle-orm';
import {
  docDirectoryFromId,
  reindexResponseSchema,
  type DevdockConfig,
  type DocStats,
  type DocsRootConfig,
  type ReindexError,
  type ReindexResponse,
} from '@devdock/shared';
import { docs, type DevdockDb } from '../db/index.js';
import { renderMarkdown } from '../markdown/index.js';
import { scanRoot } from './scan.js';
import { getSqliteClient } from './sqlite.js';
import { collectDocStats } from './stats.js';
import type { IndexerLogger, IndexerOptions, IndexerStatus, ScannedFile } from './types.js';

const MAX_ERROR_LENGTH = 1000;
const WATCH_DEBOUNCE_MS = 100;
const WATCH_READY_TIMEOUT_MS = 2500;
const META_LAST_INDEXED_AT = 'lastIndexedAt';
const ROOT_ERROR_RELPATH = '';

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

interface RootIndexResult {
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

function normalizeIgnoreEntries(ignore: readonly string[]): string[] {
  const normalized: string[] = [];
  for (const raw of ignore) {
    const entry = raw.trim().replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
    if (entry !== '') {
      normalized.push(entry);
    }
  }
  return normalized;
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

function isMarkdownFile(filePath: string): boolean {
  const extension = extname(filePath).toLowerCase();
  return extension === '.md' || extension === '.markdown';
}

/**
 * Incremental document indexer.
 *
 * - constructor does not scan or watch; call `reindex()` / `startWatching()`
 * - `reindex()` runs are serialized through an internal queue
 * - unchanged mtime+size files are skipped without reading; changed files are
 *   hash-compared, and only content changes are re-rendered
 * - per-file failures are isolated and recorded in `index_errors`
 * - docs rows are upserted/deleted through drizzle; FTS triggers follow
 */
export class DocIndexer {
  private readonly config: DevdockConfig;
  private readonly db: DevdockDb;
  private readonly sqlite: ReturnType<typeof getSqliteClient>;
  private readonly logger: IndexerLogger | undefined;
  private readonly now: () => number;
  private readonly ignore: readonly string[];
  private readonly rootPaths: readonly string[];
  private lastIndexedAt: number | null = null;
  private watching = false;
  private pending = 0;
  private queue: Promise<void> = Promise.resolve();
  private watcher: FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private stopping = false;

  constructor(options: IndexerOptions) {
    this.config = options.config;
    this.db = options.db;
    this.sqlite = getSqliteClient(options.db);
    this.logger = options.logger;
    this.now = resolveNow(options);
    this.ignore = normalizeIgnoreEntries(options.config.docs.ignore);
    this.rootPaths = options.config.docs.roots.map((root) => resolve(root.path));
    this.lastIndexedAt = this.readLastIndexedAt();
  }

  /**
   * Run an incremental scan. Concurrent calls are serialized: the second call
   * starts after the first finishes and therefore sees its results.
   */
  reindex(): Promise<ReindexResponse> {
    this.pending += 1;
    const run = this.queue.then(
      () => this.runReindex(),
      () => this.runReindex(),
    );
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run.finally(() => {
      this.pending = Math.max(0, this.pending - 1);
    });
  }

  status(): IndexerStatus {
    return {
      watching: this.watching,
      indexing: this.pending > 0,
      lastIndexedAt: this.lastIndexedAt,
      roots: this.config.docs.roots.map((root) => ({ name: root.name, path: root.path })),
    };
  }

  getStats(): Promise<DocStats> {
    return Promise.resolve(
      collectDocStats({
        db: this.db,
        config: this.config,
        lastIndexedAt: this.lastIndexedAt,
        watching: this.watching,
        indexing: this.pending > 0,
      }),
    );
  }

  /**
   * Watch all configured roots with chokidar v4. Initial scan events are
   * ignored; Markdown changes and removed directories are debounced into an
   * incremental `reindex()`. Call `reindex()` yourself for the initial build.
   */
  async startWatching(): Promise<void> {
    if (this.watcher !== null) {
      return;
    }
    if (this.rootPaths.length === 0) {
      return;
    }
    this.stopping = false;
    const watcher = watch([...this.rootPaths], {
      ignoreInitial: true,
      persistent: true,
      followSymlinks: false,
      ignored: (watchedPath: string) => this.isWatchedPathIgnored(watchedPath),
    });
    this.watcher = watcher;
    this.watching = true;
    watcher.on('all', (eventName: string, watchedPath: string) => {
      this.onWatchEvent(eventName, watchedPath);
    });
    watcher.on('error', (error: unknown) => {
      this.logger?.error('文件监听错误', { error: errorMessage(error) });
    });
    await new Promise<void>((settle) => {
      let done = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = (): void => {
        if (done) {
          return;
        }
        done = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        settle();
      };
      watcher.once('ready', finish);
      watcher.once('error', finish);
      timer = setTimeout(finish, WATCH_READY_TIMEOUT_MS);
      timer.unref?.();
    });
  }

  async stopWatching(): Promise<void> {
    this.stopping = true;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const watcher = this.watcher;
    this.watcher = null;
    this.watching = false;
    if (watcher !== null) {
      try {
        await watcher.close();
      } catch (error) {
        this.logger?.warn('关闭文件监听失败', { error: errorMessage(error) });
      }
    }
    // Let a reindex that was already queued by an event finish so callers can
    // safely inspect the DB right after stopWatching().
    await this.queue;
    this.stopping = false;
  }

  private onWatchEvent(eventName: string, watchedPath: string): void {
    if (this.stopping || this.watcher === null) {
      return;
    }
    const relevant = isMarkdownFile(watchedPath) || eventName === 'unlinkDir';
    if (!relevant || this.isWatchedPathIgnored(watchedPath)) {
      return;
    }
    this.scheduleReindex();
  }

  private scheduleReindex(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.stopping) {
        return;
      }
      void this.reindex().then(
        (result) => {
          this.logger?.info('监听增量索引完成', {
            indexed: result.indexed,
            unchanged: result.unchanged,
            removed: result.removed,
            errors: result.errors.length,
          });
        },
        (error: unknown) => {
          this.logger?.error('监听触发的索引失败', { error: errorMessage(error) });
        },
      );
    }, WATCH_DEBOUNCE_MS);
    this.debounceTimer.unref?.();
  }

  private isWatchedPathIgnored(watchedPath: string): boolean {
    const resolved = resolve(watchedPath);
    for (const rootPath of this.rootPaths) {
      if (resolved === rootPath) {
        return false;
      }
      if (resolved.startsWith(`${rootPath}${sep}`)) {
        const rel = resolved.slice(rootPath.length + 1);
        const segments = rel.split(sep);
        for (const segment of segments) {
          if (segment.startsWith('.') || this.ignore.includes(segment)) {
            return true;
          }
        }
        const relPosix = segments.join('/');
        for (const entry of this.ignore) {
          if (entry.includes('/') && (relPosix === entry || relPosix.startsWith(`${entry}/`))) {
            return true;
          }
        }
        return false;
      }
    }
    // Paths outside known roots (e.g. parent dirs chokidar watches while a root
    // is missing) are not ignored, so creating the root triggers a reindex.
    return false;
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

  private async runReindex(): Promise<ReindexResponse> {
    const startedAt = this.now();
    const runTimestamp = Math.max(0, Math.floor(startedAt));
    const errors: ReindexError[] = [];
    let indexed = 0;
    let unchanged = 0;
    let removed = 0;

    for (const root of this.config.docs.roots) {
      let files: ScannedFile[];
      try {
        files = await scanRoot(root, {
          ignore: this.config.docs.ignore,
          maxFileBytes: this.config.docs.maxFileBytes,
        });
      } catch (error) {
        const message = errorMessage(error);
        let deletedDocs = 0;
        this.sqlite.transaction(() => {
          deletedDocs = this.sqlite
            .prepare('DELETE FROM docs WHERE root_name = ?')
            .run(root.name).changes;
          this.sqlite.prepare('DELETE FROM index_errors WHERE root_name = ?').run(root.name);
          this.upsertError({
            id: root.name,
            rootName: root.name,
            relPath: ROOT_ERROR_RELPATH,
            error: message,
            failedAt: runTimestamp,
          });
        })();
        removed += deletedDocs;
        errors.push({ id: root.name, error: message, failedAt: runTimestamp });
        this.logger?.warn('文档根索引失败', { root: root.name, error: message });
        continue;
      }

      const result = await this.indexRoot(root, files, errors, runTimestamp);
      indexed += result.indexed;
      unchanged += result.unchanged;
      removed += result.removed;
    }

    removed += this.removeUnknownRoots();

    const endedAt = this.now();
    const completedAt = Math.max(
      runTimestamp,
      Number.isFinite(endedAt) ? Math.max(0, Math.floor(endedAt)) : runTimestamp,
    );
    const durationMs = Number.isFinite(endedAt) ? Math.max(0, Math.round(endedAt - startedAt)) : 0;
    this.lastIndexedAt = completedAt;
    this.writeLastIndexedAt(completedAt);

    const totalRow = this.sqlite.prepare('SELECT COUNT(*) AS count FROM docs').get() as
      { count?: number } | undefined;
    const total =
      typeof totalRow?.count === 'number' && totalRow.count > 0 ? Math.floor(totalRow.count) : 0;

    const response = reindexResponseSchema.parse({
      indexed,
      unchanged,
      removed,
      errors,
      total,
      durationMs,
      completedAt,
    });
    this.logger?.info('索引完成', {
      indexed,
      unchanged,
      removed,
      errors: errors.length,
      total,
      durationMs,
    });
    return response;
  }

  private async indexRoot(
    root: DocsRootConfig,
    files: readonly ScannedFile[],
    errors: ReindexError[],
    timestamp: number,
  ): Promise<RootIndexResult> {
    const scannedIds = new Set<string>();
    for (const file of files) {
      scannedIds.add(`${root.name}/${file.relPath}`);
    }
    const existingRows = this.sqlite
      .prepare('SELECT id, rel_path, content_hash, mtime_ms, size FROM docs WHERE root_name = ?')
      .all(root.name) as ExistingDocRow[];
    const existingById = new Map<string, ExistingDocRow>();
    for (const row of existingRows) {
      existingById.set(row.id, row);
    }

    // A successful root scan clears its previous root-level error.
    this.sqlite.prepare('DELETE FROM index_errors WHERE id = ?').run(root.name);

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
      .all(root.name) as ErrorIdRow[];
    for (const row of errorIdRows) {
      if (row.id !== root.name && !scannedIds.has(row.id)) {
        this.sqlite.prepare('DELETE FROM index_errors WHERE id = ?').run(row.id);
      }
    }

    let indexed = 0;
    let unchanged = 0;
    for (const file of files) {
      const id = `${root.name}/${file.relPath}`;
      const existing = existingById.get(id);
      if (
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
        const outcome = await this.readAndIndexFile(root, file, id, existing, timestamp);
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
            rootName: root.name,
            relPath: file.relPath,
            error: message,
            failedAt: timestamp,
          });
        })();
        errors.push({ id, error: message, failedAt: timestamp });
        this.logger?.warn('索引文件失败', { id, error: message });
      }
    }
    return { indexed, unchanged, removed: removedIds.length };
  }

  /**
   * Read + hash + (if changed) render and upsert one file. Returns `indexed`
   * when content was re-rendered/upserted, or `unchanged` when only
   * mtime/size were refreshed after a content-hash match.
   */
  private async readAndIndexFile(
    root: DocsRootConfig,
    file: ScannedFile,
    id: string,
    existing: ExistingDocRow | undefined,
    timestamp: number,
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
    if (existing !== undefined && existing.content_hash === contentHash) {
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
      rootName: root.name,
      relPath: file.relPath,
    });
    const fields = {
      rootName: root.name,
      relPath: file.relPath,
      directory: docDirectoryFromId(id),
      title: rendered.title,
      category: rendered.frontmatter.category,
      tags: rendered.frontmatter.tags,
      date: rendered.frontmatter.date,
      description: rendered.frontmatter.description,
      frontmatter: rendered.frontmatter,
      html: rendered.html,
      toc: rendered.toc,
      excerpt: rendered.excerpt,
      bodyText: rendered.bodyText,
      contentHash,
      mtimeMs: file.mtimeMs,
      size: file.size,
      indexedAt: timestamp,
    };
    this.sqlite.transaction(() => {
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

  private removeUnknownRoots(): number {
    const names = this.config.docs.roots.map((root) => root.name);
    if (names.length === 0) {
      return 0;
    }
    const placeholders = names.map(() => '?').join(', ');
    let deletedDocs = 0;
    this.sqlite.transaction(() => {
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
