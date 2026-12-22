import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { toDockerCliError } from '../lib/docker-errors.js';
import { createDockerFor } from '../lib/docker-ops.js';
import { printContainers, printDockerEndpoints } from '../ui/views.js';

/** `devdock up`: start Gitea / runner containers (idempotent; managed by core DockerService). */
export async function runUp(ctx: CliRuntime): Promise<number> {
  const { config, configPath } = loadCliConfig(ctx);
  if (!config.gitea.deploy && !config.runner.deploy) {
    ctx.ui.info(
      '当前配置未启用 Docker 服务（gitea.deploy=false、runner.deploy=false），无需启动容器。',
    );
    ctx.ui.dim(
      '  控制台/网关可用 `devdock serve --daemon` 启动；如需 Gitea/runner 请重新运行 `devdock init`。',
    );
    return 0;
  }
  const docker = createDockerFor(ctx, config);
  ctx.ui.step('正在启动 devdock Docker 服务（Gitea / runner）…');
  let result: Awaited<ReturnType<typeof docker.up>>;
  try {
    result = await docker.up();
  } catch (error) {
    throw toDockerCliError(
      error,
      '启动 Docker 服务',
      '修复后重新运行 `devdock up`（幂等）；如不再需要可运行 `devdock down --volumes` 清理。',
    );
  }
  for (const note of result.notes) {
    ctx.ui.info(note);
  }
  ctx.ui.success('Docker 服务已启动。');
  ctx.ui.section('容器状态');
  printContainers(ctx.ui, result.status);
  ctx.ui.section('访问地址');
  printDockerEndpoints(ctx.ui, result.status.endpoints);
  if (config.runner.deploy && result.status.runner.state !== 'running') {
    ctx.ui.warn('runner 容器尚未运行：可查看 `devdock logs runner` 排查 token/网络问题。');
  }
  ctx.ui.dim(`  配置: ${configPath}`);
  ctx.ui.dim(
    '  提示：网关/控制台进程由 `devdock serve` 提供；代理路由可用 `devdock routes list` 检查。',
  );
  return 0;
}
