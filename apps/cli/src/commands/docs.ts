import { z } from 'zod';
import {
  docRepoAddRequestSchema,
  docRepoDiscoverRequestSchema,
  docRepoFolderCandidateSchema,
  type DocRepoAddRequest,
  type DocRepoDiscoverRequest,
  type DocRepoDiscoverResponse,
  type DocRepoFolderCandidate,
  type DocRepoListResponse,
  type DocRepoView,
  type ReindexResponse,
} from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import {
  ApiRequestError,
  createControlApiClient,
  extractErrorHint,
  isControlReachable,
  type ControlApiClient,
} from '../lib/api-client.js';
import { loadCliConfig } from '../lib/config.js';
import { CliError, UsageError } from '../lib/errors.js';
import { formatTimestamp } from '../lib/format.js';
import { formatTable } from '../ui/table.js';
import { formatZodError } from '../lib/validation.js';
import { reindexSummaryRows } from './index.js';

/**
 * v0.4 docs commands are a pure client of the control API. The server owns
 * GitHub/Gitea repository discovery, sparse checkout, DB registration, sync and
 * indexing; the CLI never runs git, never writes config and never opens SQLite
 * here. All commands require the control API to be reachable.
 */

export interface DocsAddOptions {
  /** Folder inside the repository (maps to the API `folder` field); omitted = server auto-discovers. */
  path?: string;
  ref?: string;
  title?: string;
  json?: boolean;
}

export interface DocsDiscoverOptions {
  ref?: string;
  json?: boolean;
}

export interface DocsSyncOptions {
  json?: boolean;
}

export interface DocsListOptions {
  json?: boolean;
}

export interface DocsRemoveOptions {
  json?: boolean;
}

export interface DocsSyncOutcome {
  name: string;
  repo: DocRepoView;
  reindex: ReindexResponse;
}

export interface DocsSyncFailure {
  name: string;
  error: string;
}

/**
 * `devdock docs sync --json` output (for both single and all-repo sync):
 * `{ synced: [{ name, repo, reindex }], failed: [{ name, error }], indexSource: 'api' }`.
 */
export interface DocsSyncReport {
  synced: DocsSyncOutcome[];
  failed: DocsSyncFailure[];
  indexSource: 'api';
}

/* -------------------------------------------------------------------------- */
/* Pure request builders / parsers                                             */
/* -------------------------------------------------------------------------- */

function requireUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    throw new UsageError('请提供 GitHub / Gitea 仓库链接。', {
      hint: '例如 `devdock docs add https://github.com/owner/repo` 或 `devdock docs discover https://gitea.example.com/owner/repo`。',
    });
  }
  return trimmed;
}

function optionalText(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Build and validate the `POST /docs/repos` body from `docs add` flags. */
export function buildDocsAddRequest(url: string, options: DocsAddOptions = {}): DocRepoAddRequest {
  const raw = {
    url: requireUrl(url),
    ...(optionalText(options.path) !== undefined ? { folder: optionalText(options.path) } : {}),
    ...(optionalText(options.ref) !== undefined ? { ref: optionalText(options.ref) } : {}),
    ...(optionalText(options.title) !== undefined ? { title: optionalText(options.title) } : {}),
  };
  const parsed = docRepoAddRequestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new UsageError(`docs add 参数无效：${formatZodError(parsed.error)}`, {
      hint: '检查 URL、--path <folder>、--ref <ref>、--title <title>（标题 ≤80 字符）；示例：devdock docs add https://github.com/owner/repo --path docs',
    });
  }
  return parsed.data;
}

/** Build and validate the `POST /docs/repos/discover` body from `docs discover` flags. */
export function buildDocsDiscoverRequest(
  url: string,
  options: DocsDiscoverOptions = {},
): DocRepoDiscoverRequest {
  const raw = {
    url: requireUrl(url),
    ...(optionalText(options.ref) !== undefined ? { ref: optionalText(options.ref) } : {}),
  };
  const parsed = docRepoDiscoverRequestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new UsageError(`docs discover 参数无效：${formatZodError(parsed.error)}`, {
      hint: '检查 URL 与 --ref <ref>；示例：devdock docs discover https://github.com/owner/repo --ref main',
    });
  }
  return parsed.data;
}

