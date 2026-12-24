# AGENTS.md — sciwork 项目协作指南

> 给在本仓库工作的 AI / 人类协作者。先读本文件；需要拆分并行任务时读
> [`.agent/README.md`](.agent/README.md)，再按角色使用 `.agent/agents/*.md`。
>
> 写入时状态（2026-12-23）：当前分支 `feat/repo-sidebar-md-files`（基线 `main` = `badb1de`，含已合并的
> 仓库分类/标签改造 PR #3）；版本仍 **0.10.0**；已完成仓库分类/标签改造（SQLite schema **v3**、
> MCP **31** 工具、56 files / 682 tests、smoke **21** checks）；当前分支新增仓库详情右侧目录树展示
> Markdown 文件。以实际 `git log` / `package.json` 为准，状态会继续演进。

---

## 1. 项目是什么

**sciwork** 是单用户、本地优先、也可直接服务器部署的文档库 + 热更新反向代理 + 网关工作台，
v0.9.0 起为**单应用**（一个 Node 服务进程 + 一份 React 静态前端 + 一份共享契约），v0.10.0 起
所有标识统一为 `sciwork`。

核心能力：

- **文档库**：从 GitHub / Gitea 仓库导入 `docs` 文件夹（服务端 `git sparse-checkout`）；SQLite
  - Drizzle + FTS5 trigram 中文全文搜索（短词 LIKE 回退）；Markdown + frontmatter + sanitize；
    KaTeX 数学公式（服务端渲染 HTML/MathML，字体本地打包）；Mermaid mindmap 思维导图
    （`mermaid`/`mindmap`/`mindmp` 围栏，服务端输出转义源码占位、客户端按需严格安全渲染）；
    Callout 折叠引用；仓库卡片/文件夹树、全局仓库分类字典、按仓库隔离的自定义标签字典与多选标签筛选。
- **反向代理网关**：默认 `0.0.0.0:80`；动态路由（prefix/host、上游池、stripPrefix、自定义头、
  健康探测、热更新、SSE/WebSocket）；SSRF 防护白名单；手动添加路由，**不自动创建任何用户路由**。
- **工作台与门户**：`/sciwork/` 是内置工作台（去前缀反代到控制端），`/` 是服务端渲染导航门户
  （无 JS/外链、One Light/Dark、Gitea 式卡片）；根路由（`/` 用户路由/host 路由）存在时优先于门户。
- **MCP 服务**：网关 `:80/mcp`（与 `/mcp/`）提供官方 SDK 的 Streamable HTTP（stateless、JSON
  响应）；**31 个工具**（含仓库分类/标签/历史管理）；与 HTTP API 共用同一组 feature service 实例。
- **API 令牌**：`server.apiToken` 保护除 `/api/v1/health` 外的管理 API（含 `/mcp`）；未配置 token
  时仅本机回环可用。
- **部署**：主推**方式一：服务器直接运行 Node 进程**（`node dist/server/index.js`，systemd）；
  Docker 为可选，仓库根 `Dockerfile` 只构建 sciwork 单应用镜像（**不再有 Docker Compose、
  Gitea 容器、act_runner 或任何 runner 的 Docker 配置**）。

**没有**：CLI（v0.9.0 删除）、pnpm workspace（v0.9.0 删除）、`apps/`、`packages/`、`dockers/`、
旧标识的环境变量/路径/兼容别名（v0.10.0 统一）。

---

## 2. 目录地图

