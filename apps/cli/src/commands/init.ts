import { mkdirSync } from 'node:fs';
import { cancel } from '@clack/prompts';
import { ZodError } from 'zod';
import { openDatabase } from '@devdock/core/db';
import type { DevdockConfig, DockerEnvironment } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { applyRuntimeOverrides, saveCliConfig, tryLoadExistingConfig } from '../lib/config.js';
import { EXIT_CANCELLED, CancelledError, CliError, SilentExit, UsageError } from '../lib/errors.js';
import { toDockerCliError } from '../lib/docker-errors.js';
import { verifyGiteaConnectivity, type GiteaConnectivityResult } from '../lib/gateway.js';
import { resolvePortPlan } from '../lib/ports.js';
import { createDockerFor, type DockerLike } from '../lib/docker-ops.js';
import { ensureGiteaRoute } from '../lib/routes-service.js';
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
  deriveGiteaRoute,
  serverEnvOverrides,
  type ServerEnvOverrides,
  type WizardAnswers,
} from '../prompts/wizard.js';
import { EXPOSURE_MODE_LABELS, printEndpoints } from '../ui/views.js';

export interface InitOptions {
  yes?: boolean;
}

function fallbackDockerEnvironment(error: unknown): DockerEnvironment {
  return {
    dockerInstalled: false,
    daemonRunning: false,
    composeAvailable: false,
    permissionDenied: false,
    dockerVersion: null,
    composeVersion: null,
    message: error instanceof Error ? error.message : '无法检测 Docker 环境',
  };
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
    `如不再继续，请清理：\`devdock down --volumes\`（若有容器）、\`devdock serve --stop\`（若有后台服务）、删除配置 \`rm -f ${savedPath}\`；数据目录 \`${config.dataDir}\` 请确认后自行删除。`,
  ].join('\n');
}

/**
 * `devdock init [--yes]`: environment check → collect answers (clack wizard or
 * deterministic defaults) → write 0600 config → init DB → Docker up → ensure
 * Gitea route → start server daemon → verify Gitea connectivity → summary.
 */
