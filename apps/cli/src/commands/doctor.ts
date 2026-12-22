import { accessSync, constants as fsConstants, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DevdockConfig } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { createControlApiClient } from '../lib/api-client.js';
import { tryLoadExistingConfig } from '../lib/config.js';
import { formatBytes } from '../lib/format.js';
import { locateRepoRoot } from '../lib/runtime.js';
import { createDockerFor } from '../lib/docker-ops.js';
import { deriveEndpoints } from '../prompts/wizard.js';
import { dockerEnvironmentIssueLines, dockerEnvironmentReady } from '../ui/views.js';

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

/** Collect environment / config / DB / Docker / API / Web checks without throwing. */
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
      hint: '运行 `devdock init`（或 `devdock init --yes`）生成配置；也可用 `--config <path>` 指定配置文件。',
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
          hint: '运行 `devdock init` 或首次 `devdock serve` 时会自动创建。',
        });
      }
    } catch (error) {
      checks.push({
        name: '数据目录',
        status: 'fail',
        detail: `不可写：${config.dataDir}（${error instanceof Error ? error.message : String(error)}）`,
        hint: '检查目录权限，或重新运行 `devdock init` 选择其他数据目录。',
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
        hint: '运行 `devdock index` 或 `devdock init` 初始化数据库。',
      });
    }

    try {
      const docker = createDockerFor(ctx, config);
      const status = await docker.status();
      if (dockerEnvironmentReady(status.environment)) {
        checks.push({
          name: 'Docker',
          status: 'ok',
          detail: `Docker ${status.environment.dockerVersion ?? '?'} / Compose ${status.environment.composeVersion ?? '?'}；gitea=${status.gitea.state}，runner=${status.runner.state}`,
        });
      } else {
        checks.push({
          name: 'Docker',
          status: 'fail',
          detail: dockerEnvironmentIssueLines(status.environment).join(' ') || 'Docker 环境不可用',
          hint: '按提示修复 Docker；若只需要文档服务，可在 `devdock init` 交互中选择“仅文档模式”。',
        });
      }
    } catch (error) {
      checks.push({
        name: 'Docker',
        status: 'fail',
        detail: error instanceof Error ? error.message : String(error),
        hint: '运行 `devdock status` 查看详情，或确认 Docker 已安装并启动。',
      });
    }

    const endpoints = deriveEndpoints(config);
    const health = await createControlApiClient(config, {
      fetch: ctx.fetch,
      timeoutMs: 1200,
    }).health(1200);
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
        hint: '运行 `devdock serve --daemon` 启动控制台/网关；若尚未初始化可运行 `devdock init --yes`。',
      });
    }

    const repoRoot = locateRepoRoot({ cwd: ctx.cwd });
    const distIndex =
      repoRoot !== null
        ? join(repoRoot, 'apps', 'web', 'dist', 'index.html')
        : ctx.env.DEVDOCK_WEB_DIST_DIR !== undefined &&
            ctx.env.DEVDOCK_WEB_DIST_DIR.trim().length > 0
          ? join(ctx.env.DEVDOCK_WEB_DIST_DIR.trim(), 'index.html')
          : null;
    if (distIndex !== null && existsSync(distIndex)) {
      checks.push({ name: 'Web 静态资源', status: 'ok', detail: distIndex });
    } else {
      checks.push({
        name: 'Web 静态资源',
        status: 'warn',
        detail: '未构建（apps/web/dist/index.html 不存在）',
        hint: '运行 `pnpm --filter @devdock/web build`（`devdock init` 也会自动尝试构建）。',
      });
    }
  }

  const repoRoot = locateRepoRoot({ cwd: ctx.cwd });
  if (repoRoot !== null) {
    checks.push({ name: '仓库 / server 入口', status: 'ok', detail: repoRoot });
  } else {
    checks.push({
      name: '仓库 / server 入口',
      status: 'warn',
      detail: '未找到 devdock 仓库根目录（pnpm-workspace.yaml + apps/server）',
      hint: '`devdock serve` 需要从 devdock 仓库内运行；确认已完整安装项目。',
    });
  }

  return {
    ok: !checks.some((check) => check.status === 'fail'),
    configPath: existing.configPath,
    checks,
  };
}

/** `devdock doctor [--json]`: self-check environment/config/API readiness. */
export async function runDoctor(ctx: CliRuntime, options: DoctorOptions = {}): Promise<number> {
  const report = await collectDoctorReport(ctx);
  if (options.json === true) {
    ctx.ui.json(report);
    return report.ok ? 0 : 1;
  }
  ctx.ui.section('devdock 自检');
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