```text
sciwork/
├── src/
│   ├── server/                 # 单 Node 服务端（Fastify + 网关 + MCP）
│   │   ├── index.ts            # 唯一进程入口：配置/日志/依赖/监听/优雅退出
│   │   ├── app.ts              # 控制端 Fastify 应用（API/静态 SPA/文档）
│   │   ├── routes.ts           # /api/v1 路由注册、health、注册顺序
│   │   ├── feature-services.ts # createFeatureServices：HTTP 与 MCP 共用实例
│   │   ├── dependencies.ts     # config/db/indexer/repos/search/proxy 装配
│   │   ├── modules/docs/       # docs.service/repository/search/repos/controller/routes/schema
│   │   ├── modules/proxy/      # proxy.service/repository/controller/routes/schema
│   │   ├── gateway/            # 门户、工作台转发、代理、WS、headers、错误映射
│   │   ├── mcp/                # auth/transport/index/tools/{docs,proxy,system}
│   │   ├── core/               # 原 packages/core：config/db/indexing/markdown/proxy/repos/search/errors
│   │   ├── config/             # 服务端环境变量解析
│   │   ├── middlewares/        # local-only-guard、错误/404/request-context
│   │   ├── lib/                # web 静态目录、logger、workbench、openapi、request-id 等
│   │   └── types/              # AppDeps、GatewayDeps 等结构类型
│   ├── client/                 # React 19 + Vite 6 前端（静态构建）
│   │   ├── index.html、main.tsx、app.tsx
│   │   ├── pages/ components/ hooks/ api/ lib/
│   │   ├── public/theme-boot.js
│   │   └── styles.css、theme.css
│   └── shared/                 # api/config/constants/doc/proxy/repo/search 等 zod 契约
├── tests/
│   ├── server/                 # 原 apps/server 测试
│   │   ├── core/               # 原 packages/core 测试
│   │   └── shared/             # 原 packages/shared 测试
│   ├── client/                 # 原 apps/web 测试（jsdom）
│   └── e2e/smoke.mjs           # 对已启动实例的黑盒 smoke（21 checks，含 MCP 与 taxonomy）
├── scripts/
│   ├── init-config.mjs         # 方式一唯一配置初始化入口（不启动/不构建）
│   └── check-docs.mjs          # 文档链接/示例自检
├── Dockerfile / .dockerignore  # 可选：根目录单应用镜像
├── dist/                       # 构建产物，不提交
│   ├── server/index.js         # tsup 产物
│   └── public/                 # Vite 产物（index.html、assets、theme-boot.js、KaTeX 字体）
├── docs/                       # 01-指南 8 篇 + 02-文档示例 5 篇（含 assets）
├── README.md、CHANGELOG.md、AGENTS.md、.agent/
├── package.json、pnpm-lock.yaml
├── tsconfig.base.json / tsconfig.server.json / tsconfig.client.json / tsconfig.json
├── tsup.config.ts / vite.config.ts / vitest.config.ts / eslint.config.js
```

别名：`@server/*` → `src/server/*`，`@shared/*` → `src/shared/*`，`@client/*` → `src/client/*`；
在 tsx（根 `tsconfig.json` 仅用于读取 paths）、tsc、tsup、Vite、Vitest 中一致解析。
**server/client 类型检查分开**：`tsconfig.server.json`（Node + server/tests/server）与
`tsconfig.client.json`（DOM/JSX + client/shared/tests/client）。

---

## 3. 关键契约（改动前先读代码）

### 3.1 进程与端口

- 一个 Node 进程同时监听：控制端 `server.host:server.port`（默认 `127.0.0.1:3001`）与网关
  `server.gatewayHost:server.gatewayPort`（默认 `0.0.0.0:80`）；网关由独立 Fastify 实例提供，
  与控制端同进程。
- 启动：`src/server/index.ts` 组装 deps → 初始化索引/registry → `buildApp`（控制端）与
  `buildGateway`（网关）→ 监听 → 优雅关闭（SIGINT/SIGTERM 关闭 gateway/app/registry/DB）。
- 静态 Web：`dist/server/index.js` → `dist/public/`；开发 `src/server/index.ts` 也找
  `dist/public/`；`SCIWORK_WEB_DIST_DIR` 可覆盖；不依赖固定 cwd。Vite `base: './'`，服务器按
  请求注入 `<base href="/">` 或 `<base href="/sciwork/">`。
- 构建：`tsup` 入口 `src/server/index.ts` → `dist/server/index.js`（ESM、node20、sourcemap、
  external 第三方依赖，内联 `@server/@shared`）；`vite build` root `src/client` → `dist/public`
  （`emptyOutDir` 只清 `dist/public`；tsup `clean` 只清 `dist/server`）；构建顺序
  `pnpm build:server && pnpm build:client`。根 `dist` 已 gitignore。

### 3.2 HTTP API 与路由顺序

- 全部业务 API 在 `/api/v1`：`/health`、`/docs`、`/docs/stats`、`/docs/reindex`、`/docs/repo-categories`
  （GET/POST）、`/docs/repo-categories/:id`（PATCH/DELETE）、`/docs/repo-categories/:id/restore`（POST）、
  `/docs/taxonomy/history`、`/docs/repos`（GET 支持 `?category=` / POST）、`/docs/repos/discover`、
  `/docs/repos/:name`（GET/PATCH/DELETE）、`/docs/repos/:name/sync`（POST）、`/docs/repos/:name/tags`
  （GET/POST）、`/docs/repos/:name/tags/:id`（PATCH/DELETE）、`/docs/repos/:name/tags/:id/restore`、
  `/docs/repos/:name/tags/discover`、`/docs/repos/:name/tags/import`、`/docs/*`（详情）、`/assets/*`、
  `/search`、`/proxy/routes`（GET/POST）、`/proxy/routes/:id`（GET/PUT/DELETE）、`/proxy/whitelist`；
  `/api/docs` 为 Swagger UI。
