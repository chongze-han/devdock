import { Command } from 'commander';
import type { CliRuntime } from './lib/context.js';
import { withConfigPath } from './lib/context.js';
import type { InitOptions } from './commands/init.js';
import type { ServeOptions } from './commands/serve.js';
import type { DownOptions } from './commands/down.js';
import type { StatusOptions } from './commands/status.js';
import type { LogsOptions } from './commands/logs.js';
import type {
  RoutesAddOptions,
  RoutesListOptions,
  RoutesRemoveOptions,
} from './commands/routes.js';
import type { IndexOptions } from './commands/index.js';
import type { DoctorOptions } from './commands/doctor.js';
import type { DocsAddOptions, DocsListOptions, DocsSyncOptions } from './commands/docs.js';

// Keep in sync with the root package.json / APP_VERSION in @devdock/shared.
// Inlined so `--help`/`--version` do not load zod/shared at startup.
const CLI_VERSION = '0.1.0';

function collectValue(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/**
 * Build the commander program. Command modules are imported dynamically in
 * each action so `--help` only loads commander and the tiny core helpers
 * (instead of Docker, SQLite, the Markdown pipeline and every command module).
 * All actions run through `invoke` so the exit code returned by a handler is
 * propagated to `runCli`; thrown CliErrors are handled centrally there.
 */
export function buildProgram(runtime: CliRuntime): Command {
  const contextFor = (command: Command): CliRuntime => {
    const globals = command.optsWithGlobals<{ config?: string }>();
    return withConfigPath(runtime, globals.config);
  };
  const invoke = async (
    command: Command,
    handler: (ctx: CliRuntime) => Promise<number>,
  ): Promise<void> => {
    const ctx = contextFor(command);
    const code = await handler(ctx);
    ctx.setExitCode(code);
  };

  const program = new Command();
  program
    .name('devdock')
    .description(
      'devdock — 本地开发坞：Docker 服务编排（Gitea / runner）、Markdown 文档库、中文全文搜索与热更新反向代理',
    )
    .usage('<command> [options]')
    .version(CLI_VERSION, '-V, --version', '显示版本号')
    .helpOption('-h, --help', '显示帮助')
    .option(
      '--config <path>',
      '配置文件路径（默认 ~/.config/devdock/config.yaml；也可用 DEVDOCK_CONFIG）',
    )
    .showHelpAfterError('（使用 --help 查看用法）')
    .showSuggestionAfterError(true)
    .exitOverride()
    .configureOutput({
      writeOut: (text: string): void => {
        runtime.io.writeOut(text);
      },
      writeErr: (text: string): void => {
        runtime.io.writeErr(text);
      },
    });

  program
    .command('init')
    .description('交互式初始化：检查环境 → 写配置 → 启动 Docker 与网关/控制台 → 验证连通性')
    .option('--yes', '非交互模式：使用默认答案（需要 Docker 可用；不可用时直接失败且不写任何文件）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 非 TTY 环境（CI / 管道）必须加 --yes，否则以退出码 2 报错。',
        '  - 交互向导会检测端口冲突并建议空闲端口；Docker 不可用时可选择“仅文档模式”（跳过容器，只启动控制台/网关）。',
        '  - 管理员密码默认 24 位随机，仅在成功摘要显示一次；写入 0600 配置，绝不进入日志。',
        '  - 已存在配置时沿用现有数据目录/端口/管理员密码/部署选项（幂等）；覆盖前先确认。',
        '  - 若 apps/web/dist 缺失，会自动尝试 `pnpm --filter @devdock/web build`（DEVDOCK_SKIP_WEB_BUILD=1 可跳过）。',
        '  - 启动控制台/网关默认最多等待健康检查 120 秒，可用 DEVDOCK_SERVE_TIMEOUT_MS（1000-600000 毫秒）调整。',
        '  - 可用 DEVDOCK_DATA_DIR 预设数据目录；DEVDOCK_GITEA_WEB_PORT / DEVDOCK_GITEA_SSH_PORT 预设 Gitea 端口（便于隔离 e2e）；DEVDOCK_COMPOSE_PROJECT 透传给 Docker 编排。',
        '示例：',
        '  $ devdock init',
        '  $ devdock init --yes',
        '  $ devdock --config /tmp/devdock/config.yaml init --yes',
      ].join('\n'),
    )
    .action(async (options: InitOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runInit } = await import('./commands/init.js');
        return runInit(ctx, options);
      });
    });

  program
    .command('serve')
    .description('启动网关 + 控制 API/Web（前台运行；--daemon 后台运行；--stop 停止后台服务）')
    .option(
      '--daemon',
      '后台启动：日志 <dataDir>/logs/server.log，pid <dataDir>/devdock.pid，并等待健康检查',
    )
    .option('--stop', '停止由 pid 文件管理的 devdock 服务进程（Docker 容器不受影响）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 源码运行（pnpm devdock / tsx）优先使用 `tsx apps/server/src/server.ts`；构建产物运行优先使用 `apps/server/dist/server.js`，各自回退另一种。',
        '  - 可用 DEVDOCK_SERVER_MODE=auto|source|dist 强制选择；serve 从任意当前目录也可用（自动定位仓库根）。',
        '  - 若服务已在运行（健康检查通过），提示并返回 0，不会重复启动。',
        '  - 后台启动默认最多等待健康检查 120 秒（/mnt/c 上依赖加载可能较慢）；可用 DEVDOCK_SERVE_TIMEOUT_MS（1000-600000 毫秒）调整，超时会终止启动中的进程并打印日志尾部。',
        '  - 后台日志: <dataDir>/logs/server.log；停止: `devdock serve --stop`（或 kill $(cat <dataDir>/devdock.pid)）。',
        '示例：',
        '  $ devdock serve --daemon',
        '  $ devdock serve',
        '  $ devdock serve --stop',
      ].join('\n'),
    )
    .action(async (options: ServeOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runServe } = await import('./commands/serve.js');
        return runServe(ctx, options);
      });
    });

  program
    .command('up')
    .description('启动 Gitea / runner 容器（DockerService.up；幂等，不自动启动 server 进程）')
    .addHelpText(
      'after',
      '\n说明：仅管理 Docker 容器；控制台/网关用 `devdock serve --daemon` 启动。配置未启用 Docker 服务时为无操作并返回 0。\n示例：\n  $ devdock up\n',
    )
    .action(async (_options: Record<string, unknown>, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runUp } = await import('./commands/up.js');
        return runUp(ctx);
      });
    });

  program
    .command('down')
    .description('停止并移除 devdock 容器（默认保留数据卷）')
    .option(
      '--volumes',
      '同时删除数据卷（gitea_data / runner_data；数据不可恢复，执行前会明确警告）',
    )
    .addHelpText(
      'after',
      '\n说明：只管理 Docker 容器；后台控制台/网关用 `devdock serve --stop` 停止。\n示例：\n  $ devdock down\n  $ devdock down --volumes\n',
    )
    .action(async (options: DownOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDown } = await import('./commands/down.js');
        return runDown(ctx, options);
      });
    });

  program
    .command('restart [service]')
    .description('重启容器：gitea | runner | all（默认 all）')
    .addHelpText(
      'after',
      '\n示例：\n  $ devdock restart\n  $ devdock restart gitea\n  $ devdock restart runner\n',
    )
    .action(
      async (service: string | undefined, _options: Record<string, unknown>, command: Command) => {
        await invoke(command, async (ctx) => {
          const { runRestart } = await import('./commands/restart.js');
          return runRestart(ctx, service);
        });
      },
    );

  program
    .command('status')
    .description(
      '显示 Docker 环境、容器状态、访问地址与控制 API 在线状态（Docker 不可用时中文提示并非 0）',
    )
    .option('--json', '以 JSON 输出（stdout 仅 JSON）')
    .addHelpText(
      'after',
      '\n说明：Docker 不可用 / daemon 未启动 / 无权限 / 缺 Compose 时显示清晰表格与修复提示，并返回非 0（不打印堆栈）。\n示例：\n  $ devdock status\n  $ devdock status --json\n',
    )
    .action(async (options: StatusOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runStatus } = await import('./commands/status.js');
        return runStatus(ctx, options);
      });
    });

  program
    .command('logs [service]')
    .description('查看容器日志：service 为 gitea（默认）或 runner')
    .option('--tail <n>', '显示最近 n 行（默认 100，范围 1-2000）', '100')
    .addHelpText(
      'after',
      '\n说明：直接通过 DockerService 读取容器日志（不依赖 server 进程）。\n示例：\n  $ devdock logs\n  $ devdock logs runner --tail 50\n',
    )
    .action(async (service: string | undefined, options: LogsOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runLogs } = await import('./commands/logs.js');
        return runLogs(ctx, service, options);
      });
    });

  /* --------------------------------- routes --------------------------------- */
  const routes = program
    .command('routes')
    .description(
      '管理网关代理路由：list / add / remove（API 优先并热更新；服务未运行时回退本地数据库并提示）',
    )
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 控制 API 可达时全部通过 API 操作，写操作立即热更新生效；API 不可达时直接读写 <dataDir>/devdock.db，并在启动服务后生效。',
        '  - 本地回退同样执行 shared schema 校验与 SSRF（assertUpstreamAllowed）校验。',
        '  - 自动 Gitea 路由（init 创建）：path 模式 prefix=<pathPrefix>、stripPrefix=true；subdomain 模式 host=gitea.<domain>、prefix=/、stripPrefix=false。',
        '示例：',
        '  $ devdock routes list',
        '  $ devdock routes add --name docs --prefix /docs --upstream http://127.0.0.1:4000',
        '  $ devdock routes add --name api --host api.localhost --upstream http://127.0.0.1:5000 --strip-prefix',
        '  $ devdock routes remove docs',
      ].join('\n'),
    );
  routes.action(function routesRootAction(this: Command): void {
    this.help({ error: true });
  });

  routes
    .command('list')
    .description('列出代理路由（API 含运行时健康状态；服务未运行时从本地数据库读取）')
    .option('--json', '以 JSON 输出 {source, gateway, items}（stdout 仅 JSON）')
    .action(async (options: RoutesListOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runRoutesList } = await import('./commands/routes.js');
        return runRoutesList(ctx, options);
      });
    });

  routes
    .command('add')
    .description('新增代理路由（--upstream 可重复；默认创建后立即热更新）')
    .option('--name <name>', '路由名称（必填；字母、数字、点、下划线、连字符，最长 60）')
    .option(
      '--prefix <prefix>',
      '路径前缀（默认 /；以 / 开头，不含 ..、?、#、反斜杠或连续斜杠）',
      '/',
    )
    .option('--host <host>', '可选：按 Host 主机名匹配（不含端口/协议；留空表示任意 host）')
    .option(
      '--upstream <url>',
      '上游 http/https URL（可重复指定，至少一个；不能含账号密码/查询串/片段）',
      collectValue,
      [],
    )
    .option('--strip-prefix', '转发前去掉匹配的路径前缀')
    .option('--no-health-check', '关闭该路由的健康检查')
    .option('--no-remove-unhealthy', '不剔除 unhealthy 的 upstream（默认剔除）')
    .option('--health-path <path>', '健康检查路径（默认 /）', '/')
    .option(
      '--header <header>',
      '附加请求头，格式 "Name: value"（可重复；不允许保留头）',
      collectValue,
      [],
    )
    .option('--json', '以 JSON 输出 {source, route}（stdout 仅 JSON）')
    .addHelpText(
      'after',
      [
        '',
        '示例：',
        '  $ devdock routes add --name docs --prefix /docs --upstream http://127.0.0.1:4000',
        '  $ devdock routes add --name web --host web.localhost --upstream http://127.0.0.1:5173 --upstream http://127.0.0.1:5174 --header "X-Demo: 1"',
        '',
        '说明：可重复的 --upstream / --header 每次出现对应一个值；--no-health-check 关闭健康检查；--no-remove-unhealthy 保留不健康的 upstream。',
        '      upstream 若为公网地址会被 SSRF 防护拒绝（可用配置 security.allowedUpstreamHosts 加白名单）。',
      ].join('\n'),
    )
    .action(async (options: RoutesAddOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runRoutesAdd } = await import('./commands/routes.js');
        return runRoutesAdd(ctx, options);
      });
    });

  routes
    .command('remove <target>')
    .description('删除代理路由：target 为路由 id 或名称')
    .option('--json', '以 JSON 输出 {source, id, name, deleted:true}（stdout 仅 JSON）')
    .addHelpText(
      'after',
      '\n示例：\n  $ devdock routes remove gitea\n  $ devdock routes remove 3f2c1a9e-...\n',
    )
    .action(async (target: string, options: RoutesRemoveOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runRoutesRemove } = await import('./commands/routes.js');
        return runRoutesRemove(ctx, target, options);
      });
    });

  /* ---------------------------------- docs --------------------------------- */
  const docs = program
    .command('docs')
    .description(
      '从 GitHub / Gitea 仓库导入 docs 文件夹（git sparse-checkout）并同步、列出文档根：add / sync / list',
    )
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - `docs add <url>` 用系统 git 浅克隆 + sparse-checkout 只检出仓库内的 docs 子目录到 <dataDir>/repos/<rootName>，把 {name, path} 加入 config.docs.roots（保留其他字段、0600）并索引。',
        '  - `docs sync [name]` 按 <dataDir>/repos/<rootName>.source.json 的来源元数据更新仓库（固定 ref 用 fetch + reset，默认分支跟随远端 HEAD）并重索引；省略 name 同步所有导入根（手动根跳过），指定手动根会报错说明。',
        '  - `docs list` 显示已配置根与导入来源（只读配置与来源元数据，不需要控制服务运行）。',
        '  - 仅接受 http/https 链接；拒绝 URL 内用户名/密码与查询串/片段；私有仓库请用 git credential helper 或 git url.<ssh>.insteadOf 改写为 SSH，不要把 token 写进 URL。',
        '  - 需要系统 git（建议 ≥ 2.25）；网络与 git 失败会映射为中文提示并非 0 退出；不自动定期同步；Web UI 暂未提供导入按钮。',
        '示例：',
        '  $ devdock docs add https://github.com/owner/repo',
        '  $ devdock docs add https://github.com/owner/repo/tree/main/docs/guide --name guide --no-index',
        '  $ devdock docs add http://localhost:8080/gitea/owner/repo/src/branch/main/docs',
        '  $ devdock docs sync',
        '  $ devdock docs sync guide --json',
        '  $ devdock docs list --json',
      ].join('\n'),
    );
  docs.action(function docsRootAction(this: Command): void {
    this.help({ error: true });
  });

  docs
    .command('add <url>')
    .description(
      '从 GitHub / Gitea 链接导入仓库内的 docs 文件夹（sparse checkout → docs.roots → 索引）',
    )
    .option(
      '--name <name>',
      '文档根名称（默认由仓库名 slug 化；与现有根冲突自动加 -2/-3；[A-Za-z0-9][A-Za-z0-9._-]*，≤40，不能重复）',
    )
    .option(
      '--path <subdir>',
      '仓库内的文档子目录（默认 docs；覆盖链接中的子目录；POSIX 相对路径，禁止 .. / 绝对路径 / 反斜杠）',
    )
    .option('--ref <ref>', '固定分支或 tag（默认使用远端默认分支；覆盖链接中的 ref）')
    .option('--no-index', '只导入并写入配置，不立即索引（稍后用 devdock index 或 docs sync）')
    .option('--json', '以 JSON 输出 { root, metadata, dataDir, repoDir, metadataPath, index, ... }')
    .addHelpText(
      'after',
      [
        '',
        '支持的链接：',
        '  - GitHub：https://github.com/<owner>/<repo>[.git]',
        '            https://github.com/<owner>/<repo>/tree/<ref>[/<subdir>]',
        '  - Gitea ：http(s)://<host>[/<部署前缀>]/<owner>/<repo>[.git]',
        '            http(s)://<host>[/<部署前缀>]/<owner>/<repo>/src/branch/<ref>[/<subdir>]',
        '            http(s)://<host>[/<部署前缀>]/<owner>/<repo>/src/tag/<ref>[/<subdir>]',
        '  - 默认 ref=远端默认分支，默认 subdir=docs；tree/src 链接给出的 ref/子目录会被采用，--path / --ref 可覆盖。',
        '  - 本地 devdock Gitea 路径代理示例：http://localhost:8080/gitea/<owner>/<repo>（clone URL 保留 /gitea 前缀）。',
        '说明：',
        '  - 仅支持 http/https；拒绝 URL 中的用户名/密码、查询串与片段；不会把凭据/查询串写入日志或来源元数据。',
        '  - 私有仓库：配置 git credential helper，或在 git 配置中用 url.<ssh>.insteadOf 把 https 地址改写为 SSH（不要把 token 放进 URL）。',
        '  - 目标目录已存在/根名重复/仓库内不存在该子目录/克隆失败时返回非 0，并清理残留的半成品目录，不修改配置。',
        '  - 不会检出仓库其他目录（如 src/）；示例：devdock docs add https://github.com/owner/repo --path docs --no-index',
        '  - 若控制服务正在运行且启动时未加载新根，本次用本地 DocIndexer 写入 DB；请重启 serve 以监听新根（命令会提示）。',
      ].join('\n'),
    )
    .action(async (url: string, options: DocsAddOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDocsAdd } = await import('./commands/docs.js');
        return runDocsAdd(ctx, url, options);
      });
    });

  docs
    .command('sync [name]')
    .description(
      '同步导入的文档根：按来源元数据更新仓库并重索引（省略 name 同步全部导入根；手动根跳过）',
    )
    .option('--json', '以 JSON 输出 { synced, skipped, index, indexSource, serverStale }')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 只同步通过 `docs add` 导入、在 <dataDir>/repos/<rootName>.source.json 有来源元数据的根；手动配置的根在省略 name 时跳过并提示，指定 name 时报错说明。',
        '  - 固定 ref（tree 链接或 --ref）：git fetch --depth 1 origin <ref> + git reset --hard FETCH_HEAD；默认分支：git fetch --depth 1 origin HEAD + git reset --hard FETCH_HEAD。',
        '  - 同步后验证 <repoDir>/<subdir> 仍存在且为目录，然后 API 优先/本地回退重索引；失败返回非 0（不会丢配置或半成品）。',
        '  - 不会自动定期同步；需要最新内容时手动执行本命令；Web UI 暂未提供导入/同步按钮。',
        '示例：',
        '  $ devdock docs sync',
        '  $ devdock docs sync handbook',
        '  $ devdock docs sync --json',
      ].join('\n'),
    )
    .action(async (name: string | undefined, options: DocsSyncOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDocsSync } = await import('./commands/docs.js');
        return runDocsSync(ctx, name, options);
      });
    });

  docs
    .command('list')
    .description('列出已配置的文档根与导入来源信息（只读配置/来源元数据，不需要服务运行）')
    .option('--json', '以 JSON 输出 { configPath, dataDir, reposDir, items }')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 显示每个根的 kind（imported/manual）、本地路径、来源 URL、cloneUrl、ref、子目录、来源元数据与目录状态。',
        '  - 来源元数据约定：<dataDir>/repos/<rootName>.source.json（非敏感信息：来源 URL、ref、subdir、cloneUrl 等）。',
        '  - 不连接控制服务、不打开 SQLite；服务未运行时同样可用。',
        '示例：',
        '  $ devdock docs list',
        '  $ devdock docs list --json',
      ].join('\n'),
    )
    .action(async (options: DocsListOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDocsList } = await import('./commands/docs.js');
        return runDocsList(ctx, options);
      });
    });

  /* --------------------------------- index --------------------------------- */
  program
    .command('index')
    .description(
      '重建文档索引（API 优先；服务未运行时本地 DocIndexer 回退；--watch 本地监听文档目录）',
    )
    .option(
      '--watch',
      '本地监听文档目录：先全量索引，然后持续监听直到 Ctrl+C（始终本地 DocIndexer）',
    )
    .option('--json', '以 JSON 输出索引结果（stdout 仅 JSON）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 默认：控制 API 可达时调用 POST /api/v1/docs/reindex；不可达时打开 <dataDir>/devdock.db 并用本地 DocIndexer 增量索引。',
        '  - API 可达性使用约 0.9 秒的快速预检（WSL 上未监听的回环端口可能被丢包，不会等待长超时）。',
        '  - --watch：始终本地启动 DocIndexer.startWatching()；Ctrl+C/SIGTERM 时优雅停止并返回 0。',
        '  - 输出字段：indexed（已索引）/ unchanged（未变化）/ removed（已移除）/ errors（错误列表）/ total / durationMs。',
        '  - 单个文件解析失败不会中断整体索引；错误会列出，退出码仍为 0。',
        '示例：',
        '  $ devdock index',
        '  $ devdock index --watch',
        '  $ devdock index --json',
      ].join('\n'),
    )
    .action(async (options: IndexOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runIndex } = await import('./commands/index.js');
        return runIndex(ctx, options);
      });
    });

  /* --------------------------------- open --------------------------------- */
  program
    .command('open [target]')
    .description(
      '用默认浏览器打开控制台（web，默认）或 Gitea（gitea）；DEVDOCK_NO_OPEN=1 时只打印 URL',
    )
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 跨平台：Linux 使用 xdg-open，macOS 使用 open，Windows 使用 cmd /c start；服务未运行也可打印/尝试打开地址。',
        '  - DEVDOCK_NO_OPEN=1：只把 URL 输出到 stdout（不启动浏览器，适合脚本/远程环境）。',
        '  - 打开失败（如缺少 xdg-open）会给出可操作提示并返回非 0。',
        '示例：',
        '  $ devdock open',
        '  $ devdock open gitea',
        '  $ DEVDOCK_NO_OPEN=1 devdock open gitea',
      ].join('\n'),
    )
    .action(
      async (target: string | undefined, _options: Record<string, unknown>, command: Command) => {
        await invoke(command, async (ctx) => {
          const { runOpen } = await import('./commands/open.js');
          return runOpen(ctx, target);
        });
      },
    );

  /* --------------------------------- doctor --------------------------------- */
  program
    .command('doctor')
    .description(
      '环境自检：Node / 配置 / 数据目录 / SQLite / Docker / 控制 API / Web 静态资源 / 仓库入口',
    )
    .option('--json', '以 JSON 输出自检报告（stdout 仅 JSON）')
    .addHelpText(
      'after',
      '\n说明：只读检查，不修改任何配置或容器；发现阻塞项返回非 0，警告项不影响退出码。\n示例：\n  $ devdock doctor\n',
    )
    .action(async (options: DoctorOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDoctor } = await import('./commands/doctor.js');
        return runDoctor(ctx, options);
      });
    });

  return program;
}