/**
 * Extract folder candidates from an API error's `details` (server code
 * `REPO_FOLDER_REQUIRED` includes `details.candidates`). Tolerant of a
 * nested `details` wrapper but never throws on malformed payloads.
 */
export function extractCandidateFolders(details: unknown): DocRepoFolderCandidate[] {
  if (typeof details !== 'object' || details === null) {
    return [];
  }
  const record = details as Record<string, unknown>;
  for (const key of ['candidates', 'folders', 'options']) {
    if (Array.isArray(record[key])) {
      const parsed = z.array(docRepoFolderCandidateSchema).safeParse(record[key]);
      if (parsed.success && parsed.data.length > 0) {
        return parsed.data;
      }
    }
  }
  if (typeof record.details === 'object' && record.details !== null) {
    return extractCandidateFolders(record.details);
  }
  return [];
}

function detailText(details: unknown, key: string): string | undefined {
  if (typeof details !== 'object' || details === null) {
    return undefined;
  }
  const value = (details as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function shortCommit(commit: string | null): string {
  return commit === null || commit.length === 0 ? '—' : commit.slice(0, 8);
}

function refLabel(ref: string | null): string {
  return ref === null || ref.length === 0 ? '默认分支' : ref;
}

function providerSource(view: Pick<DocRepoView, 'provider' | 'owner' | 'repo'>): string {
  return `${view.provider} · ${view.owner}/${view.repo}`;
}

function trimText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/* -------------------------------------------------------------------------- */
/* Control API helpers                                                         */
/* -------------------------------------------------------------------------- */

async function onlineClient(
  ctx: CliRuntime,
  action: string,
): Promise<{ client: ControlApiClient; configPath: string; controlUrl: string }> {
  const { config, configPath } = loadCliConfig(ctx);
  const reachable = await isControlReachable(config, { fetch: ctx.fetch, timeoutMs: 900 });
  if (!reachable) {
    throw new CliError(
      `控制服务未运行，无法${action}：docs 命令通过控制 API 管理 GitHub/Gitea 文档仓库。`,
      {
        hint: `先运行 \`devdock serve --daemon\` 启动服务（或 \`devdock serve\` 前台）；尚未初始化可运行 \`devdock init --yes\`。v0.4 起 docs 不再在本地克隆仓库、不写配置、不直接读写数据库。`,
      },
    );
  }
  return {
    client: createControlApiClient(config, { fetch: ctx.fetch }),
    configPath,
    controlUrl: `http://${config.server.host}:${config.server.port}/`,
  };
}

/** Map docs API failures to actionable Chinese CliErrors (server messages pass through). */
export function docsApiError(error: unknown, action: string): CliError {
  if (error instanceof CliError) {
    return error;
  }
  if (error instanceof ApiRequestError) {
    let hint: string | undefined;
    if (error.unreachable) {
      hint =
        error.code === 'TIMEOUT'
          ? '控制服务响应超时：git 克隆/同步或索引可能仍在进行；稍后用 `devdock docs list` 查看状态，或查看 <dataDir>/logs/server.log。'
          : '控制服务不可达：先运行 `devdock serve --daemon` 启动服务，并检查配置中的 host/端口。';
    } else if (error.status === 401 || error.status === 403) {
      hint =
        '控制 API 鉴权失败：检查 server.apiToken 与 --config 是否一致（或 DEVDOCK_API_TOKEN）。';
    } else if (error.status === 404 || error.code === 'REPO_NOT_FOUND') {
      hint = '仓库不存在：运行 `devdock docs list` 查看已添加的仓库名称。';
    } else if (error.code === 'REPO_FOLDER_REQUIRED') {
      hint =
        '未发现可自动选择的候选文件夹：请确认仓库包含 Markdown 文档，或尝试 `--ref <branch|tag>`；已知文件夹可显式传 `--path <folder>`。';
    } else if (error.code === 'REPO_INVALID_URL') {
      hint =
        '仅接受 GitHub / Gitea 仓库链接（http/https，不含账号密码/查询串/片段）；先在浏览器中确认可访问，或运行 `devdock docs discover <url>`。';
    } else if (error.code === 'REPO_INVALID_FOLDER' || error.code === 'REPO_INVALID_REF') {
      hint =
        '检查 `--path <folder>`（仓库内相对目录，如 docs、docs/guide）与 `--ref <branch|tag>` 的格式。';
    } else if (error.code === 'REPO_ALREADY_EXISTS' || error.status === 409) {
      const existing = detailText(error.details, 'name');
      hint = `同一来源/文件夹/分支的仓库已存在${existing !== undefined ? `（名称：${existing}）` : ''}：用 \`devdock docs list\` 查看；\`devdock docs sync <name>\` 同步，或 \`devdock docs remove <name>\` 后重新添加。`;
    } else if (error.code === 'REPO_DIR_MISSING') {
      hint =
        '仓库的本地检出目录缺失（可能被手动删除）：用 `devdock docs remove <name>` 移除后重新 `devdock docs add <url>`；或检查 <dataDir>/repos/<name>。';
    } else if (error.code === 'REPO_FOLDER_NOT_FOUND') {
      hint =
        '所选文件夹不存在或不含 Markdown：先运行 `devdock docs discover <url>` 查看候选，再用 `--path <folder>` 指定；sync 报此错说明远端该文件夹已不存在，可移除后重新添加。';
    } else if (error.code === 'GIT_NOT_FOUND') {
      hint = '服务端找不到 git：请在运行 server 的环境安装 git（建议 ≥ 2.25）后重试。';
    } else if (error.code === 'REPO_INDEX_FAILED') {
      hint =
        '仓库已处理但索引失败：查看 <dataDir>/logs/server.log 与 `devdock status`；修复后可运行 `devdock docs sync <name>` 或 `devdock index`。';
    } else if (error.code === 'REPO_CLONE_FAILED' || error.code === 'REPO_SYNC_FAILED') {
      hint =
        'git 操作失败：检查链接/仓库可见性、网络代理或凭据配置（git credential helper / insteadOf）；详见服务端日志。';
    } else if (error.code === 'GIT_TIMEOUT') {
      hint = 'git 操作超时：检查网络/仓库大小后重试；详见服务端日志 <dataDir>/logs/server.log。';
    } else if (error.code === 'VALIDATION_ERROR') {
      hint = '请检查输入字段；仓库名称仅允许字母、数字、点、下划线和连字符（≤40）。';
    } else if (error.status !== undefined && error.status >= 500) {
      hint = '服务端内部错误：查看 daemon 日志 <dataDir>/logs/server.log 排查。';
    }
    const detailsHint = extractErrorHint(error.details);
    const hints = [detailsHint, hint].filter(
      (item): item is string => item !== undefined && item.trim().length > 0,
    );
    return new CliError(`${action}失败：${error.message}`, {
      ...(hints.length > 0 ? { hint: hints.join('\n') } : {}),
      cause: error,
    });
  }
  return new CliError(
    error instanceof Error ? `${action}失败：${error.message}` : `${action}失败`,
    {
      cause: error,
    },
  );
}

function candidateHint(url: string, candidates: readonly DocRepoFolderCandidate[]): string {
  const table = formatTable({
    head: ['文件夹 path', '标题', 'Markdown 数', '推荐'],
    rows: candidates.map((candidate) => [
      candidate.path,
      candidate.title,
      String(candidate.markdownCount),
      candidate.recommended ? '★ 推荐' : '—',
    ]),
    maxColumnWidth: 48,
  });
  const recommended = candidates.find((candidate) => candidate.recommended) ?? candidates[0];
  const examplePath = recommended?.path ?? 'docs';
  return [
    `检测到 ${candidates.length} 个候选文件夹，请用 --path 指定：`,
    table,
    `示例：devdock docs add ${url} --path ${examplePath}`,
  ].join('\n');
}

/* -------------------------------------------------------------------------- */
/* Output helpers                                                              */
/* -------------------------------------------------------------------------- */

function repoDetailRows(view: DocRepoView): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ['名称', view.name],
    ['标题', view.title],
    ['来源', providerSource(view)],
    ['来源链接', view.sourceUrl],
    ['文件夹', view.folder],
    ['Ref', refLabel(view.ref)],
    ['最新提交', shortCommit(view.lastCommit)],
    ['文档数', String(view.counts.docs)],
    ['文件夹数', String(view.counts.folders)],
    ['标签数', String(view.counts.tags)],
    ['最近同步', formatTimestamp(view.lastSyncedAt)],
  ];
  if (view.description.length > 0) {
    rows.splice(3, 0, ['描述', view.description]);
  }
  if (view.syncError !== null) {
    rows.push(['同步错误', trimText(view.syncError, 160)]);
  }
  return rows;
}

