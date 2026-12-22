import {
  docStatsSchema,
  proxyRoutesResponseSchema,
  type DocStats,
  type ProxyRoutesResponse,
  type ProxyRouteView,
} from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { createControlApiClient, toCliError } from '../lib/api-client.js';
import { loadCliConfig } from '../lib/config.js';
import {
  formatBytes,
  formatTimestamp,
  healthStateLabel,
  runtimeHealthState,
  summarizeRouteHealth,
} from '../lib/format.js';
import { getDevdockPaths } from '../lib/runtime.js';
import { deriveEndpoints, normalizeWorkbenchPath } from '../prompts/wizard.js';

export interface StatusOptions {
  json?: boolean;
}

export interface RoutesSummary {
  count: number;
  items: ProxyRouteView[];
}

/**
 * Machine-readable status payload (`devdock status --json`). `docs` and
 * `routes` are null when the control API is offline or the query failed.
 * `gateway.url` remains the gateway root (compatible); `portalUrl` is the `/`
 * navigation portal and `workbenchUrl` is the `/devdock/` workbench by default.
 * `apiTokenConfigured` is a boolean only — the token is never included.
 */
export interface StatusReport {
  configPath: string;
  dataDir: string;
  dbPath: string;
  serverLogFile: string;
  control: { online: boolean; url: string };
  gateway: { url: string; portalUrl: string; workbenchUrl: string };
  apiTokenConfigured: boolean;
  docs: DocStats | null;
  routes: RoutesSummary | null;
  errors: string[];
}

function runtimeStateLabelForView(view: ProxyRouteView): string {
  return `${healthStateLabel(runtimeHealthState(view))} · ${summarizeRouteHealth(view)}`;
}

/**
 * `devdock status [--json]` (v0.3.0, no Docker): control API reachability,
 * config/data paths, document index stats (`/api/v1/docs/stats`) and proxy
 * route count/health (`/api/v1/proxy/routes`). When the control service is
 * offline it prints an actionable Chinese message and exits 1.
 */