- **注册顺序**：`/docs/repo-categories*`、`/docs/taxonomy/history` 与 `/docs/repos*` 必须在 `/docs/*`
  通配前注册；`modules/docs/docs.routes.ts` 的 `registerDocsRoutes` 固定按 taxonomy+repos → docs → search
  注册。不要破坏这个顺序。
- 错误统一信封 `{error:{code,message,details?,requestId}}`；错误处理/限流/鉴权中间件在
  `src/server/middlewares/`；`local-only-guard` 规则：
  - 配置 `server.apiToken` 时，除 `/api/v1/health` 外都需要 `x-api-token` 或
    `Authorization: Bearer`（**本机直连也要**）；
  - 未配置 token 时只允许回环访问（远程 403）。
- 网关静态路由（门户/工作台/MCP）必须在动态代理 `/' '/*'` **之前**注册；WebSocket upgrade
  由 `gateway/websocket.ts` 处理（`/mcp`、`/mcp/` 的 upgrade 直接拒绝 405）。

### 3.3 网关、门户、工作台

- 根 `/`：存在匹配的根路由（`prefix:'/'` 或 host 根路由）时走用户路由；否则返回服务端渲染门户
  （无脚本/无外链、CSP、严格转义；列内置工作台 + 已启用用户路由 + 健康摘要，不暴露 upstream）；
  已禁用/保留前缀路由不显示。
- 内置工作台：`server.workbenchPath` 默认 `/sciwork`；`/sciwork` → 308 `/sciwork/`；
  `/sciwork/*` 去前缀转发到控制端；设置 `x-sciwork-workbench-path` 头；HTML 注入 base。
  文档 HTML 的 `href="/docs/"`、`src="/api/v1/assets/"` 按网关头加 `/sciwork` 前缀（直连保持
  `/`，不写回 DB）。
- 代理请求：剥逐跳头；`X-Forwarded-For/Proto/Host`；**保留客户端原始 `Host` 给用户路由 upstream**
  （HTTP 与 WebSocket；缺省回退 upstream authority）——这是最新 `7bd184c` 为 Gitea CSRF/Origin
  校验做的改动，改 header 逻辑前先读 `gateway/headers.ts` 和测试。路由自定义头不能覆盖保留头。
- 保留前缀：`/sciwork` 子树与 `/mcp`、`/mcp/*` 不允许用户路由（`ROUTE_PREFIX_RESERVED` 400）；
  `/sciwork-extra`、`/mcp-extra`、`/`（根路由）允许。ProxyService 创建/更新都会校验；门户会用
  `isReservedProxyPrefix` 隐藏旧保留路由。
- 健康探测/SSRF：`core/proxy`、`upstream-policy`、`health-probe`；测试覆盖 metadata IP 拒绝、
  路径穿越、WS/SSE、响应头等；不要绕过 policy 做“方便”的直连。

### 3.4 MCP（`/mcp`）

- 只挂网关 `:80/mcp` 与 `/mcp/`；控制端 3001 没有 `/mcp`。必须用 POST JSON-RPC；GET 等非 POST
  返回 405；独立读取 raw JSON body（上限 1 MiB，不改网关全局 wildcard parser）；不经过动态代理。
- 官方 `@modelcontextprotocol/sdk` **1.32.3**（low-level `Server` + `StreamableHTTPServerTransport`，
  `sessionIdGenerator: undefined`、`enableJsonResponse: true`、stateless）；每个 POST 新建
  Server+transport 并在 finally 关闭；支持 `initialize`、`notifications/initialized`、`tools/list`、
  `tools/call`、`ping`。无 session/GET SSE。
