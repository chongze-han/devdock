import type { DevdockConfig, ReindexResponse } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { isDevdockRunning } from '../lib/api-client.js';
import { CliError } from '../lib/errors.js';
import { formatDuration } from '../lib/format.js';
import {
  openLocalIndexer,
  reindexViaApiOrLocal,
  type LocalIndexerSession,
} from '../lib/index-service.js';
import { waitForTerminationSignal } from '../lib/signals.js';
import { connectHost } from '../prompts/wizard.js';

export interface IndexOptions {
  watch?: boolean;
  json?: boolean;
}

export type ReindexSource = 'api' | 'local';

export interface ReindexSummaryRow {
  label: string;
  value: string;
}

/** Rows used by non-JSON output: indexed / unchanged / removed / errors / total / duration. */
export function reindexSummaryRows(result: ReindexResponse): ReindexSummaryRow[] {
  return [
    { label: '已索引 (indexed)', value: String(result.indexed) },
    { label: '未变化 (unchanged)', value: String(result.unchanged) },
    { label: '已移除 (removed)', value: String(result.removed) },
    { label: '错误 (errors)', value: String(result.errors.length) },
    { label: '文档总数 (total)', value: String(result.total) },
    {
      label: '耗时 (durationMs)',
      value: `${result.durationMs}ms（${formatDuration(result.durationMs)}）`,
    },
  ];
}

function printResult(
  ctx: CliRuntime,
  result: ReindexResponse,
  source: ReindexSource,
  json: boolean,
  title: string,
): void {
  if (json) {
    ctx.ui.json(result);
    return;
  }
  ctx.ui.success(`${title}（来源：${source === 'api' ? '控制 API' : '本地 DocIndexer'}）`);
  ctx.ui.keyValue(reindexSummaryRows(result).map((row) => [row.label, row.value] as const));
  if (result.errors.length > 0) {
    ctx.ui.warn(`有 ${result.errors.length} 个文件索引失败（不影响其他文档）：`);
    for (const item of result.errors) {
      const message = item.error.length > 400 ? `${item.error.slice(0, 400)}…` : item.error;
      ctx.ui.warn(`  - ${item.id}: ${message.replace(/\s+/g, ' ')}`);
    }
    ctx.ui.dim('  修复对应 Markdown/frontmatter 后重新运行 `devdock index` 即可。');
  }
}

function watchLog(ctx: CliRuntime, json: boolean, message: string): void {
  if (json) {
    ctx.ui.warn(message);
  } else {
    ctx.ui.info(message);
  }
}

async function runWatch(ctx: CliRuntime, config: DevdockConfig, json: boolean): Promise<number> {
  const host = connectHost(config.server.host);
  const online = await isDevdockRunning(host, config.server.port, { fetch: ctx.fetch });
  if (online) {
    ctx.ui.warn(
      '检测到 devdock 服务正在运行：服务端自身也在 watch 文档目录；--watch 仍会使用本地 DocIndexer 监听同一数据目录（重复索引但结果幂等）。',
    );
  }
  let session: LocalIndexerSession;
  try {
    session = await openLocalIndexer(ctx, config);
  } catch (error) {
    if (error instanceof CliError) {
      throw error;
    }
    throw new CliError(
      `本地索引器初始化失败：${error instanceof Error ? error.message : String(error)}`,
      {
        hint: '检查数据目录与文档根目录是否有效，或运行 `devdock doctor` 自检。',
        cause: error,
      },
    );
  }
  try {
    let initial: ReindexResponse;
    try {
      initial = await session.indexer.reindex();
    } catch (error) {
      throw new CliError(
        `本地索引失败：${error instanceof Error ? error.message : String(error)}`,
        {
          hint: '确认文档根目录存在且可读、数据目录可写；详情可设置 DEVDOCK_DEBUG=1 查看。',
          cause: error,
        },
      );
    }
    printResult(ctx, initial, 'local', json, '首次索引完成');
    try {
      await session.indexer.startWatching();
    } catch (error) {
      throw new CliError(
        `启动文件监听失败：${error instanceof Error ? error.message : String(error)}`,
        {
          hint: '检查文档根目录是否存在且可读；可运行 `devdock index` 做一次手动索引。',
          cause: error,
        },
      );
    }
    watchLog(
      ctx,
      json,
      `正在监听文档目录（Ctrl+C 停止）：${config.docs.roots.map((root) => `${root.name} → ${root.path}`).join('；')}`,
    );
    const signal = await waitForTerminationSignal();
    watchLog(ctx, json, `收到 ${signal}，正在停止监听并等待索引任务结束…`);
    try {
      await session.indexer.stopWatching();
    } catch (error) {
      ctx.ui.warn(`停止监听时出错：${error instanceof Error ? error.message : String(error)}`);
    }
    if (!json) {
      ctx.ui.success('已停止监听。');
    }
    return 0;
  } finally {
    session.close();
  }
}

/**
 * `devdock index [--watch] [--json]`:
 * - normal: API-first reindex (POST /api/v1/docs/reindex), local DocIndexer fallback;
 * - --watch: always local DocIndexer: initial reindex, then watch until SIGINT/SIGTERM.
 */
export async function runIndex(ctx: CliRuntime, options: IndexOptions = {}): Promise<number> {
  const { config } = loadCliConfig(ctx);
  const json = options.json === true;
  if (options.watch === true) {
    return runWatch(ctx, config, json);
  }
  const outcome = await reindexViaApiOrLocal(ctx, config);
  if (outcome.source === 'local') {
    ctx.ui.warn(
      '控制服务未运行，已直接使用本地 DocIndexer 索引到 <dataDir>/devdock.db；启动服务后即可查询（或在运行中的服务上重新执行以走 API）。',
    );
  } else if (!json) {
    ctx.ui.dim('  来源：控制 API（POST /api/v1/docs/reindex）');
  }
  printResult(ctx, outcome.result, outcome.source, json, '索引完成');
  return 0;
}
