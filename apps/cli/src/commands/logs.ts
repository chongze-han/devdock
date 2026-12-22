import { LIMITS } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { toDockerCliError } from '../lib/docker-errors.js';
import { CliError, UsageError } from '../lib/errors.js';
import { createDockerFor } from '../lib/docker-ops.js';

export type LogsService = 'gitea' | 'runner';

export interface ParsedLogsArgs {
  service: LogsService;
  tail: number;
}

export interface LogsOptions {
  tail?: string | number;
}

/** Validate `logs [service] [--tail <n>]` arguments (pure, unit-testable). */
export function parseLogsArgs(
  serviceArg: string | undefined,
  tailRaw: string | number | undefined,
): ParsedLogsArgs {
  const service = (serviceArg ?? 'gitea').trim().toLowerCase();
  if (service !== 'gitea' && service !== 'runner') {
    throw new UsageError(`无效的服务：${serviceArg ?? ''}`, {
      hint: '可选：gitea（默认）、runner。例如 `devdock logs gitea --tail 50`。',
    });
  }
  const raw = tailRaw === undefined ? String(LIMITS.logTailDefault) : String(tailRaw).trim();
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(
      `--tail 必须是 1-${LIMITS.logTailMax} 之间的整数，收到：${String(tailRaw)}`,
      {
        hint: `例如 \`devdock logs gitea --tail ${LIMITS.logTailDefault}\`。`,
      },
    );
  }
  const tail = Number.parseInt(raw, 10);
  if (tail < 1 || tail > LIMITS.logTailMax) {
    throw new UsageError(`--tail 超出范围：必须在 1-${LIMITS.logTailMax} 之间，收到 ${tail}。`, {
      hint: `默认 ${LIMITS.logTailDefault}，最大 ${LIMITS.logTailMax}。`,
    });
  }
  return { service, tail };
}

/** `devdock logs [gitea|runner] [--tail <n>]`: print recent container logs. */
export async function runLogs(
  ctx: CliRuntime,
  serviceArg?: string,
  options: LogsOptions = {},
): Promise<number> {
  const { service, tail } = parseLogsArgs(serviceArg, options.tail);
  const { config } = loadCliConfig(ctx);
  if (!config.gitea.deploy && !config.runner.deploy) {
    throw new CliError('当前配置未启用 Docker 服务，没有可查看的容器日志。', {
      hint: '运行 `devdock init` 启用 Gitea/runner，或检查 `--config` 是否指向正确的配置文件。',
    });
  }
  if (service === 'gitea' && !config.gitea.deploy) {
    throw new CliError('当前配置未部署 Gitea（gitea.deploy=false），无法查看 gitea 日志。', {
      hint: '可尝试 `devdock logs runner`，或重新运行 `devdock init` 启用 Gitea。',
    });
  }
  if (service === 'runner' && !config.runner.deploy) {
    throw new CliError('当前配置未部署 runner（runner.deploy=false），无法查看 runner 日志。', {
      hint: '可尝试 `devdock logs gitea`，或重新运行 `devdock init` 启用 runner。',
    });
  }
  const docker = createDockerFor(ctx, config);
  let logs: string;
  try {
    logs = await docker.logs(service, tail);
  } catch (error) {
    throw toDockerCliError(
      error,
      `查看 ${service} 日志`,
      '确认容器已启动（`devdock status`）；容器不存在时先运行 `devdock up`。',
    );
  }
  if (logs.trim().length === 0) {
    ctx.ui.info(`${service} 暂无日志。`);
    return 0;
  }
  ctx.io.writeOut(logs.endsWith('\n') ? logs : `${logs}\n`);
  return 0;
}
