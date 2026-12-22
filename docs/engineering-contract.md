# devdock 工程契约（内部实现约定）

> 本文件是并行开发的接口契约。所有包名、CLI 名、文档名统一使用 **devdock**。
> 运行环境统一在 WSL：`wsl.exe bash -lc 'cd /mnt/c/Users/chongze-han/Downloads/work && ...'`。
> 不要在 Windows 侧安装依赖或改 Windows 环境；不要修改/删除已有的 `local-workbench-*` 容器。

## 0. 总体约定

- ESM + TypeScript strict（`strict`、`noUncheckedIndexedAccess`、`noImplicitOverride`、`noUnusedLocals`、`noUnusedParameters`、`verbatimModuleSyntax`）。相对导入带 `.js` 后缀；不要使用 `any`，不要 `console.log`（CLI 输出用 `apps/cli/src/ui`；服务端日志用 pino）。
- 分层：routes → controller → service → repository。controller 仅做 HTTP 参数解析/调用 service/状态码；service 不接触 req/reply；repository 封装 SQL/外部调用。service 依赖通过参数或 options 对象注入。
- 所有 HTTP body/query/params、配置、环境变量、第三方响应必须经 zod 校验（共享 schema 优先）。
- 文件/目录 kebab-case；单文件一个主要导出（相关的 schema 组合可放同一文件）。
- `packages/shared` 只放 zod schema、DTO 类型、常量和纯函数，不导入 Node 内置模块。`packages/core` 不依赖 Fastify/React。
- 工作区根：`/mnt/c/Users/chongze-han/Downloads/work`。所有脚本在 WSL 执行。依赖已由 lead 安装过一部分；新增依赖后运行 `pnpm install`（pnpm 12 的 `allowBuilds` 在 `pnpm-workspace.yaml`）。
- 端口：控制 API/Web 3001，网关 8080，Gitea Web 3000，Gitea SSH 2222。当前机器 2222 被已有 `local-workbench` 占用，不要动它；e2e 用其他端口。
- 包名：`@devdock/shared`、`@devdock/core`、`@devdock/server`、`@devdock/cli`、`@devdock/web`；根包 `devdock`；CLI bin `devdock`。

## 1. 已由 lead 完成（不要重写，可读）

