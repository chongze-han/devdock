import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { UsageError } from '../lib/errors.js';
import {
  ensureBackgroundServer,
  runForegroundServer,
  stopServer,
  type BackgroundServerOptions,
  type ForegroundServerOptions,
  type StopServerOptions,
} from '../lib/server-control.js';
import { getDevdockPaths } from '../lib/runtime.js';
import { deriveEndpoints } from '../prompts/wizard.js';
import { printEndpoints } from '../ui/views.js';

export interface ServeOptions {
  daemon?: boolean;
  stop?: boolean;
}

function printRunningInfo(
  ctx: CliRuntime,
  config: ReturnType<typeof loadCliConfig>['config'],
  configPath: string,
  pid: number | null,
): void {
  const endpoints = deriveEndpoints(config);
  const paths = getDevdockPaths(config);
  printEndpoints(ctx.ui, { ...endpoints });
  ctx.ui.blank();
  ctx.ui.keyValue([
    ['PID', pid !== null ? String(pid) : '—（非本 CLI 启动/无法确认）'],
    ['PID 文件', paths.pidFile],
    ['日志', paths.serverLogFile],
    ['配置', configPath],
  ]);
  ctx.ui.dim('  停止后台服务: `devdock serve --stop`。');
  ctx.ui.dim(`  实时查看日志: tail -f ${paths.serverLogFile}`);
}

/**
 * `devdock serve [--daemon] [--stop]`:
 * - default: run the server in the foreground (inherit stdio, forward signals);
 * - --daemon: spawn a detached server, log to <dataDir>/logs/server.log, pid
 *   in <dataDir>/devdock.pid, wait for /api/v1/health;
 * - --stop: stop the pid-file managed daemon.
 */
export async function runServe(ctx: CliRuntime, options: ServeOptions = {}): Promise<number> {
  if (options.daemon === true && options.stop === true) {
    throw new UsageError('--daemon 与 --stop 不能同时使用。', {
      hint: '后台启动：`devdock serve --daemon`；停止：`devdock serve --stop`。',
    });
  }
  const { config, configPath } = loadCliConfig(ctx);
  const paths = getDevdockPaths(config);

  if (options.stop === true) {
    const runStop = ctx.deps.stop ?? ((stopOptions: StopServerOptions) => stopServer(stopOptions));
    const result = await runStop({
      config,
      fetch: ctx.fetch,
      ...(ctx.deps.sleep !== undefined ? { sleep: ctx.deps.sleep } : {}),
    });
    switch (result.status) {
      case 'stopped':
        ctx.ui.success(`已停止 devdock 后台服务（pid ${result.pid ?? '未知'}）。`);
        ctx.ui.dim('  文档数据、配置与已导入的仓库均保留；重新启动用 `devdock serve --daemon`。');
        return 0;
      case 'not-running':
        ctx.ui.info('没有正在运行的 devdock 后台服务。');
        return 0;
      case 'stale-cleaned':
        ctx.ui.info(
          `已清理过期的 pid 文件（pid ${result.pid ?? '未知'} 已不是运行中的 devdock 进程）。`,
        );
        return 0;
      case 'unmanaged-online':
        ctx.ui.error(
          '未找到 pid 文件，但控制 API 仍在线（可能是前台 `devdock serve` 或其他终端启动的进程）。',
        );
        ctx.ui.dim('  请到启动它的终端按 Ctrl+C 停止，或手动结束对应的 server 进程。');
        return 1;
    }
  }

  if (options.daemon === true) {
    const runDaemon =
      ctx.deps.daemon ??
      ((daemonOptions: BackgroundServerOptions) => ensureBackgroundServer(daemonOptions));
    const result = await runDaemon({
      config,
      configPath,
      env: ctx.env,
      cwd: ctx.cwd,
      fetch: ctx.fetch,
      ...(ctx.deps.sleep !== undefined ? { sleep: ctx.deps.sleep } : {}),
    });
    if (result.status === 'already-running') {
      ctx.ui.success('devdock 服务已在运行，无需重复启动。');
    } else {
      ctx.ui.success(`devdock 服务已在后台启动（pid ${result.pid ?? '未知'}）。`);
    }
    const endpoints = deriveEndpoints(config);
    ctx.ui.keyValue([
      ['本机控制台直连', endpoints.controlUrl],
      ['门户 / 导航', endpoints.portalUrl],
      ['网关工作台', endpoints.workbenchUrl],
      ['PID', result.pid !== null ? String(result.pid) : '—（非本 CLI 启动/无法确认）'],
      ['PID 文件', result.pidFile],
      ['日志', result.logFile],
      ['配置', configPath],
    ]);
    ctx.ui.blank();
    ctx.ui.dim('  停止后台服务: `devdock serve --stop`（或 kill $(cat <PID 文件>)）。');
    ctx.ui.dim(`  实时查看日志: tail -f ${result.logFile}`);
    return 0;
  }

  // Foreground mode.
  const runForeground =
    ctx.deps.foreground ?? ((fgOptions: ForegroundServerOptions) => runForegroundServer(fgOptions));
  const endpoints = deriveEndpoints(config);
  ctx.ui.info('正在启动 devdock 服务（前台模式；Ctrl+C 停止）…');
  ctx.ui.keyValue([
    ['本机控制台直连', endpoints.controlUrl],
    ['门户 / 导航', endpoints.portalUrl],
    ['网关工作台', endpoints.workbenchUrl],
    ['配置', configPath],
  ]);
  ctx.ui.dim(`  日志由 server 直接输出到当前终端；PID 文件 ${paths.pidFile}`);
  const result = await runForeground({
    config,
    configPath,
    env: ctx.env,
    cwd: ctx.cwd,
    fetch: ctx.fetch,
    ...(ctx.deps.sleep !== undefined ? { sleep: ctx.deps.sleep } : {}),
  });
  if (result.status === 'already-running') {
    ctx.ui.success('检测到 devdock 服务已在运行，未重复启动。');
    printRunningInfo(ctx, config, configPath, result.pid);
    return 0;
  }
  if (result.exitCode !== 0) {
    ctx.ui.warn(`server 进程已退出（退出码 ${result.exitCode}）。`);
  }
  return result.exitCode;
}
