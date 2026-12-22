import { Command } from 'commander';
import cliPackage from '../package.json';
import type { CliRuntime } from './lib/context.js';
import { withConfigPath } from './lib/context.js';
import type { InitOptions } from './commands/init.js';
import type { ServeOptions } from './commands/serve.js';
import type { StatusOptions } from './commands/status.js';
import type {
  RoutesAddOptions,
  RoutesListOptions,
  RoutesRemoveOptions,
} from './commands/routes.js';
import type { IndexOptions } from './commands/index.js';
import type { DoctorOptions } from './commands/doctor.js';
import type {
  DocsAddOptions,
  DocsDiscoverOptions,
  DocsListOptions,
  DocsRemoveOptions,
  DocsSyncOptions,
} from './commands/docs.js';

// Read from apps/cli/package.json (bundled by tsup) so `--version` stays in
// sync with the release version without loading zod/shared at startup.
const CLI_VERSION: string = cliPackage.version;

function collectValue(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/**
 * Build the commander program (v0.3.0: no Docker/Gitea/runner deployment).
 * Command modules are imported dynamically in each action so `--help` only
 * loads commander and tiny core helpers. All actions run through `invoke` so
 * the exit code returned by a handler is propagated to `runCli`; thrown
 * CliErrors are handled centrally there.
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
    .name('sciwork')
    .description(
      'sciwork — 本地开发坞：GitHub / Gitea 仓库文档库、中文全文搜索、网关工作台与通用热更新反向代理',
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
    .description('交互式初始化：写配置 → 初始化数据库 → 可选构建 Web 并启动控制台/网关')
    .option(
      '--yes',
      '非交互模式：使用默认答案（端口冲突自动选择空闲端口；无令牌时自动生成 API 令牌；不需要 Docker）',
    )
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 非 TTY 环境（CI / 管道）必须加 --yes，否则以退出码 2 报错。',
        '  - 仅检查 Node.js（>= 20）；git 可用性只做提示（服务端 `docs add/sync` 需要 git），不会阻止初始化。',
        '  - 默认监听：控制 API 127.0.0.1:3001（仅本机，不对外）；网关 0.0.0.0:80（服务器可直接部署，本机访问用 localhost）。工作台路径默认 /devdock（根路径 / 为网关导航门户）；已有配置中的 gatewayPort / gatewayHost / workbenchPath 会保留（不会被强制改）。',
        '  - 交互向导：数据目录 → 控制台与网关端口（冲突时建议空闲端口，已运行的本项目服务则沿用）→ 是否为工作台生成 API 令牌（confirm 默认是）→ 是否启动服务（默认是）；**不再询问/创建本地文档目录**，文档来源仅支持 GitHub/Gitea 仓库。',
        '  - 不会自动创建任何路由：Gitea 等服务请手动 `sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 或 Web /routes 添加；不会自动生成 Gitea 路由。',
        '  - API 令牌：交互式默认生成（选否会警告：经网关工作台 API 会被拒绝，仅静态资源/health 可用，本机 3001 直连在未配置令牌时可用）；`--yes` 在无 DEVDOCK_API_TOKEN 且无现有 token 时自动生成并**仅打印一次**“请保存”，用于 Web 右上角「API 令牌」（本机直连与网关 Web 均需填入，CLI 自动读取配置）；DEVDOCK_API_TOKEN 或现有配置 token 优先并保留（不打印完整旧值）；配置 0600。',
        '  - 不写任何 Docker / Gitea / runner / 管理员配置，也不写 docs.roots / docs.watch；v0.2 的 gitea/runner 与 v0.3 的 docs.roots/docs.watch 会被忽略并在保存后消失（其余配置与数据保留）。',
        '  - 启动时若 apps/web/dist 缺失会自动尝试 `pnpm --filter @devdock/web build`（DEVDOCK_SKIP_WEB_BUILD=1 可跳过）；daemon 默认最多等待健康检查 120 秒（DEVDOCK_SERVE_TIMEOUT_MS 可调）。',
        '  - 可用 DEVDOCK_DATA_DIR 预设数据目录；DEVDOCK_PORT / DEVDOCK_GATEWAY_PORT / DEVDOCK_HOST / DEVDOCK_GATEWAY_HOST 预设监听；DEVDOCK_WORKBENCH_PATH 预设工作台路径（如 /devdock，必须非根、无尾斜杠）；DEVDOCK_API_TOKEN 预设令牌；DEVDOCK_CONFIG 指定配置路径。',
        '示例：',
        '  $ sciwork init',
        '  $ sciwork init --yes',
        '  $ DEVDOCK_DATA_DIR=/tmp/devdock-data sciwork init --yes',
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
    .option('--stop', '停止由 pid 文件管理的 sciwork 服务进程（不影响数据与配置）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 源码运行（pnpm sciwork / tsx）优先使用 `tsx apps/server/src/server.ts`；构建产物运行优先使用 `apps/server/dist/server.js`，各自回退另一种。',
        '  - 可用 DEVDOCK_SERVER_MODE=auto|source|dist 强制选择；serve 从任意当前目录也可用（自动定位仓库根）。',
        '  - 若服务已在运行（健康检查通过），提示并返回 0，不会重复启动。',
        '  - 后台启动默认最多等待健康检查 120 秒（/mnt/c 上依赖加载可能较慢）；可用 DEVDOCK_SERVE_TIMEOUT_MS（1000-600000 毫秒）调整，超时会终止启动中的进程并打印日志尾部。',
        '  - 后台日志: <dataDir>/logs/server.log；停止: `sciwork serve --stop`（或 kill $(cat <dataDir>/devdock.pid)）。',
        '示例：',
        '  $ sciwork serve --daemon',
        '  $ sciwork serve',
        '  $ sciwork serve --stop',
      ].join('\n'),
    )
    .action(async (options: ServeOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runServe } = await import('./commands/serve.js');
        return runServe(ctx, options);
      });
    });

  program
    .command('status')
    .description(
      '显示控制 API 在线状态、文档仓库统计、网关门户/工作台 URL、API 令牌是否已配置、代理路由与配置/数据目录（离线时中文提示并返回非 0）',
    )
    .option('--json', '以 JSON 输出（stdout 仅 JSON）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 查询 `GET /api/v1/health`、`/api/v1/docs/stats`、`/api/v1/proxy/routes`（控制 API 带配置的 apiToken / DEVDOCK_API_TOKEN）。',
        '  - 展示控制 API 在线状态、文档仓库统计、代理路由、网关门户（根路径 /）与工作台 URL（默认 /devdock/），以及 API 令牌是否已配置（**不输出令牌值**）。',
        '  - 控制服务未运行时给出清晰中文提示并返回 1；可用 `sciwork serve --daemon` 启动。',
        '  - `--json` 输出 { configPath, dataDir, dbPath, serverLogFile, control:{online,url}, gateway:{url,portalUrl,workbenchUrl}, apiTokenConfigured, docs, routes:{count,items}, errors }；`gateway.url` 保持为网关根地址（兼容），`portalUrl` 为 / 门户，`workbenchUrl` 为工作台。',
        '  - 路由不会自动创建（Gitea 等请手动 `sciwork routes add`）；内置工作台不在 routes.items 中。',
        '示例：',
        '  $ sciwork status',
        '  $ sciwork status --json',
      ].join('\n'),
    )
    .action(async (options: StatusOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runStatus } = await import('./commands/status.js');
        return runStatus(ctx, options);
      });
    });

  /* --------------------------------- routes --------------------------------- */
  const routes = program
    .command('routes')
    .description(
      '管理通用反向代理路由：list / add / remove（API 优先并热更新；服务未运行时回退本地数据库并提示）',
    )
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 控制 API 可达时全部通过 API 操作，写操作立即热更新生效；API 不可达时直接读写 <dataDir>/devdock.db，并在启动服务后生效。',
        '  - 本地回退同样执行 shared schema 校验与 SSRF（assertUpstreamAllowed）校验。',
        '  - 网关根路径 / 为导航门户；内置工作台位于 server.workbenchPath（默认 /devdock），不在路由表中。**不会自动创建任何路由**：Gitea 等服务请手动添加。',
        '  - host 路由按 Host 主机名匹配（如 `app.localhost`）；prefix 按路径段边界匹配；多条 upstream 轮询并支持健康检查剔除。',
        '  - --prefix 不能占用工作台保留路径：server.workbenchPath（默认 /devdock）及其子路径（/devdock/x）会被拒绝（中文错误、exit 1、不写 DB、不发 API）；根路径 / 与 /devdock-extra 等允许。',
        '示例：',
        '  $ sciwork routes list',
        '  $ sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000',
        '  $ sciwork routes add --name app --prefix /app --upstream http://127.0.0.1:4000',
        '  $ sciwork routes add --name api --host api.localhost --upstream http://127.0.0.1:5000 --strip-prefix',
        '  $ sciwork routes remove app',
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
      '路径前缀（默认 /；以 / 开头，不含 ..、?、#、反斜杠或连续斜杠；不能是 server.workbenchPath 保留路径，默认 /devdock 及其子路径）',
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
        '  $ sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000',
        '  $ sciwork routes add --name app --prefix /app --upstream http://127.0.0.1:4000',
        '  $ sciwork routes add --name web --host web.localhost --upstream http://127.0.0.1:5173 --upstream http://127.0.0.1:5174 --header "X-Demo: 1"',
        '',
        '说明：可重复的 --upstream / --header 每次出现对应一个值；--no-health-check 关闭健康检查；--no-remove-unhealthy 保留不健康的 upstream。',
        '      upstream 若为公网地址会被 SSRF 防护拒绝（可用配置 security.allowedUpstreamHosts 加白名单）。',
        '      工作台保留前缀（默认 /devdock 及其子路径）不能作为 --prefix：会在任何 API 请求/DB 写入前以中文错误拒绝（exit 1）；根 / 与 /devdock-extra 允许。',
        '      根路径 / 是网关导航门户（列出工作台与已添加路由）；Gitea 等所有服务需手动添加，不会自动创建路由。',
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
      '\n示例：\n  $ sciwork routes remove app\n  $ sciwork routes remove 3f2c1a9e-...\n',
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
      '管理 GitHub / Gitea 文档仓库：discover / add / list / sync / remove（纯控制 API 客户端；需先启动 serve）',
    )
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - v0.4.0 起文档来源仅支持 GitHub / Gitea 仓库：由服务端克隆/检出所选文件夹到 <dataDir>/repos/<name>、登记 doc_repos 并索引；CLI 不再本地克隆、不写配置、不直接读写数据库。',
        '  - 所有 docs 子命令都通过控制 API：需先 `sciwork serve --daemon`（或前台 `sciwork serve`）；服务未运行时清晰报错并返回 1。',
        '  - 省略 --path <folder> 时服务端自动发现/选择 docs 文件夹；多候选/0 候选时返回 REPO_FOLDER_REQUIRED 并列出候选，请用 `sciwork docs discover <url>` 查看后用 --path 指定。',
        '  - 常见错误码：REPO_FOLDER_REQUIRED（需 --path）、REPO_FOLDER_NOT_FOUND、REPO_ALREADY_EXISTS、REPO_NOT_FOUND、REPO_CLONE_FAILED/REPO_SYNC_FAILED、GIT_NOT_FOUND/GIT_TIMEOUT；中文消息来自服务端。',
        '示例：',
        '  $ sciwork docs discover https://github.com/owner/repo',
        '  $ sciwork docs add https://github.com/owner/repo',
        '  $ sciwork docs add https://github.com/owner/repo --path docs --title "团队手册"',
        '  $ sciwork docs list',
        '  $ sciwork docs sync',
        '  $ sciwork docs remove handbook',
      ].join('\n'),
    );
  docs.action(function docsRootAction(this: Command): void {
    this.help({ error: true });
  });

  docs
    .command('discover <url>')
    .description(
      '发现 GitHub / Gitea 仓库中可作为文档来源的候选文件夹（path/title/markdownCount/recommended）',
    )
    .option('--ref <ref>', '固定分支或 tag（默认使用远端默认分支；覆盖链接中的 ref）')
    .option('--json', '以 JSON 输出 DocRepoDiscoverResponse（stdout 仅 JSON）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - POST /api/v1/docs/repos/discover，请求体 {url, ref?}；由服务端探测仓库中的 docs 候选目录（不写入数据库、不改动配置）。',
        '  - 输出候选表格：文件夹 path、标题、Markdown 数、是否推荐；推荐项可直接用于 `sciwork docs add <url> --path <path>`。',
        '  - 仅接受 GitHub / Gitea 仓库链接（http/https，不含账号密码/查询串/片段）；私有仓库的凭据由服务端 git 配置处理。',
        '示例：',
        '  $ sciwork docs discover https://github.com/owner/repo',
        '  $ sciwork docs discover https://github.com/owner/repo --ref main --json',
      ].join('\n'),
    )
    .action(async (url: string, options: DocsDiscoverOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDocsDiscover } = await import('./commands/docs.js');
        return runDocsDiscover(ctx, url, options);
      });
    });

  docs
    .command('add <url>')
    .description('添加 GitHub / Gitea 文档仓库：服务端克隆所选文件夹、登记 doc_repos 并索引')
    .option(
      '--path <folder>',
      '仓库内的文件夹（映射 API folder；省略时由服务端自动发现/选择；多候选会报错并列出候选）',
    )
    .option('--ref <ref>', '固定分支或 tag（默认使用远端默认分支；覆盖链接中的 ref）')
    .option('--title <title>', '展示标题（可选，≤80 字符；默认由服务端生成）')
    .option('--json', '以 JSON 输出新添加的 DocRepoView（stdout 仅 JSON）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - POST /api/v1/docs/repos，请求体 {url, folder?, ref?, title?}（folder 来自 --path）；成功后返回 DocRepoView（name/title/provider/owner/repo/folder/ref/counts/folders/lastSyncedAt/syncError...）。',
        '  - 省略 --path 时：服务端自动发现候选；若只有唯一候选或根 docs 优先则自动选择；多候选/0 候选返回 400 REPO_FOLDER_REQUIRED（details.candidates），本命令会列出候选并提示 `sciwork docs add <url> --path <folder>`。',
        '  - 同一 (cloneUrl, folder, ref) 已存在返回 409 REPO_ALREADY_EXISTS；可用 `sciwork docs sync <name>` 同步或 `sciwork docs remove <name>` 后重新添加。',
        '  - 克隆/检出/索引由服务端执行，可能较慢（CLI 等待至多约 5 分钟；超时后可用 `sciwork docs list` 查看是否已登记）。',
        '  - 需要服务端环境有 git（建议 ≥ 2.25）；私有仓库用服务端 git 的 credential helper / insteadOf 配置。',
        '示例：',
        '  $ sciwork docs add https://github.com/owner/repo',
        '  $ sciwork docs add https://github.com/owner/repo --path docs --title "团队手册"',
        '  $ sciwork docs add https://gitea.example.com/owner/repo/src/branch/main/docs --json',
      ].join('\n'),
    )
    .action(async (url: string, options: DocsAddOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDocsAdd } = await import('./commands/docs.js');
        return runDocsAdd(ctx, url, options);
      });
    });

  docs
    .command('list')
    .description(
      '列出已添加的 GitHub / Gitea 文档仓库（名称/标题/来源/文件夹/ref/文档数/文件夹数/最近同步/同步错误）',
    )
    .option('--json', '以 JSON 输出 DocRepoListResponse {items}（stdout 仅 JSON）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - GET /api/v1/docs/repos（需控制 API 在线）；不直接读取数据库/配置文件。',
        '  - 表格列：名称、标题、来源（provider · owner/repo）、文件夹 folder、Ref、文档数、文件夹数、最近同步、同步错误。',
        '  - --json 直接返回 {items: DocRepoView[]}，可直接用于脚本（含 folders 树、counts、lastCommit、lastSyncedAt、syncError、sourceUrl 等完整字段）。',
        '示例：',
        '  $ sciwork docs list',
        '  $ sciwork docs list --json',
      ].join('\n'),
    )
    .action(async (options: DocsListOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDocsList } = await import('./commands/docs.js');
        return runDocsList(ctx, options);
      });
    });

  docs
    .command('sync [name]')
    .description('同步文档仓库：指定 name 同步单个；省略 name 逐个同步全部仓库（部分失败返回非 0）')
    .option(
      '--json',
      '以 JSON 输出汇总 {synced:[{name,repo,reindex}], failed:[{name,error}], indexSource:"api"}（stdout 仅 JSON）',
    )
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 指定 name：POST /api/v1/docs/repos/:name/sync → {repo, reindex}；成功输出同步卡片 + 索引用量（indexed/unchanged/removed/errors/total/durationMs）。',
        '  - 省略 name：GET /api/v1/docs/repos 后逐个 POST .../:name/sync（串行）；汇总成功/失败，**只要有一个失败退出码即为 1**（部分成功仍会打印/输出各仓库结果）。',
        '  - 失败判定：HTTP 非 2xx（错误 envelope 的 message/code/hint 汇总到 failed[].error）或响应 repo.syncError 非空；服务端失败时不会返回 200。',
        '  - --json 对单仓与全量统一输出：{synced:[{name,repo,reindex}], failed:[{name,error}], indexSource:"api"}；失败时仍输出该 JSON 并 rc=1。',
        '  - 仓库同步由服务端 fetch+reset 并重索引；本地修改会被远端覆盖；无自动定期同步。',
        '示例：',
        '  $ sciwork docs sync',
        '  $ sciwork docs sync handbook',
        '  $ sciwork docs sync --json',
      ].join('\n'),
    )
    .action(async (name: string | undefined, options: DocsSyncOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDocsSync } = await import('./commands/docs.js');
        return runDocsSync(ctx, name, options);
      });
    });

  docs
    .command('remove <name>')
    .description('移除文档仓库：删除其文档索引/错误记录/本地检出目录并删除 doc_repos 记录')
    .option('--json', '以 JSON 输出删除结果 {name, deleted:true, removedDocs}（stdout 仅 JSON）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - DELETE /api/v1/docs/repos/:name → {name, deleted:true, removedDocs}；会删除该仓库的文档、索引错误、检出目录（<dataDir>/repos/<name>）与 doc_repos 记录；不改配置文件。',
        '  - 删除不可恢复（如仍需该仓库请重新 `sciwork docs add <url>` 并等待克隆/索引）；仓库不存在时 404 REPO_NOT_FOUND + 提示 `sciwork docs list`。',
        '  - 直接执行删除（与 `sciwork routes remove` 一致，不做交互确认）；脚本中请先用 `docs list --json` 确认 name。',
        '示例：',
        '  $ sciwork docs remove handbook',
        '  $ sciwork docs remove handbook --json',
      ].join('\n'),
    )
    .action(async (name: string, options: DocsRemoveOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDocsRemove } = await import('./commands/docs.js');
        return runDocsRemove(ctx, name, options);
      });
    });

  /* --------------------------------- index --------------------------------- */
  program
    .command('index')
    .description(
      '重建全部文档仓库索引（API 优先：POST /api/v1/docs/reindex；服务未运行时本地 DocIndexer 按 DB doc_repos 回退）',
    )
    .option('--json', '以 JSON 输出索引结果（stdout 仅 JSON）')
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 默认：控制 API 可达时调用 POST /api/v1/docs/reindex；不可达时打开 <dataDir>/devdock.db 并用本地 DocIndexer 增量索引（新 indexer 只读取 DB 中的 doc_repos 仓库，不再有本地文档目录/监听）。',
        '  - API 可达性使用约 0.9 秒的快速预检（WSL 上未监听的回环端口可能被丢包，不会等待长超时）。',
        '  - v0.4.0 起不再提供本地文件监听（watch）；仓库内容更新请用 `sciwork docs sync [name]`，服务端自动增量索引由 `sciwork serve` 负责。',
        '  - 输出字段：indexed（已索引）/ unchanged（未变化）/ removed（已移除）/ errors（错误列表）/ total / durationMs。',
        '  - 单个文件解析失败不会中断整体索引；错误会列出，退出码仍为 0。',
        '示例：',
        '  $ sciwork index',
        '  $ sciwork index --json',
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
      '用默认浏览器打开网关工作台 URL（target 仅支持 web，默认）；DEVDOCK_NO_OPEN=1 时只打印 URL',
    )
    .addHelpText(
      'after',
      [
        '',
        '说明：',
        '  - 默认打开网关工作台：http://<publicHost(gatewayHost)>[:gatewayPort]<workbenchPath>/（默认 http://localhost/devdock/；gatewayHost=0.0.0.0 用 localhost，80 端口省略；已有配置/环境变量/自定义 workbenchPath 会生效）。',
        '  - 本机控制台直连地址 http://127.0.0.1:<server.port>/ 不再默认打开（可能未配置/未对外）；可在 `sciwork status` 查看，DEVDOCK_NO_OPEN=1 时 stdout 仅输出工作台 URL。',
        '  - 跨平台：Linux 使用 xdg-open，macOS 使用 open，Windows 使用 cmd /c start；服务未运行也可打印/尝试打开地址。',
        '  - 仅支持 web（默认即网关工作台）；其他目标（如 gitea）会报用法错误（退出码 2）。Gitea 等服务请手动 `sciwork routes add` 后直接访问对应前缀/域名。',
        '  - 若配置了 API 令牌，打开 Web 后在右上角「API 令牌」填入 server.apiToken（或 DEVDOCK_API_TOKEN）；CLI 自动读取配置。',
        '  - DEVDOCK_NO_OPEN=1：只把 URL 输出到 stdout（不启动浏览器，适合脚本/远程环境）。',
        '  - 打开失败（如缺少 xdg-open）会给出可操作提示并返回非 0。',
        '示例：',
        '  $ sciwork open',
        '  $ sciwork open web',
        '  $ DEVDOCK_NO_OPEN=1 sciwork open',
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
      '环境自检：Node / 配置 / 数据目录 / SQLite / git / Web 静态资源 / 服务端入口 / 控制 API / API 令牌',
    )
    .option('--json', '以 JSON 输出自检报告（stdout 仅 JSON）')
    .addHelpText(
      'after',
      '\n说明：只读检查，不修改任何配置或数据；发现阻塞项返回非 0，警告项不影响退出码（git 未安装仅为警告，仅影响 docs add/sync）。\n      API 令牌检查仅为鉴权提醒：未配置时警告“经网关 /devdock 的工作台 API 会被拒绝；本机控制台直连仍可用”，不输出令牌值、不改变 ok 判定。\n示例：\n  $ sciwork doctor\n  $ sciwork doctor --json\n',
    )
    .action(async (options: DoctorOptions, command: Command) => {
      await invoke(command, async (ctx) => {
        const { runDoctor } = await import('./commands/doctor.js');
        return runDoctor(ctx, options);
      });
    });

  return program;
}