export async function runStatus(ctx: CliRuntime, options: StatusOptions = {}): Promise<number> {
  const { config, configPath } = loadCliConfig(ctx);
  const endpoints = deriveEndpoints(config);
  const workbenchPath = normalizeWorkbenchPath(config.server.workbenchPath);
  const apiTokenConfigured =
    config.server.apiToken !== undefined && config.server.apiToken.trim().length > 0;
  const paths = getDevdockPaths(config);
  const client = createControlApiClient(config, { fetch: ctx.fetch, timeoutMs: 1500 });

  const health = await client.health(1200);
  const online = health !== null;
  const errors: string[] = [];
  let docs: DocStats | null = null;
  let routes: RoutesSummary | null = null;

  if (online) {
    try {
      docs = await client.request('GET', '/docs/stats', {
        schema: docStatsSchema,
        timeoutMs: 5000,
      });
    } catch (error) {
      errors.push(`文档统计查询失败：${toCliError(error).message}`);
    }
    try {
      const response = await client.request<ProxyRoutesResponse>('GET', '/proxy/routes', {
        schema: proxyRoutesResponseSchema,
        timeoutMs: 5000,
      });
      routes = { count: response.items.length, items: response.items };
    } catch (error) {
      errors.push(`路由列表查询失败：${toCliError(error).message}`);
    }
  } else {
    errors.push('控制服务未运行：无法读取文档索引与代理路由统计。');
  }

  const report: StatusReport = {
    configPath,
    dataDir: config.dataDir,
    dbPath: paths.dbPath,
    serverLogFile: paths.serverLogFile,
    control: { online, url: endpoints.controlUrl },
    gateway: {
      url: endpoints.portalUrl,
      portalUrl: endpoints.portalUrl,
      workbenchUrl: endpoints.workbenchUrl,
    },
    apiTokenConfigured,
    docs,
    routes,
    errors,
  };
  const healthy = online && docs !== null && routes !== null;

  if (options.json === true) {
    ctx.ui.json(report);
    return healthy ? 0 : 1;
  }

  ctx.ui.section('devdock 状态');
  ctx.ui.keyValue([
    ['配置', configPath],
    ['数据目录', config.dataDir],
    ['控制 API（本机直连）', `${endpoints.controlUrl}（${online ? '在线' : '未运行'}）`],
    ['门户 / 导航', `${endpoints.portalUrl}（网关根路径 /，列出工作台与已添加路由）`],
    ['网关工作台', endpoints.workbenchUrl],
    [
      'API 令牌',
      apiTokenConfigured
        ? '已配置（不显示；Web 右上角「API 令牌」填入，或 DEVDOCK_API_TOKEN）'
        : '未配置（经网关工作台 API 会被拒绝；本机控制台直连在未配置令牌时可用）',
    ],
    ['文档数据库', paths.dbPath],
  ]);

  if (!online) {
    ctx.ui.blank();
    ctx.ui.error('控制服务未运行：无法读取文档索引与代理路由统计。');
    ctx.ui.dim(
      `  启动：\`devdock serve --daemon\`（日志 ${paths.serverLogFile}）；或前台运行 \`devdock serve\`。`,
    );
    ctx.ui.dim('  尚未初始化可运行 `devdock init --yes`；仅本地索引可运行 `devdock index`。');
    return 1;
  }

  ctx.ui.section('文档索引');
  if (docs !== null) {
    ctx.ui.keyValue([
      ['文档数', String(docs.totalDocs)],
      [
        '标签数',
        `${docs.totalTags}${
          docs.tags.length > 0
            ? `（${docs.tags
                .slice(0, 5)
                .map((tag) => `${tag.value}×${tag.count}`)
                .join('，')}${docs.tags.length > 5 ? '…' : ''}）`
            : ''
        }`,
      ],
      [
        '文档仓库',
        docs.repos.length > 0
          ? `${docs.repos.length} 个：${docs.repos.map((repo) => `${repo.name}（${repo.docCount} 篇）`).join('；')}`
          : '0 个（用 `devdock docs add <url>` 或 Web「添加仓库」添加 GitHub/Gitea 仓库）',
      ],
      ['索引中', docs.indexing ? '是' : '否'],
      [
        '上次索引',
        docs.lastIndexedAt !== null ? formatTimestamp(docs.lastIndexedAt) : '—（尚未索引）',
      ],
      [
        '索引错误',
        docs.errors.length > 0
          ? `${docs.errors.length} 个（运行 \`devdock docs sync <name>\` 或 \`devdock index\` 重试）`
          : '0',
      ],
      ['数据库大小', formatBytes(docs.dbSizeBytes)],
    ]);
    for (const item of docs.errors.slice(0, 5)) {
      ctx.ui.dim(`  - ${item.id}: ${item.error.replace(/\s+/g, ' ').slice(0, 200)}`);
    }
    if (docs.errors.length > 5) {
      ctx.ui.dim(`  … 另有 ${docs.errors.length - 5} 个索引错误`);
    }
    if (docs.lastIndexedAt !== null) {
      ctx.ui.dim(
        `  检索方案：FTS5 ${docs.fts.tokenizer}（≥${docs.fts.minMatchLength} 字符）+ ${docs.fts.fallback} 回退。`,
      );
    }
    if (docs.repos.length === 0 && docs.totalDocs === 0) {
      ctx.ui.dim(
        '  尚未添加文档仓库：`devdock docs discover <url>` 查看候选 → `devdock docs add <url>`；或在 Web 控制台「添加仓库」。',
      );
    }
  } else {
    ctx.ui.warn('无法获取文档索引统计（服务在线但 /api/v1/docs/stats 查询失败）。');
    for (const error of errors) {
      if (error.startsWith('文档统计')) {
        ctx.ui.warn(`  ${error}`);
      }
    }
  }

  ctx.ui.section('代理路由');
  if (routes !== null) {
    ctx.ui.keyValue([['路由数量', String(routes.count)]]);
    if (routes.items.length === 0) {
      ctx.ui.info('暂无代理路由。');
      ctx.ui.dim(
        '  示例：devdock routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000',
      );
    } else {
      ctx.ui.table({
        head: ['名称', 'Host', 'Prefix', '上游 Upstreams', '运行时健康'],
        rows: routes.items.map((route) => [
          `${route.name}${route.enabled === false ? '（已禁用）' : ''}`,
          route.host ?? '（任意）',
          route.prefix,
          route.upstreams.join(', '),
          runtimeStateLabelForView(route),
        ]),
        maxColumnWidth: 56,
      });
    }
    ctx.ui.dim(
      `  内置工作台：${workbenchPath}/（不在路由表中）；根路径 / 为网关导航门户；Gitea 等服务请手动 routes add（或 Web /routes），不会自动创建。`,
    );
  } else {
    ctx.ui.warn('无法获取代理路由列表（服务在线但 /api/v1/proxy/routes 查询失败）。');
    for (const error of errors) {
      if (error.startsWith('路由列表')) {
        ctx.ui.warn(`  ${error}`);
      }
    }
  }

  ctx.ui.blank();
  if (healthy) {
    ctx.ui.success('服务在线，文档索引与代理路由状态正常。');
    return 0;
  }
  ctx.ui.error('控制服务在线，但部分状态查询失败（详见上方提示）。');
  ctx.ui.dim(`  server 日志：${paths.serverLogFile}`);
  return 1;
}
