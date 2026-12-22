import { accessSync, constants as fsConstants, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DevdockConfig } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { createControlApiClient } from '../lib/api-client.js';
import { tryLoadExistingConfig } from '../lib/config.js';
import { formatBytes } from '../lib/format.js';
import { probeGitAvailability, type GitProbeResult } from '../lib/git-probe.js';
import { locateRepoRoot, resolveServerLaunch, serverModePreference } from '../lib/runtime.js';
import { deriveEndpoints, normalizeWorkbenchPath } from '../prompts/wizard.js';

export type DoctorCheckStatus = 'ok' | 'warn' | 'fail';

export interface DoctorCheck {
  name: string;
  status: DoctorCheckStatus;
  detail: string;
  hint?: string;
}

export interface DoctorReport {
  ok: boolean;
  configPath: string;
  checks: DoctorCheck[];
}

export interface DoctorOptions {
  json?: boolean;
}

function gitCheck(probe: GitProbeResult): DoctorCheck {
  if (probe.available) {
    return {
      name: 'git',
      status: 'ok',
      detail: `git ${probe.version ?? '可用'}（用于 docs add/sync）`,
    };
  }
  return {
    name: 'git',
    status: 'warn',
    detail: '未检测到 git（仅 `sciwork docs add/sync` 需要）',
    hint: '安装 git（建议 ≥ 2.25）后即可导入远程文档；不影响文档库、搜索、代理与 serve。',
  };
}

/**
 * Collect environment / config / DB / git / Web / server-entry / API checks
 * without throwing. v0.3.0 no longer checks Docker.
 */
