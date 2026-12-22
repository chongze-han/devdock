import type { ReindexResponse } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import {
  addDocsRoot,
  applyDocsSourceOverrides,
  getDocsMetadataPath,
  listDocsRoots,
  parseDocsUrl,
  syncDocsRoots,
  type DocsListedRoot,
  type DocsSourceMetadata,
  type SyncedDocsRoot,
} from '../lib/docs-import.js';
import { reindexSummaryRows } from './index.js';

export interface DocsAddOptions {
  /** Explicit root name (must match config rules and not conflict). */
  name?: string;
  /** Override the docs subdirectory (POSIX relative path inside the repo). */
  path?: string;
  /** Override the ref (branch/tag); omit for the remote default branch. */
  ref?: string;
  /** false when `--no-index` is passed. */
  index?: boolean;
  json?: boolean;
}

export interface DocsSyncOptions {
  json?: boolean;
}

export interface DocsListOptions {
  json?: boolean;
}

const SERVER_STALE_WARNING =
  '检测到控制服务正在运行，但它加载的 docs.roots 与当前配置不一致（通常是在本次变更之前启动的）。本次已用本地 DocIndexer 直接写入 <dataDir>/devdock.db；请重启 `devdock serve` 以加载最新 docs.roots 并监听新目录，否则服务端稍后重建索引时可能清理新根文档。';

function providerLabel(provider: DocsSourceMetadata['provider']): string {
  return provider === 'github' ? 'GitHub' : 'Gitea';
}

function refLabel(metadata: DocsSourceMetadata): string {
  if (metadata.ref === null) {
    return '默认分支';
  }
  return metadata.refKind === 'tag' ? `${metadata.ref}（tag）` : metadata.ref;
}

function sourceLabel(metadata: DocsSourceMetadata): string {
  return `${providerLabel(metadata.provider)} · ${metadata.owner}/${metadata.repo}`;
}

function shortCommit(commit: string | null): string {
  return commit === null ? '—' : commit.slice(0, 8);
}

function printIndexResult(
  ctx: CliRuntime,
  index: ReindexResponse | null,
  source: 'api' | 'local' | null,
  skippedNote: string,
): void {
  if (index === null) {
    ctx.ui.info(skippedNote);
    return;
  }
  ctx.ui.success(`索引完成（来源：${source === 'api' ? '控制 API' : '本地 DocIndexer'}）`);
  ctx.ui.keyValue(reindexSummaryRows(index).map((row) => [row.label, row.value] as const));
  if (index.errors.length > 0) {
    ctx.ui.warn(`有 ${index.errors.length} 个文件索引失败（不影响其他文档）：`);
    for (const item of index.errors) {
      const message = item.error.length > 400 ? `${item.error.slice(0, 400)}…` : item.error;
      ctx.ui.warn(`  - ${item.id}: ${message.replace(/\s+/g, ' ')}`);
    }
    ctx.ui.dim('  修复对应 Markdown/frontmatter 后重新运行 `devdock index` 即可。');
  }
}

function printServerStale(ctx: CliRuntime, serverStale: boolean): void {
  if (serverStale) {
    ctx.ui.warn(SERVER_STALE_WARNING);
  }
}

/**
 * `devdock docs add <url> [--name <name>] [--path <subdir>] [--ref <ref>] [--no-index] [--json]`:
 * sparse-clone only the docs folder of a GitHub/Gitea repo into
 * `<dataDir>/repos/<rootName>`, register it in docs.roots (0600 config) and
 * reindex via API-first/local fallback.
 */