- 根配置：`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`eslint.config.js`、`.prettierrc`、`.gitignore`、`.editorconfig`。
- `packages/shared/src/*`：全部契约。重点：
  - `doc.ts`：`docSummarySchema/docDetailSchema/docListQuerySchema/docListResponseSchema/docStatsSchema/reindexResponseSchema`、`docIdSchema`、`docCategorySchema`、`categoryFromPath`、`normalizeCategory`、`docFrontmatterSchema`、`tocItemSchema`。
  - `search.ts`：`searchQuerySchema/searchResponseSchema/searchResultSchema`。
  - `proxy.ts`：`proxyRouteCreateSchema/proxyRouteSchema/proxyRouteViewSchema/proxyRoutesResponseSchema/proxyHealthCheckSchema/defaultProxyHealthCheck/upstreamHealthSchema`。
  - `docker.ts`：`dockerStatusSchema/dockerLogsQuerySchema/dockerOperationResponseSchema` 等。
  - `config.ts`：`devdockConfigSchema`（唯一定义）、`DevdockConfig`、`DevdockConfigInput`。配置结构：`version,dataDir,docs{roots:[{name,path}],watch,ignore,maxFileBytes},server{host,port,gatewayHost,gatewayPort,corsOrigins,apiToken?,tls?,logLevel},gateway{upstreamTimeoutMs,maxBodyBytes},security{allowedUpstreamHosts},gitea{deploy,image,webPort,sshPort,bindHost,domain,admin?,exposure{mode,pathPrefix}},runner{deploy,image,name,labels,dockerJobs,registrationToken?,autoGenerateToken}`。
  - `constants.ts`：端口、默认忽略目录、分类、扩展名/MIME、保留头、限制。
  - `api.ts`：错误信封、request-id、健康检查。
- `packages/core/src/errors/index.ts`：`AppError`（`status,code,message,details,expose`）、`BadRequestError(400)`、`ValidationError(400)`、`UnauthorizedError(401)`、`ForbiddenError(403)`、`NotFoundError(404)`、`ConflictError(409)`、`PayloadTooLargeError(413)`、`BadGatewayError(502)`、`ServiceUnavailableError(503)`、`GatewayTimeoutError(504)`、`ConfigError(500, code CONFIG_INVALID)`、`DockerError(message,{status?,code?,hint?,details?,cause?})`、`isAppError`。
- `packages/core/src/db`：`openDatabase(path|{path,busyTimeoutMs}) -> {db,sqlite,path,close}`（WAL, foreign_keys=ON, busy_timeout=5000, synchronous=NORMAL，自动迁移）；`docs`、`indexErrors`、`proxyRoutes`、`meta` Drizzle 表；`docs_fts` FTS5 **trigram** 虚拟表（列：`doc_id UNINDEXED,title,tags,path,body`）和 `docs_fts_ai/ad/au` 触发器，**文档写入/更新/删除后自动同步 FTS，无需手动写 FTS**；`getDatabaseSizeBytes`、`applyMigrations`。`docs` 列：`id,rootName,relPath,directory,title,category,tags,date,description,frontmatter,html,toc,excerpt,bodyText,contentHash,mtimeMs,size,indexedAt`。日期用 `string|null`。

已跑通：`packages/core/tests/db.test.ts`（迁移幂等、触发器同步、中文 trigram MATCH）。

## 2. 各工作流与写入范围（互不越界）

| 工作流   | 写入范围                                                                                                                                                   |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| platform | `packages/core/src/config/**`、`packages/core/src/proxy/**`、`packages/core/src/docker/**`、`packages/core/tests/{config,proxy,docker}*.test.ts`           |
| content  | `packages/core/src/markdown/**`、`packages/core/src/indexing/**`、`packages/core/src/search/**`、`packages/core/tests/{markdown,indexing,search}*.test.ts` |
| server   | `apps/server/**`（含 package.json/tsconfig/tsup.config.ts/tests）                                                                                          |
| cli      | `apps/cli/**`（含 package.json/tsconfig/tsup.config.ts/tests）                                                                                             |
| web      | `apps/web/**`（含 package.json/tsconfig/vite.config.ts/tests）                                                                                             |
| docs     | `README.md`、`docs/sample/**`、`docs/guide*.md`、`.env.example`、`Dockerfile`、`scripts/**`（示例/e2e 脚本）— **不要改** `docs/engineering-contract.md`    |
| lead     | 根配置、`packages/shared/**`、`packages/core/src/{db,errors,index}.*`、`packages/core/package.json`、最终集成修复                                          |

若需要修改别人范围或共享契约，先通知 lead（`send_message agent:"lead"`），不要直接改。

## 3. 核心模块接口契约

### 3.1 `@devdock/core/config`（platform）

```ts
export function resolveConfigPath(explicit?: string, env?: NodeJS.ProcessEnv): string; // 默认 ~/.config/devdock/config.yaml；显式 > env.DEVDOCK_CONFIG > 默认
export function parseConfig(raw: unknown, options?: { baseDir?: string }): DevdockConfig; // zod 校验；相对路径按 baseDir 解析为绝对路径
export function serializeConfig(config: DevdockConfig): string; // YAML，round-trip 不丢字段
export function loadConfig(options?: {
  configPath?: string;
  env?: NodeJS.ProcessEnv;
}): DevdockConfig; // 文件不存在/无效抛 ConfigError(CONFIG_NOT_FOUND/CONFIG_INVALID)
export function saveConfig(
  config: DevdockConfig,
  configPath?: string,
  options?: { env?: NodeJS.ProcessEnv },
): string; // 返回写入路径；父目录递归创建；权限 0600（POSIX），原子写；数据敏感
export function createDefaultConfig(options?: { cwd?: string; homeDir?: string }): DevdockConfig; // dataDir ~/.devdock；roots: <cwd>/docs/sample 若存在，否则 <cwd>/docs；gitea.deploy=false, runner.deploy=false 等
export function getDefaultConfigPath(env?: NodeJS.ProcessEnv): string;
```

要求：`~` 展开；配置中相对路径基于配置文件所在目录解析；保存时统一写绝对路径；不打印/记录密码、token；round-trip 深比较相等。测试。

### 3.2 `@devdock/core/proxy`（platform）

```ts
export const DEFAULT_ALLOWED_HOSTS_DESCRIPTION: readonly string[];
export interface UpstreamPolicyOptions { allowedHosts?: string[]; lookup?: (hostname: string) => Promise<Array<{address:string;family:number}>>; }
export async function assertUpstreamAllowed(upstream: string | URL, options?: UpstreamPolicyOptions): Promise<void>; // 不允许抛 AppError(400/403, code 'UPSTREAM_NOT_ALLOWED')，details 含原因；默认允许 loopback/private/uniqueLocal + localhost/*.localhost；白名单支持精确 hostname、*.suffix、IP、CIDR（用 ipaddr.js）；从配置取 security.allowedUpstreamHosts
export function isUpstreamAllowed(...): Promise<boolean>;

export class ProxyRouteRepository {
  constructor(db: DevdockDb);
  list(): ProxyRoute[];
  get(id: string): ProxyRoute | undefined;
  getByName(name: string): ProxyRoute | undefined;
  create(input: ProxyRouteCreate, now?: number): ProxyRoute; // 自动补默认 healthCheck、id crypto.randomUUID、时间；重名 ConflictError
  update(id: string, input: ProxyRouteCreate, now?: number): ProxyRoute; // 404 NotFound；重名 Conflict
  remove(id: string): boolean;
}

export class ProxyRegistry {
  constructor(options: {
    store: { list(): ProxyRoute[] };
    policy?: UpstreamPolicyOptions;
    probe?: (url: string, opts: { timeoutMs: number }) => Promise<{ok:boolean; latencyMs:number; error?:string}>;
    now?: () => number;
    autoStart?: boolean; // 默认 false；start() 后才定时
    logger?: (level:'debug'|'info'|'warn'|'error', message:string, fields?:Record<string,unknown>) => void;
  });
  start(): void; stop(): void; refresh(): void; // 读 store，热更新，协调定时器与健康状态
  async checkNow(routeId?: string): Promise<void>;
  match(request: { host?: string; path: string }): ProxyRoute | undefined; // host 仅主机名（忽略端口），精确 host 优先，再最长 prefix，再 updatedAt desc/id asc；enabled 才参与
  async resolve(request: { host?: string; path: string; search?: string }): Promise<{route:ProxyRoute; upstream:string; targetUrl:string} | null>;
  // 无匹配 -> null；轮询健康 upstream（跳过 unhealthy 当 healthCheck.enabled && removeUnhealthy）；全部剔除 -> ServiceUnavailableError(503,'NO_HEALTHY_UPSTREAM')；
  // 每次连接前 assertUpstreamAllowed；无允许目标 -> ForbiddenError(403,'UPSTREAM_NOT_ALLOWED')；prefix 按路径段边界匹配，stripPrefix 仅去前缀，保留 query；`/` 根路径。
  listViews(): ProxyRouteView[]; // 含健康状态
  getView(id: string): ProxyRouteView | undefined;
}

export function renderRunnerConfig(config: DevdockConfig): string; // YAML: runner.file .runner, container.network, docker_host unix:///var/run/docker.sock（dockerJobs 时）, valid_volumes 等
```

- 健康状态机：默认 `unknown`；连续失败达到 `failThreshold` → `unhealthy`；首次成功 → `healthy`；unhealthy 后连续成功达到 `recoverThreshold` → `healthy`。追踪 `consecutiveFailures/consecutiveSuccesses/lastCheckedAt/lastLatencyMs/lastError`。探针用 Node `http/https`（GET，不跟随重定向，timeout；2xx/3xx 视为健康；5xx/4xx/网络错误视为失败），探针前 `assertUpstreamAllowed`。必须可单测（注入 probe/now），测试状态机、hot refresh（路由变化后 match/resolve 立即生效且不重建 registry）、round-robin、unhealthy 剔除、SSRF 拒绝。`stop()` 清定时器，不能挂起测试进程。
- 路由匹配示例：`host:'gitea.localhost', prefix:'/'` 比无 host 的 `/` 优先；`/api` 长于 `/`；`/api` 不匹配 `/apix`。请求 path 做安全校验：拒绝 `..`/`.` 段、反斜杠、NUL（含百分号编码），非法抛 BadRequestError(400,'INVALID_PATH')。

### 3.3 `@devdock/core/docker`（platform）

```ts
export interface DockerServiceOptions {
  config: DevdockConfig;
  docker?: unknown;
  exec?: (
    cmd: string,
    args: string[],
    opts?: { env?: NodeJS.ProcessEnv },
  ) => Promise<{ stdout: string; stderr: string }>;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}
export class DockerService {
  constructor(options: DockerServiceOptions);
  environment(): Promise<DockerEnvironment>;
  status(): Promise<DockerStatus>; // 不因 Docker 不可用抛错；容器 missing
  up(): Promise<{ status: DockerStatus; notes: string[] }>; // 幂等：生成 compose/runner 配置(0600)、确保镜像、compose up gitea、等待就绪、确保 admin、获取/生成 runner token、写入完整 compose、compose up -d --remove-orphans
  down(options?: { removeVolumes?: boolean }): Promise<void>;
  restart(services?: Array<'gitea' | 'runner'>): Promise<void>;
  logs(service: 'gitea' | 'runner', tail?: number): Promise<string>;
  waitForGitea(timeoutMs?: number): Promise<void>; // 轮询 http://127.0.0.1:<webPort>/api/healthz
  ensureAdmin(): Promise<void>; // docker compose exec -T -u git gitea gitea admin user create ...；已存在则 change-password 保持配置权威；密码不写日志/错误
  ensureRunnerToken(): Promise<string>; // config.runner.registrationToken 或 POST <direct>/api/v1/admin/actions/runners/registration-token（Basic admin）；失败抛 DockerError + 手工操作 hint
  getEndpoints(): DockerEndpoints;
  getProjectName(): string;
}
export function createDockerService(options: DockerServiceOptions): DockerService;
export function renderComposeFile(
  config: DevdockConfig,
  options?: { runnerToken?: string },
): string;
export function renderRunnerConfig(
  config: DevdockConfig,
  options?: { networkName?: string },
): string;
export function getDockerEndpoints(config: DevdockConfig): DockerEndpoints;
export function getComposeFilePath(config: DevdockConfig): string; // <dataDir>/compose/compose.yaml
export function getRunnerConfigPath(config: DevdockConfig): string; // <dataDir>/compose/runner-config.yaml
export function composeProjectName(config: DevdockConfig): string; // 'devdock'；可用 dataDir basename? 固定 'devdock' 可配置? 选择 'devdock'，e2e 用单独 config/dataDir 仍共享项目名需避免与真实部署冲突；优先 env DEVDOCK_COMPOSE_PROJECT 或 config.dataDir 哈希? 简单：'devdock'，README 说明 e2e 用 DEVDOCK_COMPOSE_PROJECT=devdock-e2e。函数读取 env.DEVDOCK_COMPOSE_PROJECT，默认 'devdock'
export async function checkPortAvailable(port: number, host?: string): Promise<boolean>;
export async function findFreePort(startPort: number, host?: string): Promise<number>;
export async function resolvePortConflicts(
  ports: Record<string, number>,
  host?: string,
): Promise<Record<string, { port: number; suggestion?: number; available: boolean }>>; // 或等价 API，CLI 使用
```

- Compose 生成规则（重要）：
  - 项目名 `composeProjectName(config)`；network 名 `<project>_devdock`；命名卷 `gitea_data`、`runner_data`；`restart: unless-stopped`；Gitea healthcheck curl `/api/healthz`；容器内端口 3000/22；host 绑定 `gitea.bindHost`。
  - Gitea env：`USER_UID=1000`、`USER_GID=1000`、`GITEA__database__DB_TYPE=sqlite3`、`GITEA__database__PATH=/data/gitea/gitea.db`、`GITEA__server__DOMAIN=<domain>`、`GITEA__server__SSH_DOMAIN=<domain>`、`GITEA__server__SSH_PORT=<sshPort>`、`GITEA__server__SSH_LISTEN_PORT=22`、`GITEA__server__HTTP_PORT=3000`、`GITEA__server__ROOT_URL=<rootUrl>`、`GITEA__security__INSTALL_LOCK=true`、`GITEA__service__DISABLE_REGISTRATION=true`、`GITEA__actions__ENABLED=true`、`GITEA__queue__TYPE=level`? 可选。ROOT_URL：direct=`http://<domain>:<webPort>/`；path=`http://<domain>:<gatewayPort><pathPrefix>/`；subdomain=`http://gitea.<domain>:<gatewayPort>/`。
  - Runner env：`GITEA_INSTANCE_URL=http://gitea:3000`、`GITEA_RUNNER_REGISTRATION_TOKEN=<token>`、`GITEA_RUNNER_NAME`、`GITEA_RUNNER_LABELS`（逗号连接）、`CONFIG_FILE=/config.yaml`；挂载 `runner_data:/data`、`./runner-config.yaml:/config.yaml:ro`；`dockerJobs=true` 时额外挂载 `/var/run/docker.sock:/var/run/docker.sock` 且 runner 配置 `container.docker_host: unix:///var/run/docker.sock`、`container.network: <project>_devdock`。`depends_on` gitea healthy。不要将密码/token 写入错误消息或日志。
  - 镜像：`dockerode` inspect 不存在则 pull（用 dockerode 或 `docker pull` 均可，注入 docker 便于测试）；`up` 前校验环境、端口（已有本项目运行容器时允许端口占用）。
  - Docker 未安装/daemon 未启动/无 socket 权限：`environment()` 识别并用 `DockerError` 中文可操作提示（如“请安装 Docker Desktop/Engine”；“请启动 Docker daemon”；“当前用户无权访问 Docker socket，请加入 docker 组或调整权限”）；非 0 退出由 CLI 负责。
- 测试：mock docker/exec/fetch（不依赖真实 Docker）：compose 渲染、ROOT_URL 三种模式、dockerJobs socket/runner 配置、idempotent token/admin、错误映射、状态。真实 e2e 由 lead/docs 用单独脚本验证。

### 3.4 `@devdock/core/markdown`（content）

```ts
export interface RenderMarkdownInput {
  content: string;
  docId: string;
  rootName: string;
  relPath: string;
}
export interface RenderMarkdownResult {
  html: string;
  toc: TocItem[];
  title: string;
  description: string | null;
  excerpt: string;
  bodyText: string;
  frontmatter: DocFrontmatter;
}
export function renderMarkdown(input: RenderMarkdownInput): RenderMarkdownResult; // 解析 frontmatter + markdown-it -> sanitize-html
export function extractTitleFromMarkdown(content: string): string; // fallback
export function rewriteDocUrl(href: string, input: { rootName: string; relPath: string }): string; // 供测试
```

- markdown-it：`html:true`、linkify、tables、strikethrough、task-lists、markdown-it-anchor（中文友好 slugify、重复标题去重、TOC 从 tokens 提取 id/text/level）；代码高亮用 highlight.js（返回 `<pre class="hljs" data-language="..."><code ...>`，未知语言安全转义）；严禁 XSS。
- frontmatter：gray-matter；用 `docFrontmatterInputSchema`/`normalizeCategory`；tags 支持字符串(逗号/空白?)或数组、去重、限制；date 支持 Date/字符串，规范为字符串；category 缺失时 `categoryFromPath(relPath)`；title 优先级 frontmatter.title > 首个 h1 文本 > 文件名（去扩展名）；description 来自 frontmatter.description 或 null。frontmatter 解析/校验错误抛出可读错误（indexer 捕获记录）。
- 相对链接/图片：只重写相对路径（不以 `/`、`#`、协议、`//` 开头）。相对 `.md/.markdown` 链接 -> `/docs/<encodeDocId(targetId)>`（保留 `#hash`/query）；其它相对资源 -> `/api/v1/assets/<encodeDocId(targetId)>`。`targetId = rootName + '/' + normalize(posix.join(dirname(relPath), urlPath))`；越出文档根 -> 链接 href 改为 `#`，图片 src 置空（或移除属性），绝不允许 `..` 越界 URL。`encodeDocId` 按 `/` 分段 `encodeURIComponent`。外部链接/图片保持（sanitize 验证协议）。相对链接目标是否存在由前端/API 处理。
- 清洗：sanitize-html 严格 allowlist：允许标题/p/ul/ol/li/blockquote/pre/code/span/table/thead/tbody/tr/th/td/hr/br/strong/em/del/s/input[type=checkbox disabled checked]/img/a/details/summary/sup/sub/kbd/figure/figcaption；属性：id（标题）、href/title、src/alt/title/loading、class（仅 hljs/language-_/task-list-item_/contains-task-list 等安全类）、data-language、align、colspan/rowspan、type/checked/disabled、open；禁 script/style/iframe/object/embed/form/svg/math/link/meta/base、on* 属性、style 属性、javascript:/data:/vbscript: 协议；link rel 强制 `noopener noreferrer`（外链 target? 可加 `target="_blank"` + rel；内部链接不加 target）。`allowProtocolRelative:false`。
- `bodyText`：渲染后 HTML 去标签/解码实体并压缩空白的纯文本（用于 FTS/LIKE/excerpt）；`excerpt` 取前约 200 字符；`title` 已含 h1 时仍保留内容 HTML 中的 h1（不强制删除）。限制输入大小由 indexer 控制。
- 测试：frontmatter、GFM 表格/删除线/任务列表、代码高亮 class、TOC/anchor 中文与重复标题、相对 md/图片/越界/外链、XSS 载荷（script、img onerror、javascript href、iframe、svg、style、data: 等）全部被清除、无 `on*`、无 script。

### 3.5 `@devdock/core/indexing`（content）

```ts
export interface IndexerOptions { config: DevdockConfig; db: DevdockDb; logger?: {info(...):void;warn(...):void;error(...):void}; now?: () => number; clock?: ...; }
export interface IndexerStatus { watching: boolean; indexing: boolean; lastIndexedAt: number | null; roots: Array<{name:string;path:string}>; }
export interface ReindexResult = ReindexResponse; // shared
export class DocIndexer {
  constructor(options: IndexerOptions);
  reindex(): Promise<ReindexResponse>; // 并发安全（内部串行队列），增量：mtimeMs+size 未变跳过（不读内容）；否则读文件 sha256 与 contentHash 比，相同则只更新 mtime/size（unchanged）；变化则 renderMarkdown + upsert（单文件事务）；仅解析变化；删除同步（含根移除）；新文件；错误隔离；
  startWatching(): Promise<void>; // chokidar v4 监听全部 roots，忽略目录、忽略初始事件；变化去抖后调用 reindex（增量扫描）；unlink 同步；watcher 错误记录
  stopWatching(): Promise<void>;
  status(): IndexerStatus;
  getStats(): Promise<DocStats>; // 或单独函数；从 docs/index_errors 聚合 + indexer 状态
}
export function createDocIndexer(options): DocIndexer;
export function scanRoot(root: DocsRootConfig, options: {ignore:string[]; maxFileBytes:number}): Promise<Array<{relPath:string; absPath:string; mtimeMs:number; size:number}>>; // 仅 .md/.markdown，不区分大小写；忽略 node_modules/.git 等路径段；跳过 symlink 越界；排序稳定
```

- root name 校验已在 config；文件 ID = `${root.name}/${relPathPosix}`；directory = dirname(public id)（如 `sample/research`）；root-relative path = relPath；数据库字段见 `db`；`tags/date/category` 等来自 render 结果。`bodyText` 写入 docs。
- 写入 docs：insert/upsert（Drizzle `onConflictDoUpdate` 会触发 FTS 触发器）；删除 docs 行时 FTS 自动删。`index_errors`：失败文件 upsert error（并删除其 docs 行与旧错误），成功时删除该 id error；未找到根目录记录 root 级错误（id=`root.name`，不阻塞其他根）；错误信息截断（≤1000）。所有写操作用事务（可每文件事务；删除/错误同步也事务）。并发调用 `reindex()` 串行排队（不要并发扫描互相踩）。watch 事件后重扫描，增量解析未变文件。`lastIndexedAt` 成功完成时设置（失败也更新时间? 用完成时间；可选）。
- `getStats` 输出符合 `docStatsSchema`：`totalDocs,totalTags,byCategory,byDirectory,tags,lastIndexedAt,watching,indexing,errors,roots,dbSizeBytes,fts`。byDirectory 按 directory 分组计数（可限制 top 100），tags 按出现次数降序（最多 200），errors 来自 index_errors。
- 测试（真实临时目录，不 mock fs 为主）：初始索引、仅修改文件才重新解析（可通过 spy renderMarkdown 或修改内容/时间验证 indexed/unchanged 数）、同 mtime+size 但内容改变时按 hash 处理（touch mtime 回写或写相同长度内容改 mtime 为原值）、删除同步（docs+FTS+errors）、解析错误不阻塞、无效 frontmatter、多根、忽略目录、路径不越界。

### 3.6 `@devdock/core/search`（content）

```ts
export interface SearchEngineOptions {
  db: DevdockDb;
  now?: () => number;
}
export class SearchService {
  constructor(options: SearchEngineOptions);
  search(input: SearchQuery): SearchResponse;
}
export function createSearchService(options): SearchService;
```

- 输入先用 `searchQuerySchema.parse`? Server controller 会校验；SearchService 也应校验/容错。空查询 trim 后为空：`mode:'empty'`、items []、total 0、不报错。
- FTS 路径：所有空白分隔 token 长度 ≥ 3（按 Unicode 字符/`Array.from`？trigram 按字符）时用 FTS5 MATCH：每个 token 安全转义为双引号短语（`"` -> `""`），多 token 用 AND（空格连接或 `AND`）。列权重 `bm25(docs_fts, 8, 4, 2, 1)`（title,tags,path,body；按实际列顺序；doc_id 是 UNINDEXED 不参与）。JOIN docs d ON d.id=f.doc_id；过滤 category、tag（`json_each(d.tags)`）、directory（前缀：`d.directory = ? OR d.directory LIKE ? ESCAPE '\'` 或 d.id 前缀）。ORDER BY bm25 ASC, d.id；LIMIT/OFFSET；COUNT(*) 总命中。snippet：使用 FTS5 `snippet(docs_fts, 4, char(1), char(2), '…', 24)` 对 body；先 HTML 转义纯文本再把控制标记换成 `<mark>`/`</mark>`；若 snippet 无标记（如仅标题/tag 命中）则从 bodyText 生成高亮摘要（或仍返回 body 片段并高亮 query tokens）。score = `-bm25` 或正值；稳定排序。
- 短查询/包含 <3 字符 token（如中文 2 字、英文 1-2 字母）或无空白但长度 <3：回退 LIKE 扫描（docs 表，有限制 `LIMIT searchFallbackRowsMax=5000` 行，之后在 JS 中按全部 tokens AND 匹配 title/tags/path/bodyText，大小写不敏感；转义 `% _ \` 用 `ESCAPE '\'`）；过滤条件在 SQL 中；分页在 JS 中；snippet 由 JS 生成（按首个命中词前后窗口，所有命中 token 用 `<mark>` 包裹；必须先 HTML 转义再插入 mark）。`mode:'like'`。说明限制：扫描上限 5000 行、按更新时间/ID 排序？为可预测，SQL `ORDER BY d.indexed_at DESC, d.id ASC LIMIT 5000`，再在 JS 匹配；结果足够 UI。score 给简单命中数或 0。
- 特殊字符：`"`, `'`, `*`, `-`, `(`, `)`, `:`, `OR`, `NEAR`, `\`, `%`, `_`, 全角/emoji 均不能导致 SQLite 语法错误；用参数绑定，不拼接用户输入到 SQL（LIKE 模式绑定参数）。查询超长由 schema 限制 200；SearchService 对超长/非法返回 ValidationError 或截断？用 shared schema parse，controller 已校验。
- `snippet` 是唯一允许含 `<mark>` 的 HTML 字段；其余文本 HTML 转义（title 返回纯文本，前端 React 自动转义）。score 数字。计算 `tookMs` 用 `now()`/performance.now，至少 0 整数。分页 `totalPages=Math.ceil(total/pageSize)`。
- 测试：中文 ≥3 字 FTS 命中；2 字/1 字 LIKE 回退高亮；多关键词；标题权重高于正文（构造文档验证排序）；tag/path 命中；目录/标签/分类过滤；分页；空查询；特殊字符不报错；snippet 转义 `<script>` 不含真实 script 标签且只有 `<mark>`；LIKE 通配符转义；短查询上限行为（可选）。测试用 `openDatabase(':memory:')` 直接插入 docs 行（触发器自动 FTS），无需 indexer。

## 4. server 契约（server 工作流）

目录必须含 `src/server.ts`（入口）、`src/app.ts`（`buildApp`）、`src/config/env.ts`、`src/lib/`、`src/middlewares/`、`src/features/{docs,search,proxy,docker}/`（每个有 `*.routes.ts/*.controller.ts/*.service.ts/*.repository.ts/*.schema.ts`）、`src/routes.ts`、`src/types/`；测试在 `apps/server/tests`。

- 依赖：fastify ^5.x、@fastify/reply-from、@fastify/static、@fastify/cors、@fastify/helmet、@fastify/swagger、@fastify/swagger-ui、ws、zod、pino/pino-pretty(dev)、@devdock/core、@devdock/shared、tsup(dev)、tsx(dev)、vitest(dev)、typescript(dev)、@types/node、@types/ws。不需要 @fastify/websocket（用 ws noServer）。不要引入未使用依赖。
- `package.json`: `"dev":"tsx watch src/server.ts"`, `"start":"node dist/server.js"`, `"build":"tsup src/server.ts --format esm --platform node --target node20 --out-dir dist --clean --sourcemap"`（`noExternal` 需将 `@devdock/core`、`@devdock/shared` 打进 bundle；external 其它依赖；bin 启动处需 shebang 不需要 server）。`typecheck`, `lint`, `test`(vitest run)。
- 环境变量 `src/config/env.ts`：zod 校验 `DEVDOCK_CONFIG?`, `DEVDOCK_HOST?`, `DEVDOCK_PORT?`(int 1..65535 coerce), `DEVDOCK_GATEWAY_HOST?`, `DEVDOCK_GATEWAY_PORT?`, `DEVDOCK_LOG_LEVEL?` enum, `DEVDOCK_API_TOKEN?`, `DEVDOCK_WEB_DIST_DIR?`, `DEVDOCK_LOG_FILE?`, `DEVDOCK_COMPOSE_PROJECT?`, `NODE_ENV?`。无效启动即失败（ConfigError，非 0）。配置加载后 env 覆盖 config 对应字段（注意端口/主机覆盖后仍要校验冲突和 token 规则，可通过重新 parse）。`DEVDOCK_CONFIG` 给配置路径；CLI 传 env。
- `buildApp(deps)`: 创建 Fastify（可注入 logger）注册 helmet/cors/swagger/swagger-ui、中间件、`/api/v1` 路由、错误处理、静态 Web 和 SPA fallback。`buildGateway(deps)` 单独 Fastify 实例（供 server.ts 监听 gateway 端口、测试 inject/真实 listen）。deps 至少：`config, db, indexer, searchService, proxyRepository, registry, dockerService, webDistDir?, logger?, startedAt?`。可提供 `createDependencies(config)` 工厂（open DB、indexer、search、repo、registry、docker）。`server.ts` 负责 wire、启动 watcher、registry、两个 listener、信号优雅关闭、关闭 DB、pino 日志（可 `DEVDOCK_LOG_FILE` 写文件；stdio 输出即可由 CLI 重定向）。
- **控制 API 端点**（全部 `/api/v1`）：
  - `GET /health` → HealthResponse（免 token/local guard）。
  - `GET /docs?page&pageSize&directory&tag&category` → DocListResponse（列表不含 html；SQL 分页、过滤、按目录/标题排序稳定，例如 `d.directory, d.title, d.id`）。
  - `GET /docs/stats` → DocStats（调 indexer.getStats）。
  - `POST /docs/reindex` body `{}` → ReindexResponse（await indexer.reindex()）。
  - `GET /docs/*` → DocDetail（id=通配路径；解码后 schema + realpath 安全校验；找不到/越界/不在允许根 -> 404/400，禁止泄露外部文件）。
  - `GET /assets/*` → 文档根内相对资源；用真实路径校验：id `<root>/<rel>`，解析为 root.path + rel，`realpath` 后必须仍在 `realpath(root)` 内、是普通文件、扩展名在 ALLOWED_ASSET_EXTENSIONS；拒绝 `..`、`\`、NUL、symlink 越界、隐藏/禁止扩展名；流式发送（fs.createReadStream）设置 MIME、`Content-Length`、`Cache-Control: private, max-age=60`、`X-Content-Type-Options: nosniff`；svg 额外严格 `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`；未知/缺失 → 404。该路径校验必须经 core 可复用函数（可放 core/markdown 或 docs service；若需新增 core 文件通知 lead/content）。
  - `GET /search?q&page&pageSize&category&directory&tag` → SearchResponse。
  - `GET /proxy/routes` → ProxyRoutesResponse（含 gateway 信息 + health views）；`POST /proxy/routes` → 201 ProxyRouteView；`GET /proxy/routes/:id` → view；`PUT /proxy/routes/:id` → view；`DELETE /proxy/routes/:id` → ProxyDeleteResponse。写操作后立即 `registry.refresh()`（热生效）；创建/更新前调用 `assertUpstreamAllowed` 校验所有 upstreams（SSRF），失败 403/400 结构化；name 冲突 409；不存在 404。`GET /proxy/whitelist` 返回默认及配置白名单（可选）。
  - `GET /docker/status` → DockerStatus；`POST /docker/up` body optional `{}` → DockerOperationResponse（实际调用 dockerService.up()，再 status；可能耗时，测试 mock）；`POST /docker/down` body optional `{removeVolumes?:boolean}` → op response；`POST /docker/restart` body optional `{services?:...}` → op response；`GET /docker/logs?service&tail` → DockerLogsResponse。Docker 未安装时 status 仍 200（environment 标 false）；操作抛 DockerError → 统一错误映射（503 等，中文 hint 在 details）。
  - 未知 `/api/*` → JSON 404；错误统一 `{error:{code,message,details?,requestId}}`。ZodError → 400 `VALIDATION_ERROR`（details 为 fields/issues 安全摘要）；Fastify validation/bodyLimit → 对应错误；4xx 日志 warn 无 stack；5xx error 带完整 stack（通过 pino err 序列化）；不要泄露密码/token（错误 details 不应包含 config 敏感字段）。requestId：接受合法 `x-request-id`（`requestIdSchema`）否则 randomUUID；响应头 `x-request-id`；所有日志带 requestId/method/path/status/durationMs。禁用 Fastify 默认逐请求日志，自定义 onResponse（或配置合适）。
  - 限本机管理 API：`localOnlyGuard`（onRequest on `/api/v1` except health）：若 `config.server.apiToken` 配置，必须匹配 `x-api-token` 或 `Authorization: Bearer`；否则仅允许 loopback remote address（`127.0.0.1`, `::1`, `::ffff:127.0.0.1`）；非本机/未授权 → 401/403 JSON，不泄露 token。默认仅监听 127.0.0.1。正确 CORS（配置 origins；非允许 origin 不返回 ACAO）；helmet 安全头（CSP 允许 Swagger UI 与自身脚本/样式；至少 nosniff/frameguard/referrer policy 生效）；静态 SPA 不含 API 路径。
  - Swagger：`@fastify/swagger`+`@fastify/swagger-ui` 挂 `/api/docs`（JSON 在 `/api/docs/json` 或插件默认），至少列出所有 API 路径/tags/summary；尽量带共享 zod 推导的请求 schema（可用 `z.toJSONSchema(..., { target:'draft-7' })` 或手写 OpenAPI 片段；不要破坏运行时校验/错误信封）。确保 `/api/docs` 页面可打开且 CSP 不阻断（可仅对 `/api/docs` 放宽 CSP）。如太耗时，先保证所有路由在 Swagger 文档中可见。
  - 静态 Web：`@fastify/static` 从 `apps/web/dist`（`DEVDOCK_WEB_DIST_DIR` 或 `path.resolve(dirname, '../../web/dist')` 相对 server src/dist 均成立）若存在提供 index/assets；SPA fallback GET 非 `/api/`、非 `/api/docs` 到 index.html；dist 不存在时 `/` 返回 404 JSON 提示先构建 Web 或使用 Vite。不要为 `/api/*` 返回 HTML。
- **网关** `buildGateway`：
  - 独立 Fastify 实例默认 `bodyLimit = config.gateway.maxBodyBytes`；不注册 CORS/helmet（透明代理）；只使用 `@fastify/reply-from` + 动态 handler。对 `/*` 与 `/` 所有方法（GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS），**不要解析请求体**：移除默认 parser 并注册通配 parser 使 `request.body` 为原始流（参考 @fastify/http-proxy 的 `bodyParser(_req,payload,done){done(null,payload)}`；验证流式不缓冲；若 Fastify 实际消费还需自定义 preParsing/包装以保持流）。注册 `reply-from`，用 Node http1 传输（`http: { requestOptions: { timeout: ... } }` 或 `undici:false`），避免 undici bodyTimeout 切断 SSE；`reply.from(targetUrl, { timeout: config.gateway.upstreamTimeoutMs, rewriteRequestHeaders, rewriteHeaders, onError })`。**不要用 reply-from 默认错误输出**，`onError` 映射：超时（status 504 或 code 含 TIMEOUT）→ 504 `GATEWAY_TIMEOUT`；其它连接失败 → 502 `BAD_GATEWAY`；响应 JSON 统一 `{error:{code,message,requestId}}`，带 request id，`reply.code(...).type('application/json').send(...)`。若 headers 已发送则 destroy。
  - 请求流程：解析 `request.raw.url` 出 pathname/search（raw），`registry.resolve({host:req.headers.host,path,search})`；无匹配 → 404 `NO_ROUTE` JSON；抛 AppError → 映射（400/403/503）；`registry.resolve` 已 SSRF 校验/健康选择。设置 request id（合法入站 `x-request-id` 否则 randomUUID，同时响应 x-request-id；并把有效 id 传给下游）。X-Forwarded-For 追加 remoteAddress；X-Forwarded-Proto 基于 socket encrypted / x-forwarded-proto? 设 `http`/`https`；X-Forwarded-Host=原 Host；`x-request-id`；route.headers 应用（保留头已被 schema 禁止）；upstream 的 `Host` 由 reply-from 设为上游 host。reply-from 自动剥离 hop-by-hop（HTTP 与响应），测试验证 connection/keep-alive/transfer-encoding 等不泄漏、不向上游转发 `connection`/`keep-alive`/`proxy-connection`。保留 query（含原始编码）。
  - 响应：`rewriteHeaders` 设置 `x-request-id`、确保 hop-by-hop 不泄漏（reply-from 已做）；不要重写其他上游 headers；SSE 原样流式。请求体大小：content-length > maxBodyBytes → 413 `PAYLOAD_TOO_LARGE` JSON（转发前）；chunked/未知长度：用限定流包装（超过则 413，未发送响应时）；若难以可靠拦截，至少实现 content-length 检查并验证 Fastify bodyLimit 对 chunked 生效，测试覆盖大小限制。大请求（如 3MB）透传完整不损坏且不缓冲（可测上游收到的字节 hash）。配置 maxBodyBytes ≥ 1024。
  - 错误响应不能泄露内部错误细节/堆栈；使用 pino 记警告。请求日志带 requestId/method/path/status/durationMs（网关也用 pino）。
  - **WebSocket upgrade**：`gateway.server.on('upgrade', handler)` + `ws`（`WebSocketServer({noServer:true})` 或客户端先连再 handleUpgrade）。按相同 registry.resolve 规则匹配与 SSRF 校验/健康选择；把 http(s) upstream 转 ws(s)，保留 path+query 和 Sec-WebSocket-Protocol（至少第一个/全部透传）；转发 route.headers + X-Forwarded-* + x-request-id；上游握手失败/不允许/无路由 → 写 HTTP 502/403/404/503 JSON 并关闭 socket；成功后双向转发消息与 close/error，处理背压/关闭清理；不崩溃进程。测试：本地 `ws` echo upstream 经 gateway 往返；无路由/不允许目标返回拒绝（测试可简化）。升级请求不经过 HTTP 路由。超时用 ws `handshakeTimeout`。
  - 测试建议：临时本地 upstream（`node:http` 或 Fastify）覆盖 GET/POST 回显、转发头/request-id、hop-by-hop、502、504（延迟）、SSE 增量（首 chunk 在结束前收到）、大请求、大小限制 413、WS echo、SSRF（169.254.169.254/example.com/公网 IP 被拒，127.0.0.1 允许）、动态路由热更新（改 registry via repo+refresh 后立即生效）、多 upstream 轮询/健康剔除（可用 `registry` probe inject 或真实本地 upstream）、404 JSON、统一错误体。测试用 `gateway.inject` 或 `listen(0)`（SSE/WS 用真实 listen）。测试后关闭 servers/agents/WS，确保 vitest 退出。
- 构建：`tsup` 需要将 workspace 包打包，外部依赖保持 external。确保构建产物 `node apps/server/dist/server.js` 可启动（至少 `--help`? 不要求；用真实配置/临时 dataDir 启动验证）。

## 5. CLI 契约（cli 工作流）

- 目录：`apps/cli/src/{index.ts,commands/*.ts,prompts/*.ts,ui/*.ts,lib/*.ts}`、tests。commander 15 + @clack/prompts 1.x；`commander` 提供全局 `--config <path>`（所有命令可用、子命令也可放后？）。`--help` 全部可用；退出码：成功 0，用户取消/参数错误/运行失败非 0（建议 1/2；commander 解析错误自动退出）。`--yes` 仅 init；非 TTY 时 init 无 --yes 必须给出明确中文错误并非 0（或降级仅当可推断；要求明确）。
- `package.json`: `bin: {"devdock":"./dist/index.js"}`，`main` dist/index.js，`type:module`，dependencies：`@devdock/core`、`@devdock/shared`、commander、@clack/prompts、picocolors、yaml?（core handles YAML）、zod?（如直接用）；devDeps：tsup、tsx、typescript、vitest、@types/node。`build`: `tsup src/index.ts --format esm --platform node --target node20 --out-dir dist --clean --banner.js '#!/usr/bin/env node' --noExternal @devdock/core --noExternal @devdock/shared`? 需确保运行 dist 时外部依赖（better-sqlite3、dockerode、yaml、commander、@clack/prompts 等）可从 CLI 包解析；CLI 必须声明其 bundle 运行时实际导入的第三方依赖（或者 tsup external 仅 native）。推荐：tsup `noExternal: [/^@devdock\//]`，所有 core 的第三方依赖列在 CLI dependencies（即使 transitive，pnpm 严格模式下 bundle 中 import 需要 CLI 直接依赖）。构建后实际运行 `node apps/cli/dist/index.js --help` 和 `doctor`/`status` 验证。可添加 `src/lib/runtime.ts` 复用。
- 命令：
  - `init [--yes]`：交互向导；检查 Node/Docker/Compose（环境不可用时给中文提示；是否允许继续仅做文档服务？需求默认一键含 Docker；若 Docker 不可用应明确失败非 0 或询问是否仅本地模式。简单：Docker 不可用 -> 打印可操作中文错误，退出非 0，除非明确选择“跳过 Docker 部署”（交互选项); --yes 遇到 Docker 不可用应直接失败非 0，不伪造成功。但若当前机器 Docker 可用，正常。）
    步骤：检查环境 → 选择 dataDir（默认 ~/.devdock）→ 端口自动检测（control 3001, gateway 8080, gitea web 3000, ssh 2222；冲突时交互建议空闲端口，--yes 自动选空闲；已运行已有服务则沿用）→ 文档目录（默认 docs/sample 或 docs；输入路径；root name 默认 basename slugify，校验）→ 是否部署 Gitea（默认是）→ 是否部署 runner（默认是）→ 若 runner：是否 Docker 作业（挂载 docker.sock，默认安全 false? 与 config 默认保持一致；可由 lead 最终决定；契约：交互默认 **否** 并在说明中标注风险；config schema 默认 true。选择否则 labels 用 host-only 默认）→ 管理员用户名/邮箱/密码（可随机生成强密码，显示一次；保存到 0600 配置，不进日志）→ runner token 方式（自动生成推荐/粘贴；自动置 registrationToken 空）→ 是否创建 Gitea 代理路由（默认是，路径模式 /gitea；可选子域 gitea.<domain>；若否 exposure.mode='direct'）→ 是否启动服务（Docker 之前启动? 顺序；默认是）→ 写配置 0600、初始化 DB、编排 Docker（DockerService.up）、确保 Gitea 代理路由（先确保 API 可用后走 API 或 DB；路由 name 'gitea'，upstream `http://127.0.0.1:<webPort>`，**path mode prefix `/gitea` stripPrefix=true（Gitea 实际路由在根，实测 /gitea/api/healthz 直连 404，必须去前缀；ROOT_URL 仍带 /gitea/ 生成链接）**, health path `/api/healthz`；subdomain host `gitea.<domain>`, prefix '/', stripPrefix=false, health path `/api/healthz`）、启动网关/API（daemon）、等待健康、做一次网关连通性验证（如 GET gatewayUrl + `/gitea/api/healthz`，或 subdomain host 请求；若代理拒绝/SSRF 等失败给出提示不静默成功）→ 打印访问地址、管理员账号（随机密码仅此时显示一次）、后续命令；失败非 0。
    要求把向导纯逻辑与展示层分离：`prompts/wizard.ts` 定义 `WizardAnswers`、`buildConfigFromAnswers(answers, env)`, `suggestPorts`, `parseTokenChoice` 等纯函数可单测；`prompts/init-wizard.ts` 做 @clack 展示并调用纯逻辑。`--yes` 走默认 answers 非交互路径（不调用 clack）。测试纯逻辑（--yes 配置生成、端口冲突处理、路径选择、密码随机、token 模式、proxy 路由推导）。
  - `serve [--daemon]`：启动网关+API（托管 Web）。默认前台；`--daemon` 启动后台并打印 URL/日志文件/停止方式（pid 文件）。实现：spawn server 进程（`apps/server/src/server.ts` 源码模式用 tsx loader / 构建产物 `apps/server/dist/server.js`；通过 `DEVDOCK_CONFIG` 传配置；日志重定向到 `<dataDir>/logs/server.log`；pid `<dataDir>/devdock.pid`）。后台启动后轮询 `/api/v1/health` 至就绪并检查端口；若已在运行，打印并 0。前台传入 stdio inherit 并转发 SIGINT/SIGTERM 退出码。`serve` 需要从任意 cwd 且源码/构建两种模式可用（用 `import.meta.url` 定位 repo root + 判断 `*.ts`）。可注入 spawn 于测试，或主要测试参数解析。
  - `up`：调用 DockerService.up()；打印状态/地址；失败中文+非 0（不要求自动启动 server；up 只管理容器）。
  - `down [--volumes]`：停止/移除容器；默认保留数据卷；`--volumes` 删除卷需明确提示。
  - `restart [service]`：重启 gitea/runner/all（可选参数）；调用 DockerService.restart。
  - `status`：显示 Docker 环境/容器状态/Gitea URL/控制台 URL；Docker 不可用不抛栈，以清晰中文表格显示并非 0（若 status 查询失败）。可选同时显示 API 是否在线。
  - `logs [service]`：service `gitea`|`runner`，默认 gitea；`--tail <n>` 默认 100；打印日志。clack/spinner 只用于交互，表格/颜色封装在 `ui/`。
  - `routes list | add | remove`：
    - 全局 `--config` 在 routes 子命令可用。**API 优先**：尝试控制 API（`http://127.0.0.1:<port>/api/v1`，非本机绑定用 host；带 apiToken）；若可达则通过 API 增删查（保证热更新）；不可达时直接使用 `ProxyRouteRepository` + 临时 DB（`<dataDir>/devdock.db`）并提示“服务未运行，路由已保存，启动后生效”。`routes add` 参数：`--name <name>`（必填？可默认生成 `route-<short>`；建议必填）、`--prefix <prefix>` 默认 `/`、`--host <host>` 可选、`--upstream <url...>`（可重复，或 `--upstream` 逗号分隔? 用 repeatable `--upstream`）、`--strip-prefix`、`--no-health-check`、`--no-remove-unhealthy`、`--header "Name: value"` repeatable? 可选；--json 输出可选。校验用 shared schema + core `assertUpstreamAllowed`（API 会做，本地回退也要做）。`routes remove <id|name>` 支持 id 或 name。`routes list` 表格：id/name/host/prefix/upstreams/strip/health enabled + runtime health（API 返回）；API 不在时显示 DB 路由。`--json` 可选。
  - `index [--watch]`：API 优先：若运行中，POST `/api/v1/docs/reindex`（--watch 时若服务已在监听则提示已由 server watch，保持前台直到 SIGINT 或直接运行本地 watch；简单：--watch 始终本地启动 `DocIndexer.startWatching()`，先 reindex；非 watch 时优先 API，失败本地 DB+indexer 直接索引）；打印 indexed/unchanged/removed/errors；--watch 持续运行至 SIGINT，捕获信号退出 0。测试参数/逻辑（可少）。
  - `open [target]`：target `web`(默认) 或 `gitea`；根据配置/端点打开 URL（跨平台：`start` on win32、`open` on darwin、`xdg-open` on linux；Windows `cmd /c start` via execFile? 用 spawn 参数数组；测试 mock opener；`DEVDOCK_NO_OPEN=1` 可打印 URL 不打开）。若服务未运行仍可打印 Gitea URL；`open` 失败给可操作提示非 0。
  - 可加 `doctor`（非必需，检查环境）利 tests/README；但不要加太多范围。`version` 由 commander。
- UI 模块：封装 clack 或 chalk/picocolors 表格/颜色；禁止 console.log（ESLint no-console）；CLI 输出用 `process.stdout.write`/`ui.*`（console 禁用范围针对所有源码；使用 process.stdout.write）。spinner 输出到 stderr 避免污染 --json。敏感字段绝不打印/日志（admin password 仅在 init 成功时一次；runner token 不打印）。错误堆栈仅在 `DEVDOCK_DEBUG=1` 显示，否则简洁中文。
- 测试：commander 参数解析/纯逻辑（`buildProgram` 导出便于测试；避免 index.ts 直接执行副作用，或 `if (isMain)` guard；测试 `--help` 可运行 via spawn `tsx`? 不要求交互测试）；wizard 纯逻辑单测；端口建议；routes API 优先/回退；exit code 语义（可单测 runner 函数）。确保 `pnpm devdock --help`、`pnpm devdock init --help`、`pnpm devdock routes --help` 正常；根脚本 `devdock` 调 `tsx apps/cli/src/index.ts`。

## 6. Web 契约（web 工作流）

- React 19 + Vite 6 + React Router 7 + TanStack Query 5 + TypeScript strict。轻量 CSS（手写，无 Tailwind 依赖），中文界面、响应式移动端、简洁美观；可用自定义 CSS 变量/浅色主题/适当深色？保持统一。依赖：react、react-dom、react-router-dom、@tanstack/react-query；devDeps：vite@6、@vitejs/plugin-react@4、typescript、vitest、jsdom、@testing-library/react 可选、@types/react、@types/react-dom、@types/node；不引入大 UI 库（可不用）。ESLint hooks 已配置。
- 路由（BrowserRouter，Vite base '/'）：
  - `/` 文档库：列表 + 搜索框（防抖 250ms，输入为空显示全部文档；非空调用 `/api/v1/search` 显示高亮 snippet；空查询时不请求搜索）；分类 tabs（全部 + 5 类，带计数来自 stats）；目录/标签过滤（来自 stats facets；可清除）；分页；卡片显示标题、摘要、分类 badge、tags、日期、目录；点击进入 `/docs/<docId>`（docId 含 `/` 和中文：用 `encodeDocURI` 分段编码；React Router 用 `useParams()['*']` 或 location 解码；请求 API 前确保每段 encoded）。移动端单列，桌面侧栏/网格。
  - `/docs/*` 文档详情：调用 `/api/v1/docs/<encoded id>`；渲染 `dangerouslySetInnerHTML` 仅使用服务端已清洗 HTML；TOC 侧栏（点击滚动/锚点）、标题、元信息（分类/tags/日期/路径/字数/更新时间）；返回链接；支持 hash 锚点滚动；处理 404/加载/错误；TOC 移动端折叠或顶部。HTML 内链接 `.md` 已被服务端重写为 `/docs/...`，React Router 拦截；内部锚点 `#` 保持；外链新窗口由 sanitize 设置的 target/rel 处理；滚动到顶部/锚点。
  - `/routes` 代理路由管理：列表（名称、host、prefix、upstreams 轮询、stripPrefix、健康状态点：每个 upstream healthy/unhealthy/unknown + 延迟/最近检查/错误）、新增/编辑 modal 或表单（name, host 可空, prefix, upstreams 多行/动态列表, stripPrefix, custom headers key/value, healthCheck enabled/path/interval/timeout/failThreshold/recoverThreshold/removeUnhealthy, enabled）、删除确认；创建/更新/删除后 invalidate `['proxy-routes']`；显示 gateway 地址与提示 host 路由用 hostname；表单客户端校验（可复用 shared zod 的 `proxyRouteCreateSchema` 吗？shared 引入 zod 会进 bundle；可 import，但保持 bundle 小；或做基本校验后交给 API）；展示 API 错误。SSRF 报错显示。
  - `/services` 服务状态：调用 `/api/v1/docker/status`（轮询 5s，页面可见时）；环境状态（Docker/daemon/Compose）；Gitea/runner 容器状态卡（state/health/status）；打开 Gitea 链接、网关/控制台地址；按钮启动（up）、重启、停止（down，二次确认）；最近日志片段（调用 logs?service=gitea&tail=60，可选择 gitea/runner；刷新/自动）；操作中 loading、错误展示；操作后 invalidate status/logs/docs stats 等。Docker 不可用时优雅提示中文，不崩溃。
  - `/settings` 或 `/status` 索引状态与重建：显示 docs stats（文档数、标签数、目录、分类、根目录、DB 大小、FTS 方案 trigram/LIKE 回退、上次索引时间、errors 列表）、watcher 状态；重建按钮 POST reindex → invalidate docs/stats/search；可在 `/` 侧栏显示最近索引。要求 "索引状态与重建按钮"；独立 `/index` 页面或 `/settings`；导航包含。建议 `/index`。
  - 导航栏/侧栏：品牌 devdock、文档库、代理路由、服务、索引；移动端底部/顶部导航；右上角 API 连接状态/可选 apiToken 设置。
  - API client (`src/lib/api.ts`)：统一 `request<T>` fetch(`/api/v1${path}`)，带 `x-api-token`（localStorage `devdock.apiToken`，若配置；支持用户从设置输入）；解析 `{error:{message,code}}` 抛 ApiError；404 处理；TanStack Query hooks in `src/api/` 或 lib；Vite dev proxy `/api` -> `http://127.0.0.1:3001`（可 env `VITE_API_PROXY_TARGET`；注意 `/api/docs` 也是服务端）。`vite.config.ts`: server.port 5173, proxy `/api`; build outDir default `dist`, `emptyOutDir`; test environment jsdom for component tests.
  - 样式：自写 CSS（`src/styles.css` 或 css modules），设计现代、易读；使用代码高亮 class 样式（highlight.js 主题可自定义 `.hljs-*` 颜色，或 import `highlight.js/styles/github-dark.css`? 会与自定义主题；手写主要 token 颜色或从 highlight.js 包导入 CSS 到 main.tsx，需确保 Vite 构建）。markdown 样式（表格、blockquote、代码块、图片 max-width、任务列表）；`mark` 高亮；sanitized HTML 的 anchor 链接。无需图片资源；可用文字/emoji 图标（无外部网络依赖；不加载网络字体，使用系统字体栈）。
  - 测试：至少纯函数测试（编码 docId、API URL 构造、搜索防抖/错误解析等）或组件 smoke test（jsdom + testing-library）；`pnpm -r test` 要过。不做 E2E 浏览器自动化；lead 会实际启动验证。
  - 构建输出 `apps/web/dist/index.html` + assets，server 托管。Vite base '/'。React Router BrowserRouter，server fallback 已处理。

## 7. docs 契约（docs 工作流）

- `README.md`（中文，详实）：功能简介；架构图（mermaid）+ 目录说明；前置条件（Node >=20 推荐 22 LTS、pnpm >=9、Docker Engine + Compose v2 及权限；本机实测版本 Node 26.15.1/pnpm 12.30.1/Docker 29.10.2/Compose 5.8.1 可写但注明按当前环境）；3 步快速开始（`pnpm install` → `pnpm devdock init` → 打开 `http://localhost:3001`）；完整命令表（init/serve/up/down/restart/status/logs/routes/index/open；参数）；配置项说明（参考 `docs/engineering-contract.md` 与 shared config；默认端口 3001/8080/3000/2222；默认路径 ~/.config/devdock/config.yaml、数据目录 ~/.devdock、DB、日志）；数据目录结构；代理匹配/SSRF/健康检查/WS/SSE/请求体限制说明；文档库/分类/frontmatter/示例/相对链接/资源安全/XSS；FTS5 trigram 方案、中文限制（≥3 字；<3 字 LIKE 回退，5000 扫描上限；粘贴/标点注意事项）、权重、snippet 安全；CLI 与 server 多进程策略（各自连接 WAL+busy_timeout；CLI 优先 API；server watcher；不要同时大量写）；Docker 部署、ROOT_URL 三种模式（path 默认 /gitea，subdomain `gitea.localhost:8080`，direct）、管理员、runner token（自动生成/粘贴）、docker.sock 安全警告、异常与清理；常见问题（Docker socket 权限、Windows/WSL 路径、端口冲突、502/504 排查、Web 未构建、runner 未上线）；开发/测试说明（命令、真实运行的验证结果由 lead 填最终数字；可先留 "验证结果" 章节占位并在最后更新）；安全边界与明确不做的范围（多用户/OAuth、多租户、K8s、ACME、镜像仓库、Git 镜像同步、语义搜索、Windows 服务；TLS cert/key 预留/支持，ACME 不做）；已知限制与下一步。
- 示例文档 `docs/sample/**`：至少覆盖 4 大类（research / course / literature / books 目录或中文目录名；类别可由 `categoryFromPath` 推断；为 UI 显示分类，建议目录：`research/project-alpha.md`、`courses/...` 或 `course/...`、`literature/...`、`books/...`；注意按契约目录名 `research`、`course`、`literature`、`book` 识别最稳）。共约 8-12 篇中文 Markdown，带 frontmatter（title/tags/date/category/description），GFM 表格/任务列表/代码块/引用/链接；至少 2 篇互链（相对 .md）与图片引用；放一张本地小图片（可 SVG 或 PNG? 资源安全；生成简单 SVG 图片会被允许；避免恶意）到 `docs/sample/assets/`；一个科研项目文档含进度/参考文献/IDEA；课程笔记；文献卡片；图书章节；一篇含 XSS 测试文本? 不要放真正危险文件；测试在单测中覆盖。避免 frontmatter 无效。示例日期使用 2026 年。
- `docs/guide/*.md` 或 `docs/` 下的中文用户文档（安装、配置、代理、搜索、Docker、故障排查、安全）；不要与 sample 混淆；`docs/` 根 README 可选索引。示例文档自身不包含无效 frontmatter，以免索引错误。
- `.env.example`：server 环境变量注释（DEVDOCK_CONFIG、DEVDOCK_HOST/PORT、GATEWAY、API_TOKEN、WEB_DIST_DIR、LOG_FILE、LOG_LEVEL、COMPOSE_PROJECT 等；不含真实秘密）。
- `Dockerfile`（可选但建议）：部署 server + 托管 web；多阶段构建 Node 22（但 better-sqlite3 12 支持 Node 22；构建/运行）；使用 corepack pnpm@12? `node:22-bookworm-slim`, `corepack enable`; install, build; run `node apps/server/dist/server.js`；根目录/配置卷说明；不要破坏本地环境，不要在此阶段实际构建镜像除非 lead 要求。注意 pnpm 12 需要 Node? Node 22 可。Dockerfile optional; if uncertain skip or keep simple.
- `scripts/e2e-docker.mjs`/`.ts`（可选）：使用独立配置/数据目录与 `DEVDOCK_COMPOSE_PROJECT=devdock-e2e`（测试前确保不干扰 local-workbench），真实启动 Gitea/runner、创建路由、经网关验证 `/gitea/api/healthz`、清理。**不要直接运行会动到已有容器**；lead 会运行真实 e2e。
- 文档完成后实际验证 README 中的命令与路径存在；最终验证章节留待 lead 更新（可 mark TODO；lead 会补真实输出）。

## 8. 最终验收命令（lead 执行）

在 WSL 工作区：`pnpm install`、`pnpm -r typecheck`、`pnpm -r lint`、`pnpm -r test`、`pnpm -r build`；真实启动 `serve`/`init`、文档索引、搜索、代理 HTTP/WS、Docker 部署（如可行）。各工作流完成时至少运行自己范围的 typecheck/lint/test/build，并报告真实结果与遗留。

## 9. 现有环境提醒

- 本机已有 `local-workbench-*` 容器（不要 stop/rm/inspect 修改）；它们占用 2222 等；devdock e2e 使用独立端口（如 Gitea Web 13000、SSH 12222、控制 13001、网关 18080）和 `DEVDOCK_COMPOSE_PROJECT=devdock-e2e`。
- 真实 Gitea 镜像本地已有 `gitea/gitea:1.26`、`gitea/act_runner:latest`；e2e 尽量用这些 tag 避免拉取。
- bash 命令由 Windows pwsh 调用 WSL 时，建议用 base64 脚本包装（引号安全）；文件编辑用 workspace 工具即可。所有 pnpm/node 命令在 WSL 内执行。