export async function collectDoctorReport(ctx: CliRuntime): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  checks.push(
    nodeMajor >= 20
      ? { name: 'Node.js', status: 'ok', detail: `v${process.versions.node}` }
      : {
          name: 'Node.js',
          status: 'fail',
          detail: `v${process.versions.node}（需要 >= 20）`,
          hint: '请升级 Node.js（推荐 22 LTS 或更高），然后重新运行。',
        },
  );

  const existing = tryLoadExistingConfig(ctx);
  const config: DevdockConfig | null = existing.config;
  if (config === null) {
    checks.push({
      name: '配置',
      status: 'fail',
      detail:
        existing.error !== null
          ? `读取失败：${existing.error instanceof Error ? existing.error.message : '未知错误（设置 DEVDOCK_DEBUG=1 查看详情）'}`
          : `不存在：${existing.configPath}`,
      hint: '运行 `sciwork init`（或 `sciwork init --yes`）生成配置；也可用 `--config <path>` 指定配置文件。',
    });
  } else {
    checks.push({ name: '配置', status: 'ok', detail: existing.configPath });
    try {
      if (existsSync(config.dataDir)) {
        accessSync(config.dataDir, fsConstants.W_OK);
        checks.push({ name: '数据目录', status: 'ok', detail: config.dataDir });
      } else {
        checks.push({
          name: '数据目录',
          status: 'warn',
          detail: `尚未创建：${config.dataDir}`,
          hint: '运行 `sciwork init` 或首次 `sciwork serve` 时会自动创建。',
        });
      }
    } catch (error) {
      checks.push({
        name: '数据目录',
        status: 'fail',
        detail: `不可写：${config.dataDir}（${error instanceof Error ? error.message : String(error)}）`,
        hint: '检查目录权限，或重新运行 `sciwork init` 选择其他数据目录。',
      });
    }
    const dbPath = join(config.dataDir, 'devdock.db');
    if (existsSync(dbPath)) {
      let size = 0;
      try {
        size = statSync(dbPath).size;
      } catch {
        size = 0;
      }
      checks.push({
        name: 'SQLite 数据库',
        status: 'ok',
        detail: `${dbPath}（${formatBytes(size)}）`,
      });
    } else {
      checks.push({
        name: 'SQLite 数据库',
        status: 'warn',
        detail: `尚未创建：${dbPath}`,
        hint: '运行 `sciwork index` 或 `sciwork init` 初始化数据库。',
      });
    }
  }

  // git is only needed for docs add/sync: check always, never fail the report.
  checks.push(gitCheck(await probeGitAvailability(ctx)));

  const repoRoot = locateRepoRoot({ cwd: ctx.cwd });
  const webDistDir =
    ctx.env.DEVDOCK_WEB_DIST_DIR !== undefined && ctx.env.DEVDOCK_WEB_DIST_DIR.trim().length > 0
      ? ctx.env.DEVDOCK_WEB_DIST_DIR.trim()
      : repoRoot !== null
        ? join(repoRoot, 'apps', 'web', 'dist')
        : null;
  const distIndex = webDistDir !== null ? join(webDistDir, 'index.html') : null;
  if (distIndex !== null && existsSync(distIndex)) {
    checks.push({ name: 'Web 静态资源', status: 'ok', detail: distIndex });
  } else {
    checks.push({
      name: 'Web 静态资源',
      status: 'warn',
      detail:
        distIndex !== null
          ? `未构建（${distIndex} 不存在）`
          : '未找到仓库根目录，无法检查 apps/web/dist',
      hint: '运行 `pnpm --filter @devdock/web build`（`sciwork init` 也会自动尝试构建）；仅 API/网关也可用。',
    });
  }

  if (repoRoot !== null) {
    try {
      const prefer = serverModePreference(ctx.env);
      const launch = resolveServerLaunch({ repoRoot, prefer });
      checks.push({
        name: '服务端入口',
        status: 'ok',
        detail: `${launch.mode === 'source' ? 'source（tsx）' : 'dist（node）'} → ${launch.entry}`,
      });
    } catch (error) {
      checks.push({
        name: '服务端入口',
        status: 'fail',
        detail: error instanceof Error ? error.message : String(error),
        hint: '在仓库根运行 `pnpm install`；或运行 `pnpm --filter @devdock/server build` 后再试。',
      });
    }
  } else {
    checks.push({
      name: '服务端入口',
      status: 'fail',
      detail: '未找到 sciwork 仓库根目录（pnpm-workspace.yaml + apps/server）',
      hint: '`sciwork serve` 需要从 sciwork 仓库内运行；确认已完整安装项目。',
    });
  }

  if (config !== null) {
    const endpoints = deriveEndpoints(config);
    const health = await createControlApiClient(config, {
      fetch: ctx.fetch,
      timeoutMs: 1500,
    }).health(1500);
    if (health !== null) {
      checks.push({
        name: '控制 API',
        status: 'ok',
        detail: `在线：${endpoints.controlUrl}（v${health.version}）`,
      });
    } else {
      checks.push({
        name: '控制 API',
        status: 'warn',
        detail: `未运行：${endpoints.controlUrl}`,
        hint: '运行 `sciwork serve --daemon` 启动控制台/网关；若尚未初始化可运行 `sciwork init --yes`。',
      });
    }

    // Auth reminder (warning only; never changes `ok` and never prints the token).
    const envToken = ctx.env.DEVDOCK_API_TOKEN?.trim();
    const hasEnvToken = envToken !== undefined && envToken.length > 0;
    const hasConfigToken =
      config.server.apiToken !== undefined && config.server.apiToken.trim().length > 0;
    if (hasEnvToken || hasConfigToken) {
      checks.push({
        name: 'API 令牌',
        status: 'ok',
        detail: hasEnvToken
          ? '已通过 DEVDOCK_API_TOKEN 配置（不显示）；网关工作台与直连 API 均需在 Web 右上角「API 令牌」填入该令牌，CLI 会自动携带。'
          : '已配置 server.apiToken（不显示）；网关工作台与直连 API 均需在 Web 右上角「API 令牌」填入该令牌，CLI 会自动携带。',
      });
    } else {
      checks.push({
        name: 'API 令牌',
        status: 'warn',
        detail: `未配置：经网关 ${normalizeWorkbenchPath(config.server.workbenchPath)}/ 的工作台 API 会被拒绝（仅静态资源/health 可用）；本机控制台直连 http://127.0.0.1:${config.server.port}/ 仍可用。`,
        hint: '运行 `sciwork init --yes` 自动生成并保存，或在配置中设置 server.apiToken / 环境变量 DEVDOCK_API_TOKEN 后重启服务。',
      });
    }
  }

  return {
    ok: !checks.some((check) => check.status === 'fail'),
    configPath: existing.configPath,
    checks,
  };
}

/** `sciwork doctor [--json]`: self-check environment/config/git/Web/server/API readiness. */
export async function runDoctor(ctx: CliRuntime, options: DoctorOptions = {}): Promise<number> {
  const report = await collectDoctorReport(ctx);
  if (options.json === true) {
    ctx.ui.json(report);
    return report.ok ? 0 : 1;
  }
  ctx.ui.section('sciwork 自检');
  ctx.ui.table({
    head: ['检查项', '结果', '详情'],
    rows: report.checks.map((check) => [
      check.name,
      check.status === 'ok' ? '✓ 正常' : check.status === 'warn' ? '! 警告' : '✗ 失败',
      check.detail,
    ]),
    maxColumnWidth: 74,
  });
  for (const check of report.checks) {
    if (check.hint !== undefined) {
      ctx.ui.dim(`  ${check.name}: ${check.hint}`);
    }
  }
  ctx.ui.blank();
  if (report.ok) {
    ctx.ui.success('自检通过（警告项可按提示处理）。');
    return 0;
  }
  ctx.ui.error('自检发现阻塞项，请按上方提示修复。');
  return 1;
}