function printReindexResult(ctx: CliRuntime, reindex: ReindexResponse): void {
  ctx.ui.success('索引完成（来源：控制 API）');
  ctx.ui.keyValue(reindexSummaryRows(reindex).map((row) => [row.label, row.value] as const));
  if (reindex.errors.length > 0) {
    ctx.ui.warn(`有 ${reindex.errors.length} 个文件索引失败（不影响其他文档）：`);
    for (const item of reindex.errors) {
      ctx.ui.warn(`  - ${item.id}: ${trimText(item.error, 300)}`);
    }
    ctx.ui.dim(
      '  修复对应 Markdown/frontmatter 后运行 `devdock docs sync <name>` 或 `devdock index`。',
    );
  }
}

function printSyncFailure(ctx: CliRuntime, name: string, error: string, hint?: string): void {
  ctx.ui.error(`仓库 ${name} 同步失败：${error}`);
  if (hint !== undefined && hint.trim().length > 0) {
    ctx.ui.dim(`  ${trimText(hint, 400)}`);
  }
}

/* -------------------------------------------------------------------------- */
/* docs discover                                                               */
/* -------------------------------------------------------------------------- */

/** `devdock docs discover <url> [--ref <ref>] [--json]`. */
export async function runDocsDiscover(
  ctx: CliRuntime,
  url: string,
  options: DocsDiscoverOptions = {},
): Promise<number> {
  const request = buildDocsDiscoverRequest(url, options);
  const { client } = await onlineClient(ctx, '发现文档仓库候选文件夹');
  let response: DocRepoDiscoverResponse;
  try {
    response = await client.discoverDocRepo(request);
  } catch (error) {
    throw docsApiError(error, '发现文档仓库候选文件夹');
  }
  if (options.json === true) {
    ctx.ui.json(response);
    return 0;
  }
  ctx.ui.section('文档仓库候选文件夹');
  ctx.ui.keyValue([
    ['来源', `${response.provider} · ${response.owner}/${response.repo}`],
    ['链接', response.sourceUrl],
    ['Ref', refLabel(response.ref)],
  ]);
  if (response.candidates.length === 0) {
    ctx.ui.warn('未发现包含 Markdown 文档的候选文件夹。');
    ctx.ui.dim(
      '  可尝试用 `--ref <branch|tag>` 指定其他分支/标签，或确认仓库中确实包含 Markdown 文档。',
    );
    ctx.ui.dim(
      '  如已知文档所在文件夹，可稍后用 `devdock docs add <url> --path <folder>` 显式指定。',
    );
    return 0;
  }
  ctx.ui.blank();
  ctx.ui.table({
    head: ['文件夹 path', '标题', 'Markdown 数', '推荐'],
    rows: response.candidates.map((candidate) => [
      candidate.path,
      candidate.title,
      String(candidate.markdownCount),
      candidate.recommended ? '★ 推荐' : '—',
    ]),
    maxColumnWidth: 56,
  });
  ctx.ui.blank();
  const recommended =
    response.candidates.find((candidate) => candidate.recommended) ?? response.candidates[0];
  if (recommended !== undefined) {
    ctx.ui.dim(
      `推荐：${recommended.path}（${recommended.title}，${recommended.markdownCount} 篇 Markdown）`,
    );
    ctx.ui.dim(
      `添加：devdock docs add ${request.url} --path ${recommended.path}${request.ref !== undefined ? ` --ref ${request.ref}` : ''}`,
    );
  }
  return 0;
}