- 鉴权在 `mcp/auth.ts`：配置 `server.apiToken` 时缺/错 token → 401 `-32001`（+`WWW-Authenticate:
Bearer`）；未配置 token 时仅回环允许、远程 403 `-32003`；SHA-256 digest + `timingSafeEqual`。
- **31 个工具**（精确名称）：文档/搜索 10 个 `search_docs`、`list_docs`、`get_doc`、`get_doc_stats`、
  `reindex_docs`、`list_doc_repos`、`discover_doc_repo`、`add_doc_repo`、`sync_doc_repo`、`remove_doc_repo`；
  仓库分类/标签/历史 14 个 `list_repo_categories`、`create_repo_category`、`update_repo_category`、
  `delete_repo_category`、`restore_repo_category`、`set_repo_category`、`list_repo_tags`、`create_repo_tag`、
  `update_repo_tag`、`delete_repo_tag`、`restore_repo_tag`、`discover_repo_tags`、`import_repo_tags`、
  `list_taxonomy_history`；代理 6 个 `list_proxy_routes`、`get_proxy_route`、`create_proxy_route`、
  `update_proxy_route`、`delete_proxy_route`、`get_proxy_whitelist`；系统 1 个 `get_status`。
  入参由 `src/shared` zod schema 校验并转 JSON Schema；`update_proxy_route` 入参 `{id, route}`；
  `search_docs` **没有 folder**（用 `directory`），`search_docs`/`list_docs` 用 `tag`/`tags`（AND）而
  无 `category`；`list_doc_repos` 支持 `category`（仓库分类 slug）；`get_status` 返回
  `{status,name,version,uptimeSeconds,timestamp,docs:DocStats,proxy:{gateway,routeCount}}`。
- 工具成功 `{content:[{type:'text',text:JSON}], structuredContent?}`；未知工具/参数/业务错误
  `isError:true`；错误文本脱敏（不泄漏堆栈/token/内部路径；保留 `/mcp`、`/gitea` 等路由前缀）。
- HTTP 与 MCP 共用 `createFeatureServices(deps)` 返回的 **同一组** `{docs,repos,search,proxy}`；
  `src/server/index.ts` 创建一次，传给 `buildApp` 与 `buildGateway`；MCP 不内部 HTTP 调 `/api/v1`。

### 3.5 配置、默认值、标识（当前，v0.10.0 起）

| 类别         | 当前值                                                                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 包/应用名    | `sciwork`；`APP_NAME=sciwork`；版本 `0.10.0`                                                                                                                                                                                     |
| 环境变量     | `SCIWORK_CONFIG`、`SCIWORK_HOST`、`SCIWORK_PORT`、`SCIWORK_GATEWAY_HOST`、`SCIWORK_GATEWAY_PORT`、`SCIWORK_WORKBENCH_PATH`、`SCIWORK_LOG_LEVEL`、`SCIWORK_API_TOKEN`、`SCIWORK_WEB_DIST_DIR`、`SCIWORK_LOG_FILE`（旧前缀不读取） |
| 默认配置     | `~/.config/sciwork/config.yaml`                                                                                                                                                                                                  |
| 默认数据目录 | `~/.sciwork`                                                                                                                                                                                                                     |
| SQLite / pid | `sciwork.db` / `sciwork.pid`（CLI 已删除；pid 仅历史/脚本约定）                                                                                                                                                                  |
| 默认工作台   | `server.workbenchPath=/sciwork`（保留前缀 `/sciwork` 子树）                                                                                                                                                                      |
| 网关内部头   | `x-sciwork-workbench-path`                                                                                                                                                                                                       |
| 日志 service | `sciwork-server`                                                                                                                                                                                                                 |
| 浏览器键     | `sciwork.apiToken`、`sciwork.theme`、`sciwork:auth-required`                                                                                                                                                                     |
| 其他         | 网关主端口 80（省略端口）；控制端 3001；MCP `/mcp`；SSE/WS 经网关；API token 32 字符（24 random bytes base64url）                                                                                                                |

- 配置 schema 在 `src/shared/config.ts`（`version:1`、`dataDir`、`docs`、`server`、`gateway`、
  `security`）；`core/config` 负责 load/parse/save/paths；旧配置/旧数据需手工迁移（v0.10.0 为
  **破坏性标识统一**，不自动读取旧前缀/旧默认路径/旧 DB 名/旧工作台路径/旧 localStorage 键）。
