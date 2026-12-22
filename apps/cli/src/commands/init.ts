import { mkdirSync } from 'node:fs';
import { cancel } from '@clack/prompts';
import { ZodError } from 'zod';
import { openDatabase } from '@devdock/core/db';
import type { DevdockConfig } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import {
  applyRuntimeOverrides,
  detectLegacyConfigKeys,
  saveCliConfig,
  tryLoadExistingConfig,
} from '../lib/config.js';
import { EXIT_CANCELLED, CancelledError, CliError, SilentExit, UsageError } from '../lib/errors.js';
import { probeGitAvailability } from '../lib/git-probe.js';
import { resolvePortPlan } from '../lib/ports.js';
import { getDevdockPaths, locateRepoRoot } from '../lib/runtime.js';
import {
  ensureBackgroundServer,
  type BackgroundServerOptions,
  type BackgroundServerResult,
} from '../lib/server-control.js';
import { ensureWebAssetsBuilt } from '../lib/web-build.js';
import { formatZodError } from '../lib/validation.js';
import { runInitWizard } from '../prompts/init-wizard.js';
import {
  applyPorts,
  buildConfigFromAnswers,
  createDefaultAnswers,
  deriveEndpoints,
  serverEnvOverrides,
  type ServerEnvOverrides,
  type WizardAnswers,
} from '../prompts/wizard.js';
import { printEndpoints } from '../ui/views.js';

export interface InitOptions {
  yes?: boolean;
}

function withEnvServerOverrides(
  answers: WizardAnswers,
  overrides: ServerEnvOverrides,
): WizardAnswers {
  return {
    ...answers,
    server: {
      ...answers.server,
      ...(overrides.host !== undefined ? { host: overrides.host } : {}),
      ...(overrides.port !== undefined ? { port: overrides.port } : {}),
      ...(overrides.gatewayHost !== undefined ? { gatewayHost: overrides.gatewayHost } : {}),
      ...(overrides.gatewayPort !== undefined ? { gatewayPort: overrides.gatewayPort } : {}),
    },
  };
}

function cleanupHint(savedPath: string, config: DevdockConfig, situation: string): string {
  return [
    situation,
    `已完成：配置文件 ${savedPath}、SQLite 数据库 ${getDevdockPaths(config).dbPath}。`,
    '修复后重新运行 `devdock init --yes` 是幂等的（会沿用已有配置与数据）。',
    `如不再继续，请清理：\`devdock serve --stop\`（若已启动）、删除配置 \`rm -f ${savedPath}\`；数据目录 \`${config.dataDir}\` 请确认后自行删除（含文档数据库与已导入仓库 repos/）。`,
  ].join('\n');
}

/**
 * `devdock init [--yes]` (v0.3.0, no Docker):
 * check Node/git → collect answers (clack wizard or defaults) → write 0600
 * config → init DB → optionally build Web + start server daemon → summary.
 * Legacy `gitea`/`runner` sections from v0.2.x are stripped by the core config
 * loader and disappear from the saved config.
 */