/* -------------------------------------------------------------------------- */
/* docs add                                                                    */
/* -------------------------------------------------------------------------- */

/** `devdock docs add <url> [--path <folder>] [--ref <ref>] [--title <title>] [--json]`. */
export async function runDocsAdd(
  ctx: CliRuntime,
  url: string,
  options: DocsAddOptions = {},
): Promise<number> {
  const request = buildDocsAddRequest(url, options);
  const { client } = await onlineClient(ctx, '添加文档仓库');
  let view: DocRepoView;
  try {
    view = await client.addDocRepo(request);
  } catch (error) {
    if (error instanceof ApiRequestError) {
      const candidates = extractCandidateFolders(error.details);
      if (candidates.length > 0) {
        const serverHint = extractErrorHint(error.details);
        throw new CliError(`添加仓库失败：${error.message}`, {
          hint: `${candidateHint(request.url, candidates)}${serverHint !== undefined ? `\n${serverHint}` : ''}`,
          cause: error,
        });
      }
      if (error.code === 'REPO_FOLDER_REQUIRED') {
        const serverHint = extractErrorHint(error.details);
        throw new CliError(`添加仓库失败：${error.message}`, {
          hint: `未发现可自动选择的候选文件夹（0 个候选）：请确认仓库包含 Markdown 文档，或尝试 \`--ref <branch|tag>\` 指定其他分支/标签；已知文件夹可直接传 \`--path <folder>\`。${serverHint !== undefined ? `\n${serverHint}` : ''}`,
          cause: error,
        });
      }
    }
    throw docsApiError(error, '添加仓库');
  }
  if (options.json === true) {
    ctx.ui.json(view);
    if (view.syncError !== null) {
      ctx.ui.warn(`仓库已添加，但同步/索引报告问题：${view.syncError}`);
    }
    return 0;
  }
  ctx.ui.success(`文档仓库已添加：${view.name}`);
  ctx.ui.keyValue(repoDetailRows(view));
  if (view.syncError !== null) {
    ctx.ui.warn(`仓库已登记，但同步/索引报告问题：${view.syncError}`);
    ctx.ui.dim(
      '  服务端日志 <dataDir>/logs/server.log 可查看详情；修复后可运行 `devdock docs sync <name>` 重试。',
    );
  }
  ctx.ui.blank();
  ctx.ui.dim(
    '  查看：devdock docs list；同步：devdock docs sync [name]；移除：devdock docs remove <name>；状态：devdock status。',
  );
  return 0;
}

