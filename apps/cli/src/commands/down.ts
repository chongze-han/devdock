import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { toDockerCliError } from '../lib/docker-errors.js';
import { createDockerFor } from '../lib/docker-ops.js';

export interface DownOptions {
  volumes?: boolean;
}

/** `devdock down [--volumes]`: stop/remove containers; keeps data volumes unless --volumes. */
export async function runDown(ctx: CliRuntime, options: DownOptions = {}): Promise<number> {
  const { config } = loadCliConfig(ctx);
  if (!config.gitea.deploy && !config.runner.deploy) {
    ctx.ui.info('当前配置未启用 Docker 服务，没有需要停止的容器。');
    return 0;
  }
  const removeVolumes = options.volumes === true;
  if (removeVolumes) {
    ctx.ui.warn(
      '--volumes：将删除 devdock 的命名数据卷（gitea_data / runner_data），Gitea 仓库与 runner 数据将不可恢复！',
    );
    ctx.ui.warn(
      '  不会删除 <dataDir> 下的配置、日志与 devdock.db；如需彻底重置请另行清理数据目录。',
    );
  }
  const docker = createDockerFor(ctx, config);
  try {
    await docker.down({ removeVolumes });
  } catch (error) {
    throw toDockerCliError(
      error,
      '停止 Docker 服务',
      '可运行 `devdock status` 查看容器状态；若容器已部分移除，重新运行 `devdock down` 即可。',
    );
  }
  ctx.ui.success(
    removeVolumes
      ? '已停止并移除 devdock 容器与数据卷（Gitea / runner 数据已删除）。'
      : '已停止并移除 devdock 容器（数据卷已保留；重新 `devdock up` 可恢复数据）。',
  );
  ctx.ui.info(
    '控制台/网关进程（若在运行）可用 `devdock serve --stop` 停止；配置与文档数据不受影响。',
  );
  return 0;
}
