import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { createControlApiClient } from '../lib/api-client.js';
import { toDockerCliError } from '../lib/docker-errors.js';
import { deriveEndpoints } from '../prompts/wizard.js';
import { createDockerFor } from '../lib/docker-ops.js';
import { getDevdockPaths } from '../lib/runtime.js';
import {
  dockerEnvironmentIssueLines,
  dockerEnvironmentReady,
  printContainers,
  printDockerEndpoints,
  printDockerEnvironment,
} from '../ui/views.js';

export interface StatusOptions {
  json?: boolean;
}

/**
 * `devdock status`: Docker environment/container state, endpoints and control
 * API reachability. Docker being unavailable is shown as a clear table (no
 * stack trace) with a non-zero exit code.
 */
export async function runStatus(ctx: CliRuntime, options: StatusOptions = {}): Promise<number> {
  const { config, configPath } = loadCliConfig(ctx);
  const docker = createDockerFor(ctx, config);
  let status: Awaited<ReturnType<typeof docker.status>>;
  try {
    status = await docker.status();
  } catch (error) {
    throw toDockerCliError(
      error,
      '查询 Docker 状态',
      '确认 Docker 已安装并运行；可运行 `devdock doctor` 自检。',
    );
  }
  const endpoints = deriveEndpoints(config);
  const health = await createControlApiClient(config, { fetch: ctx.fetch, timeoutMs: 1200 }).health(
    1200,
  );
  const online = health !== null;
  const envReady = dockerEnvironmentReady(status.environment);
  const paths = getDevdockPaths(config);

  if (options.json === true) {
    ctx.ui.json({
      configPath,
      dataDir: config.dataDir,
      docker: status,
      control: { online, url: endpoints.controlUrl },
      gateway: { url: endpoints.gatewayUrl },
      gitea: {
        url: endpoints.giteaUrl,
        healthUrl: endpoints.giteaHealthUrl,
        ssh: endpoints.giteaSsh,
      },
      proxyMode: endpoints.proxyMode,
      serverLogFile: paths.serverLogFile,
    });
    return envReady ? 0 : 1;
  }

  ctx.ui.section('devdock 状态');
  ctx.ui.keyValue([
    ['配置', configPath],
    ['数据目录', config.dataDir],
    ['控制 API', `${endpoints.controlUrl}（${online ? '在线' : '未运行'}）`],
    ['Docker 项目', status.projectName],
  ]);

  ctx.ui.section('Docker 环境');
  printDockerEnvironment(ctx.ui, status.environment);
  if (!envReady) {
    for (const line of dockerEnvironmentIssueLines(status.environment)) {
      ctx.ui.warn(line);
    }
  }

  ctx.ui.section('容器');
  printContainers(ctx.ui, status);
  if (status.environment.daemonRunning) {
    if (status.gitea.state === 'missing' && config.gitea.deploy) {
      ctx.ui.dim(
        '  gitea 容器尚未创建：运行 `devdock up` 启动（或 `devdock init --yes` 完成初始化）。',
      );
    }
    if (status.runner.state === 'missing' && config.runner.deploy) {
      ctx.ui.dim('  runner 容器尚未创建：运行 `devdock up` 启动。');
    }
    if (
      status.runner.state !== 'running' &&
      config.runner.deploy &&
      status.runner.state !== 'missing'
    ) {
      ctx.ui.dim('  runner 未运行：可查看 `devdock logs runner` 排查 token 或网络问题。');
    }
  }

  ctx.ui.section('访问地址');
  printDockerEndpoints(ctx.ui, status.endpoints);
  if (endpoints.giteaUrl !== null && status.endpoints.giteaUrl !== endpoints.giteaUrl) {
    ctx.ui.dim(`  （当前配置推导的 Gitea 地址：${endpoints.giteaUrl}）`);
  }

  ctx.ui.blank();
  if (!online) {
    ctx.ui.dim(
      `  控制服务未运行：运行 \`devdock serve --daemon\` 启动；日志 ${paths.serverLogFile}。`,
    );
  }
  if (!envReady) {
    ctx.ui.error('Docker 环境不可用，容器相关功能暂不可用（详见上方提示）。');
    return 1;
  }
  if (status.gitea.state === 'missing' && config.gitea.deploy) {
    ctx.ui.info('提示：容器尚未启动，可运行 `devdock up` 或 `devdock init --yes`。');
  }
  return 0;
}