export async function runDocsAdd(
  ctx: CliRuntime,
  url: string,
  options: DocsAddOptions = {},
): Promise<number> {
  const parsed = parseDocsUrl(url);
  const source = applyDocsSourceOverrides(parsed, { path: options.path, ref: options.ref });
  const outcome = await addDocsRoot(ctx, source, {
    ...(options.name !== undefined ? { name: options.name } : {}),
    index: options.index !== false,
  });
  const json = options.json === true;
  printServerStale(ctx, outcome.serverStale);
  if (json) {
    ctx.ui.json({
      root: outcome.root,
      metadata: outcome.metadata,
      configPath: outcome.configPath,
      dataDir: outcome.dataDir,
      repoDir: outcome.repoDir,
      metadataPath: outcome.metadataPath,
      index: outcome.index,
      indexSource: outcome.indexSource,
      serverStale: outcome.serverStale,
    });
    return 0;
  }
  const metadata = outcome.metadata;
  ctx.ui.success(`已导入文档根：${outcome.root.name}（仅检出子目录 ${metadata.subdir}）`);
  ctx.ui.keyValue([
    ['根名称', outcome.root.name],
    ['文档路径', outcome.root.path],
    ['仓库目录', outcome.repoDir],
    ['来源', sourceLabel(metadata)],
    ['来源链接', metadata.sourceUrl],
    ['clone URL', metadata.cloneUrl],
    ['Ref', refLabel(metadata)],
    ['子目录', metadata.subdir],
    ['来源元数据', outcome.metadataPath],
    ['配置文件', outcome.configPath],
  ]);
  ctx.ui.blank();
  printIndexResult(
    ctx,
    outcome.index,
    outcome.indexSource,
    '已跳过索引（--no-index）；稍后运行 `devdock index` 或 `devdock docs sync` 建立/更新索引。',
  );
  if (outcome.index === null) {
    ctx.ui.dim('  提示：`--no-index` 只跳过本次索引，文档根与来源元数据已写入配置。');
  }
  return 0;
}

function syncedDocsRow(item: SyncedDocsRoot): string[] {
  return [
    item.name,
    sourceLabel(item.metadata),
    refLabel(item.metadata),
    shortCommit(item.previousCommit),
    shortCommit(item.commit),
    item.updated ? '已更新' : '无变化',
  ];
}

/**
 * `devdock docs sync [name] [--json]`: update imported repos from saved source
 * metadata (fetch/reset, works with fixed refs and default branch), then
 * reindex. Manual roots without metadata are skipped in "all" mode and
 * rejected with a clear message when requested by name.
 */
export async function runDocsSync(
  ctx: CliRuntime,
  name: string | undefined,
  options: DocsSyncOptions = {},
): Promise<number> {
  const trimmed = (name ?? '').trim();
  const outcome = await syncDocsRoots(ctx, trimmed.length > 0 ? { name: trimmed } : {});
  const json = options.json === true;
  printServerStale(ctx, outcome.serverStale);
  if (json) {
    ctx.ui.json({
      synced: outcome.synced.map((item) => ({
        name: item.name,
        path: item.path,
        metadata: item.metadata,
        previousCommit: item.previousCommit,
        commit: item.commit,
        updated: item.updated,
      })),
      skipped: outcome.skipped,
      index: outcome.index,
      indexSource: outcome.indexSource,
      serverStale: outcome.serverStale,
    });
    return 0;
  }
  ctx.ui.section('文档同步');
  if (outcome.synced.length === 0) {
    ctx.ui.info('没有可同步的导入根。');
    for (const item of outcome.skipped) {
      ctx.ui.dim(`  - ${item.name}：${item.reason}`);
    }
    ctx.ui.dim(
      '  提示：`docs sync` 只同步通过 `devdock docs add <url>` 导入的根；手动根请直接更新文件后运行 `devdock index`。',
    );
    return 0;
  }
  ctx.ui.table({
    head: ['名称', '来源', 'Ref', '更新前', '更新后', '结果'],
    rows: outcome.synced.map(syncedDocsRow),
    maxColumnWidth: 48,
  });
  ctx.ui.blank();
  for (const item of outcome.synced) {
    ctx.ui.keyValue([
      ['根名称', item.name],
      ['文档路径', item.path],
      ['来源链接', item.metadata.sourceUrl],
      ['Ref', refLabel(item.metadata)],
      ['子目录', item.metadata.subdir],
      ['提交', `${shortCommit(item.previousCommit)} → ${shortCommit(item.commit)}`],
      ['上次同步', item.metadata.lastSyncedAt ?? '—'],
    ]);
    ctx.ui.blank();
  }
  for (const item of outcome.skipped) {
    ctx.ui.dim(`  跳过 ${item.name}：${item.reason}`);
  }
  if (outcome.skipped.length > 0) {
    ctx.ui.blank();
  }
  printIndexResult(ctx, outcome.index, outcome.indexSource, '未执行索引。');
  return 0;
}