export async function runInit(ctx: CliRuntime, options: InitOptions = {}): Promise<number> {
  const yes = options.yes === true;
  if (!yes && !ctx.interactive) {
    throw new UsageError('`devdock init` 需要在交互式终端中运行，当前不是 TTY。', {
      hint: '在脚本/CI/管道中请使用 `devdock init --yes`（使用默认答案，不进行交互；不再需要 Docker）。',
    });
  }

  const existingResult = tryLoadExistingConfig(ctx);
  const configPath = existingResult.configPath;
  const legacyKeys = detectLegacyConfigKeys(configPath);
  let existing: DevdockConfig | null = existingResult.config;
  if (existingResult.error !== null) {
    ctx.ui.warn(
      `现有配置无法读取，将按全新初始化处理：${existingResult.error instanceof Error ? existingResult.error.message : '未知错误'}`,
    );
    existing = null;
  }

  /* ----------------------------- 环境检查（非 Docker） ----------------------------- */
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  if (!Number.isInteger(nodeMajor) || nodeMajor < 20) {
    throw new CliError(`Node.js 版本过低：当前 v${process.versions.node}，需要 >= 20。`, {
      hint: '请升级 Node.js（推荐 22 LTS 或更高），然后重新运行 `devdock init`。未写入任何文件。',
    });
  }
  const git = await probeGitAvailability(ctx);
  const gitLine = git.available
    ? `git ${git.version ?? '可用'}（用于 \`devdock docs add/sync\`）`
    : '未检测到 git（仅 `devdock docs add/sync` 需要；不影响初始化与文档服务）';
  const environmentLines = [`Node.js ${process.version}`, gitLine];

  if (!yes) {
    // Interactive: the wizard shows these lines in its environment note.
  } else {
    ctx.ui.info(`环境：Node.js ${process.version}；${gitLine}`);
    if (!git.available) {
      ctx.ui.warn(
        '未检测到 git：`devdock docs add/sync` 暂不可用；其余功能不受影响。安装 git 后可重试。',
      );
    }
    if (legacyKeys.length > 0) {
      ctx.ui.warn(
        `检测到旧版配置中的 ${legacyKeys.join('、')} 部署段：v0.3.0 已移除 Docker / Gitea / runner 部署，保存新配置时会自动移除（其余配置与数据保留）。`,
      );
    }
  }

  let defaults: WizardAnswers;
  try {
    defaults = createDefaultAnswers({ cwd: ctx.cwd, homeDir: ctx.homeDir, env: ctx.env, existing });
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : '生成默认配置失败', {
      hint: '检查 DEVDOCK_HOST / DEVDOCK_PORT / DEVDOCK_GATEWAY_HOST / DEVDOCK_GATEWAY_PORT 环境变量后重试。',
      cause: error,
    });
  }

  /* ----------------------------- 收集答案 ----------------------------- */
  let answers: WizardAnswers;
  if (yes) {
    answers = defaults;
    const plan = await resolvePortPlan({ answers, existing, fetch: ctx.fetch });
    const envOverrides = serverEnvOverrides(ctx.env);
    for (const conflict of plan.conflicts) {
      if (
        (conflict.key === 'control' && envOverrides.port !== undefined) ||
        (conflict.key === 'gateway' && envOverrides.gatewayPort !== undefined)
      ) {
        const variable = conflict.key === 'control' ? 'DEVDOCK_PORT' : 'DEVDOCK_GATEWAY_PORT';
        throw new CliError(`环境变量 ${variable} 指定的端口 ${conflict.from} 被占用，无法启动。`, {
          hint: `请释放端口 ${conflict.from}，或修改 ${variable} 后重新运行 \`devdock init --yes\`。未写入任何文件。`,
        });
      }
      ctx.ui.info(
        `端口冲突：${conflict.label} ${conflict.from} 不可用，自动改用空闲端口 ${conflict.to}。`,
      );
    }
    for (const notice of plan.notices) {
      ctx.ui.info(notice);
    }
    answers = applyPorts(answers, plan.ports);
  } else {
    try {
      answers = await runInitWizard({
        ctx,
        defaults,
        existing,
        configPath,
        environmentLines,
        legacyKeys,
        planPorts: (current) => resolvePortPlan({ answers: current, existing, fetch: ctx.fetch }),
      });
    } catch (error) {
      if (error instanceof CancelledError) {
        cancel('已取消初始化，未写入任何配置。');
        throw new SilentExit(EXIT_CANCELLED);
      }
      throw error;
    }
    // Environment variables always win in the spawned server, so make the
    // persisted config agree and fail clearly if an env-provided port is busy.
    const overrides = serverEnvOverrides(ctx.env);
    answers = withEnvServerOverrides(answers, overrides);
    const finalPlan = await resolvePortPlan({ answers, existing, fetch: ctx.fetch });
    for (const conflict of finalPlan.conflicts) {
      if (
        (conflict.key === 'control' && overrides.port !== undefined) ||
        (conflict.key === 'gateway' && overrides.gatewayPort !== undefined)
      ) {
        const variable = conflict.key === 'control' ? 'DEVDOCK_PORT' : 'DEVDOCK_GATEWAY_PORT';
        throw new CliError(`环境变量 ${variable} 指定的端口 ${conflict.from} 被占用，无法启动。`, {
          hint: `请释放端口 ${conflict.from}，或修改 ${variable} 后重新运行 \`devdock init\`。未写入任何文件。`,
        });
      }
    }
    answers = applyPorts(answers, finalPlan.ports);
  }

  /* ----------------------------- 生成配置 ----------------------------- */
  let config: DevdockConfig;
  try {
    config = buildConfigFromAnswers(answers, { homeDir: ctx.homeDir, base: existing });
  } catch (error) {
    throw new CliError(
      `生成的配置无效：${error instanceof ZodError ? formatZodError(error) : error instanceof Error ? error.message : String(error)}`,
      {
        hint: '请检查输入（如文档根名称、端口、DEVDOCK_HOST/DEVDOCK_API_TOKEN 等环境变量）；未写入任何文件。',
        cause: error,
      },
    );
  }
  let runtimeConfig: DevdockConfig;
  try {
    runtimeConfig = applyRuntimeOverrides(config, ctx.env);
  } catch (error) {
    if (error instanceof CliError) {
      throw error;
    }
    throw new CliError(error instanceof Error ? error.message : '环境变量覆盖后的配置无效', {
      hint: '检查 DEVDOCK_HOST / DEVDOCK_PORT / DEVDOCK_GATEWAY_HOST / DEVDOCK_GATEWAY_PORT / DEVDOCK_API_TOKEN。未写入任何文件。',
      cause: error,
    });
  }

  // Make sure every docs root exists before writing config.
  for (const root of config.docs.roots) {
    try {
      mkdirSync(root.path, { recursive: true });
    } catch (error) {
      throw new CliError(`无法创建文档目录：${root.path}`, {
        hint: '检查路径与权限后重新运行 `devdock init`；未写入任何文件。',
        cause: error,
      });
    }
  }

  /* ----------------------------- 写配置 + 初始化 DB ----------------------------- */
  const paths = getDevdockPaths(config);
  let savedPath: string;
  try {
    savedPath = saveCliConfig(config, configPath, ctx.env);
  } catch (error) {
    if (error instanceof CliError) {
      throw error;
    }
    throw new CliError(error instanceof Error ? `写入配置失败：${error.message}` : '写入配置失败', {
      hint: `请检查目录权限与磁盘空间：${configPath}`,
      cause: error,
    });
  }
  ctx.ui.success(`配置已写入：${savedPath}（权限 0600）。`);
  if (legacyKeys.length > 0) {
    ctx.ui.info(`旧版 ${legacyKeys.join('、')} 部署段已从新配置中移除；其余配置与数据保留。`);
  }
  try {
    const handle = openDatabase({ path: paths.dbPath });
    handle.close();
  } catch (error) {
    throw new CliError(
      `初始化数据库失败：${error instanceof Error ? error.message : String(error)}`,
      {
        hint: `配置已写入 ${savedPath}，但数据库未初始化。\n检查数据目录权限：${config.dataDir}；修复后可重新运行 \`devdock init --yes\`（幂等），或清理：rm -f ${savedPath}。`,
        cause: error,
      },
    );
  }
  ctx.ui.success(`数据库已初始化：${paths.dbPath}`);

  /* ----------------------------- 启动（可选） ----------------------------- */
  let daemonResult: BackgroundServerResult | null = null;
  if (answers.start) {
    const repoRoot = locateRepoRoot({ cwd: ctx.cwd });
    const web = await ensureWebAssetsBuilt(ctx, repoRoot);
    if (web.ready) {
      if (web.attempted) {
        ctx.ui.success('Web 界面已自动构建（apps/web/dist）。');
      } else {
        ctx.ui.dim(`  ${web.message}`);
      }
    } else {
      ctx.ui.warn(web.message);
    }
    ctx.ui.step('正在启动控制台 / 网关（后台 daemon）并等待健康检查…');
    const runDaemon =
      ctx.deps.daemon ??
      ((daemonOptions: BackgroundServerOptions) => ensureBackgroundServer(daemonOptions));
    try {
      daemonResult = await runDaemon({
        config: runtimeConfig,
        configPath: savedPath,
        env: ctx.env,
        cwd: ctx.cwd,
        fetch: ctx.fetch,
        ...(ctx.deps.sleep !== undefined ? { sleep: ctx.deps.sleep } : {}),
      });
    } catch (error) {
      if (error instanceof CliError) {
        throw new CliError(error.message, {
          hint: `${error.hint ?? ''}\n${cleanupHint(savedPath, config, '控制台/网关可能未启动；文档服务本身不依赖 Docker。')}`.trim(),
          cause: error,
        });
      }
      throw new CliError(
        `启动控制台/网关失败：${error instanceof Error ? error.message : String(error)}`,
        {
          hint: cleanupHint(savedPath, config, '控制台/网关可能未启动。'),
          cause: error,
        },
      );
    }
    if (daemonResult.status === 'already-running') {
      ctx.ui.info('检测到已有 devdock 控制台 / 网关在运行，已沿用（未重复启动）。');
    } else {
      ctx.ui.success(`控制台 / 网关已在后台启动（pid ${daemonResult.pid ?? '未知'}）。`);
    }
  }

  /* ----------------------------- 访问摘要 ----------------------------- */
  const endpoints = deriveEndpoints(runtimeConfig);
  ctx.ui.section('访问地址');
  printEndpoints(ctx.ui, endpoints);
  ctx.ui.dim('  网关用于通用反向代理（`devdock routes add` 添加路由）；文档库与搜索由控制台提供。');

  ctx.ui.section('配置与数据');
  const infoRows: Array<[string, string]> = [
    ['配置文件', `${savedPath}（0600）`],
    ['数据目录', config.dataDir],
    ['数据库', paths.dbPath],
    ['文档目录', config.docs.roots.map((root) => `${root.name} → ${root.path}`).join('；')],
    [
      '文档监听',
      config.docs.watch ? '开启（服务端自动增量索引）' : '关闭（需手动 `devdock index`）',
    ],
  ];
  if (daemonResult !== null) {
    infoRows.push(['Server PID', daemonResult.pid !== null ? String(daemonResult.pid) : '—']);
    infoRows.push(['Server 日志', daemonResult.logFile]);
    infoRows.push(['PID 文件', daemonResult.pidFile]);
  }
  ctx.ui.keyValue(infoRows);

  ctx.ui.section('后续命令');
  const nextCommands: string[] = [];
  if (answers.start) {
    nextCommands.push('`devdock status` 查看服务、文档索引与代理路由概况');
    nextCommands.push('`devdock open` 打开控制台（DEVDOCK_NO_OPEN=1 只打印 URL）');
    nextCommands.push(
      '`devdock routes add --name app --prefix /app --upstream http://127.0.0.1:4000` 添加反向代理路由',
    );
    nextCommands.push('`devdock docs add <url>` 从 GitHub / Gitea 仓库导入 docs 目录（需要 git）');
    nextCommands.push('`devdock index` 重建索引；`devdock index --watch` 本地监听文档目录');
    if (daemonResult !== null) {
      nextCommands.push(`\`tail -f ${daemonResult.logFile}\` 实时查看 server 日志`);
    }
    nextCommands.push('`devdock serve --stop` 停止后台控制台/网关（不会删除数据与配置）');
  } else {
    nextCommands.push('`devdock serve --daemon` 启动控制台 / 网关（后台）');
    nextCommands.push('`devdock status` 查看状态；`devdock open` 打开控制台');
    nextCommands.push(
      '`devdock routes add ...` 添加反向代理路由；`devdock docs add <url>` 导入文档',
    );
  }
  for (const command of nextCommands) {
    ctx.ui.bullet(command);
  }

  ctx.ui.blank();
  if (answers.start) {
    ctx.ui.success('devdock 初始化完成，服务已启动。');
  } else {
    ctx.ui.success(
      'devdock 初始化完成（配置与数据库已就绪，服务尚未启动；按上方“后续命令”启动）。',
    );
  }
  return 0;
}
