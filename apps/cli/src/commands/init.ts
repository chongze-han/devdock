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
  generateApiToken,
  normalizeWorkbenchPath,
  serverEnvOverrides,
  validateApiToken,
  type ApiTokenSource,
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
      ...(overrides.workbenchPath !== undefined ? { workbenchPath: overrides.workbenchPath } : {}),
    },
  };
}

function tokenSourceFor(
  token: string | undefined,
  envToken: string | undefined,
  existingToken: string | undefined,
): ApiTokenSource {
  if (token === undefined || token.trim().length === 0) {
    return 'none';
  }
  if (envToken !== undefined && envToken.length > 0 && token === envToken) {
    return 'env';
  }
  if (existingToken !== undefined && token === existingToken) {
    return 'existing';
  }
  return 'generated';
}

function tokenSummaryText(source: ApiTokenSource): string {
  switch (source) {
    case 'generated':
      return '已生成（见上方；仅显示一次，已写入 0600 配置）';
    case 'env':
      return '使用 DEVDOCK_API_TOKEN 环境变量（不打印；已写入 0600 配置）';
    case 'existing':
      return '已保留现有令牌（不显示；存于配置 server.apiToken；如需更换请删除该值或编辑配置后重新 init）';
    case 'none':
      return '未配置（经网关工作台 API 会被拒绝；本机直连在未配置令牌时可用；可稍后设置 server.apiToken / DEVDOCK_API_TOKEN）';
  }
}

/**
 * Print the token notice exactly once (CLI stdout only). A newly generated
 * token is shown once and never written to logs; env/existing tokens are never
 * printed in full. Reference copy for "Web 右上角「API 令牌」" is included.
 */
function printApiTokenNotice(
  ctx: CliRuntime,
  config: DevdockConfig,
  savedPath: string,
  source: ApiTokenSource,
): void {
  const workbenchPath = normalizeWorkbenchPath(config.server.workbenchPath);
  if (source === 'generated' && config.server.apiToken !== undefined) {
    ctx.ui.section('API 令牌');
    ctx.ui.info('已生成新的 API 令牌（仅显示这一次，请立即保存）：');
    ctx.ui.info(`  ${config.server.apiToken}`);
    ctx.ui.dim(
      '  用途：打开 Web 工作台后，在右上角「API 令牌」填入该令牌（本机直连与网关工作台均需；CLI 会自动读取配置）。',
    );
    ctx.ui.dim(
      '  已写入 0600 配置的 server.apiToken；脚本/CI 可设置 DEVDOCK_API_TOKEN。如怀疑泄漏，请更换该值后重新 init。',
    );
  } else if (source === 'env') {
    ctx.ui.info(
      'API 令牌：使用 DEVDOCK_API_TOKEN 环境变量（不打印；已写入 0600 配置）。Web 右上角「API 令牌」请填入该值。',
    );
  } else if (source === 'existing') {
    ctx.ui.info(
      'API 令牌：已保留现有配置中的 server.apiToken（不打印；避免浏览器/CLI 令牌失效）。如需更换请删除该值后重新 init，或编辑配置。Web 右上角「API 令牌」请填入该值。',
    );
  } else {
    ctx.ui.warn(
      `API 令牌：未配置。经网关访问 ${workbenchPath}/ 的工作台 API 会被拒绝（仅静态资源/health 可用）；本机控制台直连 http://127.0.0.1:${config.server.port}/ 在未配置令牌时仍可用。之后可设置 DEVDOCK_API_TOKEN 或编辑 ${savedPath} 的 server.apiToken 后重新 init。`,
    );
  }
  if (source !== 'none') {
    ctx.ui.dim(
      `  已配置 API 令牌：本机 Web（http://127.0.0.1:${config.server.port}/）与网关 Web（${workbenchPath}/）都需在右上角「API 令牌」填入该令牌（或设置 DEVDOCK_API_TOKEN）；CLI 命令会自动读取配置。`,
    );
  }
}

function cleanupHint(savedPath: string, config: DevdockConfig, situation: string): string {
  return [
    situation,
    `已完成：配置文件 ${savedPath}、SQLite 数据库 ${getDevdockPaths(config).dbPath}。`,
    '修复后重新运行 `sciwork init --yes` 是幂等的（会沿用已有配置与数据）。',
    `如不再继续，请清理：\`sciwork serve --stop\`（若已启动）、删除配置 \`rm -f ${savedPath}\`；数据目录 \`${config.dataDir}\` 请确认后自行删除（含文档数据库与已导入仓库 repos/）。`,
  ].join('\n');
}

/**
 * `sciwork init [--yes]` (v0.7.0, no Docker):
 * check Node/git → collect answers (clack wizard or defaults: dataDir, ports,
 * workbench path, API token) → write 0600 config → init DB → optionally build
 * Web + start server daemon → summary with portal/workbench/direct URLs.
 * Gateway defaults to 0.0.0.0:80 with the workbench at /devdock; no proxy
 * routes are ever created automatically. Legacy `gitea`/`runner` and
 * `docs.roots`/`docs.watch` keys are stripped by the core config loader.
 */