/* -------------------------------------------------------------------------- */
/* docs list                                                                   */
/* -------------------------------------------------------------------------- */

/** `devdock docs list [--json]` → GET /docs/repos (raw `{items}` in JSON mode). */
export async function runDocsList(ctx: CliRuntime, options: DocsListOptions = {}): Promise<number> {
  const { client } = await onlineClient(ctx, '读取文档仓库列表');
  let response: DocRepoListResponse;
  try {
    response = await client.listDocRepos();
  } catch (error) {
    throw docsApiError(error, '读取文档仓库列表');
  }
  if (options.json === true) {
    ctx.ui.json(response);
    return 0;
  }
  ctx.ui.section('文档仓库');
  if (response.items.length === 0) {
    ctx.ui.info('尚未添加任何文档仓库。');
    ctx.ui.dim(
      '  添加：devdock docs add <GitHub/Gitea URL>（可先 devdock docs discover <url> 查看候选文件夹）；或在 Web 控制台点击「添加仓库」。',
    );
    return 0;
  }
  ctx.ui.table({
    head: ['名称', '标题', '来源', '文件夹', 'Ref', '文档', '文件夹', '最近同步', '同步错误'],
    rows: response.items.map((view) => [
      view.name,
      view.title,
      providerSource(view),
      view.folder,
      refLabel(view.ref),
      String(view.counts.docs),
      String(view.counts.folders),
      formatTimestamp(view.lastSyncedAt),
      view.syncError !== null ? trimText(view.syncError, 36) : '—',
    ]),
    maxColumnWidth: 44,
  });
  ctx.ui.blank();
  ctx.ui.keyValue([
    ['仓库数量', String(response.items.length)],
    ['文档总数', String(response.items.reduce((sum, view) => sum + view.counts.docs, 0))],
  ]);
  ctx.ui.dim(
    '  同步：devdock docs sync [name]；移除：devdock docs remove <name>；完整字段：devdock docs list --json。',
  );
  return 0;
}

