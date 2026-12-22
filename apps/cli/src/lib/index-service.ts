import { reindexResponseSchema, type DevdockConfig, type ReindexResponse } from '@devdock/shared';
import {
  ApiRequestError,
  createControlApiClient,
  isControlReachable,
  toCliError,
} from './api-client.js';
import { CliError } from './errors.js';
import { getDevdockPaths } from './runtime.js';
import type { IndexerLike, IndexerLogger } from './indexer-ops.js';
import type { CliRuntime } from './context.js';

export interface ReindexOutcome {
  source: 'api' | 'local';
  result: ReindexResponse;
}

export interface LocalIndexerSession {
  indexer: IndexerLike;
  close(): void;
}

function formatFields(fields?: Record<string, unknown>): string {
  if (fields === undefined) {
    return '';
  }
  try {
    return ` ${JSON.stringify(fields)}`;
  } catch {
    return '';
  }
}

/** Debug-only indexer logger; never logs document content or secrets. */
export function createIndexerLogger(ctx: CliRuntime): IndexerLogger {
  const write = (level: string, message: string, fields?: Record<string, unknown>): void => {
    if (ctx.debug) {
      ctx.ui.dim(`[indexer:${level}] ${message}${formatFields(fields)}`);
    }
  };
  return {
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
  };
}

/**
 * Open the local DB and create the repository-based DocIndexer for the
 * API-unavailable fallback (it reads `doc_repos` rows itself). `core/db` and
 * `core/indexing` are imported lazily so API-first
 * `devdock index` does not pay their (cold-start) cost.
 */
export async function openLocalIndexer(
  ctx: CliRuntime,
  config: DevdockConfig,
): Promise<LocalIndexerSession> {
  const [{ openDatabase }, { createDocIndexer }] = await Promise.all([
    import('@devdock/core/db'),
    import('@devdock/core/indexing'),
  ]);
  const handle = openDatabase({ path: getDevdockPaths(config).dbPath });
  try {
    const logger = ctx.debug ? createIndexerLogger(ctx) : undefined;
    const indexer =
      ctx.deps.indexerFactory !== undefined
        ? ctx.deps.indexerFactory({
            config,
            db: handle.db,
            ...(logger !== undefined ? { logger } : {}),
          })
        : createDocIndexer({ config, db: handle.db, ...(logger !== undefined ? { logger } : {}) });
    return {
      indexer,
      close: (): void => {
        handle.close();
      },
    };
  } catch (error) {
    handle.close();
    throw new CliError(
      `创建本地索引器失败：${error instanceof Error ? error.message : String(error)}`,
      {
        hint: '检查数据目录与配置是否有效，或运行 `devdock doctor` 自检。',
        cause: error,
      },
    );
  }
}

function unreachable(error: unknown): boolean {
  return error instanceof ApiRequestError && error.unreachable;
}

async function reindexLocally(ctx: CliRuntime, config: DevdockConfig): Promise<ReindexOutcome> {
  const session = await openLocalIndexer(ctx, config);
  try {
    const result = await session.indexer.reindex();
    return { source: 'local', result };
  } catch (error) {
    if (error instanceof CliError) {
      throw error;
    }
    throw new CliError(`本地索引失败：${error instanceof Error ? error.message : String(error)}`, {
      hint: '确认数据目录可写且 doc_repos 对应的仓库检出目录存在（<dataDir>/repos/<name>/<folder>）；详情可设置 DEVDOCK_DEBUG=1 查看。',
      cause: error,
    });
  } finally {
    session.close();
  }
}

/**
 * Reindex through the running control API when possible (single writer, no DB
 * contention). A short preflight probe avoids a long hang on WSL when the
 * server is not listening; when unreachable, run DocIndexer directly against
 * `<dataDir>/devdock.db` (v0.4 indexer reads only DB `doc_repos` rows).
 */
export async function reindexViaApiOrLocal(
  ctx: CliRuntime,
  config: DevdockConfig,
): Promise<ReindexOutcome> {
  const reachable = await isControlReachable(config, { fetch: ctx.fetch, timeoutMs: 900 });
  if (!reachable) {
    return reindexLocally(ctx, config);
  }
  const client = createControlApiClient(config, {
    fetch: ctx.fetch,
    timeoutMs: 180_000,
  });
  try {
    const result = await client.request('POST', '/docs/reindex', {
      body: {},
      schema: reindexResponseSchema,
      timeoutMs: 180_000,
    });
    return { source: 'api', result };
  } catch (error) {
    if (!unreachable(error)) {
      throw toCliError(error);
    }
  }
  return reindexLocally(ctx, config);
}