- **数据 schema v3（仓库分类/标签改造）**：`repo_categories`（全局仓库分类，默认种子 `research` 科研仓库/
  `software` 软件仓库/`course` 课程笔记仓库，仓库单选可空、软删/恢复、历史事件）、`repo_tags`（按仓库
  隔离标签定义，软删墓碑不自动复活）、`taxonomy_events`（审计历史）；`doc_repos` 增 `category_id` 与
  `auto_register_tags`（仅导入时选择，默认 true，sync 自动登记新标签）；`docs` 移除 `category`、增
  `raw_tags`。文档标签只来自 Markdown frontmatter 且不提供修改归属的接口；未定义标签忽略（或按仓库
  开关自动登记）；标签创建/改名/软删/恢复/导入触发 `refreshRepoDocsTags`。旧文档 `category`/枚举/别名/
  路径推断全部删除；旧分类分布迁移为 `legacy_doc_categories` 历史事件，旧 `docs.tags` 转为各仓库
  active `repo_tags`。查询过滤：`/docs` 与 `/search` 用 `tag`/`tags`（多选 AND，逗号或重复参数）
  无 `category`；`/docs/repos?category=<slug>` 按仓库分类过滤；`DocStats` 无 `byCategory`。
- `scripts/init-config.mjs`（**唯一 init 入口**；无 CLI/daemon/status 功能）：`node
scripts/init-config.mjs [--config --data-dir --host --port --gateway-host --gateway-port
--workbench-path --force --help]`，也支持 `SCIWORK_CONFIG`；默认 `~/.config/sciwork/config.yaml`、
  `~/.sciwork`、127.0.0.1:3001、0.0.0.0:80、`/sciwork`；32 字符随机 token（或 `SCIWORK_API_TOKEN`）
  写入 0600；token 仅首次生成时打印；已有 token 默认不覆盖/不重印（先校验参数），`--force`
  轮换 token 并保留其它字段；已有无 token 补写；原子写入；不启动服务/不构建。
- 默认文档仓库来源：仅 GitHub / Gitea 仓库（由用户通过 Web/HTTP/MCP 添加）；`docs` 表与
  `doc_repos` 表 schema 从 v0.4 起延续。

---

## 4. 常用命令

```bash
# 依赖（packageManager 固定 pnpm@10.18.0；无 pnpm-workspace.yaml，靠 root package.json 的
# pnpm.onlyBuiltDependencies 允许 better-sqlite3/esbuild 构建）
pnpm install --frozen-lockfile

# 开发
pnpm dev                # tsx watch src/server/index.ts（同时控制端+网关）
pnpm dev:web            # Vite（5173，/api 代理到 127.0.0.1:3001）

# 配置（方式一）
node scripts/init-config.mjs [--config ... --data-dir ... --host ... --port ... --gateway-host ... --gateway-port ...]

# 构建 / 生产启动
pnpm build              # = build:server (tsup) && build:client (vite)
node dist/server/index.js    # 或 SCIWORK_CONFIG=/path/config.yaml node dist/server/index.js
pnpm start

# 质量门槛（最终提交前全部跑）
pnpm typecheck          # tsc server + client 两个 config
pnpm lint               # eslint . --max-warnings=0 --ignore-pattern src/client/public/theme-boot.js
pnpm test               # vitest 三 project：server（35 files/481 tests，含 core 18/310、shared 1/17）、client（20/184）→ 56 files / 682 tests
pnpm build
pnpm exec prettier --check .
node scripts/check-docs.mjs
```

- 黑盒 smoke（需已启动实例 + 本地 git 仓库 fixture；见 `tests/e2e/smoke.mjs` 头部）：
  `E2E_CONTROL_URL`、`E2E_GATEWAY_URL`、`E2E_API_TOKEN`、`E2E_REPO_URL`、`E2E_REPO_FOLDER`；当前
  **21 checks**（含 MCP 31 工具、仓库分类/标签/历史与 refresh）。用独立端口/临时数据。
- `pnpm test` 的 server project 含 `tests/server/core`（18/309）、`tests/server/shared`（1/17）、
  MCP（17）、init-config（8）、taxonomy API（9）；`tests/server/server-dist.test.ts` 依赖已构建的 `dist/server/index.js`
  ——**改完代码先 `pnpm build` 再跑全量测试**，否则会读到旧 dist 误报。`start` 不构建。
- `pnpm test` 可能因机器负载偶发端口/超时抖动；测试使用随机端口与独立 fork，`waitForHealth` 只接受
  符合 health 契约的 200 响应；出现失败先看具体 `tests/server/server-dist` 或并发端口占用。
- 增加/修改测试时保持数量与断言（不要删除测试绕过失败）；改文档保持 `check-docs` 0 errors/0 warnings。

---