/* -------------------------------------------------------------------------- */
/* docs sync                                                                   */
/* -------------------------------------------------------------------------- */

interface SyncAttempt {
  ok: boolean;
  outcome?: DocsSyncOutcome;
  failure?: { name: string; error: string; hint?: string };
}

async function syncRepoOnce(client: ControlApiClient, name: string): Promise<SyncAttempt> {
  try {
    const response = await client.syncDocRepo(name);
    if (response.repo.syncError !== null) {
      return {
        ok: false,
        failure: {
          name,
          error: response.repo.syncError,
          hint: `查看服务端日志 <dataDir>/logs/server.log 与 \`devdock status\`；修复后重试 \`devdock docs sync ${name}\`。`,
        },
      };
    }
    return {
      ok: true,
      outcome: { name: response.repo.name, repo: response.repo, reindex: response.reindex },
    };
  } catch (error) {
    const cli = docsApiError(error, '同步仓库');
    const message = cli.message.replace(/^同步仓库失败：/, '');
    return {
      ok: false,
      failure: { name, error: message, ...(cli.hint !== undefined ? { hint: cli.hint } : {}) },
    };
  }
}

/**
 * `devdock docs sync [name] [--json]`:
 * - with name: POST /docs/repos/:name/sync;
 * - without name: GET /docs/repos then sync each repo sequentially, collecting
 *   successes and failures (partial failure → exit 1).
 * `--json` outputs `{synced:[{name,repo,reindex}], failed:[{name,error}], indexSource:'api'}`.
 */
