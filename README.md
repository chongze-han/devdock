# devdock

> **本地文档坞**：Markdown 文档库 + 中文全文搜索 + 通用热更新反向代理 + GitHub / Gitea 文档导入。

devdock 面向个人与小团队的本地知识库场景：把本地 Markdown（以及 GitHub / Gitea 仓库里的 `docs`）整理成可搜索、可互链的文档库；用通用动态路由把本地多个服务统一到 `localhost:8080` 网关；控制 API/Web 在 `3001`。数据与索引始终留在自己的机器上。

> **v0.3.0 变更**：不再编排 Docker / Gitea / act_runner。`up` / `down` / `restart` / `logs` 命令、Gitea/runner/管理员/token/Postgres 配置与自动 `gitea` 路由均已移除；旧 v0.2.x 配置中的 `gitea` / `runner` 段在加载时忽略、保存后移除。详见 [从 v0.2.x 升级](#从-v02x-升级到-v030)。

**文档入口**：[用户指南](docs/README.md) · [示例文档库](docs/sample/README.md) · [配置参考](docs/guide/configuration.md) · [反向代理](docs/guide/proxy.md) · [搜索](docs/guide/search.md) · [GitHub/Gitea 导入](docs/guide/docs-import.md) · [故障排查](docs/guide/troubleshooting.md) · [安全边界](docs/guide/security.md)

## 目录

- [功能简介](#功能简介)
- [架构与目录](#架构与目录)
- [前置条件](#前置条件)
- [快速开始（3 步）](#快速开始3-步)
- [命令参考](#命令参考)
- [配置参考](#配置参考)
- [数据目录与数据库](#数据目录与数据库)
- [文档库与搜索](#文档库与搜索)
- [GitHub / Gitea 文档导入](#github--gitea-文档导入)
- [反向代理与网关](#反向代理与网关)
- [CLI 与 server 的多进程访问策略](#cli-与-server-的多进程访问策略)
- [常见问题](#常见问题)
- [开发与测试](#开发与测试)
- [验证方法与结果](#验证方法与结果)
- [依赖选型说明](#依赖选型说明)
- [安全边界与明确不做范围](#安全边界与明确不做范围)
- [已知限制与下一步](#已知限制与下一步)
- [相关文档](#相关文档)

## 功能简介

### 文档库与中文搜索

- **多根 Markdown 文档库**：配置 1–32 个文档根；只索引 `.md` / `.markdown`；默认忽略 `.git`、`node_modules`、`dist` 等目录；单文件默认上限 2 MiB。
- **frontmatter 与自动分类**：`title` / `tags` / `date` / `category` / `description`；`category` 支持中英文别名，缺失时按目录推断为 `research`、`course`、`literature`、`book`、`other` 五类。
- **安全的 GFM 渲染**：表格、删除线、任务列表、代码高亮（highlight.js）、标题锚点与 TOC；`details/summary` 等白名单 HTML；服务端 `sanitize-html` 严格清洗，默认屏蔽脚本/样式/iframe/事件属性/危险协议。
- **相对链接与本地图片重写**：相对 `.md` 链接 → 站内 `/docs/<id>`（保留 hash/query）；相对资源 → `/api/v1/assets/<id>`；越出文档根自动失效，支持中文/空格路径；资源接口做 `realpath` 越界检查与白名单扩展名限制，SVG 加沙箱 CSP。
- **中文全文搜索**：SQLite FTS5 **trigram**；查询词按空白拆分、全部 ≥3 字符走 FTS，BM25 字段权重 **标题 8 / 标签 4 / 路径 2 / 正文 1**；任一短词（如两字中文）回退 LIKE（最多扫描 5000 行）；结果带安全高亮摘要（只允许 `<mark>`）。
- **增量索引与 watching**：`mtime+size` 快速跳过 → 内容 `sha256` 比对 → 仅变化文件重新渲染；另有 inode `ctime` 安全网；文件删除/移出根自动清理；错误隔离并可在 `/index` 页面查看；文件变化约 100ms 去抖后重建。
- **GitHub / Gitea 导入**：`devdock docs add <url>` 用系统 git 浅克隆 + sparse-checkout **只检出**仓库内的 `docs` 子目录到 `<dataDir>/repos/<rootName>`，登记为文档根并索引；`docs sync` 按来源元数据更新（支持固定 ref）并重索引，`docs list` 查看来源；详见 [GitHub / Gitea 导入指南](docs/guide/docs-import.md)。

### Web 管理台与主题

- **页面**：`/` 文档库、`/docs/*` 详情、`/routes` 路由、`/index` 索引；中文响应式界面，无外部字体/网络依赖。
- **三态主题（v0.2.0 引入）**：顶栏右侧分段控件「主题：浅色 / 深色 / 跟随系统」；桌面显示文字，窄屏/移动端显示图标（`aria-label` 浅色模式/深色模式/跟随系统、`aria-pressed`；支持键盘 `←`/`→`、Home/End、Enter/Space）。默认 `system`：首次访问跟随 `prefers-color-scheme`，OS 切换实时响应；选择浅色/深色后固定，不再受 OS 影响；偏好写入 `localStorage['devdock.theme']`（`light` / `dark` / `system`），跨标签页 `storage` 同步；非法或不可用存储回退 `system`；清除站点数据恢复跟随系统。
- **首屏防闪烁**：`apps/web/public/theme-boot.js`（外部静态脚本，无内联脚本、无外部请求）在 `<head>` 中、样式与主脚本之前同步设置 `html[data-theme]`、`html[data-theme-preference]`、`color-scheme` 与 `<meta name="theme-color">`（浅色 `#f3f5f8` / 深色 `#0a1019`）；无 JS 回退浅色。
- **深色适配**：`apps/web/src/theme.css`（独立 dark tokens；浅色 `styles.css` 零改动）覆盖侧栏、顶栏、卡片、表单、弹窗、路由、文档 Markdown（表格、引用、行内代码、代码块、hljs tokens、`mark` 高亮、任务列表、图片）、移动导航、滚动条。

### 动态反向代理与网关

- **host + prefix 路由**：`host` 只写主机名（忽略端口），精确 host 优先，其次最长路径段前缀；`stripPrefix` 可选；CRUD 后**热生效**。路由是**通用**的：把本地 dev server、自己的 Gitea、容器服务等任意 HTTP/WS 上游挂到网关即可（不再自动创建 Gitea 路由）。
- **多 upstream 轮询 + 健康检查**：同一路由 1–8 个 upstream；跳过不健康目标；连续失败/连续成功阈值状态机（`unknown → healthy ↔ unhealthy`）；`removeUnhealthy` 可关闭。
- **SSE 与 WebSocket**：不缓冲的流式转发（SSE 收到响应头后取消空闲超时）；WS 走独立的 `upgrade` 处理，同一套匹配/健康/SSRF 策略，透传子协议。
- **请求头卫生**：`x-request-id` 校验/透传/回显；`X-Forwarded-For/Proto/Host`；剥离逐跳头；路由自定义头禁止覆盖保留头。
- **请求体上限**：`Content-Length` 与 chunked 流双重检查，超限 413；请求体不解析、不缓冲。
- **SSRF 防护**：默认只允许本机/内网/`localhost`/`*.localhost`；默认拒绝公网、链路本地（含云元数据 `169.254.169.254`）、CGNAT 等；`security.allowedUpstreamHosts` 可追加精确主机名、`*.suffix`、IP、CIDR（`ipaddr.js`）。
- **统一错误信封**：`{error:{code,message,details?,requestId}}`；`NO_ROUTE` 404、`UPSTREAM_NOT_ALLOWED` 403、`NO_HEALTHY_UPSTREAM` 503、`BAD_GATEWAY` 502、`GATEWAY_TIMEOUT` 504、`PAYLOAD_TOO_LARGE` 413、`INVALID_PATH` 400。

### CLI、管理台与服务端

- **CLI（`devdock`）**：`init`、`serve [--daemon|--stop]`、`status [--json]`、`routes list|add|remove`、`docs add|sync|list`、`index [--watch]`、`open [web]`、`doctor [--json]`、`help` / `version`。已移除 `up` / `down` / `restart` / `logs`；`open gitea` 会报用法错（退出码 2）——请用 `routes add` 把 Gitea 挂到网关。
- **控制 API（Fastify 5）**：`/api/v1/*` 覆盖文档、搜索、路由；Swagger UI 在 `/api/docs`；统一错误信封、requestId、CORS、helmet、日志脱敏。
- **Web 管理台（React 19 + Vite 6）**：`/` 文档库、`/docs/*` 详情、`/routes` 路由、`/index` 索引；中文响应式界面，无外部字体/网络依赖；支持浅色 / 深色 / 跟随系统三态主题（见上文）。
- **本地优先与安全默认**：控制 API/Web 与网关默认只监听 `127.0.0.1`；未配置 `apiToken` 时管理 API 仅允许回环来源；配置后全部管理 API（含图片等 assets）都需 token（Web 自动带 token，图片用带 token 的 fetch→blob 渲染）；支持手工 TLS 证书（非 ACME）；`config.yaml` 为 `0600`。

### 从 v0.2.x 升级到 v0.3.0

- **已移除**：`up` / `down` / `restart` / `logs` 命令；`gitea.*` / `runner.*` 配置（Gitea/runner 部署、管理员、token、Postgres、自动 `gitea` 代理路由、数据卷）；Web `/services` 页面；`/api/v1/docker/*` 接口；`Dockerfile` 与 Docker 相关环境变量（`DEVDOCK_GITEA_*`、`DEVDOCK_COMPOSE_PROJECT` 等，设置也会被忽略）。
- **旧配置可加载**：core 的 config loader 会自动剥离顶层 `gitea` / `runner` 段；其余字段（`dataDir`、`docs`、`server`、`gateway`、`security`）保留。`devdock init --yes` 会提示检测到旧版部署段，重写后 YAML 中不再有 `gitea` / `runner`，旧管理员密码/runner token 不再保留；其它未知顶层键仍会报错。
- **之后如何做**：Gitea、act_runner、Postgres 等请自行部署/托管（devdock 不再代管）；用 `devdock routes add` 把 Gitea 或其它 HTTP 服务挂到网关；用 `devdock docs add <https://gitea.example.com/...>` 导入 Gitea 仓库中的 docs（与 Docker 无关）。旧的 Docker 数据卷/配置不会被自动删除，请自行评估清理。
- 更完整的迁移说明见 [配置参考：从 v0.2.x 升级到 v0.3.0](docs/guide/configuration.md#7-从-v02x-升级到-v030)。

## 架构与目录

### 架构图

```mermaid
flowchart LR
  subgraph Clients["客户端"]
    Web["Web 管理台"]
    CLI["devdock CLI"]
    Ext["curl / 浏览器 / WebSocket 客户端"]
  end

  subgraph Server["devdock server（本机 Node.js 进程）"]
    API["控制 API + 静态 Web<br/>127.0.0.1:3001"]
    GW["反向代理网关<br/>127.0.0.1:8080"]
    IDX["DocIndexer / watcher"]
    SEARCH["SearchService"]
    REG["ProxyRegistry / 健康检查"]
  end

  subgraph Local["本地数据与来源"]
    ROOTS["Markdown 文档根"]
    REPOS["<dataDir>/repos<br/>docs add 导入的 docs"]
    DB[("SQLite devdock.db<br/>docs · docs_fts · proxy_routes · index_errors · meta")]
    FS["~/.devdock<br/>logs · pid"]
  end

  Web -->|"/api/v1 + 静态资源"| API
  CLI -->|"API 优先（routes/index/status）"| API
  CLI -.->|"API 不可达时直连 DB"| DB
  CLI -->|"docs add/sync（git sparse-checkout）"| REPOS
  REPOS --> ROOTS
  ROOTS --> IDX
  IDX --> DB
  SEARCH --> DB
  REG --> DB
  API --> IDX
  API --> SEARCH
  API --> REG
  API --> FS
  Ext --> GW
  GW -.->|"匹配 / 健康选择 / SSRF 校验"| REG
  GW -->|"HTTP / SSE / WS"| UPS["本地 upstream 服务（含你自己的 Gitea 等）"]
```

> README 中的 Mermaid 图在 GitHub / Gitea 等支持 Mermaid 的查看器中渲染；devdock 自身的 Markdown 渲染只做代码高亮，不执行 Mermaid。

数据流简述：

1. **文档**：`DocIndexer` 扫描文档根 → frontmatter + markdown-it + highlight.js + sanitize-html → 写入 `docs`（SQLite 触发器自动同步 `docs_fts`）→ API/Web 查询；watcher 监听变化。
2. **搜索**：`SearchService` 在 `docs` / `docs_fts` 上执行 FTS5 或 LIKE 回退，SQL 分页，生成安全 snippet。
3. **代理**：路由保存在 `proxy_routes`；`ProxyRegistry` 维护健康状态；网关每次请求解析 host+path → 选健康 upstream → SSRF 校验 → 转发；CRUD 后 `refresh()` 立即生效。
4. **导入**：`devdock docs add/sync` 用系统 git + sparse-checkout 只检出仓库的 docs 子目录到 `<dataDir>/repos/<rootName>`，写入 `docs.roots` 并索引；来源元数据保存在 `.source.json`（0600）。
5. **CLI**：优先通过运行中的控制 API 操作（路由/索引等，保证热生效）；API 不可达时回退到直连 SQLite / 本地 indexer；`serve` 管理本机 server 进程，不涉及容器。

### 实际目录

```text
.
├─ apps/
│  ├─ cli/                 # `devdock` 命令：init/serve/status/routes/docs/index/open/doctor（commander + @clack/prompts；tsup 构建）
│  ├─ server/              # Fastify 5 控制 API + 网关 + WS + 静态 Web（tsup 构建）
│  │  └─ src/{server.ts,app.ts,routes.ts,config/,features/{docs,search,proxy},gateway/,middlewares/,lib/,types/}
│  └─ web/                 # React 19 + Vite 6 + React Router 7 + TanStack Query 5
│     ├─ public/theme-boot.js  # 首屏三态主题引导（外部静态脚本）
│     └─ src/{pages/{docs-page,doc-detail-page,routes-page,index-page,not-found-page}.tsx,components/,api/,hooks/,lib/,theme.css,styles.css,...}
├─ packages/
│  ├─ core/                # 领域与基础设施（不依赖 Fastify/React）
│  │  ├─ src/config/       # 配置加载/校验/保存/路径解析（兼容 v0.2 旧 gitea/runner 段）
│  │  ├─ src/db/           # better-sqlite3 + Drizzle 表、程序化迁移、FTS5
│  │  ├─ src/markdown/     # frontmatter、渲染、链接重写、安全清洗、资源校验
│  │  ├─ src/indexing/     # 扫描、增量索引、chokidar 监听
│  │  ├─ src/search/       # FTS5 trigram + LIKE 回退
│  │  ├─ src/proxy/        # SSRF 策略、健康检查、ProxyRegistry 路由解析、路径安全
│  │  └─ src/errors/       # AppError 体系
│  └─ shared/              # 纯契约：zod schema、DTO、常量、纯函数（不导入 Node 内置）
├─ docs/
│  ├─ README.md            # 文档索引（用户指南 + 示例库）
│  ├─ guide/               # installation / configuration / proxy / search / docs-import / troubleshooting / security（7 篇）
│  ├─ sample/              # 13 篇中文示例文档 + assets/ 两张安全 SVG
├─ scripts/check-docs.mjs  # 零依赖文档自检（frontmatter/链接/图片/四类覆盖）
├─ tests/e2e/smoke.mjs     # 对已启动实例的黑盒 smoke 测试
├─ .env.example            # 服务端与 CLI 环境变量示例
├─ package.json / pnpm-workspace.yaml / pnpm-lock.yaml
├─ tsconfig.base.json / eslint.config.js / .prettierrc / .editorconfig
└─ .gitignore              # 忽略 node_modules、dist、.env、.devdock 等
```

构建产物：`apps/web/dist`（静态站点，由 server 托管）、`apps/server/dist/server.js`、`apps/cli/dist/index.js`（`devdock` bin）；`packages/*` 由 server/cli 的 tsup 打进 bundle（`noExternal: [/^@devdock\//]`）。

## 前置条件

| 依赖        | 要求                               | 说明                                                                                                                               |
| ----------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Node.js     | **≥ 20，推荐 22 LTS**              | `package.json` 的 `engines.node` 为 `>=20`；tsup 目标 `node20`。请使用 WSL/Linux/macOS 的 Node；不要把 Windows 侧 Node 与 WSL 混用 |
| pnpm        | **≥ 9**（仓库锁定 `pnpm@12.30.1`） | 根 `packageManager: pnpm@12.30.1`；建议 corepack 或安装同版本，避免 lockfile 差异                                                  |
| git（可选） | 建议 ≥ 2.25                        | 仅 `devdock docs add` / `docs sync` 需要；缺失只会在 `devdock doctor` 中给出警告，不影响文档库/搜索/代理                           |
| 浏览器      | 现代浏览器                         | 访问 `http://localhost:3001`                                                                                                       |

- **不再需要 Docker**。v0.3.0 已移除 Docker/Gitea/runner 编排；Gitea、act_runner、Postgres 等请自行部署，并用通用路由/文档导入接入。
- **WSL2（Windows 推荐）**：在 WSL 里装 Node/pnpm（git 按需），命令都在 WSL shell 中执行；Windows 只用浏览器访问。路径与 `/mnt/c` 注意事项见 [安装指南](docs/guide/installation.md#windows--wsl-路径注意事项)。
- **Linux**：原生支持；后台服务用 `pnpm devdock serve --daemon`（**不提供** systemd 单元/开机自启）。
- **macOS**：Homebrew Node 22 即可。
- **Windows 原生**：Node/pnpm 可在 PowerShell 运行，但仓库脚本/文档按 POSIX 编写，推荐统一用 WSL；不要用 Windows Node 跑 WSL 里的项目。
- 若 `better-sqlite3` 没有匹配的预编译二进制，`pnpm install` 会走源码编译，需要 `python3`、`make`、`g++`（Linux/WSL 可用 `sudo apt-get install -y python3 make g++`）。
- 参考开发环境（仅作参考，不是最低要求）：WSL2 + Node 26.15.1、pnpm 12.30.1；请以 `node -v`、`pnpm -v` 输出为准。推荐基线仍是 Node 22 LTS + pnpm 12。

## 快速开始（3 步）

在仓库根目录的 Linux/WSL/macOS shell 中：

```bash
# ① 安装依赖（首次需要下载/编译 better-sqlite3 等原生模块）
pnpm install

# ② 初始化：交互向导；脚本/CI 可用 pnpm devdock init --yes
pnpm devdock init

# ③ 打开控制台
#    http://localhost:3001
```

`pnpm devdock init` 的默认流程（v0.3.0，无 Docker）：

1. 检查 Node.js ≥ 20；git 可用性只做提示（仅 `docs add/sync` 需要，不阻塞初始化）；
2. 交互向导：数据目录（默认 `~/.devdock`）→ 文档目录/根名（默认把当前仓库的 `docs/sample` 登记为 `sample`；不存在时用 `docs`）→ 控制台/网关端口（默认 3001/8080；冲突时建议空闲端口，已运行的本项目服务沿用）→ 是否启动（默认是）；
3. `--yes` 使用上述默认答案，非交互执行；非 TTY 环境必须带 `--yes`，否则以退出码 2 报错；
4. 以 0600 写入 `~/.config/devdock/config.yaml`（只含 `version` / `dataDir` / `docs` / `server` / `gateway` / `security`；**不再写 gitea / runner / admin / token**）；
5. 初始化 SQLite；若 `apps/web/dist/index.html` 缺失，自动尝试 `pnpm --filter @devdock/web build`（失败只警告；`DEVDOCK_SKIP_WEB_BUILD=1` 可跳过）；
6. 后台启动 server（`serve --daemon`，默认等待健康检查 120s，`DEVDOCK_SERVE_TIMEOUT_MS` 可调），等待 `/api/v1/health` 就绪；
7. 打印控制台/网关地址、日志与后续命令；
8. 若检测到旧 v0.2.x 配置中的 `gitea` / `runner` 部署段：提示并忽略，保存（重写）后移除；其余字段、数据与文档保留。

常用环境变量（详见 [配置参考](#配置参考)）：`DEVDOCK_DATA_DIR`、`DEVDOCK_HOST`/`DEVDOCK_PORT`、`DEVDOCK_GATEWAY_HOST`/`DEVDOCK_GATEWAY_PORT`、`DEVDOCK_API_TOKEN`、`DEVDOCK_CONFIG`、`DEVDOCK_SERVE_TIMEOUT_MS`、`DEVDOCK_SERVER_MODE`、`DEVDOCK_SKIP_WEB_BUILD`、`DEVDOCK_DEBUG`、`DEVDOCK_NO_OPEN`。`DEVDOCK_GITEA_*`、`DEVDOCK_COMPOSE_PROJECT` 已移除/忽略。

> 不需要 Docker，也没有 Gitea/runner 部署步骤；git 仅 `docs add/sync` 需要（可选）。失败时：预检（如非法端口/非 TTY）不会写文件；若在写配置之后的构建/启动阶段失败，`config.yaml`、DB 与可能已启动的 daemon 会保留，CLI 会输出清理提示，修复后重跑 `init --yes` 是幂等的。

验证首次启动：

```bash
curl -s http://127.0.0.1:3001/api/v1/health          # → {"status":"ok","name":"devdock","version":"0.3.0",...}
curl -s http://127.0.0.1:3001/api/v1/docs/stats
curl -s 'http://127.0.0.1:3001/api/v1/search?q=语义检索'
curl -s http://127.0.0.1:3001/api/v1/proxy/routes
pnpm devdock status
```

浏览器打开 `http://localhost:3001`：应看到 13 篇示例文档；搜索「语义检索」命中项目 Alpha；`/docs/sample/research/project-alpha.md` 可看到正文、TOC、图片与相对链接；`/routes` 管理代理路由、`/index` 查看索引状态。顶栏右侧可切换「主题：浅色 / 深色 / 跟随系统」（默认跟随系统，偏好保存在本机浏览器；详见 [故障排查 FAQ](docs/guide/troubleshooting.md#主题切换--深色模式不生效)）。若 `/` 返回 404 JSON「Web 前端尚未构建」，执行 `pnpm build`（或 `pnpm --filter @devdock/web build`）后重启/刷新。

停止与再次启动：

```bash
pnpm devdock serve --stop        # 停止 init 启动的后台 server（前台 serve 也写 pid，同样可被 stop）
pnpm devdock serve --daemon      # 再次后台启动（已在运行则直接成功返回）
pnpm devdock serve               # 前台运行；Ctrl+C 退出
```

更多： [安装与快速开始](docs/guide/installation.md)

## 命令参考

所有 CLI 命令通过根脚本 `pnpm devdock <command>` 运行（等价于 `tsx apps/cli/src/index.ts`，无需全局安装）；也可以 `pnpm build` 后运行 `node apps/cli/dist/index.js`。`--help` 可查看每个命令的完整参数。

**启动速度**：`node apps/cli/dist/index.js --help` / `--version` 采用懒加载 + 代码分割，冷启动约 **0.25 秒**；`pnpm devdock --help`（tsx 源码模式）约 1 秒级；重命令在 WSL `/mnt/c` 上冷启动仍可能 **5–13 秒**（含 tsx/依赖加载），这是加载耗时而非挂起；命令输出后会 flush 并显式退出。

**全局选项**（可放在命令前或后，含 `routes` / `docs` 子命令）：

```bash
pnpm devdock --config /path/to/config.yaml status
pnpm devdock status --config /path/to/config.yaml
```

**退出码**：`0` 成功；`1` 运行失败（API/SSRF 拒绝/未找到/端口冲突等，以及 commander 的命令行解析错误/未知命令）；`2` 业务用法/参数错误（非 TTY 运行 `init` 且无 `--yes`、非法 target/参数、`serve --daemon` 与 `--stop` 同时使用、`open gitea` 等已移除目标、非法 `DEVDOCK_SERVE_TIMEOUT_MS` 等）；`130` 用户取消向导（Ctrl+C）。错误写 stderr；`--json` 时 stdout 只输出 JSON、提示信息走 stderr。`DEVDOCK_DEBUG=1` 显示错误堆栈。

> 已移除命令：`up`、`down`、`restart`、`logs`（调用会报 unknown command，退出码 1）；`open gitea` 为用法错（退出码 2），请改用 `routes add` 将 Gitea 挂到网关。

### CLI 命令

| 命令                                                                                                                                                                                                        | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init [--yes]`                                                                                                                                                                                              | 初始化向导（无 Docker）：Node 检查、数据目录、文档根、端口、是否启动；写配置（0600）、初始化 DB、可选自动构建 Web、后台启动 server。`--yes` 默认 `docs/sample`（存在）否则 `docs`、`dataDir=$DEVDOCK_DATA_DIR` 或 `~/.devdock`、端口 3001/8080、`start=true`；Docker 不再需要；旧 `gitea`/`runner` 段会被忽略并在保存后移除                                                                                                                                                |
| `serve [--daemon] [--stop]`                                                                                                                                                                                 | 启动控制 API + 网关（托管 Web）。默认前台；`--daemon` 后台启动并写 `<dataDir>/devdock.pid`、日志到 `<dataDir>/logs/server.log`，等待健康检查默认 **120 秒**（`DEVDOCK_SERVE_TIMEOUT_MS` 可调，超时才终止并打印脱敏日志尾部）；已在运行则提示并成功返回；`--stop` 停止由 pid 文件管理的 server（前台 `serve` 也写 pid，可被 stop；不影响数据与配置）。`DEVDOCK_SERVER_MODE=auto\|source\|dist` 可强制源码/构建产物                                                          |
| `status [--json]`                                                                                                                                                                                           | 显示控制 API 在线状态、文档索引统计（文档数/标签/roots/监听/索引中/上次索引/错误/DB 大小/FTS）、代理路由数量/健康、配置/数据目录。服务离线时中文提示并 **rc=1**；`--json` 形状见下                                                                                                                                                                                                                                                                                         |
| `routes list [--json]`                                                                                                                                                                                      | 列出通用代理路由（服务运行时含实时健康状态；服务未运行时从本地 DB 读取）                                                                                                                                                                                                                                                                                                                                                                                                   |
| `routes add --name <name> [--prefix <prefix>] [--host <host>] --upstream <url>... [--strip-prefix] [--no-health-check] [--no-remove-unhealthy] [--header "Name: value"]... [--health-path <path>] [--json]` | 新增路由。`--upstream` 可重复；`--prefix` 默认 `/`；`--header` 可重复；`--health-path` 默认 `/`；写入后热生效（API 可达时）                                                                                                                                                                                                                                                                                                                                                |
| `routes remove <id\|name> [--json]`                                                                                                                                                                         | 按 ID 或名称删除路由；同样优先走 API 热生效                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `docs add <url> [--name <name>] [--path <subdir>] [--ref <ref>] [--no-index] [--json]`                                                                                                                      | 从 GitHub / Gitea 链接导入仓库内的 docs 文件夹：仅 sparse-checkout 目标子目录到 `<dataDir>/repos/<rootName>`，追加 `docs.roots`（保留其他根/字段、0600）并索引。支持 GitHub `.../<owner>/<repo>[.git]`、`.../tree/<ref>[/<subdir>]`；Gitea `http(s)://<host>[/<prefix>]/<owner>/<repo>[.git]`、`.../src/branch\|tag/<ref>[/<subdir>]`。默认 ref=远端默认分支、subdir=docs，`--path`/`--ref` 可覆盖；失败回滚且不覆盖已有数据（详见 [导入指南](docs/guide/docs-import.md)） |
| `docs sync [name] [--json]`                                                                                                                                                                                 | 按 `<dataDir>/repos/<rootName>.source.json` 更新导入仓库（固定 ref 用 fetch+reset，默认分支跟随远端 HEAD）并重索引；省略 name 同步全部导入根（手动根跳过）；不自动定期同步                                                                                                                                                                                                                                                                                                 |
| `docs list [--json]`                                                                                                                                                                                        | 列出已配置根与导入来源（GitHub/Gitea、ref、subdir、来源 URL、cloneUrl、repoDir、是否存在等）；只读，不需要服务运行                                                                                                                                                                                                                                                                                                                                                         |
| `index [--watch] [--json]`                                                                                                                                                                                  | 重建索引。不带 `--watch` 时 API 优先（运行中的 server 执行），API 不可达则本地 DB + indexer；`--watch` 启动本地监听并持续运行到 Ctrl+C；输出 `indexed/unchanged/removed/errors`                                                                                                                                                                                                                                                                                            |
| `open [web]`                                                                                                                                                                                                | 用系统浏览器打开控制台（仅支持 `web`，默认）；`DEVDOCK_NO_OPEN=1` 只打印控制台 URL；`open gitea` 报用法错（rc=2）                                                                                                                                                                                                                                                                                                                                                          |
| `doctor [--json]`                                                                                                                                                                                           | 环境自检：Node.js / 配置 / 数据目录 / SQLite 数据库 / git（缺失仅警告）/ Web 静态资源 / 服务端入口 / 控制 API；**无 Docker**；只读；有 `fail` 才 rc=1                                                                                                                                                                                                                                                                                                                      |
| `version` / `--version`                                                                                                                                                                                     | 打印 CLI 版本（从 `apps/cli/package.json` 读取）                                                                                                                                                                                                                                                                                                                                                                                                                           |

`routes add` 的默认健康检查：`enabled=true`、`path=/`、`intervalMs=15000`、`timeoutMs=3000`、`failThreshold=3`、`recoverThreshold=2`、`removeUnhealthy=true`。`--no-health-check` 等价 `enabled=false`；`--no-remove-unhealthy` 等价 `removeUnhealthy=false`。修改已有路由的完整字段（多 upstream、自定义头、阈值等）推荐 Web `/routes` 页面；CLI 的 `routes add` 也支持常用字段。

### 从 GitHub / Gitea 导入 docs（`docs add / sync / list`）

完整规则、失败语义与排错见 [GitHub / Gitea 导入指南](docs/guide/docs-import.md)。常用命令：

```bash
# GitHub 公开仓库：默认分支 + ./docs（默认 ref=默认分支、subdir=docs）
pnpm devdock docs add https://github.com/owner/repo

# GitHub /tree/<ref>[/<subdir>]；--name 指定根名（默认由仓库名 slug 化，冲突自动加 -2/-3）
pnpm devdock docs add https://github.com/owner/repo/tree/main/docs/guide --name guide

# 自建 / 托管 Gitea（使用你自己的 Gitea 地址；devdock 不再部署 Gitea）
pnpm devdock docs add https://gitea.example.com/owner/repo/src/branch/main/docs

# 只导入配置不立即索引；查看已有根与来源；稍后同步（全部导入根 / 指定根）
pnpm devdock docs add https://github.com/owner/repo --no-index --json
pnpm devdock docs list
pnpm devdock docs sync
pnpm devdock docs sync guide --json
```

- 仅支持 http/https；拒绝 URL 中的用户名/密码、查询串与片段；不把凭据/查询串写入日志或元数据。私有仓库用 git credential helper，或用 git `url.<ssh>.insteadOf` 把 https 地址改写为 SSH（不要把 token 放进 URL）。需要系统 git（建议 ≥ 2.25）。
- **只检出目标 docs 子目录**：`git clone --depth 1 --filter=blob:none --sparse` + `git sparse-checkout set --no-cone /<subdir>/**`；仓库里的 `src/`、根目录 `README.md` 等不会落盘。`--path`/`--ref` 可覆盖链接中的子目录/ref。
- `docs add` 失败（链接非法、根名/目录已存在、git 缺失/认证/网络失败、仓库无 docs 目录、索引失败）会回滚配置/元数据/目录并清理半成品，退出码非 0；不会覆盖已有数据。
- `docs sync` 只更新通过 `docs add` 导入的根（`<dataDir>/repos/<rootName>.source.json` 存在且有效）；省略 name 时手动根跳过，指定手动根时报错说明。不自动定期同步；当前 Web UI 暂未提供导入/同步按钮。
- 索引：API 优先，但仅当运行中的服务已加载与当前配置一致的 `docs.roots`；否则（服务未运行，或服务启动于本次 `docs add` 之前）改用本地 DocIndexer 并提示重启 `devdock serve`。

### `--json` 输出形状

`--json` 时 **stdout 仅输出 JSON**，人类可读提示/警告走 stderr（`open` 例外：无 `--json`，用 `DEVDOCK_NO_OPEN=1` 时 stdout 仅为 URL）。

| 命令                   | JSON 形状                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `routes list --json`   | `{ source: "api" \| "local", gateway: { host, port, baseUrl }, items: ProxyRouteView[] }`                                                                                |
| `routes add --json`    | `{ source, route }`                                                                                                                                                      |
| `routes remove --json` | `{ source, id, name, deleted: true }`                                                                                                                                    |
| `index --json`         | 裸 `ReindexResponse`：`{ indexed, unchanged, removed, errors, total, durationMs, completedAt }`                                                                          |
| `docs add --json`      | `{ root, metadata, configPath, dataDir, repoDir, metadataPath, index, indexSource, serverStale }`（`--no-index` 时 `index`/`indexSource` 为 `null`）                     |
| `docs sync --json`     | `{ synced: [{ name, path, metadata, previousCommit, commit, updated }], skipped: [{ name, reason }], index, indexSource, serverStale }`                                  |
| `docs list --json`     | `{ configPath, dataDir, reposDir, items: [{ name, path, kind: "imported" \| "manual", metadata, repoDir, repoExists, pathExists, metadataError? }] }`                    |
| `status --json`        | `{ configPath, dataDir, dbPath, serverLogFile, control: { online, url }, gateway: { url }, docs: DocStats \| null, routes: { count, items } \| null, errors: string[] }` |
| `doctor --json`        | `{ ok, configPath, checks: [{ name, status: "ok" \| "warn" \| "fail", detail, hint? }] }`（有 `fail` 时退出码 1）                                                        |

### 根目录脚本

| 脚本                                | 命令                                       | 说明                                                                                     |
| ----------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `pnpm devdock`                      | `tsx apps/cli/src/index.ts`                | 运行 CLI（开发/源码模式）                                                                |
| `pnpm dev:server`                   | `tsx watch apps/server/src/server.ts`      | 后端源码热重载；需要可读配置                                                             |
| `pnpm dev:web`                      | `pnpm --filter @devdock/web dev`           | Vite 开发服务器（`http://localhost:5173`，`/api` 代理到 `127.0.0.1:3001`）               |
| `pnpm build`                        | `pnpm -r build`                            | 构建 web/server/cli 等全部包；产物在 `apps/*/dist`                                       |
| `pnpm typecheck`                    | `pnpm -r typecheck`                        | 所有包 TypeScript 严格检查                                                               |
| `pnpm lint`                         | `pnpm -r lint`                             | ESLint 9（flat config，`--max-warnings=0`）                                              |
| `pnpm test`                         | `pnpm -r test`                             | 各 workspace 包的 Vitest 测试；黑盒 smoke（`tests/e2e/smoke.mjs`）单独针对已启动实例运行 |
| `pnpm format` / `pnpm format:check` | Prettier                                   | 代码/文档格式化 / 检查                                                                   |
| `pnpm check`                        | `pnpm typecheck && pnpm lint && pnpm test` | 提交前快速门禁（不含 build）                                                             |

单包命令示例：`pnpm --filter @devdock/server test`、`pnpm --filter @devdock/core typecheck`、`pnpm --filter @devdock/web build`。

### HTTP API 速查

控制 API 前缀 `/api/v1`。除 `GET /api/v1/health` 外均受 `localOnlyGuard` 保护（见 [配置参考：apiToken](#配置参考) 与 [安全边界](docs/guide/security.md)）。`/api/v1/docker/*` 已随 v0.3.0 移除；`/api/v1/docs/reindex` 的 body 可省略。

| 方法与路径                                                  | 说明                                                                                                           |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/health`                                        | 健康检查（免 token）；`{status:"ok",name,version,uptimeSeconds,timestamp}`                                     |
| `GET /api/v1/docs?page&pageSize&directory&tag&category`     | 文档列表（不含 html）；`pageSize` 默认 20、最大 100；`directory` 前缀匹配（含子目录）、`tag` 不区分大小写      |
| `GET /api/v1/docs/stats`                                    | 文档统计、分类/目录/标签聚合、索引状态与错误、DB 大小                                                          |
| `POST /api/v1/docs/reindex`                                 | 请求体 `{}`（可省略）；执行一次增量重扫并返回结果                                                              |
| `GET /api/v1/docs/*`                                        | 文档详情（通配路径 = URL 编码的 `root/相对路径`），含 `html`、`toc`、`frontmatter`                             |
| `GET /api/v1/assets/*`                                      | 文档根内相对资源（按段编码的 `root/相对路径`）；白名单扩展名、realpath 越界检查                                |
| `GET /api/v1/search?q&page&pageSize&category&directory&tag` | 搜索；`q` ≤200 字符，`pageSize` 最大 100                                                                       |
| `GET /api/v1/proxy/routes`                                  | 路由列表 + 网关地址 + 每个 upstream 的健康状态                                                                 |
| `POST /api/v1/proxy/routes`                                 | 创建路由（201）；SSRF 校验失败 400/403；重名 409；写入后热生效                                                 |
| `GET/PUT/DELETE /api/v1/proxy/routes/:id`                   | 单条获取/更新/删除（API 仅按 id；CLI `routes remove` 可传 id 或 name）；更新同样校验 SSRF；不存在 404          |
| `GET /api/v1/proxy/whitelist`                               | 默认允许范围与配置的白名单                                                                                     |
| `GET /api/docs`                                             | Swagger UI；OpenAPI JSON 在 `/api/docs/json`；不在 `/api/v1` 下，配置 apiToken 时也可打开（调用 API 需 token） |

示例：

```bash
# 创建一条本地路由（把 /app 转发到 127.0.0.1:9000）
curl -s -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
  -H 'content-type: application/json' \
  -d '{"name":"app","prefix":"/app","upstreams":["http://127.0.0.1:9000"]}'

# 配置了 apiToken 时
curl -s -H 'x-api-token: <token>' http://127.0.0.1:3001/api/v1/docs/stats
# 或
curl -s -H 'Authorization: Bearer <token>' 'http://127.0.0.1:3001/api/v1/search?q=语义检索'
```

## 配置参考

完整字段/约束/示例见 [配置参考](docs/guide/configuration.md)；这里给出全貌。

### 位置与优先级

```text
--config <path>   >   DEVDOCK_CONFIG   >   ~/.config/devdock/config.yaml
```

- 默认位置：`~/.config/devdock/config.yaml`（WSL/Linux 的 `~` 是 Linux 家目录，**不是** `C:\Users\...`）；`HOME` 决定默认路径；
- 配置是 YAML；各层对象都是 strict：**未知字段会被拒绝**（v0.2.x 遗留的顶层 `gitea`/`runner` 例外：加载时自动忽略并在保存后移除）；YAML 语法错误会报行列；校验失败会给出字段路径；
- 配置中的 `dataDir`、`docs.roots[].path`、`server.tls.certFile/keyFile` 支持 `~` 与相对路径（**相对配置文件所在目录**）；devdock 保存时写绝对路径；
- `config.yaml` 被 devdock 写入时为原子替换、POSIX 权限 **0600**（可能含管理员密码/API token）；不要提交或外传；
- 配置**只在服务启动时读取**；修改后需重启 `serve`（`pnpm devdock serve --stop` → `pnpm devdock serve --daemon`）。路由热更新由 API 完成，不写在 `config.yaml`。

### 字段与默认值

| 字段                                        | 默认                                                               | 说明                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `version`                                   | `1`                                                                | 配置版本（字面量 1）                                                                                                       |
| `dataDir`                                   | `~/.devdock`（`init` 默认）                                        | 必填；SQLite、日志、pid、`repos/` 导入目录                                                                                 |
| `docs.roots[]`                              | `init`：仓库 `docs/sample` → 根名 `sample`（否则 `docs` → `docs`） | 1–32 个 `{name, path}`；`name` 匹配 `[A-Za-z0-9][A-Za-z0-9._-]*`、≤40、不区分大小写唯一                                    |
| `docs.watch`                                | `true`                                                             | 是否监听并自动增量重建索引                                                                                                 |
| `docs.ignore`                               | `.git` `.obsidian` `.trash` `node_modules` `dist` `coverage`       | 按路径段忽略；最多 100 条；以 `.` 开头的段总是跳过                                                                         |
| `docs.maxFileBytes`                         | `2097152`（2 MiB）                                                 | 1024–52428800；超过的文件不解析并记入 `index_errors`                                                                       |
| `server.host` / `server.port`               | `127.0.0.1` / `3001`                                               | 控制 API + Web 监听                                                                                                        |
| `server.gatewayHost` / `server.gatewayPort` | `127.0.0.1` / `8080`                                               | 网关监听；必须与 `server.port` 不同                                                                                        |
| `server.corsOrigins`                        | `http://localhost:5173`、`http://127.0.0.1:5173`                   | 允许的浏览器 Origin，最多 50 条                                                                                            |
| `server.apiToken`                           | 未设置                                                             | 16–256 字符；配置后除 `/health` 外的管理 API（含 assets）都需 `x-api-token` 或 `Authorization: Bearer`；**回环访问也一样** |
| `server.tls`                                | 未设置                                                             | `{certFile, keyFile}`；配置后**控制 API 与网关都启用 HTTPS**（WS 为 `wss`）；手工证书，无 ACME                             |
| `server.logLevel`                           | `info`                                                             | `fatal`/`error`/`warn`/`info`/`debug`/`trace`/`silent`                                                                     |
| `gateway.upstreamTimeoutMs`                 | `30000`                                                            | 100–600000；HTTP 转发/WS 握手超时；SSE 收到响应头后取消空闲超时                                                            |
| `gateway.maxBodyBytes`                      | `10485760`（10 MiB）                                               | 1024–1073741824；请求体上限，超限 413                                                                                      |
| `security.allowedUpstreamHosts`             | `[]`                                                               | 最多 100 条；在默认允许范围之上追加；精确 host、`*.suffix`、IP、CIDR；命中即放行（跳过 DNS 结果校验）                      |

> v0.3.0 已从 schema 移除 `gitea` / `runner`（含管理员、token、Postgres 数据库、暴露模式）。旧配置中的这两个顶层段在加载时被忽略并警告；其它未知键仍报错。

**配置校验规则**：

1. `server.port !== server.gatewayPort`；
2. `server.host` 不是 `127.0.0.1` / `localhost` / `::1` 时，必须配置 `apiToken`；
3. 配置了 `apiToken` 时，除 `/api/v1/health` 外全部管理 API 都需要 token（本机也一样）；未配置时仅回环来源可访问；
4. `server.tls` + 非回环 `host` 同样必须有 `apiToken`（第 2 条已覆盖）。

### 最小示例与完整示例

```yaml
# 最小可用配置（~/.config/devdock/config.yaml）
version: 1
dataDir: ~/.devdock
docs:
  roots:
    - name: sample
      path: ~/devdock/docs/sample
```

```yaml
# 完整参考（含默认值；注释说明，不是可选项本身）
version: 1
dataDir: ~/.devdock

docs:
  roots:
    - name: sample
      path: ~/devdock/docs/sample
  watch: true
  ignore: ['.git', '.obsidian', '.trash', 'node_modules', 'dist', 'coverage']
  maxFileBytes: 2097152

server:
  host: 127.0.0.1
  port: 3001
  gatewayHost: 127.0.0.1
  gatewayPort: 8080
  corsOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173']
  # apiToken: "<16–256 字符随机字符串>"
  # tls:
  #   certFile: /path/to/fullchain.pem
  #   keyFile: /path/to/privkey.pem
  logLevel: info

gateway:
  upstreamTimeoutMs: 30000
  maxBodyBytes: 10485760

security:
  allowedUpstreamHosts: []
```

`pnpm devdock init` 会生成上述不含 `gitea`/`runner` 的配置；`--yes` 默认 **数据目录 `~/.devdock`（或 `DEVDOCK_DATA_DIR`）、文档根 `docs/sample`（存在时）否则 `docs`、端口 3001/8080、`start=true`**。旧 v0.2.x 配置重写时自动移除 `gitea`/`runner` 段；旧管理员密码/runner token 不再保留。

### 环境变量

- **服务端**（启动时读取并校验；覆盖 `config.yaml`，覆盖后重新整体校验）：`DEVDOCK_CONFIG`、`DEVDOCK_HOST`、`DEVDOCK_PORT`、`DEVDOCK_GATEWAY_HOST`、`DEVDOCK_GATEWAY_PORT`、`DEVDOCK_LOG_LEVEL`、`DEVDOCK_API_TOKEN`、`DEVDOCK_WEB_DIST_DIR`、`DEVDOCK_LOG_FILE`、`NODE_ENV`。
- **CLI / 开发**：`DEVDOCK_NO_OPEN`（只打印 URL）、`DEVDOCK_DEBUG`（错误堆栈）、`DEVDOCK_SERVER_MODE`（`auto|source|dist`）、`DEVDOCK_SKIP_WEB_BUILD`（`init` 跳过自动构建 Web）、`DEVDOCK_SERVE_TIMEOUT_MS`（`serve --daemon`/`init` 等待 server 健康的毫秒数，默认 120000，1000–600000）、`NO_COLOR` / `FORCE_COLOR`。
- **`init` 专用**：`DEVDOCK_DATA_DIR`（新配置的数据目录）、`DEVDOCK_HOST`/`DEVDOCK_PORT`/`DEVDOCK_GATEWAY_HOST`/`DEVDOCK_GATEWAY_PORT`（写入新配置/覆盖运行时）；`HOME` 决定默认配置路径（`$HOME/.config/devdock/config.yaml`）与 `~` 展开。显式 env 指定的端口被占用时 `init --yes` 报错非 0 且不写文件。
- **已移除/忽略**：`DEVDOCK_GITEA_WEB_PORT`、`DEVDOCK_GITEA_SSH_PORT`、`DEVDOCK_COMPOSE_PROJECT` 等 Docker/Gitea 相关变量不再生效。
- 环境变量为空字符串时按未设置处理；不认识的 `DEVDOCK_*` 变量被忽略。devdock **不自动加载 `.env`**；模板见 [`.env.example`](.env.example)，用 `set -a; . ./.env; set +a` 注入。

`init --yes` 隔离 e2e 示例（配置写入 `$HOME/.config/devdock/config.yaml`）：

```bash
HOME=/tmp/devdock-e2e-home \
DEVDOCK_DATA_DIR=/tmp/devdock-e2e-home/data \
DEVDOCK_PORT=13201 DEVDOCK_GATEWAY_PORT=18280 \
node apps/cli/dist/index.js init --yes
# 或把最后一行换成：pnpm devdock init --yes
```

### TLS（非 ACME）

```yaml
server:
  host: 0.0.0.0
  port: 3443
  gatewayHost: 0.0.0.0
  gatewayPort: 8443
  apiToken: '<至少 16 字符的随机字符串>'
  tls:
    certFile: /etc/devdock/tls/fullchain.pem
    keyFile: /etc/devdock/tls/privkey.pem
```

- 配置 `server.tls` 后，控制 API/Web 与网关**都**使用 HTTPS，WS 用 `wss://`；证书为手工提供的 PEM 文件（相对配置文件目录解析）；
- 不支持 ACME/自动签发/续期/热加载；续期后需重启；
- 不替代 `apiToken`；绑定非回环时配置 schema 强制要求 token；
- **v1 已知限制**：`devdock status`、`/api/v1/...` 返回的端点 URL 仍按 `http://` 拼接；启用 TLS 后请手动使用 `https://`/`wss://`——详见 [已知限制](#已知限制与下一步)。

### apiToken 与文档图片

- 配置 `server.apiToken` 后，**所有管理 API（含 `/api/v1/docs/*`、`/api/v1/search`、`/api/v1/assets/*`）** 需要 `x-api-token` 或 `Authorization: Bearer`（`/api/v1/health` 除外）；
- **Web 管理台**会自动把 token 加到 API 请求头；文档正文中的 `<img src="/api/v1/assets/...">` 由 Web 用带 token 的 fetch 转成 blob URL 渲染，所以正常浏览时图片仍显示；
- **外部客户端**（`curl`/脚本/其它站点嵌入）访问 assets 需要自行带 token；
- 文档内**非图片资源**（PDF、音视频等）的直接链接点击可能因浏览器导航无法带自定义头而 401——当前已知限制（见 [已知限制](#已知限制与下一步)）；可关闭 `apiToken`（仅纯本机使用）或通过已授权的 Web 会话访问；
- token 生成：`openssl rand -hex 24`；不要写进 URL；Web 存在 `localStorage` 的 `devdock.apiToken`，共享浏览器用完请清除。

## 数据目录与数据库

默认 `~/.devdock`（可配置）。`config.yaml` 默认在 `~/.config/devdock/config.yaml`，**不在**数据目录内。

```text
~/.devdock/
├─ devdock.db                 # SQLite 主库（WAL 模式）
├─ devdock.db-wal             # 运行时的预写日志（正常关闭后可能消失）
├─ devdock.db-shm             # WAL 共享内存文件
├─ logs/
│  └─ server.log              # serve --daemon 的 pino JSON 日志（不自动轮转）
├─ devdock.pid                # serve --daemon 写入的 pid；serve --stop 读取
└─ repos/                     # `docs add` 导入的仓库与来源元数据（仅导入后出现）
   ├─ <rootName>/             # git clone；工作区只检出 <subdir>（默认 docs，含 .git/）
   └─ <rootName>.source.json  # 0600 非敏感来源元数据（ref/subdir/cloneUrl/sourceUrl...）
```

- 数据库在首次 `serve` / `index` / `init` 时自动创建并迁移（程序化迁移，无 drizzle-kit 步骤）；
- 主要表：`docs`（文档与渲染结果/摘要）、`index_errors`、`proxy_routes`、`meta`，以及 FTS5 虚拟表 `docs_fts`（`doc_id UNINDEXED, title, tags, path, body`）与同步触发器；FTS 行随 `docs` 的写入/更新/删除自动维护；
- 连接设置：`journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`、`synchronous=NORMAL`；
- 删除 `devdock.db*` 会清空索引与路由（Markdown 源文件不受影响）；重建索引用 `pnpm devdock index`，路由需重新创建；
- 导入根（`devdock docs add <url>`）的数据：`<dataDir>/repos/<rootName>/` 是 sparse-checkout 后的 git clone（只含目标 `docs` 子目录与 `.git/`）；`<dataDir>/repos/<rootName>.source.json` 保存来源 URL/ref/subdir/cloneUrl 等**非敏感**元数据（0600），供 `docs sync`/`docs list` 使用；文档 ID 相对根路径计算（如 `handbook/a.md`）。备份/迁移整个 `repos/` 与配置文件即可；**不要**把导入目录当个人笔记目录手工编辑（`docs sync` 会 reset 覆盖）。删除根需从 `docs.roots` 移除并重索引，详见 [导入指南 §4–§5](docs/guide/docs-import.md)；
- 修改配置后：`server.*`/`gateway.*`/`security.*` 重启 `serve`；`docs.roots`/`ignore`/`maxFileBytes` 需重启（`docs add` 会改 `docs.roots`；若服务已在运行，命令会检测 roots 过期并提示重启 `devdock serve`）；
- v0.3.0 不再有 `compose/`、`runner-config.yaml` 或 Docker 命名卷；旧 v0.2.x 留下的 `<dataDir>/compose/` 不再被读取，可按需手工删除。
- 详细清理/备份见 [故障排查](docs/guide/troubleshooting.md#重置与清理) 与 [导入指南 §5](docs/guide/docs-import.md)。

## 文档库与搜索

示例库见 [docs/sample/README.md](docs/sample/README.md)；完整规则见 [文档库、索引与搜索](docs/guide/search.md)；从 GitHub / Gitea 仓库导入 `docs` 见 [导入指南](docs/guide/docs-import.md) 与下节。

### 示例文档库（`docs/sample/`，13 篇）

| 分类（目录）                  | 示例                                                                                                                                                                                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `research/`（科研项目，3 篇） | [project-alpha.md](docs/sample/research/project-alpha.md)（进度/里程碑/参考文献/IDEA）、[idea-semantic-graph.md](docs/sample/research/idea-semantic-graph.md)、[experiment-log.md](docs/sample/research/experiment-log.md)                                                      |
| `course/`（课程笔记，3 篇）   | [undergraduate/operating-systems.md](docs/sample/course/undergraduate/operating-systems.md)、[undergraduate/databases.md](docs/sample/course/undergraduate/databases.md)、[graduate/凸优化笔记.md](docs/sample/course/graduate/凸优化笔记.md)（中文文件名）                     |
| `literature/`（文献库，3 篇） | [attention-is-all-you-need.md](docs/sample/literature/attention-is-all-you-need.md)、[rag-lewis-2020.md](docs/sample/literature/rag-lewis-2020.md)、[文献卡片模板.md](docs/sample/literature/文献卡片模板.md)（中文文件名）                                                     |
| `book/`（图书章节，3 篇）     | [reading-notes/ddia-ch05-replication.md](docs/sample/book/reading-notes/ddia-ch05-replication.md)、[d2l-ch03-linear-regression.md](docs/sample/book/reading-notes/d2l-ch03-linear-regression.md)、[sl-perceptron-ch02.md](docs/sample/book/reading-notes/sl-perceptron-ch02.md) |
| 根目录（其他，1 篇）          | [README.md](docs/sample/README.md) 示例库导览                                                                                                                                                                                                                                   |

- 所有示例都带 frontmatter：`title` / `tags` / `date`（均为 2026 年）/ `category` / `description`；包含 GFM 表格、任务列表、代码块、引用、相对 `.md` 互链与本地图片；
- 资源：`assets/research-loop.svg` 与 `assets/文献阅读闭环.svg`（安全静态 SVG，不含脚本；中文文件名用于验证路径编码）；`research/` 与 `literature/` 的文档引用它们；
- 示例内容为演示用途：Project Alpha 是虚构项目；真实论文卡片基于公开摘要/论文信息整理，具体数字以原文为准；
- 静态自检：`node scripts/check-docs.mjs`（检查 frontmatter、四类覆盖、相对 `.md` 链接、图片、GFM 要素；`--verbose` 看逐文件细节）。

### frontmatter、分类与渲染

- 字段：`title`（1–200，回退首个 `h1` → 文件名）、`tags`（数组或逗号/空白分隔字符串，≤40 个、每个 ≤60、不区分大小写去重）、`date`（字符串；YAML 日期规范为 ISO 字符串；可为 null）、`category`（别名归一化，≤30 字符）、`description`（≤4000；空视为 null）；
- `category` 优先 frontmatter，否则按目录段推断：`research`/`course`/`literature`/`book` 最稳；支持中文别名（科研项目、课程笔记、文献库、图书、其他等）与关键字包含；都不匹配 → `other`；
- 解析/校验失败的文件不会进入索引，会出现在 `GET /api/v1/docs/stats` 的 `errors` 与 Web `/index` 页面（错误截断到 1000 字符）；单个错误不阻塞其它文件；
- 渲染：`gray-matter` → `markdown-it`（`html:true`、表格、删除线、任务列表、自动链接、标题锚点）→ `highlight.js` → `sanitize-html`。`<pre class="hljs" data-language="…"><code class="hljs language-…">`；未知语言也会安全转义；标题锚点中文友好、重复标题去重；TOC 从标题 tokens 提取；
- 支持白名单原生 HTML：`details`/`summary`、`kbd`、`sup`/`sub`、`figure`/`figcaption` 等；**不渲染** Math/LaTeX、Mermaid、自定义容器（按普通文本/代码块显示）；
- 清洗：白名单标签/属性；禁止 `script/style/iframe/object/embed/form/svg/math/link/meta/base`、`on*`、`style`、`javascript:`/`data:`/`vbscript:`、协议相对 URL；外链强制 `target="_blank"` + `rel="noopener noreferrer"`；详细见 [安全边界](docs/guide/security.md#3-文档渲染与存储安全)。

### 相对链接、图片与资源

| 原内容                                                                | 重写                                                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `[标题](./experiment-log.md)`、`../literature/rag-lewis-2020.md#方法` | `/docs/<分段编码后的 targetId>`，保留 `?query#hash`；目标不存在时点击后 404，索引阶段不报错 |
| `![图](../assets/research-loop.svg)` 等相对资源                       | `/api/v1/assets/<编码后的 targetId>`                                                        |
| 以 `/`、`#`、`http(s):`、`mailto:`、`//` 开头                         | 不重写（协议由清洗器校验）                                                                  |
| 越出文档根的相对路径（如 `../../etc/passwd`）                         | 链接 `href` → `#`；图片移除 `src`                                                           |

- `targetId = rootName + '/' + normalize(posix.join(dirname(relPath), URL 解码后的路径))`；中文/空格按 `/` 分段 `encodeURIComponent`（示例含中文文件名/图片名）；
- 资源接口 `/api/v1/assets/*`：只提供文档根内普通文件；扩展名白名单（`.png .jpg .jpeg .gif .webp .avif .bmp .ico .svg .pdf .mp3 .wav .ogg .mp4 .webm .woff .woff2 .ttf .otf .txt .csv .json`）；`realpath` 必须在根内；拒绝 `..`、反斜杠、NUL、symlink 越界与其它扩展名；`Content-Type`、`Content-Length`、`Cache-Control: private, max-age=60`、`nosniff`；SVG 额外 `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`；不存在 → 404；
- 资源接口受 `apiToken` 守卫；Web 对图片自动带 token fetch→blob；外部客户端需自带 token；非图片资源直接链接在启用 token 时可能 401（已知限制）。

### 索引：扫描、增量与 watching

- 扫描所有根的 `.md`/`.markdown`（不区分大小写）；`ignore` 按路径段、点开头段跳过；`size > maxFileBytes` 不解析并写入 `index_errors`；符号链接 `realpath` 必须仍在 `realpath(root)` 内：越界链接跳过，根内 symlink 文件可跟随，根内 symlink 目录仅在其真实目标尚未被规范路径遍历时跟随（规范 relPath 优先、防环且不重复索引）；根不存在记 root 级错误且不阻塞其它根；
- 文档 ID = `<rootName>/<相对 POSIX 路径>`；目录 = dirname；删除/移出根的文档会从 `docs` + FTS 清理；`reindex` 进程内串行排队；
- 增量：`mtimeMs` + `size` 都没变 → 默认跳过（不读文件内容）；另做一次 `stat` 比较 inode `ctime` 作为安全网——若工具「重写内容后把 mtime 回写为原值」使 `ctime > 已记录 mtime`，则进入 `sha256` 复核（内容变了会重解析，没变仍计 `unchanged`）；否则 `sha256` 比对 `contentHash`：相同则只更新 mtime/size，不同则重新渲染 + upsert（单文件事务）；错误文件清理旧文档并记错；
- watcher：chokidar v4，`ignoreInitial`，仅 `.md/.markdown` 事件与 `unlinkDir` 触发，约 100ms 去抖后增量重扫；watcher 错误走日志；
- 重建入口：Web `/index` 按钮、`POST /api/v1/docs/reindex`、`pnpm devdock index`；输出 `{indexed, unchanged, removed, errors, total, durationMs, completedAt}`；
- 状态：`GET /api/v1/docs/stats`，包含 `totalDocs/totalTags/byCategory/byDirectory/tags/lastIndexedAt/watching/indexing/errors/roots/dbSizeBytes/fts`。

### 搜索：FTS5 trigram + LIKE 回退

查询 `q` trim 后为空 → `mode:"empty"`、空结果（Web 空查询时直接显示文档列表，不请求搜索）。否则按**空白**拆 token：

| 条件                                                       | 路径          | 行为                                                                                                                                                                                                                                                |
| ---------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **所有** token 按 Unicode 字符（`Array.from`）长度 **≥ 3** | `mode:"fts"`  | FTS5 trigram MATCH：每个 token 安全转义为双引号短语（`"`→`""`），token 间 AND；`bm25(docs_fts, 0, 8, 4, 2, 1)`（doc_id 权重 0；**title 8 / tags 4 / path 2 / body 1**）；`score = -bm25`（正数，越大越相关）；SQL 分页；过滤 category/tag/directory |
| 任一 token < 3 字符（如两字中文、1–2 字母英文）            | `mode:"like"` | SQL 先做 category/tag/directory 过滤 + title/tags/id/body_text 的转义 `LIKE` 预过滤；按 `indexed_at DESC, id ASC` 取最多 **5000** 行；JS 再做大小写不敏感 AND 复核、内存分页；`total` 为复核后真实命中数；`score` = 命中次数（≥1）                  |

- **中文 ≥3 字才能走 FTS**：trigram 以连续 3 个字符为索引单元；`语义检索`（4 字）走 FTS，`复制`（2 字）走 LIKE；LIKE 回退最多扫描 5000 行，文档多时较旧文档可能漏召回——优先 3 字以上关键词或加过滤；
- 查询是**整 token 子串匹配**（不做中文分词/同义词/拼写纠错）；`OR`/`NEAR`/`*`/引号等不会被当作 FTS 运算符，也不会导致 SQLite 语法错误；`%`、`_`、`\` 在 LIKE 中转义；`"`、`'`、`-`、`(`、`)`、`:`、全角符号、emoji 均安全；
- 过滤：`category` 五类之一；`tag` 精确标签（SQL `lower()` 比较，不区分大小写）；`directory` 为前缀匹配（包含子目录）；`page` ≥1；`pageSize` 1–100 默认 20；`q` ≤200 字符；
- **snippet 安全**：`snippet()` 只对正文列生成；先 HTML 转义，再把控制标记替换为 `<mark>`/`</mark>`；仅标题/标签/路径命中时由 JS 从 `bodyText` 生成同样先转义的高亮摘要；snippet 是唯一允许含 `<mark>` 的响应字段；
- 响应字段：`query, mode, items[{id,title,category,tags,date,directory,snippet,score}], total, page, pageSize, totalPages, tookMs`；`tookMs` 为非负整数毫秒；
- 文档列表（非搜索）：`GET /api/v1/docs?page&pageSize&directory&tag&category`，按 `directory, title, id` 稳定排序；Web 空搜索时用列表接口。

```bash
curl -s 'http://127.0.0.1:3001/api/v1/search?q=语义检索'        # FTS，标题命中权重高
curl -s 'http://127.0.0.1:3001/api/v1/search?q=复制'            # 2 字 → LIKE 回退
curl -s 'http://127.0.0.1:3001/api/v1/search?q=rag%20retrieval' # 多 token AND
curl -s 'http://127.0.0.1:3001/api/v1/search?q=transformer&category=literature'
```

## GitHub / Gitea 文档导入

完整说明、JSON 形状、私有仓库认证与排错见 [GitHub / Gitea 导入指南](docs/guide/docs-import.md)。

- `devdock docs add <url>`：用系统 git（≥ 2.25）浅克隆 + sparse-checkout，只检出目标 `docs` 子目录（默认 `docs`，`--path` 可改）到 `<dataDir>/repos/<rootName>`，把 `{name, path}` 追加到 `docs.roots` 并索引；
- 支持的链接：GitHub `https://github.com/<owner>/<repo>[.git]`、`.../tree/<ref>[/<subdir>]`；Gitea `http(s)://<host>[/<部署前缀>]/<owner>/<repo>[.git]`、`.../src/branch|tag/<ref>[/<subdir>]`。**Gitea 是你自己托管/部署的实例**（devdock v0.3.0 不再部署 Gitea）；如使用反向代理/自定义端口，按实际访问地址传 URL；
- 默认 `ref` = 远端默认分支，默认 `subdir=docs`；`--name` 自定义根名，`--ref` 固定分支/tag，`--path` 覆盖子目录；`--no-index` 只写配置稍后索引；`--json` 输出结构化结果；
- 失败回滚：非法链接/根名冲突/目录已存在/git 缺失/认证或网络失败/仓库无 docs 子目录等会清理半成品并退出非 0，不覆盖已有数据；
- `docs sync [name]`：按 `<dataDir>/repos/<rootName>.source.json` 更新导入根并重索引（省略 name 同步全部导入根，手动根跳过）；不自动定期同步；Web UI 无导入按钮；
- `docs list [--json]`：列出已配置根与导入来源（只读，不需要服务运行）；
- 仅 http/https URL；拒绝 URL 内凭据、查询串与片段；私有仓库请用 git credential helper 或 `url.<ssh>.insteadOf` 改写为 SSH（不要将 token 放进 URL）。导入目录是 sparse checkout 副本，不要手工编辑（`docs sync` 会 reset 覆盖）；删除根需从 `docs.roots` 移除并重索引；
- 服务正在运行但启动时未加载新根：`docs add` 会提示重启 `devdock serve`（本次会改用本地 DocIndexer 写入 DB）；重启后 watcher 才能监听新根。

## 反向代理与网关

完整细节见 [反向代理与路由](docs/guide/proxy.md)。网关默认 `http://127.0.0.1:8080`（独立于 3001 控制台）。**网关没有认证**——谁能访问 8080 并匹配路由，谁就能使用这些路由；默认只监听回环。

### 路由与匹配

路由字段：`name`（1–60，`[A-Za-z0-9][A-Za-z0-9._-]*`，唯一）、`host`（合法主机名或 null/空；**只写主机名，不带端口**；自动转小写）、`prefix`（默认 `/`，以 `/` 开头，≤500，无 `?`/`#`/`\`/`//`/`.`/`..` 段，末尾 `/` 规范化）、`upstreams`（1–8 个，不重复，`http(s)://`，**不含用户名/密码、query、fragment**，末尾 `/` 去掉）、`stripPrefix`（默认 false）、`headers`（≤30 个，名称转小写，不可覆盖保留头，值 ≤2000 且无 CR/LF/NUL）、`healthCheck`、`enabled`（默认 true）。

**匹配优先级**（仅 `enabled: true` 参与）：

1. `host` 精确匹配的路由优先于无 `host`（`host: null`）的路由，**与前缀长短无关**；比较时忽略请求 `Host` 的端口、大小写不敏感；
2. 同一 host 级别内，按**路径段边界**取最长 `prefix`；`/api` 匹配 `/api`、`/api/x`，不匹配 `/apix`；`/` 匹配所有路径；
3. 并列时 `updatedAt` 更新者优先，再按 `id` 升序（稳定）；
4. 无匹配 → `404 NO_ROUTE`；`.`/`..` 段、反斜杠、NUL（含编码/多重编码）路径 → `400 INVALID_PATH`。

**转发**：目标 = `upstream + 转发后 path + 原始 search`；`stripPrefix: true` 只去掉一次匹配到的前缀（恰为前缀时转发 `/`），query 原样保留；上游带路径前缀时（如 `http://127.0.0.1:9000/base`）保留并拼接；请求体**不解析、不缓冲**，原始流透传（受 `maxBodyBytes` 限制）。

### 轮询、健康检查与热更新

- 同一路由在可用 upstream 间轮询（按 `upstreams` 顺序，从持久游标开始循环）；选中后再次做 SSRF 校验，被拒绝则尝试下一候选；所有候选都被策略拒绝 → `403 UPSTREAM_NOT_ALLOWED`；
- 初始 `unknown` 仍参与轮询；`healthCheck.enabled && removeUnhealthy` 时才跳过 `unhealthy`；`enabled: false` 不探测、全部可用；`removeUnhealthy: false` 时 unhealthy 仍可能被选中；
- 健康检查默认：`enabled=true`、`path=/`、`intervalMs=15000`、`timeoutMs=3000`（必须 < interval）、`failThreshold=3`、`recoverThreshold=2`、`removeUnhealthy=true`；
- 探针：对 `upstream + healthCheck.path`（如 upstream `http://127.0.0.1:9000` + `/healthz`）发 `GET`，**不跟随重定向**；`2xx/3xx` 健康，`4xx/5xx`、网络错误、超时失败；探测前做 SSRF 校验（被拒绝则不实际请求并记失败）；
- 状态机：初始 `unknown`；首次成功 → `healthy`；`unknown`/`healthy` 连续失败达 `failThreshold` → `unhealthy`；`unhealthy` 后连续成功达 `recoverThreshold` 才恢复；记录 `consecutiveFailures/consecutiveSuccesses/lastCheckedAt/lastLatencyMs/lastError`；
- `registry.start()` 后到期的探测立即执行，之后按 `intervalMs` 周期；`stop()` 清定时器；`GET /api/v1/proxy/routes` 与 Web `/routes` 展示健康状态；
- **热更新**：通过 API 创建/更新/删除路由后立即 `registry.refresh()`，无需重启；直接改 SQLite 或只写 DB（server 未运行时的 CLI 回退）不会触发热更新——服务下次启动或通过 API/CLI 写入后生效；
- 全部 upstream 被剔除 → `503 NO_HEALTHY_UPSTREAM`。

### SSE 与 WebSocket

- **SSE**：Node `http1` 传输，不缓冲、不压缩；收到上游响应头后取消空闲超时，事件块随到随发；`curl -N` 可验证增量；前置代理需关闭缓冲；
- **WebSocket**：`gateway.server.on('upgrade')` + `ws`（`noServer`），不经过 HTTP 路由；同一套路由匹配、健康选择、SSRF 校验；`http(s)` 上游 ↔ `ws(s)`；保留 path+query；`Sec-WebSocket-Protocol` 全部发给上游，只回显上游选中的协议；不协商 `permessage-deflate`；上游握手超时 = `upstreamTimeoutMs`；转发 `route.headers`、`X-Forwarded-*`、`x-request-id`，`Host` 为上游 host；握手前失败（含无路由/SSRF/无健康 upstream/握手失败或超时）返回 HTTP JSON（404/403/503/502）后关闭；成功后双向转发并处理 close/error/背压；
- 说明：WS 失败返回的是 HTTP JSON（不是 WS 帧），多数客户端只显示握手失败，可看网关日志或 `curl -i` 诊断。

### 请求头、request-id 与 hop-by-hop

- **`x-request-id`**：入站合法（`[A-Za-z0-9._:-]{1,128}`）则沿用，否则 `randomUUID`；响应头回显；透传上游；日志带 `requestId`、`method`、`path`、`status`、`durationMs`；错误体 `error.requestId` 对齐；
- **`X-Forwarded-For`**：已有则追加 `, <remoteAddress>`，否则设为 `remoteAddress`；**`X-Forwarded-Proto`**：按网关与客户端之间是否 TLS 为 `http`/`https`；**`X-Forwarded-Host`**：原始 `Host`；`Host` 改写为上游 host；`route.headers` 合并（可覆盖客户端同名头；但 `x-request-id`、`X-Forwarded-*` 始终由网关写入，自定义头同名也会被覆盖）；
- **hop-by-hop 不转发/不回传**：`connection`、`keep-alive`、`proxy-connection`、`proxy-authenticate`、`proxy-authorization`、`te`、`trailer`/`trailers`、`transfer-encoding`、`upgrade`，以及 `Connection` 头中列出的头；客户端其余头（`authorization`、`cookie`、`content-type`、`accept`…）原样转发；上游响应头（除逐跳）原样返回；3xx 原样透传、不跟随；
- 自定义头不能覆盖：上述逐跳头 + `host`、`content-length`、`expect`；
- 网关错误统一 `{error:{code,message,requestId,details?}}`，不泄露堆栈/内部细节。

### 超时、请求体与错误码

- `gateway.upstreamTimeoutMs`（默认 30000，100–600000）：HTTP 转发连接/空闲超时、WS 上游握手超时；SSE 收到响应头后取消空闲超时；HTTP 超时 → `504 GATEWAY_TIMEOUT`；WS 握手失败或握手超时 → `502 BAD_GATEWAY`（JSON 后关闭）；
- `gateway.maxBodyBytes`（默认 10485760 = 10 MiB；最小 1024，最大 1 GiB）：`Content-Length` 超限转发前直接 413；chunked/未知长度用限长流包装，超限时中止并返回 413（若尚未发送响应）；请求体不解析不缓冲；
- 错误码：`400 INVALID_PATH`、`403 UPSTREAM_NOT_ALLOWED`、`404 NO_ROUTE`、`413 PAYLOAD_TOO_LARGE`、`502 BAD_GATEWAY`（连接失败/WS 握手失败或超时/重置）、`503 NO_HEALTHY_UPSTREAM`、`504 GATEWAY_TIMEOUT`（HTTP 上游超时）、`500 INTERNAL_ERROR`；路由 CRUD 的 SSRF 失败也是 400（非法 URL/协议/凭据）或 403（不在范围），`details.reason` 有 `invalid-url`/`unsupported-protocol`/`credentials-not-allowed`/`address-not-allowed`/`resolved-address-not-allowed`/`dns-resolution-failed`（网关连接时多候选拒绝原因汇总于 `details.refusals`）。

### SSRF 策略与白名单

**默认允许**：`localhost` 与任意 `*.localhost`（大小写不敏感、忽略末尾点、不走 DNS）；IPv4 回环 `127.0.0.0/8`、私有 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`；IPv6 回环 `::1`、唯一本地 `fc00::/7`；IPv4-mapped IPv6 先归一化。**默认拒绝**：公网地址/域名、链路本地 `169.254.0.0/16`（含云元数据 `169.254.169.254`）与 `fe80::/10`、`0.0.0.0`、CGNAT（`100.64.0.0/10`）、组播等。其它主机名每次校验用 `dns.lookup(host, {all:true})` 解析全部 A/AAAA，**所有**结果都须在允许范围，否则拒绝；解析失败拒绝。端口不参与策略。

**扩展**：`security.allowedUpstreamHosts`（最多 100 条）在默认范围上**追加**放行：

```yaml
security:
  allowedUpstreamHosts:
    - 'api.example.com' # 精确主机名（大小写不敏感、不带端口）
    - '*.internal.example.com' # 仅子域（不含 apex、不含 evil-internal.example.com）
    - '203.0.113.10' # 精确 IP
    - '10.20.0.0/16' # CIDR（ipaddr.js parseCIDR）
```

- 命中白名单的 hostname/字面 IP **直接放行并跳过 DNS 结果校验**（显式信任；DNS 重绑定风险由条目自行承担，只放行你控制的域名）；
- 未命中白名单则按默认规则重新解析并校验所有地址；策略在**创建/更新路由时**与**每次连接/探测前**都执行；
- 修改 `allowedUpstreamHosts` 后需重启服务端；URL 里的账号密码/query/fragment 永远不允许；
- 白名单是「防公网/元数据滥用」的默认安全策略，不是通用出口防火墙；upstream 自身发起的请求不在网关控制范围内。

### 示例：把本地应用挂到网关

```bash
# 本地应用监听 127.0.0.1:9000；把 /app 前缀转发到它（不去前缀）
pnpm devdock routes add --name app --prefix /app --upstream http://127.0.0.1:9000
curl -i http://localhost:8080/app/

# 带 host 的路由（用 app.localhost 访问；host 只写主机名）
pnpm devdock routes add --name app --host app.localhost --prefix / --upstream http://127.0.0.1:9000
curl -i http://app.localhost:8080/

# 接入你自己部署/托管的 Gitea（示例：https://gitea.example.com 或本机 127.0.0.1:3000）
# 需要公网目标时先加入 security.allowedUpstreamHosts，或使用本机隧道/内网地址
pnpm devdock routes add --name my-gitea --host gitea.localhost --prefix / --upstream http://127.0.0.1:3000
# 若 Gitea 的 ROOT_URL 带子路径（如 /gitea/）而自身路由在根路径，按实际行为设置 --strip-prefix：
pnpm devdock routes add --name my-gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000

pnpm devdock routes list
pnpm devdock routes remove app
```

> v0.3.0 不再自动创建/维护 `gitea` 路由；Gitea 部署、ROOT_URL、反向代理前缀与健康路径由你自行配置，devdock 只负责按路由转发。健康检查路径是相对于 upstream 的路径（如 `/api/healthz`），不包含路由前缀。

## CLI 与 server 的多进程访问策略

devdock 采用**单机多进程共享 SQLite** 的轻量模型，不引入额外守护进程：

| 访问方                                                                         | 数据库连接与行为                                                                                                                                                                                |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server`（控制 API + 网关 + watcher）                                          | 启动时用 `openDatabase` 打开 `<dataDir>/devdock.db`：WAL、`foreign_keys=ON`、`busy_timeout=5000`、`synchronous=NORMAL`，自动应用迁移；watcher 与 API 共用同一连接                               |
| CLI 的 API 优先命令（`routes list/add/remove`、`index` 非 watch、`status` 等） | 先做约 900ms 的 `/api/v1/health` 快速探测；可达则调用运行中的 API（路由写入可保证 `registry.refresh()` **立即热生效**）                                                                         |
| CLI 的离线回退（API 不可达）                                                   | 自己打开同一 `<dataDir>/devdock.db`（同样 WAL + `busy_timeout=5000`），通过 `ProxyRouteRepository` 写入；或创建本地 `DocIndexer` 做一次索引。**路由在服务下次启动后生效**（服务不监听 DB 变更） |
| `docs add/sync`                                                                | 直接读写配置/来源元数据并操作 `<dataDir>/repos/<rootName>`；API 可达且 roots 一致时走 API 索引，否则本地 DocIndexer 写入 DB 并提示重启                                                          |
| `serve --daemon` 的 server 进程                                                | 与 CLI 分离；CLI 只负责 spawn/健康轮询/写 pid/重定向日志；`serve --stop` 依据 pid 文件发送终止信号                                                                                              |
| `index --watch`                                                                | 本地启动第二个 watcher，与 server watcher 并存                                                                                                                                                  |

**并发要点**：

- SQLite WAL 允许读写并发，但**写者串行**；`busy_timeout=5000` 会自动重试最多约 5 秒；通常不会损坏数据，但多写者会偶发 `SQLITE_BUSY` 或延迟；
- **优先让运行中的 server 做写操作**（CLI 默认如此：API 优先）——这是推荐路径；离线回退只用于服务未运行或显式需要时；
- 不建议在 server 已 `watch: true` 时再跑 `index --watch`：不会坏数据，但会重复扫描、增加写竞争；`index --watch` 适合 server 未运行、或明确要单独维护索引的场景；
- 不要同时启动**两个 server** 指向同一数据目录（端口会冲突；即使改端口也会双 watcher/双 registry 争用）；不要在网络文件系统/NFS 上让多台机器同时写同一个 SQLite；
- watcher 的增量算法有 `mtime+size` 快速跳过与 `sha256` 复核，重复扫描是幂等的（`unchanged` 计数增加，不重复渲染）；
- server 优雅关闭（SIGINT/SIGTERM）会关闭 listener、WS、watcher、registry 与 DB；WAL 文件正常关闭后可合并；
- `status` / `open` 等只读命令不写 DB；`serve --stop` 通过 pid 文件停止 server，不影响数据与配置。

## 常见问题

更完整的排查步骤（含命令与日志位置）见 [故障排查](docs/guide/troubleshooting.md)；这里是最常见问题的快速索引。

| 问题                                                     | 快速处理                                                                                                                                                                                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **端口冲突**：3001/8080 被占用                           | `ss -ltnp \| grep -E ':(3001\|8080)'` 查占用；`init` 会建议/自动选空闲端口；改 `server.port`/`gatewayPort` 后重启 `serve`。详见 [端口冲突](docs/guide/troubleshooting.md#端口冲突)                                                                 |
| **502 Bad Gateway**                                      | 上游没监听/端口或 host 错/只绑了别的地址/WS 握手失败；`curl` 直连 upstream 对比，带 `x-request-id` 查 `~/.devdock/logs/server.log`。详见 [502](docs/guide/troubleshooting.md#502-bad_gateway)                                                      |
| **504 Gateway Timeout**                                  | 上游慢或卡住；`curl -w '%{time_total}'` 直连测量；调大 `gateway.upstreamTimeoutMs`（≤600000）并重启；SSE 要 `curl -N` 确认上游分块。详见 [504](docs/guide/troubleshooting.md#504-gateway-timeout)                                                  |
| **403 UPSTREAM_NOT_ALLOWED**                             | 目标不在默认允许范围（公网/链路本地/元数据等）；确需公网则把主机名/IP/CIDR 加入 `security.allowedUpstreamHosts`（不要带端口）并重启；查看 `details.reason`。详见 [403](docs/guide/troubleshooting.md#403-upstream_not_allowedssrf-拒绝)            |
| **404 NO_ROUTE**                                         | `host` 只写主机名、用 `localhost` 或 `-H 'Host: ...'`；`prefix` 按段边界；检查路由 `enabled`、是否已通过 API/CLI 写入并热生效。详见 [404](docs/guide/troubleshooting.md#404-no_route路由不匹配)                                                    |
| **503 NO_HEALTHY_UPSTREAM**                              | 所有 upstream 被健康检查剔除；检查 `healthCheck.path` 是 upstream 自身的路径（如 `/healthz`）、返回 2xx/3xx；临时 `enabled: false` 或 `removeUnhealthy: false`；等待恢复或重启。详见 [503](docs/guide/troubleshooting.md#503-no_healthy_upstream)  |
| **Web 未构建**：`/` 返回 404 JSON                        | `pnpm --filter @devdock/web build`（或 `pnpm build`）后重启/刷新；`init` 通常自动构建，失败只警告。详见 [Web 未构建](docs/guide/troubleshooting.md#web-未构建--页面异常)                                                                           |
| **主题切换 / 深色模式不生效**                            | 右上角三态控件（浅色/深色/跟随系统）；默认跟随系统；偏好存 `localStorage['devdock.theme']`，清除站点数据恢复跟随；`/theme-boot.js` 404 时重建 Web 并重启。详见 [主题 FAQ](docs/guide/troubleshooting.md#主题切换--深色模式不生效)                  |
| **日志在哪**                                             | daemon：`~/.devdock/logs/server.log`；前台：终端；`DEVDOCK_LOG_FILE` 写文件；`DEVDOCK_LOG_LEVEL=debug`；用 `x-request-id` 在日志中对齐。详见 [日志位置与采集](docs/guide/troubleshooting.md#日志位置与采集)                                        |
| **旧 v0.2 的 `up/down/logs/restart` 报 unknown command** | v0.3.0 已移除这些命令与 Docker/Gitea 编排；请自行管理 Gitea 等容器，用 `routes add` 接入、`docs add` 导入；旧 `gitea`/`runner` 配置加载时忽略并在保存后移除。详见 [从 v0.2.x 升级](#从-v02x-升级到-v030)                                           |
| **旧配置加载警告/未知字段**                              | 顶层 `gitea`/`runner` 会被忽略（重写后移除）；其它未知顶层键仍报错，请按错误字段修正。                                                                                                                                                             |
| **文档没出现 / 搜索不到**                                | 看 `GET /api/v1/docs/stats` 的 `errors` 与 `/index`；检查 frontmatter YAML、分类、大小、忽略目录、root 路径；修正后 `pnpm devdock index`；短查询（<3 字）走 LIKE 且有 5000 行扫描上限。详见 [索引与搜索](docs/guide/troubleshooting.md#索引与搜索) |
| **重置 / 清理**                                          | `serve --stop` → 需要时删除 `~/.devdock`（DB、日志、pid、repos）与 `~/.config/devdock/config.yaml`（确认路径）；只重建索引用 `pnpm devdock index`；旧的 Docker 卷/容器由你自己管理。详见 [重置与清理](docs/guide/troubleshooting.md#重置与清理)    |
| **`doctor` 说 git 缺失**                                 | 仅 `docs add/sync` 需要 git；安装 git（建议 ≥2.25）或忽略该警告；其它功能不受影响。                                                                                                                                                                |

## 开发与测试

### 开发

```bash
pnpm install

# 终端 A：后端（源码热重载；需要已有可读配置）
pnpm dev:server

# 终端 B：前端 Vite（http://localhost:5173，/api 代理到 127.0.0.1:3001）
pnpm dev:web
```

- 开发模式下，先用 `pnpm devdock init`（或手写配置）生成 `config.yaml`；`dev:server` 需要 3001 可用，若 `serve --daemon` 已在运行先 `pnpm devdock serve --stop`；
- 前端构建产物由 server 在 `apps/web/dist` 托管；`DEVDOCK_WEB_DIST_DIR` 可改路径；
- 代码分层（按现有源码约定）：`routes → controller → service → repository`；`packages/shared` 只放纯 schema/常量/纯函数（不导入 Node 内置）；`packages/core` 不依赖 Fastify/React；`apps/server` 负责 Fastify + 网关；`apps/cli` 负责命令与向导；
- ESM + TypeScript strict（`noUncheckedIndexedAccess`、`noImplicitOverride` 等）；相对导入带 `.js` 后缀；不使用 `any`；服务端日志用 pino；CLI 输出封装在 `apps/cli/src/ui`。

### 检查与构建

```bash
pnpm typecheck       # 所有包 tsc --noEmit
pnpm lint            # ESLint 9 flat config，--max-warnings=0
pnpm test            # 各包 Vitest（core/markdown/indexing/search/proxy/config、server、cli、web 纯函数/组件/主题测试）
pnpm build           # web → server → cli 等全部构建（tsup / vite）
pnpm check           # typecheck + lint + test
pnpm format:check    # Prettier 格式检查（pnpm format 可自动修复）
```

- 单包：`pnpm --filter @devdock/core test`、`pnpm --filter @devdock/server test`、`pnpm --filter @devdock/web test`、`pnpm --filter @devdock/cli test`；
- 构建产物：`apps/web/dist/index.html` + assets（含 `theme-boot.js`）、`apps/server/dist/server.js`、`apps/cli/dist/index.js`（带 shebang）；
- 构建后可直接运行：`node apps/cli/dist/index.js --help`、`DEVDOCK_CONFIG=... node apps/server/dist/server.js`；
- 文档自检：`node scripts/check-docs.mjs`（`--verbose`）；真实 YAML 合法性、渲染与清洗、索引与搜索由 core 单测与真实运行验证；
- 黑盒 smoke：`tests/e2e/smoke.mjs` 针对已启动实例运行（覆盖 health、Web/theme-boot、docs 索引/搜索、详情/资源、route CRUD 热更新、HTTP 头/request-id/2MB、SSE、502/404、SSRF、WebSocket 等；具体以脚本为准）；v0.3.0 已移除 Docker 相关断言。它创建并清理自己的临时 echo/WS 路由，不触碰已有路由；
- 真实 e2e 请使用独立 `HOME`、独立数据目录/配置与独立端口（如 13201/18280），不要影响已有 `local-workbench-*` 容器或真实数据。

### 验证方法与结果

> 以下为 **v0.3.0 最终验收（2026-12-22，WSL）**。环境：Node 26.15.1 / pnpm 12.30.1。v0.3.0 起 devdock 不再依赖 Docker（lockfile 无 `dockerode`，无 Dockerfile/Compose 服务）；本轮没有 Docker/Postgres e2e，旧 v0.1.0–v0.2.0 的 Docker/Postgres 验证结果不再适用于当前功能（历史仅见 CHANGELOG）。真实运行使用 dist CLI → dist server、独立 `HOME`/配置、端口 13201/18280。

| 验证项                         | 命令 / 方法                                                                                                   | 真实结果                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 依赖安装                       | `pnpm install --frozen-lockfile`                                                                              | **rc=0**；约 2s；lockfile 与依赖同步，**不含 dockerode**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 类型检查                       | `pnpm -r typecheck`                                                                                           | **rc=0**；37s；全部 5 个包完成                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Lint                           | `pnpm -r lint`                                                                                                | **rc=0**；104s；0 error / 0 warning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 单元/集成测试                  | `pnpm -r test`                                                                                                | **rc=0**；185s；**43 test files / 618 tests** 全部通过：shared 1/9、core 12/189、server 9/82、cli 8/210、web 13/128                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 构建                           | `pnpm -r build`                                                                                               | **rc=0**；6s；`apps/server/dist/server.js` 200,079 B；`apps/cli/dist/index.js` 34,204 B + dist chunks；`apps/web/dist` 508K：`index.html` 1,178 B、`theme-boot.js` 1,996 B、JS `index-bJKfBBsl.js` 408,682 B（gzip 约 125.23 kB）、CSS `index-BmuGw_Cp.css` 99,713 B（gzip 约 19.64 kB）；`node apps/cli/dist/index.js --version` → **0.3.0**                                                                                                                                                                                                                                                                                                                                  |
| 文档自检                       | `node scripts/check-docs.mjs`；`pnpm exec prettier --check .`                                                 | docs 自检 **0 errors / 0 warnings**：13 篇示例（research 3 / course 3 / literature 3 / book 3 / other 1）、88 条相对 `.md` 链接（13 篇有出链）、4 条本地图片引用、2 张 SVG；**docs/guide 7 篇**；README/指南本地链接 140；Prettier 通过                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| CLI 帮助 / 版本                | `node apps/cli/dist/index.js --help`；`--version`                                                             | 帮助冷启动约 **0.25s**；`--version` 输出 **0.3.0**；命令为 `init / serve / status / routes / docs / index / open / doctor / help / version`（**无 up/down/restart/logs**；`--help` 不出现 Docker/容器编排）                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 真实启动 / 无 Docker 端到端    | 独立 `HOME`/配置，端口 13201/18280：`init --yes` → health → docs → routes → index → open → stop               | `init --yes` **23.9s 成功**；配置 0600 且无 `gitea`/`runner`；`GET /api/v1/health` 200；`GET /` 200 且引用 `theme-boot.js`；`/theme-boot.js` 200、1,996 B；docs stats **13 篇 / watching=true / errors=0**；`status --json` 的 `control.online=true`、`docs=13`、`routes.count=0`；`routes add --name app --prefix /app --upstream http://127.0.0.1:<port> --strip-prefix`（source=api）→ 网关 `/app/hello` **200**、响应 `proxied:/hello`；`routes list` 显示 `health=healthy` → `routes remove`；`index --json` 走 API 返回 **unchanged 13**；`DEVDOCK_NO_OPEN=1 open` 仅输出控制台 URL；`serve --stop` 后 pid 删除、health 000、端口释放、无残留；未触碰 `/root/devdock` 等 |
| 黑盒 smoke（无 Docker）        | 独立实例启动后（`E2E_CONTROL_URL` / `E2E_GATEWAY_URL` / 可选 `E2E_API_TOKEN`）运行 `node tests/e2e/smoke.mjs` | 新 smoke（已去掉 Docker/Gitea 断言，增加 `theme-boot.js` 检查）**All 14 smoke checks passed**（v0.3.0 最终构建后实测，端口 13301/18380；`health=ok v0.3.0`；覆盖 health、Web/theme-boot、docs、搜索、详情/资源、route CRUD 热更新、HTTP 头/2MB、SSE、404/SSRF、WS 等；不再有 Docker 断言）；`/api/v1/docker/status` 返回统一 JSON 404，`devdock up` 为 unknown command rc=1                                                                                                                                                                                                                                                                                                    |
| Web 主题（浅色/深色/跟随系统） | v0.2.0 主题专项 + v0.3.0 全量测试回归                                                                         | 三态主题/首屏防闪烁实现保留：v0.2.0 时期有 20 张 light/dark 截图（1440/390/320）、Chromium 0 CSP 错误、`html[data-theme=light][data-theme-preference=system]`、meta `#f3f5f8`；主题测试（39 个）随 v0.3.0 web **13/128** 全过；**v0.3.0 未重做视觉 QA**，未做真实 OS 深浅切换浏览器驱动（由 hook/boot VM/DOM 测试覆盖）                                                                                                                                                                                                                                                                                                                                                        |
| GitHub / Gitea 文档导入        | `pnpm --filter @devdock/cli test`；导入规则/教程                                                              | `docs add/sync/list` 保留（Gitea 仅作为外部托管仓库/URL 来源，devdock 不部署 Gitea）；docs-import 相关测试随 CLI **8 files / 210 tests** 全部通过；真实 smart-HTTP/`file://` 流程验证记录见历史版本；v0.3.0 未单独重跑真实 Gitea 导入                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 清理                           | `serve --stop` 后检查 pid、端口、临时目录与残留                                                               | 临时 server 停止后 **health 000、pid 删除、端口 13201/18280 释放**；临时 HOME/配置与数据目录清理无残留；未触碰 `/root/devdock` 或既有 `local-workbench-*` 容器                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

> **说明**：v0.3.0 移除了 Docker/Gitea/runner/Postgres 部署及其 e2e；上表为 v0.3.0 最终代码的实际验收数字。旧 v0.1.0–v0.2.0 的 Docker/Postgres e2e 仅保留在 CHANGELOG 历史中，不代表当前版本功能。`tests/e2e/smoke.mjs` 已同步为无 Docker 版本（14 项），最终构建后实测 14/14。

## 依赖选型说明

> 原则：**以 Node ≥20 为最低运行时，选择同一代互相验证过、API 稳定的工具链**；不盲目追最新 major，避免新 major 提高最低 Node 版本、改变配置格式或与插件生态错位，导致安装/构建不可复现。实际版本以 `package.json` / `pnpm-lock.yaml` 为准。

### 为什么 pin 这些版本，而不是都用最新 major

- **Node ≥20、推荐 22 LTS**：`engines.node: >=20`；tsup 目标 `node20`。Vite 6、Vitest 3、TypeScript 5.9、ESLint 9、tsup 8、better-sqlite3 12 这一组在 Node 20/22 上成熟稳定；更新的 major（TypeScript 6、ESLint 10、Vite 7+、Vitest 4+ 等）往往抬高 Node 下限或带来配置/插件迁移成本，会让「Node 20 也能跑」这一目标变得脆弱；本项目当前不需要这些新 major 的特性；
- **TypeScript 5.9**（`typescript-eslint` 8.x 配套）：支持项目使用的 strict 选项（`noUncheckedIndexedAccess`、`noImplicitOverride`、`verbatimModuleSyntax` 等），与 ESLint 9 flat config + typescript-eslint 8、Vite 6 工具链配合稳定；不上 TS 6 以免与类型插件/编辑器行为产生不必要差异；
- **ESLint 9**（flat config，`@eslint/js` 9 + globals 16）：配置集中在根 `eslint.config.js`；与 typescript-eslint 8、eslint-plugin-react-hooks 7 配套；`--max-warnings=0`；
- **Vite 6 + @vitejs/plugin-react 4 + Vitest 3**：Vite 6 与 Vitest 3 属同一代兼容组合（Vitest 的 Vite 依赖对齐），React 19 与 plugin-react 4 可用；避免混用 Vite 7 与旧版 Vitest/插件造成 peer/行为不一致；
- **better-sqlite3 12**（^12.11.1）：同步 API 适合单进程 CLI/server 与事务化索引；对 Node 20/22 提供预编译/可编译支持；与 FTS5（SQLite 内置）配合直接执行原始 SQL；`pnpm-workspace.yaml` 的 `allowBuilds` 明确允许 `better-sqlite3` 与 `esbuild`，禁用 `cpu-features`、`protobufjs`、`ssh2` 的构建脚本以减少不必要的原生依赖；
- **tsup 8**（esbuild）：配置简单、启动快；server/cli 用 `tsup` 将 `@devdock/*` workspace 源码内联（`noExternal: [/^@devdock\//]`），第三方依赖保持 external 以尊重 pnpm 严格依赖布局；产物 ESM、`target: node20`、带 sourcemap；CLI 通过 banner 加 shebang。没有引入 Turborepo/Nx 等更重的 monorepo 编排；
- 其它：Fastify 5、React 19、React Router 7、TanStack Query 5、zod 4、yaml 2、chokidar 4、markdown-it 15、sanitize-html 2、highlight.js 11、gray-matter 4、ipaddr.js 2、ws 8、pino 10、commander 15、@clack/prompts 1、picocolors 1 —— 这些均为各库当前稳定 major/兼容组合，按功能最小化引入（未引入 Tailwind、组件库、ORM 之外的重型框架；未使用 drizzle-kit、shiki、@fastify/http-proxy、@fastify/websocket）。

### 为什么用 `@fastify/reply-from` + 自写 `ws`，而不是 `@fastify/http-proxy`

- 我们需要**按请求动态解析 upstream**（host+prefix 匹配、轮询、健康剔除、SSRF 校验、路径剥离），而不是「一条路由一个固定 target」；`@fastify/http-proxy` 的高层封装更偏向静态配置与内置的 http-proxy 行为，定制动态目标、错误信封、头部卫生与健康选择的成本更高；
- `@fastify/reply-from` 更底层：`reply.from(targetUrl, { timeout, rewriteRequestHeaders, rewriteHeaders, onError })` 可逐请求指定目标与超时，使用 Node `http1` 传输（避免 undici 的 body timeout 切断 SSE），并自动处理逐跳头；我们在此之上用 `onError` 映射 `504 GATEWAY_TIMEOUT`/`502 BAD_GATEWAY` 等统一 JSON；
- WebSocket 用 `ws` 的 `WebSocketServer({ noServer: true })` 监听 `gateway.server` 的 `upgrade` 事件，**复用同一套 `ProxyRegistry` 匹配/SSRF/健康逻辑**；`@fastify/http-proxy` 的 WS 配置是 per-route 的，难以与动态路由/健康状态联动；也不引入 `@fastify/websocket`（它面向路由级 WS handler）；
- 请求体不解析：网关移除默认 parser 并把原始流交给 `reply.from`；`@fastify/http-proxy` 的封装不便于做到这样的透明流式与 `maxBodyBytes` 限长流控制；
- 这样只保留一个代理实现（reply-from）与一个 WS 实现（ws），依赖更少、行为更可控。

### 为什么程序化迁移，而不是 drizzle-kit

- devdock 需要**开箱即用**：server/CLI 打开数据库（`openDatabase`）时自动应用迁移，不要求用户额外执行 `drizzle-kit migrate`，也不依赖构建时生成的迁移目录/配置文件；对 CLI 的离线回退、e2e 临时库、测试的 `:memory:` 都很友好；
- Schema 里有 FTS5 虚拟表、同步触发器和 `json_each` 等 SQLite 特性，Drizzle schema 无法完整表达，必须写原始 SQL；直接在 `migrations.ts` 里按版本管理这些 DDL/DML 更透明、可控、可测试（迁移幂等、触发器同步均有单测）；
- 运行时查询仍用 Drizzle ORM 做类型安全 CRUD；`drizzle-kit` 的交互式迁移生成/推演流程对本项目是额外工具链与不确定性，并非必需；
- 迁移在事务中幂等应用，测试覆盖 `applyMigrations` 重复执行与 FTS 触发器（中文 trigram MATCH）。

### 为什么 highlight.js，而不是 shiki

- `markdown-it` 的 `highlight` 回调是**同步**的；`highlight.js` 可同步高亮并返回 HTML（`<pre class="hljs" data-language="…"><code class="hljs language-…">…</code></pre>`），未知语言安全转义；`shiki` 需要异步加载/初始化（TextMate 语法、WASM/正则引擎、主题），引入额外的异步渲染管线与较大体积；
- devdock 只需要服务端同步渲染、CSS 类高亮、离线无网络依赖；`highlight.js` 的主题/令牌类可用少量自定义 CSS 覆盖，Web 端不加载外部字体或大主题包；
- 安全：高亮输出由 `markdown-it` 生成、经 `sanitize-html` 白名单清洗；未知语言走转义回退，不执行任何语法扩展。

### 为什么用 `ipaddr.js` 做 SSRF 校验

- SSRF 策略需要正确判定 IPv4/IPv6 的 loopback、private、unique-local、link-local 等范围，并支持白名单的**精确 IP 与 CIDR**；手写字符串前缀/数值比较容易在 IPv6、IPv4-mapped IPv6（`::ffff:127.0.0.1`）、非规范写法上出错；
- `ipaddr.js` 提供 `parse`/`parseCIDR`/`range()` 等成熟实现；对主机名解析出的全部 A/AAAA 逐一校验，对白名单条目做归一化与网段匹配；拒绝 `169.254.169.254` 等元数据地址、CGNAT、`0.0.0.0`、组播等有明确依据；
- 同时用于白名单的 `*.suffix` 等规则（配合 URL host 归一化与 DNS 解析结果），比在业务代码里堆正则更可靠、可单测（`proxy-policy` 测试覆盖）。

### 其它关键依赖

| 依赖                                                                                  | 作用 / 选择理由                                                                                                                   |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `zod` 4                                                                               | `packages/shared` 中统一的配置/DTO/请求校验 schema；服务端/CLI/Web 共用，错误可转为安全字段摘要                                   |
| `gray-matter` + `yaml`                                                                | frontmatter 解析（支持 YAML/JSON）；配置序列化 round-trip                                                                         |
| `markdown-it` + `markdown-it-anchor` + `markdown-it-task-lists` + `sanitize-html`     | GFM 渲染、中文友好标题锚点、TOC、严格清洗（allowlist）                                                                            |
| `chokidar` 4                                                                          | 跨平台文件监听（v4 轻量、无 glob 依赖）；事件去抖后增量索引                                                                       |
| `ws` 8                                                                                | 网关 WebSocket 升级、双向转发、背压与关闭清理；与 `@fastify/reply-from` 解耦                                                      |
| `pino` 10（`pino-pretty` dev）                                                        | 结构化 JSON 日志；每条带 requestId/method/path/status/durationMs；可写文件                                                        |
| `commander` 15 + `@clack/prompts` 1 + `picocolors` 1                                  | CLI 参数解析、交互向导与终端 UI；向导纯逻辑（`wizard.ts`）与展示分离，便于单测                                                    |
| `@fastify/*`（cors 11、helmet 13、static 11、swagger 9、swagger-ui 6、reply-from 12） | 与 Fastify 5 配套的官方/生态插件；CORS、安全头、静态 Web、Swagger 文档、代理底层                                                  |
| `Playwright` 等浏览器自动化                                                           | **未引入**：Web 以纯函数/组件/jsdom 测试为主；主题视觉 QA 用 Chromium headless 截图人工抽查（未加入 Playwright 依赖）；减少重依赖 |

## 安全边界与明确不做范围

> 完整威胁模型、加固清单与逐项说明见 [安全边界](docs/guide/security.md)。这里给出结论。

**做了什么**：

- 默认仅监听 `127.0.0.1`（控制 API/Web 与网关）；未配置 `apiToken` 时管理 API 仅回环可访问；配置 `apiToken` 后所有管理 API（`/health` 除外，含 assets）强制 `x-api-token`/Bearer（本机也一样）——常量时间比较，token 不写日志/错误；
- CORS 仅允许 `server.corsOrigins`；helmet 安全头（CSP、`nosniff`、frameguard、referrer policy 等）；CSP 为兼容本地开发与 Swagger UI 允许 inline 脚本/样式（图片允许 `data:`/`blob:`），XSS 主防线是服务端 Markdown 清洗；启用 TLS 时发送 HSTS；
- Markdown 严格白名单清洗 + `rel="noopener noreferrer"` + 外链 `target="_blank"`；资源接口 `realpath` 越界校验、扩展名白名单、SVG 沙箱 CSP；`/docs/*` 路径安全校验；搜索 snippet 先转义后只插 `<mark>`；
- 网关 SSRF：默认只允许本机/内网/`localhost`/`*.localhost`；默认拒绝公网、链路本地（含云元数据）、CGNAT、`0.0.0.0`、组播；白名单显式追加（精确 host、`*.suffix`、IP、CIDR）；每次连接/探测前校验；逐跳头剥离；请求体上限；错误不泄露堆栈；
- TLS 支持：手工 cert/key，控制 API 与网关都启用 HTTPS，WS 为 `wss`；非 ACME；
- 配置/日志/数据：`config.yaml` 原子写入 `0600`；API token 不写日志/错误；文档、索引、路由与日志都在本机；v0.3.0 不再管理任何 Docker 资源或凭据（旧 `gitea`/`runner` 段在加载时忽略、保存后被移除）；
- 主题偏好（`localStorage['devdock.theme']`）只是外观设置，不含敏感信息；`theme-boot.js` 为本地静态脚本、无外部请求。

**明确不做 / 非目标**（当前版本）：

- 多用户账户、OAuth/OIDC/LDAP、RBAC、多租户/团队隔离、审计日志、细粒度路由权限；
- Docker / Gitea / act_runner / Postgres 的部署或管理（v0.3.0 起移除；请自行部署/托管，用通用路由和 docs 导入接入）；
- 网关认证、WAF、速率限制、IP 黑名单、DDoS 防护；网关按设计是「谁能访问端口谁就能用路由」，默认只监听回环；
- 公网级暴露：对外请自备前置代理/防火墙与访问控制；`server.tls` 只加密客户端 ↔ devdock 监听端（控制 API 与网关；WS 为 `wss`），网关 → upstream 默认仍是 HTTP，且网关本身没有认证；
- ACME/Let's Encrypt 自动签发/续期/证书热加载（**手工 cert/key 支持**，ACME 不做）；
- Kubernetes/Helm、多机高可用、副本复制、自动故障切换、Windows 服务/systemd 单元/开机自启；
- 镜像仓库（Registry）、Git 镜像同步/远端克隆、Docker 镜像构建；
- 语义/向量搜索、中文分词、同义词、拼写纠错、LLM 问答（当前仅 BM25 trigram + LIKE 回退）；
- Markdown 的 Math/LaTeX、Mermaid、目录嵌入渲染；
- 密钥管理/Vault、静态数据加密、自动备份、日志轮转、自动升级/依赖巡检；
- 对自行部署的 Gitea 等服务的漏洞修复或隔离保证；其安全由你选择的部署与配置决定。

## 已知限制与下一步

### 已知限制

- **搜索**：trigram 不做中文分词；中文查询需 ≥3 字才走 FTS，两字词/短英文走 LIKE 且最多扫描 5000 行（旧文档可能漏召回）；整 token 子串匹配，查询越长越可能不命中；不支持 `OR`/`NEAR` 等运算符；不提供同义词、纠错、语义向量检索；无结果高亮加权学习。
- **文档渲染**：不渲染 Math/LaTeX、Mermaid、自定义容器；正文内原生 HTML 仅白名单子集；TOC 仅来自标题；`date` 只做字符串规范化，不做本地化显示；不索引 `.txt`/`.pdf` 等（仅作为资源提供）。
- **GitHub / Gitea 导入**：只接受 http/https 仓库链接（拒绝 URL 中凭据/查询串/片段；SSH 远端需用 git `url.<ssh>.insteadOf` 改写）；只导入单个 docs 子目录（不支持整仓/多目录/glob）；依赖系统 git（建议 ≥ 2.25；partial clone 不被服务端支持时 git 自动退回普通克隆）；不自动定期同步、无 Web 导入/同步按钮、无 `docs remove` 命令；`docs sync` 会 `git reset --hard` 覆盖导入目录内的本地修改；`docs.roots` 变更后需重启 `serve` 才能被其加载/监听（服务 roots 过期时命令会改用本地 DocIndexer 并提示）；git 命令默认 120s 超时；非 GitHub 主机按 Gitea 链接规则解析。
- **资源与 token**：`/api/v1/assets/*` 与其他管理 API 一样受 `apiToken` 保护；Web 对图片做了带 token 的 fetch→blob 处理，但文档内**非图片资源**（PDF/音视频等）的直接链接点击可能 401；外部客户端访问 assets 需要 token。Web 端图片请求不再直接使用原始 URL，复制图片地址/在新标签打开可能需 token。
- **TLS/端点 URL**：v1 的 `server.tls` 仅用于服务端监听（同时作用于控制 API 与网关）；`status`、`/api/v1/...` 等返回的端点 URL 仍按 `http://` 拼接，启用 TLS 时需自行改用 `https://`/`wss://`；无 ACME、无证书热加载、无自动续期。
- **单机单用户**：SQLite 单机；多写者靠 WAL + `busy_timeout` 重试，非多机/高可用方案；两个 server 不应共用同一 DB；无多用户/权限隔离；无审计日志；无速率限制。
- **网关**：无认证（依赖回环绑定/前置代理）；`host` 路由依赖 DNS/hosts 解析（`*.localhost` 大多数环境可用，Windows 可能需手写 hosts）；`upstreamTimeoutMs` 为统一值，不能按路由单独配置；不支持 HTTP/2 上游、gRPC、请求/响应改写、缓存、压缩、限流；WS 不协商 `permessage-deflate`；`removeUnhealthy: false` 时仍可能轮询到坏 upstream；健康探测为固定 `GET`（不能自定义方法/头/期望状态）。
- **v0.3.0 去 Docker / 升级**：`up`/`down`/`restart`/`logs`、Gitea/runner/Postgres 部署、自动 `gitea` 路由、Web `/services` 与 `/api/v1/docker/*` 已移除；旧 `gitea`/`runner` 配置加载时忽略、保存后移除（不自动删除旧 Docker 容器/卷/数据）；`DEVDOCK_GITEA_*`、`DEVDOCK_COMPOSE_PROJECT` 等无效；Gitea 等需自行部署并通过 `routes add`/`docs add` 接入；跨版本迁移旧 runner/管理员凭据不再保留。
- **平台/交互**：Windows 原生非首选（推荐 WSL2）；`/mnt/c` 上 watcher 可能不可靠；未做系统服务/开机自启；CLI 交互向导在非 TTY 必须 `--yes`；`doctor` 是辅助检查，不替代真实排查；`init` 自动构建 Web 失败时只警告（可能打开 `/` 看到 404 JSON）。
- **日志/运维**：pino JSON 日志不自动轮转；无内置备份调度；无 Web 多语言（中文界面）。
- **测试**：未做自动化浏览器 E2E；Web 以 Vitest/jsdom 测试为主，并已用 Chromium headless 做主题视觉抽查（v0.2.0 的 20 张 light/dark 截图）与 docs-only 冒烟回归；未做真实 OS 深浅切换的浏览器驱动（由 hook/boot VM/DOM 测试覆盖）。黑盒 smoke/真实运行依赖本机环境并在独立数据目录/端口下执行（见 [验证方法与结果](#验证方法与结果)）；部分平台差异（Windows 原生、macOS）未在所有环境实测。

### 下一步（候选方向）

- 搜索：混合排序/语义召回的可选实验模块（保持本地与可解释）、查询类型路由、摘要窗口与字段高亮增强；放宽/可配置 LIKE 扫描上限或为短查询建立额外索引。
- 文档：Math/Mermaid 可选渲染（安全沙箱）、更多资源类型、多根/标签管理 UI、批量导入/导出；`docs remove`、定时同步等导入增强。
- 代理：按路由超时与健康方法/期望状态、上游 mTLS、限流；更细的 SSRF 审计日志；WebSocket 压缩协商。
- 认证：真正的多用户/OIDC、路由级权限、审计日志、密钥托管（属于新范围，需单独设计）。
- 部署：ACME/证书自动续期、HTTPS 端点 URL 完整支持、日志轮转与备份命令、systemd 单元/Windows 服务。
- 质量：Playwright E2E、依赖自动升级与安全巡检。

## 相关文档

- [docs/README.md](docs/README.md)：文档索引
- [安装与快速开始](docs/guide/installation.md)
- [配置参考](docs/guide/configuration.md)
- [反向代理与路由](docs/guide/proxy.md)
- [文档库、索引与搜索](docs/guide/search.md)
- [GitHub / Gitea 文档导入](docs/guide/docs-import.md)
- [故障排查](docs/guide/troubleshooting.md)
- [安全边界](docs/guide/security.md)
- [示例文档库导览](docs/sample/README.md)
- [`.env.example`](.env.example)、[`scripts/check-docs.mjs`](scripts/check-docs.mjs)

> 仓库当前未附带 `LICENSE` 文件；在维护者明确许可证之前，请勿默认其可对外再分发。问题反馈时请先脱敏（不要贴 `config.yaml`、token、密码或未脱敏日志）。