## 5. 部署方式

### 5.1 方式一（主推）：服务器直接运行 Node

```bash
pnpm install --frozen-lockfile
node scripts/init-config.mjs        # 生成 ~/.config/sciwork/config.yaml（0600）与 token
pnpm build
node dist/server/index.js           # systemd 示例见 README
```

- systemd：`ExecStart=/usr/bin/node /path/to/sciwork/dist/server/index.js`（不要用 tsx 源码入口）；
  `WorkingDirectory` 仓库根；`Environment=SCIWORK_CONFIG=...`、`NODE_ENV=production`；`CapabilityBoundingSet=CAP_NET_BIND_SERVICE`
  或以 root 绑定 80；`ProtectSystem=strict`、`ReadWritePaths=<dataDir>`；日志走 journald 或
  `SCIWORK_LOG_FILE`。完整示例在 README「systemd」章节。
- 默认控制 API 仅 `127.0.0.1:3001`；网关 `0.0.0.0:80` 对外。HTTPS 由 Caddy/Nginx 终止或
  `server.tls` 配置；反代保留 `Host`/`X-Forwarded-*`，不要剥 `/mcp`、`/sciwork`、`/gitea`。
- 手动加 `/gitea` 路由：Web `/routes` 或带 token 的 `POST /api/v1/proxy/routes`；Gitea 的
  `ROOT_URL` 必须是带 `/gitea/` 的对外地址；Gitea 1.26 设置
  `GITEA__server__PUBLIC_URL_DETECTION=never` 可避免 `appUrl` 被上游 Host 带偏（Docker 示例曾用，
  现在 Gitea 为外部服务）。`7bd184c` 起网关保留客户端 `Host`，Gitea CSRF/Origin 校验更正常。

### 5.2 Docker（可选，仅根 `Dockerfile` 单应用镜像）

- 根 `Dockerfile`（多阶段，`node:22-alpine`、pnpm 10.18.0、`pnpm install --frozen-lockfile` →
  `pnpm build` → 生产依赖安装）；runtime `node dist/server/index.js`；`SCIWORK_CONFIG=/config/sciwork.yaml`；
  `VOLUME ["/config","/data"]`；`EXPOSE 80 3001`；`.dockerignore` 排除 node_modules/dist/tests/docs/
  scripts/本地数据。
- 用法：宿主机 `mkdir -p ./sciwork-config ./sciwork-data`；`node scripts/init-config.mjs --config
./sciwork-config/sciwork.yaml --data-dir /data --host 0.0.0.0 --port 3001 --gateway-host 0.0.0.0
--gateway-port 80`；`docker build -t sciwork:local .`；`docker run -d --name sciwork -p 80:80 -p
127.0.0.1:3001:3001 -v "$PWD/sciwork-config:/config" -v "$PWD/sciwork-data:/data" sciwork:local`。
- **不包含 Gitea/runner/Compose/部署脚本**；Gitea 等由用户自行运行并在容器内可达地址（如
  `http://host.docker.internal:3000` / 内网 IP）添加手动路由；镜像内只运行 sciwork。
- v0.9.1 的根 Dockerfile 真实构建/短测（约 405 MB、health 0.9.1、401/200、MCP）为历史基线；
  **v0.10.0 未重新构建/短测 Docker 镜像**（只同步标识）；下次改 Dockerfile/依赖时请重新
  `docker build` 并按 README 的隔离端口方式短测，避免占用本机 80/3001/3000/2223。

### 5.3 域名 / 网络已知事实

- `henize.icu` 根域名当前无 A/AAAA；`www.henize.icu` → `47.95.1.184`，HTTP 返回阿里云
  “Non-compliance ICP Filing” 403；HTTPS 未建立。直接用 `http://47.95.1.184/` 可用；
  要让域名可用需补 DNS A/AAAA、处理 ICP 备案/接入或换境外服务器、放行 80/443、配 TLS。
- 本机 WSL 当前运行过 `node dist/server/index.js`（80/3004；配置 `/root/.config/sciwork/config.yaml`、
  数据 `/root/.sciwork`）；服务不要随便停（若重启：`setsid -f env SCIWORK_CONFIG=... node
dist/server/index.js`；`nohup` 在本环境可能随 shell 退出，需 setsid/tmux）。本机另有与本项目
  无关的旧 Gitea/act_runner 容器及旧 `/root` 下的服务进程占用 3001/8080：
  **不要停/删/改它们**，除非用户明确要求。