export async function runDocsSync(
  ctx: CliRuntime,
  nameArg: string | undefined,
  options: DocsSyncOptions = {},
): Promise<number> {
  const name = (nameArg ?? '').trim();
  const { client } = await onlineClient(ctx, '同步文档仓库');
  const json = options.json === true;
  let names: string[];
  if (name.length > 0) {
    names = [name];
  } else {
    let list: DocRepoListResponse;
    try {
      list = await client.listDocRepos();
    } catch (error) {
      throw docsApiError(error, '读取文档仓库列表');
    }
    names = list.items.map((item) => item.name);
  }

  const outcomes: DocsSyncOutcome[] = [];
  const failures: Array<{ name: string; error: string; hint?: string }> = [];
  for (const target of names) {
    const attempt = await syncRepoOnce(client, target);
    if (attempt.ok && attempt.outcome !== undefined) {
      outcomes.push(attempt.outcome);
    } else if (attempt.failure !== undefined) {
      failures.push(attempt.failure);
    }
  }
  const report: DocsSyncReport = {
    synced: outcomes,
    failed: failures.map((failure) => ({ name: failure.name, error: failure.error })),
    indexSource: 'api',
  };

  if (json) {
    ctx.ui.json(report);
    return failures.length > 0 ? 1 : 0;
  }

  if (names.length === 0) {
    ctx.ui.section('文档同步');
    ctx.ui.info('尚未添加任何文档仓库，无需同步。');
    ctx.ui.dim(
      '  添加仓库：devdock docs add <url>（先用 devdock docs discover <url> 查看候选文件夹）。',
    );
    return 0;
  }

  // Single named sync: detailed card + reindex summary.
  if (name.length > 0) {
    if (outcomes.length === 0) {
      const failure = failures[0];
      throw new CliError(`同步仓库失败：${name}`, {
        hint:
          failure !== undefined
            ? [failure.error, failure.hint].filter(Boolean).join('\n')
            : '未知错误',
      });
    }
    const outcome = outcomes[0];
    if (outcome !== undefined) {
      ctx.ui.success(`仓库同步完成：${outcome.repo.name}（${outcome.repo.title}）`);
      ctx.ui.keyValue(repoDetailRows(outcome.repo));
      ctx.ui.blank();
      printReindexResult(ctx, outcome.reindex);
    }
    return 0;
  }

  // All-repos sync: aggregate table.
  ctx.ui.section('文档同步');
  ctx.ui.table({
    head: ['名称', '结果', '最新提交', '已索引', '未变化', '已移除', '错误'],
    rows: [
      ...outcomes.map((outcome) => [
        outcome.repo.name,
        '成功',
        shortCommit(outcome.repo.lastCommit),
        String(outcome.reindex.indexed),
        String(outcome.reindex.unchanged),
        String(outcome.reindex.removed),
        String(outcome.reindex.errors.length),
      ]),
      ...failures.map((failure) => [
        failure.name,
        '失败',
        '—',
        '—',
        '—',
        '—',
        trimText(failure.error, 40),
      ]),
    ],
    maxColumnWidth: 52,
  });
  ctx.ui.blank();
  ctx.ui.keyValue([
    ['成功', String(outcomes.length)],
    ['失败', String(failures.length)],
  ]);
  if (failures.length > 0) {
    ctx.ui.blank();
    for (const failure of failures) {
      printSyncFailure(ctx, failure.name, failure.error, failure.hint);
    }
    ctx.ui.error(
      `有 ${failures.length} 个仓库同步失败（详见上方）；其余 ${outcomes.length} 个已成功。`,
    );
    return 1;
  }
  ctx.ui.success(`全部 ${outcomes.length} 个仓库同步完成。`);
  return 0;
}

/* -------------------------------------------------------------------------- */
/* docs remove                                                                 */
/* -------------------------------------------------------------------------- */

/** `devdock docs remove <name> [--json]` → DELETE /docs/repos/:name. */
export async function runDocsRemove(
  ctx: CliRuntime,
  nameArg: string,
  options: DocsRemoveOptions = {},
): Promise<number> {
  const target = (nameArg ?? '').trim();
  if (target.length === 0) {
    throw new UsageError('请提供要移除的文档仓库名称。', {
      hint: '运行 `devdock docs list` 查看已添加的仓库名称，例如 `devdock docs remove handbook`。',
    });
  }
  const { client } = await onlineClient(ctx, `移除仓库「${target}」`);
  let result;
  try {
    result = await client.removeDocRepo(target);
  } catch (error) {
    throw docsApiError(error, `移除仓库「${target}」`);
  }
  if (options.json === true) {
    ctx.ui.json(result);
    return 0;
  }
  ctx.ui.success(`已移除文档仓库：${result.name}`);
  ctx.ui.keyValue([
    ['仓库名称', result.name],
    ['已移除文档数', String(result.removedDocs)],
    ['数据来源', '控制 API'],
  ]);
  ctx.ui.dim(
    `  已删除该仓库的文档索引、错误记录与本地检出目录（<dataDir>/repos/${result.name}）；配置文件未改动。`,
  );
  return 0;
}
