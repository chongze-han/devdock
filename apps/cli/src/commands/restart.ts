import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { toDockerCliError } from '../lib/docker-errors.js';
import { CliError, UsageError } from '../lib/errors.js';
import { createDockerFor } from '../lib/docker-ops.js';
import { printContainers, printDockerEndpoints } from '../ui/views.js';

export type RestartTarget = 'gitea' | 'runner' | 'all';

export interface ParsedRestartTarget {
  target: RestartTarget;
  services: Array<'gitea' | 'runner'> | undefined;
}

/** Parse the optional `restart [service]` argument (gitea | runner | all, default all). */
export function parseRestartTarget(value: string | undefined): ParsedRestartTarget {
  const raw = (value ?? 'all').trim().toLowerCase();
  if (raw.length === 0 || raw === 'all') {
    return { target: 'all', services: undefined };
  }
  if (raw === 'gitea') {
    return { target: 'gitea', services: ['gitea'] };
  }
  if (raw === 'runner') {
    return { target: 'runner', services: ['runner'] };
  }
  throw new UsageError(`无效的服务：${value ?? ''}`, {
    hint: '可选值：gitea、runner、all（默认 all）。例如 `devdock restart gitea`。',
  });
}

/** `devdock restart [gitea|runner|all]`: restart containers via core DockerService. */
export async function runRestart(ctx: CliRuntime, serviceArg?: string): Promise<number> {
  const parsed = parseRestartTarget(serviceArg);
  const { config } = loadCliConfig(ctx);
  if (!config.gitea.deploy && !config.runner.deploy) {
    throw new CliError('当前配置未启用 Docker 服务，无法重启容器。', {
      hint: '运行 `devdock init` 启用 Gitea/runner，或检查 `--config` 是否指向正确的配置文件。',
    });
  }
  if (parsed.target === 'runner' && !config.runner.deploy) {
    throw new CliError('当前配置未部署 runner（runner.deploy=false），无法重启。', {
      hint: '重新运行 `devdock init` 启用 runner，或使用 `devdock restart gitea`。',
    });
  }
  if (parsed.target === 'gitea' && !config.gitea.deploy) {
    throw new CliError('当前配置未部署 Gitea（gitea.deploy=false），无法重启。', {
      hint: '重新运行 `devdock init` 启用 Gitea。',
    });
  }
  const docker = createDockerFor(ctx, config);
  ctx.ui.step(`正在重启 ${parsed.target === 'all' ? '全部服务（gitea、runner）' : parsed.target}…`);
  try {
    await docker.restart(parsed.services);
  } catch (error) {
    throw toDockerCliError(
      error,
      '重启 Docker 服务',
      '可运行 `devdock status` 查看容器状态，`devdock logs gitea` 查看日志。',
    );
  }
  let status: Awaited<ReturnType<typeof docker.status>> | null = null;
  try {
    status = await docker.status();
  } catch {
    status = null;
  }
  ctx.ui.success(`已重启：${parsed.target === 'all' ? 'gitea、runner' : parsed.target}。`);
  if (status !== null) {
    ctx.ui.section('容器状态');
    printContainers(ctx.ui, status);
    ctx.ui.section('访问地址');
    printDockerEndpoints(ctx.ui, status.endpoints);
  }
  return 0;
}