- WSL `/mnt/c`（DrvFs）不保留 0600/属主，配置权限在 `/tmp` 或 Linux 原生文件系统验证；真实 Linux
  ext4 上应 0600（父目录 0700）。

---

## 6. 本次会话总结（2026-12-22）

按时间线（详细版本记录见 `CHANGELOG.md`；Git 历史含此前提交）：

1. **v0.7.0**：网关新默认 `0.0.0.0:80`；内置工作台、根 `/` 门户（One Light/Dark、CSP、无 JS）；
   API 令牌（init 生成/网关门禁）；手动路由（不自动建）；`/sciwork` 路径概念由此时的工作台路径
   演进而来（v0.10.0 统一标识）。
2. **仓库/项目更名与历史**：项目从旧名称更名为 `sciwork`；Git 提交历史重写为中文（保留
   `feat:`/`fix:`/`docs:`/`refactor!:` 等标记），旧历史备份在仓库外；v0.7.0 之后的 Docker 多次调整。
3. **v0.8.0**：Docker Compose `sciwork`+Gitea（后于 v0.9.1 全部移除）；CLI 命令名曾统一为 `sciwork`。
4. **v0.9.0（单应用重构，PR #1）**：删除 CLI、pnpm workspace、`apps/`、`packages/`；合并为
   根单 package（`src/server`/`src/client`/`src/shared`、`tests/`）；`tsup` + Vite；`scripts/init-config.mjs`
   替代 init；网关 MCP `/mcp`（官方 SDK 1.32.3、stateless、17 工具、鉴权/保留前缀/错误脱敏）；
   `feature-services` 共用；全部测试迁移（54 files / 643 tests）；pnpm 固定 10.18.0。
5. **v0.9.1**：删除 `dockers/` 与多容器部署脚本；根 `Dockerfile` 单应用（只运行 sciwork，
   **无 Gitea/runner/Compose**）；镜像 405 MB 实测；版本 0.9.1。
6. **v0.10.0（PR #2）**：把残留旧名称全部替换为 `sciwork`（102 个跟踪文件；环境变量/默认路径/
   DB/工作台/headers/浏览器键/代码类型/测试/文档/Dockerfile）；版本 0.10.0；README/docs 加迁移章节；
   旧名在跟踪文件中 0 命中；**数据 schema 不变但需手工迁移旧路径/旧 env**。
7. **会话收尾后的 main**：`947df58` 合并 PR #2；随后 `7bd184c`（用户提交）在 HTTP/WS 代理中保留
   客户端原始 `Host`（供 Gitea CSRF/Origin 校验），改了 `gateway/headers.ts` 与两个测试。
8. **本地数据迁移**：本机 WSL 的旧配置/数据已移动到 `/root/.config/sciwork/config.yaml` 与
   `/root/.sciwork/`，DB 重命名为 `sciwork.db`，`workbenchPath` 改为 `/sciwork`，旧目录备份为
   `/root/sciwork-rename-backup-20261222-224425.tar.gz`（约 20 MB）；当前本地服务为 v0.10.0。
9. **诊断/排障结论**（保留供复用）：
   - 域名 `henize.icu` 根无解析、`www` 被 ICP 403；用 `47.95.1.184` 直连可访问；Gitea 子路径裸页/
     功能失效的根因是 `ROOT_URL` 未带 `/gitea/` 且 `PUBLIC_URL_DETECTION=legacy` 导致资源走 `/assets`；
     修复为带 `/gitea/` 的 ROOT_URL + `PUBLIC_URL_DETECTION=never`（外部 Gitea 配置同理）。
   - 本机 WSL 的 Gitea 曾用旧端口 `ROOT_URL`；新部署统一用根 Dockerfile 或外部 Gitea。
   - 测试/构建事故：旧 dist 会让 `server-dist` 测试失败（先 build）；`waitForHealth` 需校验
     health 契约避免并行测试端口复用误判；全局替换不可把 `pnpm-lock.yaml` 一起改坏（本次曾因此
     重建 lockfile）。
   - 协作者曾误切到 `main` 导致工作区看起来丢失（实际文件仍在）；已恢复并约定**子代理禁止
     git checkout/switch/reset/stash/commit**。

### 当前已知限制 / 未完成项