export async function runInit(ctx: CliRuntime, options: InitOptions = {}): Promise<number> {
  const yes = options.yes === true;
  if (!yes && !ctx.interactive) {
    throw new UsageError('`devdock init` 需要在交互式终端中运行，当前不是 TTY。', {
      hint: '在脚本/CI/管道中请使用 `devdock init --yes`（使用默认配置，不进行交互；Docker 不可用时会直接失败且不写入任何文件）。',
    });
  }

  const existingResult = tryLoadExistingConfig(ctx);
  const configPath = existingResult.configPath;
  let existing: DevdockConfig | null = existingResult.config;
  if (existingResult.error !== null) {
    ctx.ui.warn(
      `现有配置无法读取，将按全新初始化处理：${existingResult.error instanceof Error ? existingResult.error.message : '未知错误'}`,
    );
    existing = null;
  }

  let defaults: WizardAnswers;
  try {
    defaults = createDefaultAnswers({
      cwd: ctx.cwd,
      homeDir: ctx.homeDir,
      env: ctx.env,
      existing,
      ...(ctx.deps.randomSource !== undefined ? { randomSource: ctx.deps.randomSource } : {}),
    });
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : '生成默认配置失败', {
      hint: '检查 DEVDOCK_HOST / DEVDOCK_PORT / DEVDOCK_GATEWAY_HOST / DEVDOCK_GATEWAY_PORT 环境变量后重试。',
      cause: error,
    });
  }

  let baseConfig: DevdockConfig;
  try {
    baseConfig = buildConfigFromAnswers(defaults, { homeDir: ctx.homeDir, base: existing });
  } catch (error) {
    throw new CliError(
      `默认配置无法生成：${error instanceof ZodError ? formatZodError(error) : error instanceof Error ? error.message : String(error)}`,
      { hint: '检查配置/环境变量；修复后重新运行。未写入任何文件。', cause: error },
    );
  }

  /* ----------------------------- 环境检查 ----------------------------- */
  const probeDocker = createDockerFor(ctx, baseConfig);
  let dockerEnv: DockerEnvironment | null = null;
  let dockerEnvError: unknown = null;
  try {
    dockerEnv = await probeDocker.environment();
  } catch (error) {
    dockerEnv = null;
    dockerEnvError = error;
  }
  const envReady =
    dockerEnv !== null &&
    dockerEnv.dockerInstalled &&
    dockerEnv.daemonRunning &&
    dockerEnv.composeAvailable &&
    !dockerEnv.permissionDenied;
  const envForWizard = dockerEnv ?? fallbackDockerEnvironment(dockerEnvError);
  const envIssues = envReady
    ? []
    : dockerEnv !== null
      ? []
      : [envForWizard.message ?? '无法检测 Docker 环境'];
  if (!envReady) {
    const issues =
      dockerEnv !== null
        ? [
            ...(dockerEnv.permissionDenied
              ? [
                  '当前用户无权访问 Docker socket：把用户加入 docker 组后重新登录，或调整 socket 权限。',
                ]
              : []),
            ...(dockerEnv.dockerInstalled
              ? []
              : [
                  '未检测到 Docker：请安装 Docker Engine 或 Docker Desktop（WSL 中启用 Docker Desktop 集成）。',
                ]),
            ...(dockerEnv.dockerInstalled && !dockerEnv.daemonRunning
              ? [
                  'Docker daemon 未运行：请启动 Docker（如 sudo systemctl start docker，或启动 Docker Desktop）。',
                ]
              : []),
            ...(dockerEnv.dockerInstalled && dockerEnv.daemonRunning && !dockerEnv.composeAvailable
              ? [
                  '未检测到 Docker Compose v2：请安装 docker compose 插件（docker compose version 验证）。',
                ]
              : []),
            ...(dockerEnv.message !== null && dockerEnv.message.trim().length > 0
              ? [dockerEnv.message.trim()]
              : []),
          ]
        : envIssues;
    if (yes) {
      throw new CliError('Docker 环境不可用，无法执行 `devdock init --yes`。', {
        hint: `${issues.join('\n')}\n修复 Docker 后重新运行 \`devdock init --yes\`；若只需文档服务，请交互运行 \`devdock init\` 并选择“仅文档模式”。未写入任何文件。`,
      });
    }
    if (issues.length > 0) {
      for (const line of issues) {
        ctx.ui.warn(line);
      }
    }
  } else {
    ctx.ui.success(
      `环境检查通过：Docker ${dockerEnv?.dockerVersion ?? '可用'} / Compose ${dockerEnv?.composeVersion ?? '可用'}。`,
    );
  }

  let dockerStatus: Awaited<ReturnType<DockerLike['status']>> | null = null;
  if (envReady && existing !== null && existing.gitea.deploy) {
    try {
      dockerStatus = await probeDocker.status();
    } catch {
      dockerStatus = null;
    }
  }

  /* ----------------------------- 收集答案 ----------------------------- */
  let answers: WizardAnswers;
  if (yes) {
    answers = defaults;
    const plan = await resolvePortPlan({ answers, existing, dockerStatus, fetch: ctx.fetch });
    for (const conflict of plan.conflicts) {
      if (
        (conflict.key === 'control' && serverEnvOverrides(ctx.env).port !== undefined) ||
        (conflict.key === 'gateway' && serverEnvOverrides(ctx.env).gatewayPort !== undefined)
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
        dockerEnv: envForWizard,
        configPath,
        planPorts: (current) =>
          resolvePortPlan({ answers: current, existing, dockerStatus, fetch: ctx.fetch }),
        ...(ctx.deps.randomSource !== undefined ? { randomSource: ctx.deps.randomSource } : {}),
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
    const finalPlan = await resolvePortPlan({ answers, existing, dockerStatus, fetch: ctx.fetch });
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
        hint: '请检查输入（如文档根名称、管理员邮箱/密码、路径前缀）；未写入任何文件。',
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
  const savedPath = saveCliConfig(config, configPath, ctx.env);
  ctx.ui.success(`配置已写入：${savedPath}（权限 0600，含管理员密码等敏感信息，请勿分享）。`);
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

  /* ----------------------------- 状态跟踪与凭据输出 ----------------------------- */
  let adminShown = false;
  const showAdmin = (): void => {
    if (adminShown || !config.gitea.deploy || config.gitea.admin === undefined) {
      return;
    }
    adminShown = true;
    const admin = config.gitea.admin;
    ctx.ui.section('Gitea 管理员');
    const rows: Array<[string, string]> = [
      ['用户名', admin.username],
      ['邮箱', admin.email],
    ];
    if (answers.gitea.admin.passwordMode === 'random') {
      rows.push(['密码（仅显示一次）', admin.password]);
    }
    ctx.ui.keyValue(rows);
    if (answers.gitea.admin.passwordMode === 'random') {
      ctx.ui.warn(
        '以上随机管理员密码仅显示这一次：已写入 0600 配置，绝不进入日志。请立即妥善保存。',
      );
    } else if (answers.gitea.admin.passwordMode === 'manual') {
      ctx.ui.dim('  密码为你手动输入的值（已写入 0600 配置，不再次显示）。');
    } else {
      ctx.ui.dim('  密码沿用现有配置中的管理员密码（不再次显示）。');
    }
    ctx.ui.dim(
      '  如忘记密码：重新运行 `devdock init` 并选择“随机生成/手动输入”即可重置 Gitea 管理员密码。',
    );
  };

  let docker: DockerLike | null = null;
  let routeAction: string | null = null;
  let daemonResult: BackgroundServerResult | null = null;

  /* ----------------------------- Docker up ----------------------------- */
  if (answers.start && config.gitea.deploy) {
    docker = createDockerFor(ctx, runtimeConfig);
    ctx.ui.step('正在启动 Docker 服务（Gitea / runner）… 首次可能需要拉取镜像，请稍候。');
    try {
      const upResult = await docker.up();
      for (const note of upResult.notes) {
        ctx.ui.info(note);
      }
      ctx.ui.success('Docker 服务已启动（Gitea / runner）。');
      showAdmin();
      ctx.ui.section('容器状态');
      ctx.ui.table({
        head: ['服务', '容器状态', '健康', '容器 ID'],
        rows: [upResult.status.gitea, upResult.status.runner].map((container) => [
          container.service === 'gitea' ? 'gitea' : 'runner',
          container.state,
          container.health,
          container.containerId !== null ? container.containerId.slice(0, 12) : '—',
        ]),
        maxColumnWidth: 48,
      });
      if (config.runner.deploy && upResult.status.runner.state !== 'running') {
        ctx.ui.warn(
          'runner 容器尚未运行：初始化完成后可用 `devdock logs runner` 排查 token / 网络问题。',
        );
      }
    } catch (error) {
      if (error instanceof CliError) {
        throw error;
      }
      const wrapped = toDockerCliError(
        error,
        '启动 Docker 服务',
        cleanupHint(savedPath, config, 'Docker 服务未启动；配置与数据库已写入。'),
      );
      if (config.gitea.admin !== undefined && answers.gitea.admin.passwordMode === 'random') {
        throw new CliError(wrapped.message, {
          hint: `${wrapped.hint ?? ''}\n提示：本次随机生成的管理员密码已写入 0600 配置（未在此显示）；如未看到，重新运行交互式 \`devdock init\` 可重置密码。`.trim(),
          cause: error,
        });
      }
      throw wrapped;
    }
  }

  /* ----------------------------- 确保 Gitea 路由 ----------------------------- */
  const desiredRoute = deriveGiteaRoute(answers);
  if (desiredRoute !== null) {
    try {
      const ensured = await ensureGiteaRoute(runtimeConfig, desiredRoute, { fetch: ctx.fetch });
      routeAction = ensured.action;
      if (ensured.action === 'unchanged') {
        ctx.ui.info(
          `Gitea 代理路由已存在且配置一致（${ensured.source === 'api' ? '控制 API' : '本地数据库'}）。`,
        );
      } else {
        ctx.ui.success(
          `Gitea 代理路由已${ensured.action === 'created' ? '创建' : '更新'}（${ensured.source === 'api' ? '控制 API 热更新' : '本地数据库，服务启动后生效'}）：host=${ensured.route.host ?? '（任意）'} prefix=${ensured.route.prefix} stripPrefix=${String(ensured.route.stripPrefix)}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new CliError(`创建 Gitea 代理路由失败：${message}`, {
        hint: `${cleanupHint(savedPath, config, 'Docker 服务可能已启动，但代理路由未就绪，控制台/网关尚未启动。')}\n修复后重新运行 \`devdock init --yes\`（幂等）；或运行 \`devdock routes add --help\` 手动添加。`,
        cause: error,
      });
    }
  }

  /* ----------------------------- 启动 server daemon ----------------------------- */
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
          hint: `${error.hint ?? ''}\n${cleanupHint(savedPath, config, 'Docker 服务状态见 `devdock status`；控制台/网关可能未启动。')}`.trim(),
          cause: error,
        });
      }
      throw new CliError(
        `启动控制台/网关失败：${error instanceof Error ? error.message : String(error)}`,
        {
          hint: cleanupHint(savedPath, config, 'Docker 服务可能已启动；控制台/网关可能未启动。'),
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

  /* ----------------------------- 访问摘要（验证前先展示，确保密码只显示一次且不会丢失） ----------------------------- */
  const endpoints = deriveEndpoints(runtimeConfig);
  ctx.ui.section('访问地址');
  printEndpoints(ctx.ui, endpoints);

  if (config.gitea.deploy) {
    if (!adminShown) {
      showAdmin();
    } else {
      const admin = config.gitea.admin;
      if (admin !== undefined) {
        ctx.ui.section('Gitea 管理员');
        ctx.ui.keyValue([
          ['用户名', admin.username],
          ['邮箱', admin.email],
        ]);
        ctx.ui.dim('  密码已在上方显示/说明（仅显示一次，不重复输出）。');
      }
    }
    ctx.ui.dim(`  访问方式：${EXPOSURE_MODE_LABELS[runtimeConfig.gitea.exposure.mode]}`);
    if (answers.gitea.exposureMode === 'path' && routeAction !== null) {
      ctx.ui.dim(
        `  路径代理：${runtimeConfig.gitea.exposure.pathPrefix} → ${endpoints.giteaUrl ?? '—'}（stripPrefix=true）`,
      );
    }
    if (answers.gitea.exposureMode === 'subdomain') {
      ctx.ui.dim(
        `  子域代理：host gitea.${runtimeConfig.gitea.domain} → ${endpoints.giteaUrl ?? '—'}（如需浏览器访问请配置 hosts 或通配域名）`,
      );
    }
  } else {
    ctx.ui.info('Gitea / runner 未部署（仅文档服务模式）。');
  }

  ctx.ui.section('配置与数据');
  const infoRows: Array<[string, string]> = [
    ['配置文件', `${savedPath}（0600）`],
    ['数据目录', config.dataDir],
    ['数据库', paths.dbPath],
    ['文档目录', config.docs.roots.map((root) => `${root.name} → ${root.path}`).join('；')],
  ];
  if (daemonResult !== null) {
    infoRows.push(['Server PID', daemonResult.pid !== null ? String(daemonResult.pid) : '—']);
    infoRows.push(['Server 日志', daemonResult.logFile]);
    infoRows.push(['PID 文件', daemonResult.pidFile]);
  }
  if (desiredRoute !== null) {
    infoRows.push([
      'Gitea 路由',
      `name=gitea host=${desiredRoute.host ?? '（任意）'} prefix=${desiredRoute.prefix} stripPrefix=${String(desiredRoute.stripPrefix)}`,
    ]);
  }
  ctx.ui.keyValue(infoRows);

  ctx.ui.section('后续命令');
  const nextCommands: string[] = [];
  if (answers.start) {
    nextCommands.push('`devdock status` 查看服务与容器状态');
    nextCommands.push(
      `\`devdock open\` 打开控制台${config.gitea.deploy ? '；`devdock open gitea` 打开 Gitea' : ''}`,
    );
    nextCommands.push('`devdock routes list` 查看代理路由与运行时健康');
    if (config.gitea.deploy) {
      nextCommands.push('`devdock logs gitea` / `devdock logs runner` 查看容器日志');
    }
    if (daemonResult !== null) {
      nextCommands.push(`\`tail -f ${daemonResult.logFile}\` 实时查看 server 日志`);
    }
    nextCommands.push(
      '`devdock serve --stop` 停止后台控制台/网关；`devdock down` 停止 Docker 容器',
    );
  } else {
    if (config.gitea.deploy) {
      nextCommands.push('`devdock up` 启动 Gitea / runner 容器');
    }
    nextCommands.push('`devdock serve --daemon` 启动控制台 / 网关（后台）');
    nextCommands.push('`devdock status` 查看状态；`devdock open` 打开控制台');
  }
  for (const command of nextCommands) {
    ctx.ui.bullet(command);
  }

  /* ----------------------------- 网关连通性验证 ----------------------------- */
  if (answers.start && config.gitea.deploy) {
    ctx.ui.step(
      answers.gitea.exposureMode === 'direct'
        ? '正在验证 Gitea 直连健康检查…'
        : '正在验证 Gitea 网关连通性…',
    );
    const verify =
      ctx.deps.verifyGateway ?? ((current: DevdockConfig) => verifyGiteaConnectivity(current));
    let connectivity: GiteaConnectivityResult;
    try {
      connectivity = await verify(runtimeConfig);
    } catch (error) {
      connectivity = {
        ok: false,
        mode: runtimeConfig.gitea.exposure.mode,
        url: endpoints.giteaUrl ?? '—',
        status: null,
        attempts: 0,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    if (!connectivity.ok) {
      const expected =
        answers.gitea.exposureMode === 'direct' ? 'Gitea 直连健康检查' : 'Gitea 网关连通性验证';
      throw new CliError(
        `${expected}失败：${connectivity.url} ${connectivity.status !== null ? `返回 HTTP ${connectivity.status}` : `无法连接（${connectivity.error ?? '未知错误'}）`}（已尝试 ${connectivity.attempts} 次）。`,
        {
          hint: `${cleanupHint(savedPath, config, 'Docker 容器与控制台/网关已启动，但连通性验证未通过；请先不要当作初始化成功。')}\n排查：\`devdock status\`、\`devdock routes list\`、\`devdock logs gitea\`；server 日志 ${paths.serverLogFile}。\n预期地址：${endpoints.giteaUrl ?? '—'}；刚启动时也可稍候手动刷新重试。`,
        },
      );
    }
    ctx.ui.success(
      `Gitea 连通性验证通过：${connectivity.url} → HTTP ${connectivity.status ?? 'OK'}（${connectivity.attempts} 次尝试）。`,
    );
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
