import type { ReindexResponse } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { formatDuration } from '../lib/format.js';
import { reindexViaApiOrLocal } from '../lib/index-service.js';

export interface IndexOptions {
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
    ctx.ui.dim(
      '  修复对应 Markdown/frontmatter 后可运行 `sciwork docs sync <name>` 或再次 `sciwork index`。',
    );
  }
}

/**
 * `sciwork index [--json]` (v0.4.0, no local watch):
 * API-first `POST /api/v1/docs/reindex` (all DB-registered GitHub/Gitea docs
 * repositories); when the server is unreachable, run the local DocIndexer
 * against `<dataDir>/devdock.db` — the new indexer reads `doc_repos` rows, so
 * no config roots / watcher are involved.
 */
export async function runIndex(ctx: CliRuntime, options: IndexOptions = {}): Promise<number> {
  const { config } = loadCliConfig(ctx);
  const json = options.json === true;
  const outcome = await reindexViaApiOrLocal(ctx, config);
  if (outcome.source === 'local') {
    ctx.ui.warn(
      '控制服务未运行，已直接使用本地 DocIndexer 按数据库中的 doc_repos 索引到 <dataDir>/devdock.db；启动服务后即可查询（或在运行中的服务上重新执行以走 API）。',
    );
  } else if (!json) {
    ctx.ui.dim('  来源：控制 API（POST /api/v1/docs/reindex）');
  }
  printResult(ctx, outcome.result, outcome.source, json, '索引完成');
  return 0;
}