export async function runInit(ctx: CliRuntime, options: InitOptions = {}): Promise<number> {
  const yes = options.yes === true;
  if (!yes && !ctx.interactive) {
    throw new UsageError('`sciwork init` 需要在交互式终端中运行，当前不是 TTY。', {
      hint: '在脚本/CI/管道中请使用 `sciwork init --yes`（使用默认答案，不进行交互；不再需要 Docker）。',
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
      hint: '请升级 Node.js（推荐 22 LTS 或更高），然后重新运行 `sciwork init`。未写入任何文件。',
    });
  }
  const git = await probeGitAvailability(ctx);
  const gitLine = git.available
    ? `git ${git.version ?? '可用'}（用于 \`sciwork docs add/sync\`）`
    : '未检测到 git（仅 `sciwork docs add/sync` 需要；不影响初始化与文档服务）';
  const environmentLines = [`Node.js ${process.version}`, gitLine];

  // Validate the env API token early (used for the workbench API; 16-256 chars).
  const envTokenRaw = ctx.env.DEVDOCK_API_TOKEN?.trim();
  if (envTokenRaw !== undefined && envTokenRaw.length > 0) {
    const tokenError = validateApiToken(envTokenRaw);
    if (tokenError !== undefined) {
      throw new CliError(`环境变量 DEVDOCK_API_TOKEN 无效：${tokenError}。`, {
        hint: 'API 令牌长度须为 16-256 个字符；修正该环境变量或取消它后重新运行 `sciwork init`。未写入任何文件。',
      });
    }
  }

  if (!yes) {
    // Interactive: the wizard shows these lines in its environment note.
  } else {
    ctx.ui.info(`环境：Node.js ${process.version}；${gitLine}`);
    if (!git.available) {
      ctx.ui.warn(
        '未检测到 git：`sciwork docs add/sync` 暂不可用；其余功能不受影响。安装 git 后可重试。',
      );
    }
    if (legacyKeys.length > 0) {
      ctx.ui.warn(
        `检测到旧版配置中的 ${legacyKeys.join('、')} 配置：v0.4.0 已移除 Gitea/runner 部署与本地 docs.roots/watch 文档来源；保存新配置时会自动移除（其余配置与数据保留）。本地文档不再作为来源，请用 \`sciwork docs add <url>\` 或 Web「添加仓库」添加 GitHub/Gitea 仓库。`,
      );
    }
  }

  let defaults: WizardAnswers;
  try {
    defaults = createDefaultAnswers({ cwd: ctx.cwd, homeDir: ctx.homeDir, env: ctx.env, existing });
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : '生成默认配置失败', {
      hint: '检查 DEVDOCK_HOST / DEVDOCK_PORT / DEVDOCK_GATEWAY_HOST / DEVDOCK_GATEWAY_PORT / DEVDOCK_WORKBENCH_PATH 环境变量后重试。',
      cause: error,
    });
  }

  /* ----------------------------- 收集答案 ----------------------------- */
  let answers: WizardAnswers;
  if (yes) {
    answers = defaults;
    // Non-interactive init: always end up with an API token unless one was
    // supplied by DEVDOCK_API_TOKEN or already exists in the config.
    if (answers.apiToken === undefined || answers.apiToken.trim().length === 0) {
      answers.apiToken = generateApiToken();
    }
    const plan = await resolvePortPlan({ answers, existing, fetch: ctx.fetch });
    const envOverrides = serverEnvOverrides(ctx.env);
    for (const conflict of plan.conflicts) {
      if (
        (conflict.key === 'control' && envOverrides.port !== undefined) ||
        (conflict.key === 'gateway' && envOverrides.gatewayPort !== undefined)
      ) {
        const variable = conflict.key === 'control' ? 'DEVDOCK_PORT' : 'DEVDOCK_GATEWAY_PORT';
        throw new CliError(`环境变量 ${variable} 指定的端口 ${conflict.from} 被占用，无法启动。`, {
          hint: `请释放端口 ${conflict.from}，或修改 ${variable} 后重新运行 \`sciwork init --yes\`。未写入任何文件。`,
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
          hint: `请释放端口 ${conflict.from}，或修改 ${variable} 后重新运行 \`sciwork init\`。未写入任何文件。`,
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
        hint: '请检查输入（如端口、DEVDOCK_HOST/DEVDOCK_WORKBENCH_PATH/DEVDOCK_API_TOKEN 等环境变量）；未写入任何文件。',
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
      hint: '检查 DEVDOCK_HOST / DEVDOCK_PORT / DEVDOCK_GATEWAY_HOST / DEVDOCK_GATEWAY_PORT / DEVDOCK_WORKBENCH_PATH / DEVDOCK_API_TOKEN。未写入任何文件。',
      cause: error,
    });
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
    ctx.ui.info(`旧版 ${legacyKeys.join('、')} 已从新配置中移除；其余配置与数据保留。`);
  }
  try {
    const handle = openDatabase({ path: paths.dbPath });
    handle.close();
  } catch (error) {
    throw new CliError(
      `初始化数据库失败：${error instanceof Error ? error.message : String(error)}`,
      {
        hint: `配置已写入 ${savedPath}，但数据库未初始化。\n检查数据目录权限：${config.dataDir}；修复后可重新运行 \`sciwork init --yes\`（幂等），或清理：rm -f ${savedPath}。`,
        cause: error,
      },
    );
  }
  ctx.ui.success(`数据库已初始化：${paths.dbPath}`);

  /* ----------------------------- API 令牌提示（仅 stdout，一次） ----------------------------- */
  const tokenSource = tokenSourceFor(
    config.server.apiToken,
    envTokenRaw,
    existing?.server.apiToken,
  );
  printApiTokenNotice(ctx, config, savedPath, tokenSource);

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
      ctx.ui.info('检测到已有 sciwork 控制台 / 网关在运行，已沿用（未重复启动）。');
    } else {
      ctx.ui.success(`控制台 / 网关已在后台启动（pid ${daemonResult.pid ?? '未知'}）。`);
    }
  }

  /* ----------------------------- 访问摘要 ----------------------------- */
  const endpoints = deriveEndpoints(runtimeConfig);
  const workbenchPath = normalizeWorkbenchPath(runtimeConfig.server.workbenchPath);
  ctx.ui.section('访问地址');
  printEndpoints(ctx.ui, endpoints);
  const gatewayIsDefault =
    runtimeConfig.server.gatewayHost === '0.0.0.0' && runtimeConfig.server.gatewayPort === 80;
  ctx.ui.dim(
    `  网关监听 ${runtimeConfig.server.gatewayHost}:${runtimeConfig.server.gatewayPort}${
      gatewayIsDefault ? '（默认' : '（新配置默认 0.0.0.0:80，当前来自已有配置/环境变量'
    }；服务器可直接部署；本机访问用 localhost；正式部署请把 localhost 换成服务器域名）。`,
  );
  ctx.ui.dim(
    `  根路径 / 为网关导航门户（列出工作台与已添加的路由）；工作台位于 ${workbenchPath}/；本机控制台仅监听 ${runtimeConfig.server.host}:${runtimeConfig.server.port}（不对外暴露）。`,
  );
  ctx.ui.dim('  不会自动创建任何路由：Gitea 等服务请手动添加，例如：');
  ctx.ui.dim(
    '    sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000   （或 Web /routes）',
  );

  ctx.ui.section('配置与数据');
  const infoRows: Array<[string, string]> = [
    ['配置文件', `${savedPath}（0600）`],
    ['数据目录', config.dataDir],
    ['数据库', paths.dbPath],
    [
      '网关监听',
      `${runtimeConfig.server.gatewayHost}:${runtimeConfig.server.gatewayPort}（门户 /，工作台 ${workbenchPath}/）`,
    ],
    ['API 令牌', tokenSummaryText(tokenSource)],
    ['文档来源', 'GitHub / Gitea 仓库（启动后用 `sciwork docs add <url>` 或 Web「添加仓库」添加）'],
    ['仓库检出目录', `${config.dataDir}/repos`],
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
    nextCommands.push('`sciwork status` 查看服务、文档索引、网关工作台与代理路由概况');
    nextCommands.push(
      `\`sciwork open\` 打开网关工作台 ${endpoints.workbenchUrl}（DEVDOCK_NO_OPEN=1 只打印 URL；本机控制台直连 ${endpoints.controlUrl}）`,
    );
    nextCommands.push(
      '`sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 手动添加反向代理路由（Gitea 等全部手动添加；不会自动创建路由）',
    );
    nextCommands.push(
      '`sciwork docs discover <url>` 查看候选文件夹；`sciwork docs add <url> [--path <folder>]` 添加 GitHub / Gitea 文档仓库（需要服务端有 git）',
    );
    nextCommands.push(
      '`sciwork docs list` / `sciwork docs sync [name]` / `sciwork docs remove <name>` 管理文档仓库；也可在 Web「添加仓库」操作',
    );
    nextCommands.push('`sciwork index` 重建全部仓库索引（服务端自动增量索引；不再有本地 --watch）');
    if (daemonResult !== null) {
      nextCommands.push(`\`tail -f ${daemonResult.logFile}\` 实时查看 server 日志`);
    }
    nextCommands.push('`sciwork serve --stop` 停止后台控制台/网关（不会删除数据与配置）');
  } else {
    nextCommands.push('`sciwork serve --daemon` 启动控制台 / 网关（后台）');
    nextCommands.push(
      `\`sciwork status\` 查看状态；\`sciwork open\` 打开网关工作台 ${endpoints.workbenchUrl}`,
    );
    nextCommands.push(
      '`sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 手动添加路由（不会自动创建）；`sciwork docs add <url>` 添加文档仓库',
    );
  }
  for (const command of nextCommands) {
    ctx.ui.bullet(command);
  }

  ctx.ui.blank();
  if (answers.start) {
    ctx.ui.success('sciwork 初始化完成，服务已启动。');
  } else {
    ctx.ui.success(
      'sciwork 初始化完成（配置与数据库已就绪，服务尚未启动；按上方“后续命令”启动）。',
    );
  }
  return 0;
}