function listTypeLabel(item: DocsListedRoot): string {
  if (item.metadataError !== undefined) {
    return '元数据无效';
  }
  return item.kind === 'imported' ? '导入' : '手动';
}

function listStatusLabel(item: DocsListedRoot): string {
  if (item.metadataError !== undefined) {
    return '来源元数据无效';
  }
  if (item.kind === 'imported') {
    if (!item.repoExists) {
      return '仓库目录缺失';
    }
    if (!item.pathExists) {
      return '文档子目录缺失';
    }
    return '正常';
  }
  return item.pathExists ? '正常' : '目录不存在';
}

function listedRootRow(item: DocsListedRoot): string[] {
  const metadata = item.metadata;
  return [
    item.name,
    listTypeLabel(item),
    metadata !== null ? sourceLabel(metadata) : '本地目录',
    metadata !== null ? (metadata.ref ?? '默认分支') : '—',
    metadata !== null ? metadata.subdir : '—',
    listStatusLabel(item),
  ];
}

/**
 * `devdock docs list [--json]`: show configured roots plus import source info
 * from `<dataDir>/repos/<rootName>.source.json`. Reads config + metadata only
 * (no control server, no database).
 */
export function runDocsList(ctx: CliRuntime, options: DocsListOptions = {}): number {
  const outcome = listDocsRoots(ctx);
  const json = options.json === true;
  for (const item of outcome.items) {
    if (item.metadataError !== undefined) {
      ctx.ui.warn(
        `文档根 ${item.name} 的来源元数据无效（${item.metadataError}）：${getDocsMetadataPath(outcome.dataDir, item.name)}；按手动根显示，无法 docs sync。`,
      );
    }
  }
  if (json) {
    ctx.ui.json({
      configPath: outcome.configPath,
      dataDir: outcome.dataDir,
      reposDir: outcome.reposDir,
      items: outcome.items.map((item) => ({
        name: item.name,
        path: item.path,
        kind: item.kind,
        metadata: item.metadata,
        repoDir: item.repoDir,
        repoExists: item.repoExists,
        pathExists: item.pathExists,
        ...(item.metadataError !== undefined ? { metadataError: item.metadataError } : {}),
      })),
    });
    return 0;
  }
  ctx.ui.section('文档根与导入来源');
  ctx.ui.table({
    head: ['名称', '类型', '来源', 'Ref', '子目录', '状态'],
    rows: outcome.items.map(listedRootRow),
    maxColumnWidth: 48,
  });
  ctx.ui.blank();
  ctx.ui.keyValue([
    ['配置文件', outcome.configPath],
    ['数据目录', outcome.dataDir],
    ['仓库目录', outcome.reposDir],
  ]);
  ctx.ui.blank();
  ctx.ui.dim('  本地路径：');
  for (const item of outcome.items) {
    const metadata = item.metadata;
    const repoNote =
      metadata !== null
        ? `；仓库目录 ${item.repoDir ?? '—'}；元数据 ${getDocsMetadataPath(outcome.dataDir, item.name)}`
        : '';
    ctx.ui.dim(`  - ${item.name} → ${item.path}${repoNote}`);
  }
  const imported = outcome.items.filter((item) => item.metadata !== null);
  if (imported.length > 0) {
    ctx.ui.blank();
    ctx.ui.dim('  导入来源：');
    for (const item of imported) {
      const metadata = item.metadata;
      if (metadata === null) {
        continue;
      }
      ctx.ui.dim(
        `  - ${item.name}：${metadata.sourceUrl}（cloneUrl: ${metadata.cloneUrl}；ref: ${refLabel(metadata)}；上次同步: ${metadata.lastSyncedAt ?? '尚未同步'}）`,
      );
    }
  }
  ctx.ui.blank();
  ctx.ui.dim(
    '  提示：`docs list` 只读配置与来源元数据，不需要控制服务运行；`docs sync` 仅同步带来源元数据的导入根。',
  );
  return 0;
}