- **Docker v0.10.0 未重新构建/短测**（只同步 `SCIWORK_CONFIG` 等标识）；v0.9.1 镜像测试为历史基线。
- 版本仍为 `0.10.0`；`7bd184c` 之后未再打 tag（`v0.10.0` tag 在 `c45c001`）。
- 旧名称仅存在于 **Git 历史提交、旧 tag、旧 Release 与历史文档**（工作树/跟踪文件 0 命中）；
  未重写历史。未创建 v0.10.0 GitHub Release。
- 本机既有旧 Gitea/runner 容器、`/root` 下旧服务进程非本项目 Docker 配置；不要擅自处理。
- MCP 使用官方 low-level `Server`（1.32.3 标记 deprecated 但可用）；stateless 无 GET SSE/session；
  未配置 token 的远程 403 由 auth 单测覆盖；1 MiB body（chunked 超限路径自动化未单独覆盖）。
- 本地服务运行进程不归 systemd 管理；若需长期稳定运行请用 systemd 或 tmux/setsid。
- 未做 Windows 原生/macOS/其它容器运行时验证；真实 Linux ext4 权限由部署者 `stat` 核对。
- 工作区外/未跟踪：仓库根有用户构建归档 `sciwork.tar.gz`、`sciwork-host.tar.gz`（各约 86 MB，
  未跟踪）——**不要提交、不要删除**；提交时显式 `git add` 目标文件，避免 `git add -A` 误收。

---

## 7. 协作方式（重要）

- 任务常由 root/lead 拆给子代理并行完成；子代理角色与通用格式见 [`.agent/README.md`](.agent/README.md)。
- **子代理禁止**：`git checkout/switch/reset/stash/commit/push`、改别人写入范围、擅自停/改用户容器或
  数据、打印/提交 token、删除测试绕过失败。只编辑分配范围，完成后报告。
- **Lead 负责**：任务拆分与写入范围划分、最终审阅、跑全量 gates（install/typecheck/lint/test/build/
  Prettier/docs/smoke）、commit（中文提交信息；类型标记保留英文如 `feat:`/`fix:`/`docs:`/
  `refactor!:`）、tag/版本/推送/Release、清理临时文件。历史重写/强推只在用户明确要求时做，并先备份。
- **分支工作流**：用户通常在 GitHub 合并 PR；改动在功能分支提交并推送，不直接改 main（除非用户
  明确要求）。提交信息用中文；`CHANGELOG.md` 只由 lead 维护；版本 bump 要同步 `package.json`、
  `src/shared/constants.ts`、`src/client/lib/app-meta.ts`、相关测试/health/MCP/smoke/docs 示例。
- **所有权建议**：
  - `src/server/**`、`tests/server/**`（非 core）→ server 子代理
  - `src/client/**`、`tests/client/**` → client 子代理
  - `src/server/core/**`、`src/shared/**`、`tests/server/core/**`、`tests/server/shared/**` → core 子代理
  - `Dockerfile`、`.dockerignore`、`scripts/**`、`package.json`、构建配置、`pnpm-lock.yaml` → platform 子代理（与 lead 协调）
  - `README.md`、`docs/**` → docs 子代理
  - 版本/CHANGELOG/tag/release → release 子代理（通常 lead 自己执行）
  - 只读审计 → reviewer 子代理
- 改动后必须给出：改动文件、验证命令与真实输出（失败如实说）、剩余风险/未覆盖项；不要虚报通过。

---

## 8. 改代码前的检查清单

1. `git status --short --branch` 确认分支与工作区（注意未跟踪的用户归档）；不要覆盖用户未提交改动。
2. 读相关源码与测试（契约在 `src/shared`、`src/server/routes.ts`、`src/server/modules`、`src/server/mcp`、
   `src/client/app.tsx`、`tests/server/helpers.ts`）。
3. 明确当前版本与迁移状态（0.10.0 起旧标识不兼容；不要再引入旧名称/旧 env/旧路径/旧工作台路径）。
4. 代码/测试/配置/文档/构建/CSP/鉴权一起考虑；改默认值同步 README、`scripts/init-config.mjs`、
   `Dockerfile`、`.env.example`、测试与 smoke。
5. 运行 gates；若改 proxy/gateway/MCP 至少跑 server project + build + 对应 smoke；若改 client 只跑
   client project 也要确保 build；最终提交前全量跑。
6. 提交只 stage 目标文件；提交信息中文；不要移动/改 tag（除非发布任务）；推送前确认 remote（当前
   本机 origin 为 SSH over 443 `ssh://git@ssh.github.com:443/chongze-han/sciwork.git`）。
