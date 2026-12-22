# devdock

> **本地开发坞**：Docker 服务编排 + Markdown 文档库 + 中文全文搜索 + 热更新反向代理。
> 一个本机运行的「文档 + 服务 + 代理」控制台：用一条命令把笔记、Gitea、CI runner 和本地 dev server 收进同一个入口，数据始终留在自己的机器上。

devdock 面向个人与小团队的本机开发场景：把 Markdown 笔记整理成可搜索、可互链的知识库；用动态路由把本地多个服务（含 Gitea）统一到 `localhost:8080` 之下；需要时在 Docker 里拉起 Gitea 与 act_runner。控制 API/Web 在 `3001`，网关在 `8080`，Gitea Web/SSH 在 `3000`/`2222`（均可配置）。

**文档入口**：[用户指南](docs/README.md) · [示例文档库](docs/sample/README.md) · [配置参考](docs/guide/configuration.md) · [反向代理](docs/guide/proxy.md) · [搜索](docs/guide/search.md) · [GitHub/Gitea 导入](docs/guide/docs-import.md) · [Docker 部署](docs/guide/docker.md) · [故障排查](docs/guide/troubleshooting.md) · [安全边界](docs/guide/security.md)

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
- [Docker 部署](#docker-部署)
- [Dockerfile：容器化运行 server](#dockerfile容器化运行-server)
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
- **增量索引与 watching**：`mtime+size` 快速跳过 → 内容 `sha256` 比对 → 仅变化文件重新渲染；文件删除/移出根自动清理；错误隔离并可在 `/index` 页面查看；文件变化约 100ms 去抖后重建。
- **文档管理台**：分类标签页、目录/标签过滤、分页、防抖搜索、文档详情（TOC、元信息、图片、相对链接）、索引状态与重建按钮。
- **GitHub / Gitea 导入**：`devdock docs add <url>` 用系统 git 浅克隆 + sparse-checkout **只检出**仓库内的 `docs` 子目录到 `<dataDir>/repos/<rootName>`，登记为文档根并索引；`docs sync` 按来源元数据更新（支持固定 ref）并重索引，`docs list` 查看来源；详见 [GitHub / Gitea 导入指南](docs/guide/docs-import.md)。

### Web 管理台与主题

- **页面**：`/` 文档库、`/docs/*` 详情、`/routes` 路由、`/services` 服务、`/index` 索引；中文响应式界面，无外部字体/网络依赖。
- **三态主题（v0.2.0）**：顶栏右侧分段控件「主题：浅色 / 深色 / 跟随系统」；桌面显示文字，窄屏/移动端显示图标（`aria-label` 浅色模式/深色模式/跟随系统、`aria-pressed`；支持键盘 `←`/`→`、Home/End、Enter/Space）。默认 `system`：首次访问跟随 `prefers-color-scheme`，OS 切换实时响应；选择浅色/深色后固定，不再受 OS 影响；偏好写入 `localStorage['devdock.theme']`（`light` / `dark` / `system`），跨标签页 `storage` 同步；非法或不可用存储回退 `system`；清除站点数据恢复跟随系统。
- **首屏防闪烁**：`apps/web/public/theme-boot.js`（外部静态脚本，无内联脚本、无外部请求）在 `<head>` 中、样式与主脚本之前同步设置 `html[data-theme]`、`html[data-theme-preference]`、`color-scheme` 与 `<meta name="theme-color">`（浅色 `#f3f5f8` / 深色 `#0a1019`）；无 JS 回退浅色。
- **深色适配**：`apps/web/src/theme.css`（独立 dark tokens；浅色 `styles.css` 零改动）覆盖侧栏、顶栏、卡片、表单、弹窗、路由、服务日志、索引图、文档 Markdown（表格、引用、行内代码、代码块、hljs tokens、`mark` 高亮、任务列表、图片）、移动导航、滚动条。

### 动态反向代理与网关

- **host + prefix 路由**：`host` 只写主机名（忽略端口），精确 host 优先，其次最长路径段前缀；`stripPrefix` 可选；CRUD 后**热生效**。
- **多 upstream 轮询 + 健康检查**：同一路由 1–8 个 upstream；跳过不健康目标；连续失败/连续成功阈值状态机（`unknown → healthy ↔ unhealthy`）；`removeUnhealthy` 可关闭。
- **SSE 与 WebSocket**：不缓冲的流式转发（SSE 收到响应头后取消空闲超时）；WS 走独立的 `upgrade` 处理，同一套匹配/健康/SSRF 策略，透传子协议。
- **请求头卫生**：`x-request-id` 校验/透传/回显；`X-Forwarded-For/Proto/Host`；剥离逐跳头；路由自定义头禁止覆盖保留头。
- **请求体上限**：`Content-Length` 与 chunked 流双重检查，超限 413；请求体不解析、不缓冲。
- **SSRF 防护**：默认只允许本机/内网/`localhost`/`*.localhost`；默认拒绝公网、链路本地（含云元数据 `169.254.169.254`）、CGNAT 等；`security.allowedUpstreamHosts` 可追加精确主机名、`*.suffix`、IP、CIDR（`ipaddr.js`）。
- **统一错误信封**：`{error:{code,message,details?,requestId}}`；`NO_ROUTE` 404、`UPSTREAM_NOT_ALLOWED` 403、`NO_HEALTHY_UPSTREAM` 503、`BAD_GATEWAY` 502、`GATEWAY_TIMEOUT` 504、`PAYLOAD_TOO_LARGE` 413、`INVALID_PATH` 400。

### Docker 编排：Gitea + act_runner

- `pnpm devdock up` 幂等编排 Gitea 1.26 与 act_runner；独立 Compose 网络 `<project>_devdock`、命名卷 `gitea_data` / `runner_data`、`restart: unless-stopped`、Gitea healthcheck。Gitea 数据库默认 **SQLite**，可选 **Postgres**（`gitea.database`，仅配置文件设置；postgres 模式新增私有 `postgres` 服务与 `postgres_data` 卷，`status` 仍只显示 gitea/runner）。
- 三种暴露模式：`path`（默认 `/gitea`，自动路由 **`stripPrefix: true`**）、`subdomain`（`gitea.<domain>`）、`direct`（直连 Gitea 端口）。
- 管理员账号与 `config.yaml` 保持同步（`create` / `change-password`）；runner 注册 token 可自动从 Gitea Admin API 获取或手工配置，**不写回配置、不打印**。
- `runner.dockerJobs` 控制是否把 `/var/run/docker.sock` 挂进 runner（高权限，仅可信仓库）；`init` 向导默认关闭。
- `down` 默认保留数据卷，`down --volumes` 才删除（不可恢复）；`status/logs/restart` 与 Web `/services` 页面可用；Docker 不可用时给出可操作的中文提示。

### CLI、管理台与服务端

- **CLI（`devdock`）**：`init` 向导 / `--yes`、`serve [--daemon|--stop]`、`up`、`down [--volumes]`、`restart`、`status`、`logs`、`routes list|add|remove`、`docs add|sync|list`、`index [--watch]`、`open [web|gitea]`、`doctor`。
- **控制 API（Fastify 5）**：`/api/v1/*` 覆盖文档、搜索、路由、Docker；Swagger UI 在 `/api/docs`；统一错误信封、requestId、CORS、helmet、日志脱敏。
- **Web 管理台（React 19 + Vite 6）**：`/` 文档库、`/docs/*` 详情、`/routes` 路由、`/services` 服务、`/index` 索引；中文响应式界面，无外部字体/网络依赖；支持浅色 / 深色 / 跟随系统三态主题（见上文「Web 管理台与主题」）。
- **本地优先与安全默认**：控制 API/Web 与网关默认只监听 `127.0.0.1`；未配置 `apiToken` 时管理 API 仅允许回环来源；配置后全部管理 API（含图片等 assets）都需 token（Web 自动带 token，图片用带 token 的 fetch→blob 渲染）；支持手工 TLS 证书（非 ACME）；`config.yaml` 与生成的 compose/runner 配置为 `0600`。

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
    DS["DockerService"]
  end

  subgraph Local["本地数据与来源"]
    ROOTS["Markdown 文档根"]
    DB[("SQLite devdock.db<br/>docs · docs_fts · proxy_routes · index_errors · meta")]
    FS["~/.devdock<br/>logs · compose · pid"]
  end

  subgraph Docker["Docker Engine（可选）"]
    GITEA["Gitea 容器<br/>:3000 / SSH :2222"]
    RUNNER["act_runner 容器"]
    UPS["其它本地 upstream 服务"]
  end

  Web -->|"/api/v1 + 静态资源"| API
  CLI -->|"API 优先（routes/index/status）"| API
  CLI -.->|"API 不可达时直连 DB"| DB
  CLI -->|"up / down / restart / logs"| Docker
  Ext --> GW

  ROOTS --> IDX
  IDX --> DB
  SEARCH --> DB
  REG --> DB
  API --> IDX
  API --> SEARCH
  API --> REG
  API --> DS
  API --> FS
  GW -.->|"匹配 / 健康选择 / SSRF 校验"| REG
  GW -->|"HTTP / SSE / WS"| GITEA
  GW -->|"HTTP / SSE / WS"| UPS
  DS -->|"docker compose / dockerode"| Docker
```

> README 中的 Mermaid 图在 GitHub / Gitea 等支持 Mermaid 的查看器中渲染；devdock 自身的 Markdown 渲染只做代码高亮，不执行 Mermaid。

数据流简述：

1. **文档**：`DocIndexer` 扫描文档根 → frontmatter + markdown-it + highlight.js + sanitize-html → 写入 `docs`（SQLite 触发器自动同步 `docs_fts`）→ API/Web 查询；watcher 监听变化。
2. **搜索**：`SearchService` 在 `docs` / `docs_fts` 上执行 FTS5 或 LIKE 回退，SQL 分页，生成安全 snippet。
3. **代理**：路由保存在 `proxy_routes`；`ProxyRegistry` 维护健康状态；网关每次请求解析 host+path → 选健康 upstream → SSRF 校验 → 转发；CRUD 后 `refresh()` 立即生效。
4. **Docker**：`DockerService` 用 `docker` CLI + `docker compose` 进行编排（`docker --version`、`docker info`、`docker compose ...`），用 dockerode（socket API）读取容器状态；生成 `<dataDir>/compose/compose.yaml` 与 `runner-config.yaml`。
5. **CLI**：优先通过运行中的控制 API 操作（路由/索引等，保证热生效）；API 不可达时回退到直连 SQLite / 本地 Docker；`up/down` 等容器命令直接调用 core 的 `DockerService`。

### 实际目录

```text
.
├─ apps/
│  ├─ cli/                 # `devdock` 命令（commander + @clack/prompts；tsup 构建）
│  │  └─ src/{index.ts,commands/,prompts/,ui/,lib/}
│  ├─ server/              # Fastify 5 控制 API + 网关 + WS + 静态 Web（tsup 构建）
│  │  └─ src/{server.ts,app.ts,routes.ts,config/,features/{docs,search,proxy,docker},gateway/,middlewares/,lib/,types/}
│  └─ web/                 # React 19 + Vite 6 + React Router 7 + TanStack Query 5
│     └─ src/{pages/,components/,api/,hooks/,lib/,styles.css,...}
├─ packages/
│  ├─ core/                # 领域与基础设施（不依赖 Fastify/React）
│  │  ├─ src/config/       # 配置加载/校验/保存/路径解析
│  │  ├─ src/db/           # better-sqlite3 + Drizzle 表、程序化迁移、FTS5
│  │  ├─ src/markdown/     # frontmatter、渲染、链接重写、安全清洗、资源校验
│  │  ├─ src/indexing/     # 扫描、增量索引、chokidar 监听
│  │  ├─ src/search/       # FTS5 trigram + LIKE 回退
│  │  ├─ src/proxy/        # SSRF 策略、健康检查、ProxyRegistry 路由解析、路径安全
│  │  ├─ src/docker/       # Compose/runner 配置生成、Gitea/runner 编排
│  │  └─ src/errors/       # AppError 体系
│  └─ shared/              # 纯契约：zod schema、DTO、常量、纯函数（不导入 Node 内置）
│     ├─ src/{config,doc,search,proxy,docker,api,constants,index}.ts
│     └─ tests/
├─ docs/
│  ├─ README.md            # 文档索引（用户指南 + 示例库）
│  ├─ guide/               # installation / configuration / proxy / search / docs-import / docker / troubleshooting / security
│  ├─ sample/              # 13 篇中文示例文档 + assets/ 两张安全 SVG
│  ├─ engineering-contract.md  # 内部实现约定（开发依据，不是用户指南）
├─ scripts/check-docs.mjs  # 零依赖文档自检（frontmatter/链接/图片/四类覆盖）
├─ tests/                  # 集成测试（Vitest）
├─ Dockerfile              # 多阶段构建：Node 22 + pnpm + server/web 产物（不含 Docker CLI）
├─ .env.example            # 服务端与 CLI 环境变量示例（不含真实秘密）
├─ package.json            # 根脚本与 devDependencies
├─ pnpm-workspace.yaml     # workspace: apps/*, packages/*；allowBuilds
├─ pnpm-lock.yaml
├─ tsconfig.base.json / eslint.config.js / .prettierrc / .editorconfig
└─ .gitignore              # 忽略 node_modules、dist、.env、.devdock 等
```

构建产物：`apps/web/dist`（静态站点，由 server 托管）、`apps/server/dist/server.js`、`apps/cli/dist/index.js`（`devdock` bin）；`packages/*` 由 server/cli 的 tsup 打进 bundle（`noExternal: [/^@devdock\//]`）。

## 前置条件

| 依赖                  | 要求                               | 说明                                                                                                                               |
| --------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Node.js               | **≥ 20，推荐 22 LTS**              | `package.json` 的 `engines.node` 为 `>=20`；tsup 目标 `node20`。请使用 WSL/Linux/macOS 的 Node；不要把 Windows 侧 Node 与 WSL 混用 |
| pnpm                  | **≥ 9**（仓库锁定 `pnpm@12.30.1`） | 根 `packageManager: pnpm@12.30.1`；建议 corepack 或安装同版本，避免 lockfile 差异                                                  |
| Docker Engine（可选） | **Docker + Compose v2**            | 只在使用 `up`/`init` 部署 Gitea/Runner 时需要；`docker --version`、`docker info`、`docker compose version` 可用                    |
| Docker 权限（可选）   | 能访问 Docker socket               | Linux/WSL：当前用户在 `docker` 组（或 root）；Docker Desktop：启用 WSL Integration                                                 |
| 浏览器                | 现代浏览器                         | 访问 `http://localhost:3001`                                                                                                       |

- **WSL2（Windows 推荐）**：在 WSL 里装 Node/pnpm 与 Docker（Docker Desktop WSL Integration 或 WSL 内 Docker Engine），命令都在 WSL shell 中执行；Windows 只用浏览器访问。路径与 `/mnt/c` 注意事项见 [安装指南](docs/guide/installation.md#windows--wsl-路径注意事项)。
- **Linux**：原生支持；后台服务用 `pnpm devdock serve --daemon`（**不提供** systemd 单元/开机自启）。
- **macOS**：Homebrew Node 22 + Docker Desktop/OrbStack 即可。
- **Windows 原生**：Node/pnpm 可在 PowerShell 运行，Docker Desktop 必需；但仓库脚本/文档按 POSIX 编写，推荐统一用 WSL。不要用 Windows Node 跑 WSL 里的项目再让 WSL Docker 去挂载路径。
- 若 `better-sqlite3` 没有匹配的预编译二进制，`pnpm install` 会走源码编译，需要 `python3`、`make`、`g++`（Linux/WSL 可用 `sudo apt-get install -y python3 make g++`）。
- Gitea 数据库默认 SQLite，无需额外数据库；如需 Postgres，在 `config.yaml` 中设置 `gitea.database`（见 [可选：Gitea 使用 Postgres](#可选gitea-使用-postgres)），并确保能拉取 `postgres:16-alpine`。
- 参考开发环境（仅作参考，不是最低要求）：WSL2 + Node 26.15.1、pnpm 12.30.1、Docker 29.10.2、Compose 5.8.1；实际以 `node -v`、`pnpm -v`、`docker version`、`docker compose version` 输出为准。推荐基线仍是 Node 22 LTS + pnpm 12。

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

`pnpm devdock init` 的默认流程（按实际实现顺序）：

1. 检查 Node、Docker/Compose 环境；
2. 选择数据目录（默认 `~/.devdock`）与文档根（默认把当前仓库的 `docs/sample` 登记为 `sample`）；
3. 检测端口（默认 3001 / 8080 / 3000 / 2222），冲突时建议空闲端口；`--yes` 自动选择；
4. 是否部署 Gitea（默认是）、是否部署 Runner（默认是）、是否允许 Docker 作业（**交互默认否**，`runner.dockerJobs: false`，标签用 host-only 的 `ubuntu-latest:host`）；
5. 管理员账号默认 `devdock` / `devdock@devdock.local`；首次生成 24 位随机强密码（含大小写、数字、符号），**只在成功摘要显示一次**（同时写入 0600 的 `config.yaml`）；
6. runner token 默认自动从 Gitea Admin API 获取（不写回配置）；也可选粘贴已有 token；
7. 以 0600 写入 `~/.config/devdock/config.yaml`、初始化 SQLite（按配置确保文档根目录存在）；
8. 按 `gitea.exposure`（默认 `path`，`/gitea`）执行 `up`：启动 Gitea/Runner、确保管理员与 runner token；
9. 创建/校正 `gitea` 代理路由（默认 `prefix=/gitea` + `stripPrefix=true`）；
10. 如果 `apps/web/dist/index.html` 不存在，自动执行 `pnpm --filter @devdock/web build`（失败只警告；`DEVDOCK_SKIP_WEB_BUILD=1` 可跳过）；后台启动 server（`serve --daemon`）并等待 `/api/v1/health` 就绪；
11. 打印控制台/Gitea 地址与管理员信息，做一次网关连通性验证（`/gitea/api/healthz` 等）；失败则非 0 退出并给出排查提示，**不会静默当作成功**。

> 失败时的状态：环境预检失败（例如 Docker 不可用且 `--yes`）不会写任何文件；若在写配置之后的 Docker `up`、路由或连通性验证阶段失败，`config.yaml`、SQLite 与（可能）容器/daemon 已经存在，CLI 会输出清理命令与「修复后重跑 `init --yes` 是幂等的」提示——不是事务回滚。

**没有 Docker 或只想用文档/代理**：

- 交互式 `init` 在 Docker 不可用时会提示原因并询问「跳过 Docker 部署，仅启动文档服务」；选是后 `gitea.deploy` 与 `runner.deploy` 为 `false`，仍会写配置并启动控制台/网关；
- `init --yes` 在 Docker 不可用（未安装 / daemon 未起 / 无权限 / 缺 Compose）时**直接失败、非 0、不写文件**；
- 也可以手写最小配置后 `pnpm devdock serve`，见 [安装指南 §3](docs/guide/installation.md#3-没有-docker-或暂时不部署-gitea)；
- 非 TTY 环境执行 `init` 且不带 `--yes` 会明确报错（退出码 2）。

验证首次启动：

```bash
curl -s http://127.0.0.1:3001/api/v1/health
curl -s http://127.0.0.1:3001/api/v1/docs/stats
curl -s 'http://127.0.0.1:3001/api/v1/search?q=语义检索'
curl -i http://localhost:8080/gitea/api/healthz     # 若部署了 Gitea（path 模式）
pnpm devdock status
```

浏览器打开 `http://localhost:3001`：应看到 13 篇示例文档；搜索「语义检索」命中项目 Alpha；`/docs/sample/research/project-alpha.md` 可看到正文、TOC、图片与相对链接；`/routes`、`/services`、`/index` 可管理路由、服务与索引。顶栏右侧可切换「主题：浅色 / 深色 / 跟随系统」（默认跟随系统，偏好保存在本机浏览器；详见 [主题切换 / 深色模式不生效](docs/guide/troubleshooting.md#主题切换--深色模式不生效)）。若 `/` 返回 404 JSON「Web 前端尚未构建」，执行 `pnpm build`（或 `pnpm --filter @devdock/web build`）后重启/刷新。

停止与再次启动：

```bash
pnpm devdock serve --stop        # 停止 init 启动的后台 server
pnpm devdock serve --daemon      # 再次后台启动（已在运行则直接成功返回）
pnpm devdock serve               # 前台运行；Ctrl+C 退出
pnpm devdock down                # 只停容器；加 --volumes 才删数据卷
```

更多： [安装与快速开始](docs/guide/installation.md) · [Docker 部署](docs/guide/docker.md)

## 命令参考

所有 CLI 命令通过根脚本 `pnpm devdock <command>` 运行（等价于 `tsx apps/cli/src/index.ts`，无需全局安装）；也可以 `pnpm build` 后运行 `node apps/cli/dist/index.js`。`--help` 可查看每个命令的完整参数。

**启动速度**：`node apps/cli/dist/index.js --help` / `--version` 采用懒加载 + 代码分割，冷启动约 **0.2–0.3 秒**；`pnpm devdock --help`（tsx 源码模式）约 1 秒级；重命令在 WSL `/mnt/c` 上冷启动仍可能 **5–13 秒**（如 `routes` 本地回退约 5 秒、`index` 本地约 12 秒，包含 tsx/依赖加载），这是加载耗时而非挂起；命令输出后会 flush 并显式退出，不会滞留约 30 秒。

**全局选项**（可放在命令前或后，含 `routes` 等子命令）：

```bash
pnpm devdock --config /path/to/config.yaml status
pnpm devdock status --config /path/to/config.yaml
```

**退出码**：`0` 成功；`1` 运行失败（Docker/API/SSRF 拒绝/未找到/端口冲突等），以及 commander 的命令行解析错误（未知命令、缺少必需参数、未知选项等）；`2` 业务用法/参数错误（非 TTY 运行 `init` 且无 `--yes`、非法 `--tail`/服务名/target、`serve --daemon` 与 `--stop` 同时使用、非法 `DEVDOCK_SERVE_TIMEOUT_MS` 等）；`130` 用户取消向导（Ctrl+C）。错误写 stderr；`--json` 时 stdout 只输出 JSON、提示信息走 stderr。`DEVDOCK_DEBUG=1` 显示错误堆栈，默认只给简洁中文提示。

### CLI 命令

| 命令                                                                                                                                                                                                        | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `init [--yes]`                                                                                                                                                                                              | 初始化向导：环境检查、数据目录/文档根、端口、Gitea/Runner、管理员、runner token、写配置、启动。`--yes` 非交互使用默认答案；Docker 不可用时 `--yes` 失败且不写文件；已存在配置会作为默认答案（保留高级字段/密码）                                                                                                                                                                                                                                                                                 |
| `serve [--daemon] [--stop]`                                                                                                                                                                                 | 启动控制 API + 网关（托管 Web）。默认前台；`--daemon` 后台启动并写 `<dataDir>/devdock.pid`、日志到 `<dataDir>/logs/server.log`，等待健康检查默认 **120 秒**（`DEVDOCK_SERVE_TIMEOUT_MS` 可调，超时才终止并打印脱敏日志尾部）；已在运行则提示并成功返回；`--stop` 停止由 pid 文件管理的 server（前台 `serve` 也会写 pid，因此同样可被 stop；不影响容器）。源码运行（`pnpm devdock`）优先 tsx 启动 server 源码，构建产物运行优先 `dist/server.js`；`DEVDOCK_SERVER_MODE=auto\|source\|dist` 可强制 |
| `up`                                                                                                                                                                                                        | 生成 compose/runner 配置并编排 Gitea（及 Runner），等待就绪、确保管理员与 token；幂等；需要 Docker                                                                                                                                                                                                                                                                                                                                                                                               |
| `down [--volumes]`                                                                                                                                                                                          | 停止并移除本项目容器；默认**保留**命名卷；`--volumes` 同时删除 `gitea_data` / `runner_data`（不可恢复）                                                                                                                                                                                                                                                                                                                                                                                          |
| `restart [service]`                                                                                                                                                                                         | 重启容器；`service` 为 `gitea` / `runner` / `all`（默认 `all`）；不重新生成配置，改配置请用 `up`                                                                                                                                                                                                                                                                                                                                                                                                 |
| `status [--json]`                                                                                                                                                                                           | 显示 Docker 环境、Compose、Gitea/Runner 容器状态、访问地址与控制 API 在线状态；Docker 不可用时给可读提示、不抛栈，但**退出码为 1**（Docker 环境就绪时即使控制 API 未运行也返回 0）                                                                                                                                                                                                                                                                                                               |
| `logs [service] [--tail <n>]`                                                                                                                                                                               | 查看容器日志；`service` 默认 `gitea`（可选 `runner`）；`--tail` 默认 100，范围 1–2000                                                                                                                                                                                                                                                                                                                                                                                                            |
| `routes list [--json]`                                                                                                                                                                                      | 列出代理路由。服务运行时带实时健康状态（走 API）；服务未运行时显示 DB 中保存的配置                                                                                                                                                                                                                                                                                                                                                                                                               |
| `routes add --name <name> [--prefix <prefix>] [--host <host>] --upstream <url>... [--strip-prefix] [--no-health-check] [--no-remove-unhealthy] [--header "Name: value"]... [--health-path <path>] [--json]` | 新增路由。`--upstream` 可重复；`--prefix` 默认 `/`；`--header` 可重复；`--health-path` 默认 `/`；写入后热生效（API 可达时）                                                                                                                                                                                                                                                                                                                                                                      |
| `routes remove <id\|name> [--json]`                                                                                                                                                                         | 按 ID 或名称删除路由；同样优先走 API 热生效                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `docs add <url> [--name <name>] [--path <subdir>] [--ref <ref>] [--no-index] [--json]`                                                                                                                      | 从 GitHub / Gitea 链接导入仓库内的 docs 文件夹：仅 sparse-checkout 目标子目录到 `<dataDir>/repos/<rootName>`，追加 `docs.roots`（保留其他根/字段、0600）并索引。GitHub：`.../<owner>/<repo>[.git]`、`.../tree/<ref>[/<subdir>]`；Gitea：`http(s)://<host>[/<prefix>]/<owner>/<repo>[.git]`、`.../src/branch\|tag/<ref>[/<subdir>]`。默认 ref=远端默认分支、subdir=docs，`--path`/`--ref` 可覆盖；失败回滚且不覆盖已有数据（详见 [导入指南](docs/guide/docs-import.md)）                          |
| `docs sync [name] [--json]`                                                                                                                                                                                 | 按 `<dataDir>/repos/<rootName>.source.json` 更新导入仓库（固定 ref 或默认分支：`fetch --depth 1` + `reset --hard FETCH_HEAD`）并重索引；省略 name 同步全部导入根（手动根跳过），指定手动根/无元数据时报错说明                                                                                                                                                                                                                                                                                    |
| `docs list [--json]`                                                                                                                                                                                        | 列出已配置根与导入来源（GitHub/Gitea、ref、subdir、来源 URL、cloneUrl、元数据与目录状态）；只读配置与来源元数据，不需要控制服务运行                                                                                                                                                                                                                                                                                                                                                              |
| `index [--watch] [--json]`                                                                                                                                                                                  | 重建索引。不带 `--watch` 时 API 优先（运行中的 server 执行），API 不可达则本地 DB + indexer；`--watch` 启动本地监听并持续运行到 Ctrl+C；输出 `indexed/unchanged/removed/errors`                                                                                                                                                                                                                                                                                                                  |
| `open [web\|gitea]`                                                                                                                                                                                         | 用系统浏览器打开控制台（默认 `web`）或 Gitea；`DEVDOCK_NO_OPEN=1` 只打印 URL；Gitea 未部署时给提示                                                                                                                                                                                                                                                                                                                                                                                               |
| `doctor [--json]`                                                                                                                                                                                           | 环境/配置/数据目录/SQLite/Docker/控制 API/Web 资源/仓库入口自检；只读；阻塞项返回非 0，警告项不影响退出码                                                                                                                                                                                                                                                                                                                                                                                        |
| `version` / `--version`                                                                                                                                                                                     | 打印 CLI 版本                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`routes add` 的默认健康检查：`enabled=true`、`path=/`、`intervalMs=15000`、`timeoutMs=3000`、`failThreshold=3`、`recoverThreshold=2`、`removeUnhealthy=true`。`--no-health-check` 等价 `enabled=false`；`--no-remove-unhealthy` 等价 `removeUnhealthy=false`。修改已有路由的完整字段（多 upstream、自定义头、阈值等）推荐 Web `/routes` 页面；CLI 的 `routes add` 也支持常用字段。

### 从 GitHub / Gitea 导入 docs（`docs add / sync / list`）

完整规则、失败语义与排错见 [GitHub / Gitea 导入指南](docs/guide/docs-import.md)。常用命令：

```bash
# GitHub 公开仓库：默认分支 + ./docs（默认 ref=默认分支、subdir=docs）
pnpm devdock docs add https://github.com/owner/repo

# GitHub /tree/<ref>[/<subdir>]；--name 指定根名（默认由仓库名 slug 化，冲突自动加 -2/-3）
pnpm devdock docs add https://github.com/owner/repo/tree/main/docs/guide --name guide

# Gitea 浏览器链接（经 devdock 网关 /gitea 路径代理；部署前缀会保留在 clone URL 中）
pnpm devdock docs add http://localhost:8080/gitea/owner/repo/src/branch/main/docs

# 也可以直连 Gitea（无前缀）；tag 用 /src/tag/<ref>
pnpm devdock docs add http://localhost:3000/owner/repo/src/tag/v1.0/docs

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

| 命令                   | JSON 形状                                                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes list --json`   | `{ source: "api" \| "local", gateway: { host, port, baseUrl }, items: ProxyRouteView[] }`                                                             |
| `routes add --json`    | `{ source, route }`                                                                                                                                   |
| `routes remove --json` | `{ source, id, name, deleted: true }`                                                                                                                 |
| `index --json`         | 裸 `ReindexResponse`：`{ indexed, unchanged, removed, errors, total, durationMs, completedAt }`                                                       |
| `docs add --json`      | `{ root, metadata, configPath, dataDir, repoDir, metadataPath, index, indexSource, serverStale }`（`--no-index` 时 `index`/`indexSource` 为 `null`）  |
| `docs sync --json`     | `{ synced: [{ name, path, metadata, previousCommit, commit, updated }], skipped: [{ name, reason }], index, indexSource, serverStale }`               |
| `docs list --json`     | `{ configPath, dataDir, reposDir, items: [{ name, path, kind: "imported" \| "manual", metadata, repoDir, repoExists, pathExists, metadataError? }] }` |
| `status --json`        | `{ configPath, dataDir, docker, control: { online, url }, gateway, gitea, proxyMode, serverLogFile }`                                                 |
| `doctor --json`        | `{ ok, configPath, checks }`（阻塞项 `ok: false` 时退出码 1，警告项不影响退出码）                                                                     |

### 根目录脚本

| 脚本                                | 命令                                       | 说明                                                                                          |
| ----------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `pnpm devdock`                      | `tsx apps/cli/src/index.ts`                | 运行 CLI（开发/源码模式）                                                                     |
| `pnpm dev:server`                   | `tsx watch apps/server/src/server.ts`      | 后端源码热重载；需要可读配置                                                                  |
| `pnpm dev:web`                      | `pnpm --filter @devdock/web dev`           | Vite 开发服务器（`http://localhost:5173`，`/api` 代理到 `127.0.0.1:3001`）                    |
| `pnpm build`                        | `pnpm -r build`                            | 构建 web/server/cli 等全部包；产物在 `apps/*/dist`                                            |
| `pnpm typecheck`                    | `pnpm -r typecheck`                        | 所有包 TypeScript 严格检查                                                                    |
| `pnpm lint`                         | `pnpm -r lint`                             | ESLint 9（flat config，`--max-warnings=0`）                                                   |
| `pnpm test`                         | `pnpm -r test`                             | 各 workspace 包的 Vitest 测试；黑盒 smoke 测试（`tests/e2e/smoke.mjs`）单独针对已启动实例运行 |
| `pnpm format` / `pnpm format:check` | Prettier                                   | 代码格式化 / 检查格式                                                                         |
| `pnpm check`                        | `pnpm typecheck && pnpm lint && pnpm test` | 提交前快速门禁（不含 build）                                                                  |

单包命令示例：`pnpm --filter @devdock/server test`、`pnpm --filter @devdock/core typecheck`、`pnpm --filter @devdock/web build`。

### HTTP API 速查

控制 API 前缀 `/api/v1`。除 `GET /api/v1/health` 外均受 `localOnlyGuard` 保护（见 [配置参考：apiToken](#配置参考) 与 [安全边界](docs/guide/security.md)）。

| 方法与路径                                                  | 说明                                                                                                           |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/health`                                        | 健康检查（免 token）；`{status:"ok",name,version,uptimeSeconds,timestamp}`                                     |
| `GET /api/v1/docs?page&pageSize&directory&tag&category`     | 文档列表（不含 html）；`pageSize` 默认 20、最大 100；`directory` 前缀匹配（含子目录）、`tag` 不区分大小写      |
| `GET /api/v1/docs/stats`                                    | 文档统计、分类/目录/标签聚合、索引状态与错误、DB 大小                                                          |
| `POST /api/v1/docs/reindex`                                 | 请求体 `{}`（可省略，按 `{}` 处理）；执行一次增量重扫并返回结果                                                |
| `GET /api/v1/docs/*`                                        | 文档详情（通配路径 = URL 编码的 `root/相对路径`），含 `html`、`toc`、`frontmatter`                             |
| `GET /api/v1/assets/*`                                      | 文档根内相对资源（按段编码的 `root/相对路径`）；白名单扩展名、realpath 越界检查                                |
| `GET /api/v1/search?q&page&pageSize&category&directory&tag` | 搜索；`q` ≤200 字符，`pageSize` 最大 100                                                                       |
| `GET /api/v1/proxy/routes`                                  | 路由列表 + 网关地址 + 每个 upstream 的健康状态                                                                 |
| `POST /api/v1/proxy/routes`                                 | 创建路由（201）；SSRF 校验失败 400/403；重名 409；写入后热生效                                                 |
| `GET/PUT/DELETE /api/v1/proxy/routes/:id`                   | 单条获取/更新/删除（API 仅按 id；CLI `routes remove` 可传 id 或 name）；更新同样校验 SSRF；不存在 404          |
| `GET /api/v1/proxy/whitelist`                               | 默认允许范围与配置的白名单                                                                                     |
| `GET /api/v1/docker/status`                                 | Docker 环境 + 容器状态 + 端点（Docker 不可用也返回 200）                                                       |
| `POST /api/v1/docker/up`                                    | 执行 `up`（可能耗时）；body 可省略；返回操作结果与最新状态                                                     |
| `POST /api/v1/docker/down`                                  | body `{removeVolumes?: boolean}`（可省略；默认 `false`）；返回操作结果与状态                                   |
| `POST /api/v1/docker/restart`                               | body `{services?: ["gitea"\|"runner"]}`（可省略；默认全部）                                                    |
| `GET /api/v1/docker/logs?service=gitea\|runner&tail=100`    | 读取容器日志（`tail` 1–2000）                                                                                  |
| `GET /api/docs`                                             | Swagger UI；OpenAPI JSON 在 `/api/docs/json`；不在 `/api/v1` 下，配置 apiToken 时也可打开（调用 API 需 token） |

示例：

```bash
# 创建一条本地路由（把 /api 转发到 127.0.0.1:9000）
curl -s -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
  -H 'content-type: application/json' \
  -d '{"name":"api","prefix":"/api","upstreams":["http://127.0.0.1:9000"]}'

# 配置了 apiToken 时
curl -s -H 'x-api-token: <token>' http://127.0.0.1:3001/api/v1/docs/stats
# 或
curl -s -H 'Authorization: Bearer <token>' 'http://127.0.0.1:3001/api/v1/search?q=语义检索'
```

## 配置参考

完整字段/约束/示例见 [配置参考](docs/guide/configuration.md)；这里给出最常用的全貌。

### 位置与优先级

```text
--config <path>   >   DEVDOCK_CONFIG   >   ~/.config/devdock/config.yaml
```

- 默认位置：`~/.config/devdock/config.yaml`（WSL/Linux 的 `~` 是 Linux 家目录，**不是** `C:\Users\...`）；
- 配置是 YAML；各层对象都是 strict：**未知字段会被拒绝**；YAML 语法错误会报行列；校验失败会给出字段路径；
- 配置中的 `dataDir`、`docs.roots[].path`、`server.tls.certFile/keyFile` 支持 `~` 与相对路径（**相对配置文件所在目录**）；devdock 保存时写绝对路径；
- `config.yaml` 被 devdock 写入时为原子替换、POSIX 权限 **0600**（可能含管理员密码/API token/runner token）；不要提交或外传；
- 配置**只在服务启动时读取**；修改后需重启 `serve`（`pnpm devdock serve --stop` → `pnpm devdock serve --daemon`）。路由热更新由 API 完成，不写在 `config.yaml`。

### 字段与默认值

| 字段                                        | 默认                                                                      | 说明                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                                   | `1`                                                                       | 配置版本（字面量 1）                                                                                                                                                                                                                                                                                                                |
| `dataDir`                                   | `~/.devdock`（`init` 默认）                                               | 必填；SQLite、日志、pid、生成的 compose/runner 配置                                                                                                                                                                                                                                                                                 |
| `docs.roots[]`                              | `init`：仓库 `docs/sample` → 根名 `sample`                                | 1–32 个 `{name, path}`；`name` 匹配 `[A-Za-z0-9][A-Za-z0-9._-]*`、≤40、不区分大小写唯一                                                                                                                                                                                                                                             |
| `docs.watch`                                | `true`                                                                    | 是否监听并自动增量重建索引                                                                                                                                                                                                                                                                                                          |
| `docs.ignore`                               | `.git` `.obsidian` `.trash` `node_modules` `dist` `coverage`              | 按路径段忽略；最多 100 条；以 `.` 开头的段总是跳过                                                                                                                                                                                                                                                                                  |
| `docs.maxFileBytes`                         | `2097152`（2 MiB）                                                        | 1024–52428800；超过的文件不解析并记入 `index_errors`                                                                                                                                                                                                                                                                                |
| `server.host` / `server.port`               | `127.0.0.1` / `3001`                                                      | 控制 API + Web 监听                                                                                                                                                                                                                                                                                                                 |
| `server.gatewayHost` / `server.gatewayPort` | `127.0.0.1` / `8080`                                                      | 网关监听；必须与 `server.port` 不同                                                                                                                                                                                                                                                                                                 |
| `server.corsOrigins`                        | `http://localhost:5173`、`http://127.0.0.1:5173`                          | 允许的浏览器 Origin，最多 50 条                                                                                                                                                                                                                                                                                                     |
| `server.apiToken`                           | 未设置                                                                    | 16–256 字符；配置后除 `/health` 外的管理 API（含 assets）都需 `x-api-token` 或 `Authorization: Bearer`；**回环访问也一样**                                                                                                                                                                                                          |
| `server.tls`                                | 未设置                                                                    | `{certFile, keyFile}`；配置后**控制 API 与网关都启用 HTTPS**（WS 为 `wss`）；手工证书，无 ACME                                                                                                                                                                                                                                      |
| `server.logLevel`                           | `info`                                                                    | `fatal`/`error`/`warn`/`info`/`debug`/`trace`/`silent`                                                                                                                                                                                                                                                                              |
| `gateway.upstreamTimeoutMs`                 | `30000`                                                                   | 100–600000；HTTP 转发/WS 握手超时；SSE 收到响应头后取消空闲超时                                                                                                                                                                                                                                                                     |
| `gateway.maxBodyBytes`                      | `10485760`（10 MiB）                                                      | 1024–1073741824；请求体上限，超限 413                                                                                                                                                                                                                                                                                               |
| `security.allowedUpstreamHosts`             | `[]`                                                                      | 最多 100 条；在默认允许范围之上追加；精确 host、`*.suffix`、IP、CIDR；命中即放行（跳过 DNS 结果校验）                                                                                                                                                                                                                               |
| `gitea.deploy`                              | `false`（`init` 默认开启）                                                | 是否编排 Gitea；`true` 时 `admin` 必填                                                                                                                                                                                                                                                                                              |
| `gitea.image`                               | `gitea/gitea:1.26`                                                        | Gitea 镜像                                                                                                                                                                                                                                                                                                                          |
| `gitea.webPort` / `gitea.sshPort`           | `3000` / `2222`                                                           | 宿主机端口；`gitea.deploy: true` 时四端口互不相同                                                                                                                                                                                                                                                                                   |
| `gitea.bindHost`                            | `127.0.0.1`                                                               | Gitea 端口绑定地址                                                                                                                                                                                                                                                                                                                  |
| `gitea.domain`                              | `localhost`                                                               | Gitea 对外域名（用于 `ROOT_URL`/SSH clone 地址）                                                                                                                                                                                                                                                                                    |
| `gitea.admin`                               | 未设置                                                                    | `{username, email, password}`；`deploy: true` 必填；`password` 8–128                                                                                                                                                                                                                                                                |
| `gitea.database`                            | `{ type: "sqlite" }`                                                      | 仅配置文件设置（`init` 向导不询问、默认 SQLite；已有 Postgres 配置重跑 `init` 会保留）。SQLite：`{type:"sqlite"}`；Postgres：`{type:"postgres", image?:"postgres:16-alpine", database?:"gitea", username?:"gitea", password:"8–128 必填"}`。`password` 敏感（0600 配置/compose、不进日志，`docker inspect` 可见）；详见 Docker 章节 |
| `gitea.exposure.mode`                       | `path`                                                                    | `path` / `subdomain` / `direct`                                                                                                                                                                                                                                                                                                     |
| `gitea.exposure.pathPrefix`                 | `/gitea`                                                                  | 仅 `path` 模式；以 `/` 开头、≤200                                                                                                                                                                                                                                                                                                   |
| `runner.deploy`                             | `false`（`init` 默认开启）                                                | 需要 `gitea.deploy: true`                                                                                                                                                                                                                                                                                                           |
| `runner.image`                              | `gitea/act_runner:latest`                                                 | runner 镜像                                                                                                                                                                                                                                                                                                                         |
| `runner.name`                               | `devdock-runner`                                                          | 1–60、合法标识符                                                                                                                                                                                                                                                                                                                    |
| `runner.labels`                             | `["ubuntu-latest:docker://docker.gitea.com/runner-images:ubuntu-latest"]` | 最多 30 条；`init` 新建时 `dockerJobs=false` 配 `ubuntu-latest:host`                                                                                                                                                                                                                                                                |
| `runner.dockerJobs`                         | `true`（schema）；`init` 默认 `false`                                     | true：挂载 `/var/run/docker.sock` 并让作业容器使用 `<project>_devdock` 网络；高风险                                                                                                                                                                                                                                                 |
| `runner.registrationToken`                  | 未设置                                                                    | 8–500 字符；手工提供时优先使用                                                                                                                                                                                                                                                                                                      |
| `runner.autoGenerateToken`                  | `true`                                                                    | true 时自动获取（不写回配置）；false 时必须提供 `registrationToken`                                                                                                                                                                                                                                                                 |

**配置校验规则**：

1. `server.port !== server.gatewayPort`；
2. `gitea.deploy: true` ⇒ 必须提供 `gitea.admin`；
3. `runner.deploy: true` ⇒ `gitea.deploy: true`；
4. `runner.deploy: true` 且 `autoGenerateToken: false` ⇒ 必须提供 `registrationToken`；
5. `gitea.deploy: true` 时，`server.port`、`server.gatewayPort`、`gitea.webPort`、`gitea.sshPort` 四端口互不相同；
6. `server.tls` + `server.host` 非 `127.0.0.1`/`localhost` ⇒ 必须提供 `apiToken`；
7. 未配置 `apiToken` 时管理 API 仅允许回环来源；绑定非回环地址请务必配置 `apiToken`（否则远端 403）。
8. `gitea.database.type: postgres` ⇒ 必须提供 `password`（8–128 字符）；`database` / `username` 必须匹配 `[A-Za-z_][A-Za-z0-9_]{0,62}`；默认 `image: postgres:16-alpine`、`database: gitea`、`username: gitea`。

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

gitea:
  deploy: false
  image: gitea/gitea:1.26
  webPort: 3000
  sshPort: 2222
  bindHost: 127.0.0.1
  domain: localhost
  # admin:
  #   username: devdock
  #   email: devdock@devdock.local
  #   password: "<8–128 字符强密码>"
  database:
    type: sqlite # 默认；Postgres 示例见下（仅配置文件设置）
  # database: # 改为 Postgres 时，用下面的块替换上面的 database
  #   type: postgres
  #   image: postgres:16-alpine
  #   database: gitea
  #   username: gitea
  #   password: "<8–128 字符强密码>"
  exposure:
    mode: path
    pathPrefix: /gitea

runner:
  deploy: false
  image: gitea/act_runner:latest
  name: devdock-runner
  labels: ['ubuntu-latest:docker://docker.gitea.com/runner-images:ubuntu-latest']
  dockerJobs: true
  # registrationToken: "<8–500 字符>"
  autoGenerateToken: true
```

`pnpm devdock init` 会根据答案生成完整配置（包括 `gitea.admin` 与部署开关）；`--yes` 默认 **Gitea 开启、Runner 开启、`runner.dockerJobs: false`、自动 token、`path` 暴露**。

### 环境变量

- **服务端**（启动时读取并校验；覆盖 `config.yaml`，覆盖后重新整体校验）：`DEVDOCK_CONFIG`、`DEVDOCK_HOST`、`DEVDOCK_PORT`、`DEVDOCK_GATEWAY_HOST`、`DEVDOCK_GATEWAY_PORT`、`DEVDOCK_LOG_LEVEL`、`DEVDOCK_API_TOKEN`、`DEVDOCK_WEB_DIST_DIR`、`DEVDOCK_LOG_FILE`、`DEVDOCK_COMPOSE_PROJECT`、`NODE_ENV`。
- **CLI / 开发**：`DEVDOCK_NO_OPEN`（只打印 URL）、`DEVDOCK_DEBUG`（错误堆栈）、`DEVDOCK_SERVER_MODE`（`auto|source|dist`）、`DEVDOCK_SKIP_WEB_BUILD`（`init` 跳过自动构建 Web）、`DEVDOCK_SERVE_TIMEOUT_MS`（`serve --daemon`/`init` 等待 server 健康的毫秒数，默认 120000，1000–600000）、`NO_COLOR` / `FORCE_COLOR`。
- **`init` 专用**：`DEVDOCK_DATA_DIR`（新配置的数据目录）、`DEVDOCK_GITEA_WEB_PORT` / `DEVDOCK_GITEA_SSH_PORT`（预设 Gitea 宿主机端口，便于隔离 e2e）、`DEVDOCK_COMPOSE_PROJECT`（透传给 Docker compose）、`DEVDOCK_HOST` / `DEVDOCK_PORT` / `DEVDOCK_GATEWAY_HOST` / `DEVDOCK_GATEWAY_PORT`（写入新配置/覆盖运行时）；`HOME` 决定默认配置路径（`$HOME/.config/devdock/config.yaml`）与 `~` 展开。显式 env 指定的端口被占用时 `init --yes` 报错非 0 且不写文件。

`init --yes` 隔离 e2e 示例（配置写入 `$HOME/.config/devdock/config.yaml`）：

```bash
HOME=/tmp/devdock-e2e-home \
DEVDOCK_DATA_DIR=/tmp/devdock-e2e-data \
DEVDOCK_PORT=13001 DEVDOCK_GATEWAY_PORT=18080 \
DEVDOCK_GITEA_WEB_PORT=13000 DEVDOCK_GITEA_SSH_PORT=12222 \
DEVDOCK_COMPOSE_PROJECT=devdock-e2e \
node apps/cli/dist/index.js init --yes
# 或把最后一行换成：pnpm devdock init --yes
```

- 环境变量为空字符串时按未设置处理；不认识的 `DEVDOCK_*` 变量被忽略。devdock **不自动加载 `.env`**；模板见 [`.env.example`](.env.example)，用 `set -a; . ./.env; set +a` 或 `docker run --env-file` 注入。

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
- 不替代 `apiToken`；绑定非回环时需同时配置 token（schema 强制 TLS 场景，且守卫要求 token）；
- **v1 已知限制**：`devdock status`、`/api/v1/docker/status` 等返回的端点 URL 仍按 `http://` 拼接；启用 TLS 后请手动使用 `https://`/`wss://`；自动健康检查仍按 HTTP 轮询内部端口（需要相应调整）——详见 [已知限制](#已知限制与下一步)。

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
├─ compose/
│  ├─ compose.yaml            # 生成的 Gitea/Runner（+ 可选 postgres）Compose（0600，含 token/数据库密码）
│  └─ runner-config.yaml      # 生成的 act_runner 配置（0600）
└─ repos/                     # `docs add` 导入的仓库与来源元数据（仅导入后出现）
   ├─ <rootName>/             # git clone；工作区只检出 <subdir>（默认 docs，含 .git/）
   └─ <rootName>.source.json  # 0600 非敏感来源元数据（ref/subdir/cloneUrl/sourceUrl...）
```

- Docker 数据卷（不在 `<dataDir>` 内）：`<project>_gitea_data`、`<project>_runner_data`；`gitea.database.type: postgres` 时另有 `<project>_postgres_data`（Postgres 数据目录为容器内 `/var/lib/postgresql/data`）。卷名前缀随 `DEVDOCK_COMPOSE_PROJECT` 变化；
- 数据库在首次 `serve` / `index` / `init` 时自动创建并迁移（程序化迁移，无 drizzle-kit 步骤）；
- 主要表：`docs`（文档与渲染结果/摘要）、`index_errors`、`proxy_routes`、`meta`，以及 FTS5 虚拟表 `docs_fts`（`doc_id UNINDEXED, title, tags, path, body`）与同步触发器；FTS 行随 `docs` 的写入/更新/删除自动维护；
- 连接设置：`journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`、`synchronous=NORMAL`；
- 删除 `devdock.db*` 会清空索引与路由（Markdown 源文件不受影响）；重建索引用 `pnpm devdock index`，路由需重新创建；
- 导入根（`devdock docs add <url>`）的数据：`<dataDir>/repos/<rootName>/` 是 sparse-checkout 后的 git clone（只含目标 `docs` 子目录与 `.git/`）；`<dataDir>/repos/<rootName>.source.json` 保存来源 URL/ref/subdir/cloneUrl 等**非敏感**元数据（0600），供 `docs sync`/`docs list` 使用；文档 ID 相对根路径计算（如 `handbook/a.md`）。备份/迁移整个 `repos/` 与配置文件即可；**不要**把导入目录当个人笔记目录手工编辑（`docs sync` 会 reset 覆盖）。删除根需从 `docs.roots` 移除并重索引，详见 [导入指南 §4–§5](docs/guide/docs-import.md)；
- 修改配置后：`server.*`/`gateway.*`/`security.*` 重启 `serve`；`gitea.*`/`runner.*` 用 `pnpm devdock up` 重新生成 compose（`restart` 不会重写配置）；`docs.roots`/`ignore`/`maxFileBytes` 需重启（`docs add` 会改 `docs.roots`；若服务已在运行，命令会检测 roots 过期并提示重启 `devdock serve`）；
- 详细清理/备份见 [Docker 指南 §7](docs/guide/docker.md#7-数据备份与清理)、[导入指南 §5](docs/guide/docs-import.md) 与 [故障排查](docs/guide/troubleshooting.md#重置与清理)。

## 文档库与搜索

示例库见 [docs/sample/README.md](docs/sample/README.md)；完整规则见 [文档库、索引与搜索](docs/guide/search.md)；从 GitHub / Gitea 仓库导入 `docs` 文件夹见 [GitHub / Gitea 导入指南](docs/guide/docs-import.md) 与下节。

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
- 示例互链形成网络：项目 Alpha ↔ IDEA ↔ 实验记录；文献卡片 ↔ 模板 ↔ 项目；课程/图书笔记 ↔ 项目/文献；所有 13 篇文档都有出链；
- 示例内容为演示用途：Project Alpha 是虚构项目，实验数字仅演示格式；真实论文卡片基于公开摘要/论文信息整理，具体数字以原文为准；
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
- 过滤：`category` 五类之一；`tag` 精确标签；`directory` 为前缀匹配（包含子目录，如 `sample/research` 也匹配其子目录）；`page` ≥1；`pageSize` 1–100 默认 20；`q` ≤200 字符；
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

- **命令**：`devdock docs add <url> [--name <name>] [--path <subdir>] [--ref <ref>] [--no-index] [--json]`、`devdock docs sync [name] [--json]`、`devdock docs list [--json]`；全局 `--config` 同样可用。
- **支持的链接**：GitHub `https://github.com/<owner>/<repo>[.git]`、`.../tree/<ref>[/<subdir>]`；Gitea `http(s)://<host>[/<部署前缀>]/<owner>/<repo>[.git]`、`.../src/branch/<ref>[/<subdir>]`、`.../src/tag/<ref>[/<subdir>]`。本地 devdock Gitea 路径代理示例：`http://localhost:8080/gitea/<owner>/<repo>`（clone URL 保留 `/gitea` 前缀）。
- **默认值**：默认 ref = 远端默认分支、subdir = `docs`；`/tree/`、`/src/branch|tag/` 给出的 ref/子目录会被采用，`--ref` / `--path` 可覆盖。`--name` 需符合 `[A-Za-z0-9][A-Za-z0-9._-]*`（≤40）且不区分大小写不重复；默认从仓库名 slug 化（冲突自动 `-2`/`-3`）。
- **只检出 docs**：`git clone --depth 1 --filter=blob:none --sparse [--branch=<ref>] -- <cloneUrl> <repoDir>`，再 `git -C <repoDir> sparse-checkout set --no-cone /<subdir>/**`，只把目标子目录检出到 `<dataDir>/repos/<rootName>`；然后验证 `<repoDir>/<subdir>` 存在且为普通目录，写入 `<dataDir>/repos/<rootName>.source.json`（0600），把 `{name, path: <repoDir>/<subdir>}` 追加到 `docs.roots`（保留其他根/字段，0600），随后索引。
- **索引**：API 优先，但仅当控制服务已加载与当前配置一致的 `docs.roots` 时调用 API；否则（服务未运行，或服务启动于 `docs add` 之前）使用本地 DocIndexer 写入 `<dataDir>/devdock.db` 并在 stderr 提示重启 `devdock serve`。`--no-index` 跳过本次索引。文档 ID 相对根路径（如 `handbook/a.md`）。
- **同步**：`docs sync` 按来源元数据 `git -C <repoDir> fetch --depth 1 origin <ref|HEAD>` + `git reset --hard FETCH_HEAD`（固定 ref 与默认分支都适用；深度 1 浅克隆上比 `pull --ff-only` 可靠），验证子目录后重索引并更新 `lastSyncedAt`/`lastCommit`；省略 name 同步全部导入根（手动根 `skipped` 并提示），指定手动根/元数据无效时报错说明。不会自动定期同步；当前 Web UI 暂未提供导入/同步按钮。
- **失败与回滚**：非法链接/子目录/ref、根名或目录已存在、git 缺失/认证/网络失败/超时（每条 git 命令 120s，`GIT_TERMINAL_PROMPT=0` 非交互）、仓库无 docs 目录、索引失败 → 中文错误 + 非 0；`docs add` 恢复原配置并删除元数据/仓库目录/暂存目录，不覆盖已有数据；`docs sync` 失败不会写入新元数据或重索引。
- **安全/认证**：只接受 http/https，拒绝 URL 中的用户名/密码、查询串与片段；`cloneUrl`/`sourceUrl` 与错误文本做脱敏；私有仓库用 git credential helper 或 git `url.<ssh>.insteadOf` 改写为 SSH（不要把 token 放进 URL）。
- **数据与清理**：`<dataDir>/repos/<rootName>/`（git clone，工作区仅 `<subdir>` 与 `.git/`）+ `<dataDir>/repos/<rootName>.source.json`（0600，非敏感元数据：name/provider/host/owner/repo/prefix/ref/refKind/subdir/cloneUrl/sourceUrl/addedAt/lastSyncedAt/lastCommit）；不要手工编辑导入目录（`docs sync` 会 `reset --hard` 覆盖）；无 `docs remove` 命令，删除根需从 `docs.roots` 移除并重索引/重启（详见指南 §5）。

## 反向代理与网关

完整细节见 [反向代理与路由](docs/guide/proxy.md)。网关默认 `http://127.0.0.1:8080`（独立于 3001 控制台）。**网关没有认证**——谁能访问 8080 并匹配路由，谁就能使用这些路由；默认只监听回环。

### 路由与匹配

路由字段（`proxyRouteCreateSchema`）：`name`（1–60，`[A-Za-z0-9][A-Za-z0-9._-]*`，唯一）、`host`（合法主机名或 null/空；**只写主机名，不带端口**；自动转小写）、`prefix`（默认 `/`，以 `/` 开头，≤500，无 `?`/`#`/`\`/`//`/`.`/`..` 段，末尾 `/` 规范化）、`upstreams`（1–8 个，不重复，`http(s)://`，**不含用户名/密码、query、fragment**，末尾 `/` 去掉）、`stripPrefix`（默认 false）、`headers`（≤30 个，名称转小写，不可覆盖保留头，值 ≤2000 且无 CR/LF/NUL）、`healthCheck`、`enabled`（默认 true）。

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
- 探针：对 `upstream + healthCheck.path`（如 upstream `http://127.0.0.1:3000` + `/api/healthz`）发 `GET`，**不跟随重定向**；`2xx/3xx` 健康，`4xx/5xx`、网络错误、超时失败；探测前做 SSRF 校验（被拒绝则不实际请求并记失败）；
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

### 示例：Gitea 自动路由（三种模式）

| 模式           | 自动路由                                                                                                                                | 访问                           |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `path`（默认） | `name=gitea`, `host=null`, `prefix=/gitea`, **`stripPrefix=true`**, `upstream=http://127.0.0.1:3000`, `healthCheck.path=/api/healthz`   | `http://localhost:8080/gitea/` |
| `subdomain`    | `name=gitea`, `host=gitea.<domain>`, `prefix=/`, `stripPrefix=false`, `upstream=http://127.0.0.1:3000`, `healthCheck.path=/api/healthz` | `http://gitea.localhost:8080/` |
| `direct`       | 不创建路由                                                                                                                              | `http://localhost:3000/`       |

> **重要（实测 Gitea 1.26）**：`ROOT_URL=http://localhost:8080/gitea/` 时 Gitea 的 HTTP 路由仍在根路径（直连 `/gitea/api/healthz` 404、`/api/healthz` 200）。所以 `path` 模式必须 **`stripPrefix: true`**：网关去掉 `/gitea` 再转发给 Gitea；`ROOT_URL` 仍带 `/gitea/`，让 Gitea 生成带前缀的浏览器链接。手动建路由时 `stripPrefix: false` 是 path 模式 404 的最常见原因。详见 [proxy.md §5](docs/guide/proxy.md#5-gitea-的三种暴露方式与自动路由)。

用 CLI 添加其它本地路由：

```bash
pnpm devdock routes add --name api --prefix /api --upstream http://127.0.0.1:9000
pnpm devdock routes add --name docs-app --host docs.localhost --prefix /docs \
  --strip-prefix --upstream http://127.0.0.1:4000
pnpm devdock routes remove api
pnpm devdock routes list
```

## Docker 部署

完整细节见 [Docker 部署：Gitea 与 Runner](docs/guide/docker.md)。本节为要点。

- **前置**：Docker Engine + Compose v2，当前用户可访问 Docker socket；端口 3000（Gitea Web）与 2222（Gitea SSH）可用。参考本机其它项目（`local-workbench-*`）可能占用 2222，请换端口，不要动它们。
- **生成文件**：`<dataDir>/compose/compose.yaml`、`<dataDir>/compose/runner-config.yaml`（原子写，0600；**不要手工编辑**，每次 `up` 会重写）。改配置后 `pnpm devdock up`；`restart` 不会重写。
- **资源**：Compose 项目名默认 `devdock`（`DEVDOCK_COMPOSE_PROJECT` 覆盖；top-level `name` 且命令带 `-p`）；网络 `<project>_devdock`；命名卷 key `gitea_data` / `runner_data`（实际 Docker 卷名 `<project>_gitea_data`、`<project>_runner_data`），postgres 模式另有 `postgres_data`（`<project>_postgres_data`）且不发布宿主端口；容器 `restart: unless-stopped`；Gitea healthcheck 请求容器内 `http://127.0.0.1:3000/api/healthz`。
- **Gitea 环境**：UID/GID 1000；SQLite `/data/gitea/gitea.db`；`DOMAIN`/`SSH_DOMAIN`=`domain`；`SSH_PORT`=`sshPort`、`SSH_LISTEN_PORT=22`、`HTTP_PORT=3000`；`ROOT_URL` 按暴露模式；`INSTALL_LOCK=true`；`DISABLE_REGISTRATION=true`；`ENABLED actions=true`。数据库环境由 `gitea.database` 决定：SQLite 为 `DB_TYPE=sqlite3` + `PATH=/data/gitea/gitea.db`；Postgres 为 `DB_TYPE=postgres` + `HOST=postgres:5432` + `NAME`/`USER`/`PASSWD` + `SSL_MODE=disable`，并 `depends_on: postgres: service_healthy`（详见下节）。
- **`up`**：检查 Docker 环境 → 生成配置（0600）→ 确保镜像存在（否则 pull）→ 端口检查（已有本项目容器时允许端口占用）→ `compose up -d gitea` → 轮询 `/api/healthz` → 确保管理员 → 获取 runner token（若启用）→ 写完整 compose 并 `up -d --remove-orphans` → 返回状态（postgres 模式还会 pull `gitea.database.image`，`compose up -d gitea` 因 `depends_on` 先启动私有 postgres 并等 healthy）；失败抛中文 `DockerError`（含 hint），不打印密码/token。
- **`down`**：`compose down --remove-orphans`，**默认保留命名卷**；`--volumes` 才删 `gitea_data`/`runner_data`（postgres 模式还删 `postgres_data`；仓库/用户/Actions/数据库数据与 runner 注册信息，**不可恢复**）；compose 文件不存在时视为无可清理。
- **`restart [gitea|runner|all]`**：重启容器；`status` 在 Docker 不可用时不抛栈；`logs` 走 compose logs（`--tail` 1–2000，默认 100）。容器状态用 dockerode 按 compose 标签查找；环境检测用 `docker` CLI（无 CLI 时 `status` 直接显示未安装）。
- **ROOT_URL / 暴露模式**：见上表与 [Docker 指南 §3](docs/guide/docker.md#3-三种暴露方式giteaexposure)。`path` 默认 `/gitea`，自动路由 **`stripPrefix: true`**；`subdomain` 用 `host=gitea.<domain>`、`prefix=/`、`stripPrefix: false`，访问 `http://gitea.localhost:8080/`（必要时加 hosts）；`direct` 直连 `http://localhost:3000/`，不建路由。
- **管理员**：`gitea.admin` 必填（`deploy: true`）；`init` 生成 24 位随机强密码，只显示一次（也存入 config.yaml）。`up` 时用户不存在 → `gitea admin user create ... --must-change-password=false`；已存在 → `change-password`，以配置为准。密码不写日志；但会出现在 compose 环境与 `docker inspect` 中（能访问 Docker 的人可见）。
- **Runner token**：`runner.registrationToken` 优先；否则 `autoGenerateToken: true` 时用管理员 Basic 调 `POST <direct>/api/v1/admin/actions/runners/registration-token` 获取，校验 `{token}`，写入生成的 compose 的 `GITEA_RUNNER_REGISTRATION_TOKEN`；**不写回 config.yaml**，仅内存缓存 + compose，`down` 清缓存；`autoGenerateToken: false` 且无 token → 配置校验失败；获取失败抛 `DockerError` + 手工创建 token 的 hint。
- **Runner 容器**：`GITEA_INSTANCE_URL=http://gitea:3000`、`GITEA_RUNNER_NAME`、`GITEA_RUNNER_LABELS`、`GITEA_RUNNER_REGISTRATION_TOKEN`、`CONFIG_FILE=/config.yaml`；挂载 `runner_data:/data`、`./runner-config.yaml:/config.yaml:ro`；`depends_on` gitea healthy；配置 `runner.file: .runner`、`container.network: <project>_devdock`、`valid_volumes: ['**']`（dockerJobs=true）或 `[]`（false）。
- **`runner.dockerJobs`**：`true` → 挂载 `/var/run/docker.sock:/var/run/docker.sock`，runner 配置 `container.docker_host: unix:///var/run/docker.sock`，作业容器可用 `<project>_devdock` 网络；**等同把宿主机 Docker/root 权限交给 workflow 代码**，仅可信仓库启用。`false` → 不挂 socket、不写 docker_host；`DockerService` **不会自动改 labels**（`init` 交互关闭时用 `ubuntu-latest:host`；手动改配置时请同步改 `runner.labels`，否则 docker 标签的作业一直排队）。host-only 并非安全沙箱。
- **安全**：`gitea.bindHost` 默认 `127.0.0.1`；网关无认证，别随意把 8080 暴露到网络；`act_runner:latest` 是浮动 tag，可复现部署请固定版本/digest；Gitea 未内建 TLS，远程访问请前置 TLS 终止/认证。
- **备份/清理**：备份 `config.yaml`、`<project>_gitea_data` 卷、文档源与 `devdock.db`；清理用 `pnpm devdock down --volumes`（先确认）与 `rm -rf ~/.devdock ~/.config/devdock`（确认路径）。
- **多实例/e2e**：使用独立 `HOME`（决定 `$HOME/.config/devdock/config.yaml` 路径）、`DEVDOCK_DATA_DIR`、`DEVDOCK_COMPOSE_PROJECT=devdock-e2e` 与不同端口（`DEVDOCK_PORT=13001`、`DEVDOCK_GATEWAY_PORT=18080`、`DEVDOCK_GITEA_WEB_PORT=13000`、`DEVDOCK_GITEA_SSH_PORT=12222`）执行 `init --yes`（完整示例见上文环境变量节）；或使用独立 `--config`/`DEVDOCK_CONFIG` 配合 `up`。只改项目名不改端口仍会撞端口，只改端口不改项目名仍会撞 compose 项目；不要影响 `local-workbench-*`。

### 可选：Gitea 使用 Postgres

默认 `gitea.database: { type: sqlite }`，无需额外服务。需要 Postgres 时在 `config.yaml` 中改为下面配置（**仅能通过配置文件设置**：`init` 向导不会询问，默认写 SQLite；已有 Postgres 配置重跑 `init` 会保留原设置）：

```yaml
gitea:
  database:
    type: postgres
    image: postgres:16-alpine # 默认
    database: gitea # 默认；标识符需匹配 [A-Za-z_][A-Za-z0-9_]{0,62}
    username: gitea # 默认；同上
    password: '<8–128 字符强密码>' # 必填；不要提交/外传
```

生效方式与行为：

- 保存配置（保持 0600）后执行 `pnpm devdock up` 重新生成 compose；`restart` 不会重写配置。`gitea.database` 不改时默认 SQLite 的 compose 布局与行为不变。
- Compose 自动增加私有 **`postgres`** 服务：加入同一项目网络 `<project>_devdock`、**不发布任何宿主端口**、数据写入命名卷 `postgres_data`（实际 `<project>_postgres_data`）、`restart: unless-stopped`、`pg_isready -U <username> -d <database>` healthcheck（`interval: 10s`、`timeout: 5s`、`retries: 10`、`start_period: 10s`）。
- Gitea 改用 `GITEA__database__DB_TYPE=postgres`、`GITEA__database__HOST=postgres:5432`、`NAME` / `USER` / `PASSWD`（取上面的 `database` / `username` / `password`）、`GITEA__database__SSL_MODE=disable`，并 `depends_on: postgres: service_healthy`；runner 仍只依赖 gitea `healthy`。
- `up` 会额外确保 `gitea.database.image` 存在（不存在则 pull）；首次 `compose up -d gitea` 因 `depends_on` 会先启动 postgres 并等待 healthy。`status` / `logs` 仍只展示 `gitea` 与 `runner`，**不显示 postgres 容器**；postgres 日志用 `docker compose -f <dataDir>/compose/compose.yaml -p <project> logs --tail 100 postgres` 查看（另见 [故障排查](docs/guide/troubleshooting.md#gitea-使用-postgres-时起不来--健康检查失败)）。
- `down` 默认保留 `gitea_data` / `postgres_data` / `runner_data`；`down --volumes` 会一并删除 `postgres_data`（**不可恢复**）。`restart`（all）随 compose 重启全部服务（含 postgres）；`restart gitea` 只重启 Gitea、不会重启 postgres。
- **数据不自动迁移**：SQLite 数据在 `gitea_data`、Postgres 数据在 `postgres_data`，在 SQLite ↔ Postgres 之间切换不会搬运既有数据；请先备份并用 Gitea 自带工具迁移/导入。
- **密码敏感**：`gitea.database.password` 写入 0600 的 `config.yaml` 与生成的 `compose.yaml`（Gitea 与 postgres 容器环境），不进入日志/错误消息；但能访问 Docker 的用户可通过 `docker inspect` 看到它。postgres 不发布宿主端口，仅项目私有网络内可达；`SSL_MODE=disable` 依赖该私有网络边界。
- 首次初始化数据卷后再改 `gitea.database.password` **不会**自动更新已有 Postgres 角色的密码（官方镜像只在首次初始化时应用 `POSTGRES_PASSWORD`）；需要按 [故障排查](docs/guide/troubleshooting.md#gitea-使用-postgres-时起不来--健康检查失败)处理（可能需重建 `postgres_data`，先备份）。

> **验证范围**：SQLite 与 Postgres 两条路径均已在 2026-12-22 通过真实 Docker 验证（SQLite e2e 启用 runner；Postgres e2e 为聚焦数据库路径设置 `runner.deploy=false`，runner 由 SQLite e2e 与单测覆盖；详见「验证方法与结果」）。

## Dockerfile：容器化运行 server

仓库提供多阶段 [`Dockerfile`](Dockerfile)：Node 22-bookworm-slim + pnpm 12.30.1 + `python3/make/g++`（better-sqlite3 源码编译回退）→ `pnpm install --frozen-lockfile` + `pnpm build` → 运行 `node apps/server/dist/server.js`（含 Web 产物、CLI 产物）。健康检查为 `http://127.0.0.1:${DEVDOCK_PORT:-3001}/api/v1/health`（免 token；启用 TLS 或改端口时请覆盖/禁用 HEALTHCHECK）。

**边界（务必阅读）**：

- 镜像内**没有 Docker CLI / Compose 插件**，也没有 Docker socket。因此在容器内 `devdock status` 会显示 Docker 未安装，`up/down/restart/logs` 对 Docker 的操作会失败——这是预期行为；
- 推荐在**宿主机（WSL/Linux）**用 `pnpm devdock` 管理 Gitea/Runner 容器；容器镜像用于运行**控制 API + Web + 网关 + 文档服务**，挂载一份容器内路径的 `config.yaml`（`gitea.deploy: false` 最简单）；
- 如确需在容器内编排 Gitea/Runner：需自行在镜像安装 `docker` CLI + compose 插件并挂载 `/var/run/docker.sock`（高风险）；且 `upstream` 的 `127.0.0.1` 指向容器自身，需改为宿主可达地址/网络模式，**不是开箱即用**；
- 容器内 `config.yaml` 的 `dataDir` 必须写容器路径（如 `/home/node/.devdock`），`docs.roots` 写容器内挂载点（如 `/docs/sample`）。

构建与运行示例（在仓库根目录）：

```bash
docker build -t devdock:local .

# 1) 准备容器专用配置 devdock.container.yaml（示例；放在仓库外或不要提交）
cat > devdock.container.yaml <<'YAML'
version: 1
dataDir: /home/node/.devdock
docs:
  roots:
    - name: sample
      path: /docs/sample
gitea:
  deploy: false
runner:
  deploy: false
YAML

# 2) 运行：挂载配置（只读）、数据卷、文档（只读）
docker run --rm --name devdock \
  -p 3001:3001 -p 8080:8080 \
  -v "$PWD/devdock.container.yaml:/home/node/.config/devdock/config.yaml:ro" \
  -v devdock-data:/home/node/.devdock \
  -v "$PWD/docs/sample:/docs/sample:ro" \
  devdock:local

# 3) 验证
curl -s http://127.0.0.1:3001/api/v1/health
curl -s http://127.0.0.1:3001/api/v1/docs/stats
```

- 镜像以非 root 用户 `node`（uid 1000）运行；数据卷路径 `/home/node/.devdock` 需要可写（命名卷首次由 Docker 创建时属主可能为 root，可在宿主机 `docker run --rm -v devdock-data:/data alpine chown -R 1000:1000 /data` 修正，或使用绑定到 uid 1000 可写的宿主目录）；
- 从容器访问宿主机上的服务作为 upstream：`127.0.0.1` 是容器自身；Docker Desktop 可用 `host.docker.internal`（Linux 可加 `--add-host=host.docker.internal:host-gateway`），其解析结果若是私有地址则符合默认 SSRF 策略；
- 容器构建需要网络下载依赖与（必要时）better-sqlite3 构建工具；如仓库根以后添加 `.dockerignore`（排除 `node_modules`、`dist`、`.git`、`coverage`、`*.log`、`.env`、`.devdock`），构建上下文会明显变小；当前 Dockerfile 也会在构建阶段清理宿主机的 `node_modules`/`dist` 后重新安装，不依赖 `.dockerignore`。注意 `COPY . .` 会把构建上下文中的文件带入镜像：**不要把真实密钥放在仓库根 `.env`/临时配置里**（devdock 不加载 `.env`；若确有敏感文件，请先添加 `.dockerignore` 或在构建前移走）；
- 本镜像**不**运行 `init`、不管理 Gitea；`config.yaml` 可手工编写或从宿主机配置裁剪（注意把路径改成容器内路径，并移除/调整 `gitea`/`runner` 部署字段）。

## CLI 与 server 的多进程访问策略

devdock 采用**单机多进程共享 SQLite** 的轻量模型，不引入额外的守护进程：

| 访问方                                                                         | 数据库连接与行为                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server`（控制 API + 网关 + watcher）                                          | 启动时用 `openDatabase` 打开 `<dataDir>/devdock.db`：WAL、`foreign_keys=ON`、`busy_timeout=5000`、`synchronous=NORMAL`，自动应用迁移；watcher 与 API 共用同一连接                                                                       |
| CLI 的 API 优先命令（`routes list/add/remove`、`index` 非 watch、`status` 等） | 先调用运行中的 `http://<host>:<port>/api/v1`（带 apiToken 若配置）；路由写入走 API 可保证 `registry.refresh()` **立即热生效**                                                                                                           |
| CLI 的离线回退（API 不可达）                                                   | 自己打开同一 `<dataDir>/devdock.db`（同样 WAL + `busy_timeout=5000`），通过 `ProxyRouteRepository` 写入；或创建本地 `DocIndexer` 做一次索引。**路由在服务下次启动后生效**（服务不监听 DB 变更；没有运行中的 server 也就没有热更新可言） |
| CLI `up/down/restart/logs`                                                     | 直接调用 core 的 `DockerService`（`docker` CLI + dockerode），不经过 server；与 server 的 `/services` 操作可同时发生，但不要并发执行互相冲突的编排                                                                                      |
| `devdock serve --daemon` 的 server 进程                                        | 与 CLI 分离；CLI 只负责 spawn/健康轮询/写 pid/重定向日志；`serve --stop` 依据 pid 文件发送终止信号                                                                                                                                      |
| `index --watch`                                                                | 本地启动第二个 watcher，与 server watcher 并存                                                                                                                                                                                          |

**并发要点**：

- SQLite WAL 允许读写并发，但**写者串行**；`busy_timeout=5000` 会自动重试最多约 5 秒；通常不会损坏数据，但多写者会偶发 `SQLITE_BUSY` 或延迟；
- **优先让运行中的 server 做写操作**（CLI 默认如此：API 优先）——这是推荐路径；离线回退只用于服务未运行或显式需要时；
- 不建议在 server 已 `watch: true` 时再跑 `index --watch`：不会坏数据，但会重复扫描、增加写竞争；`index --watch` 适合 server 未运行、或明确要单独维护索引的场景；
- 不要同时启动**两个 server** 指向同一数据目录（端口会冲突；即使改端口也会双 watcher/双 registry 争用）；不要在网络文件系统/NFS 上让多台机器同时写同一个 SQLite；
- watcher 的增量算法有 `mtime+size` 快速跳过与 `sha256` 复核，重复扫描是幂等的（`unchanged` 计数增加，不重复渲染）；
- server 优雅关闭（SIGINT/SIGTERM）会关闭 listener、WS、watcher、registry 与 DB；WAL 文件正常关闭后可合并；
- `status` / `open` 等只读命令不写 DB；`serve --stop` 通过 pid 文件停止 server，不触碰容器。

## 常见问题

更完整的排查步骤（含命令与日志位置）见 [故障排查](docs/guide/troubleshooting.md)；这里是最常见问题的快速索引。

| 问题                                                                   | 快速处理                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Docker socket 权限**：`docker info` 报 permission denied             | `sudo usermod -aG docker "$USER"` 后**重新登录**（WSL 可 `wsl --shutdown` 重开）；Docker Desktop 开启 WSL Integration；不要 `chmod 666` socket 或用 root 跑 devdock。详见 [Docker socket 权限](docs/guide/troubleshooting.md#docker-socket-权限)                                                              |
| **WSL / Windows 路径**：配置路径找不到、watcher 不更新、`C:\` 路径无效 | 统一在 WSL 运行；配置用 WSL 路径 `/mnt/c/...` 或 `~/...`；`~` 是 Linux 家目录；`/mnt/c` 的 watcher 可能不可靠——把仓库放到 WSL 家目录或手动 `pnpm devdock index`；Windows 只开浏览器。详见 [Windows / WSL 路径注意事项](docs/guide/installation.md#windows--wsl-路径注意事项)                                  |
| **端口冲突**：3001/8080/3000/2222 被占用                               | `ss -ltnp \| grep -E ':(3001\|8080\|3000\|2222)'` 查占用；`init` 会建议/自动选空闲端口；已有 `local-workbench-*` 占用 2222 时换 `gitea.sshPort`（如 12222）并 `up`；改 `server.port` 后重启 `serve`。详见 [端口冲突](docs/guide/troubleshooting.md#端口冲突)                                                  |
| **502 Bad Gateway**                                                    | 上游没监听/端口或 host 错/容器视角的 `127.0.0.1` 不对/上游只绑了别的地址/WS 握手失败；`curl` 直连 upstream 对比，带 `x-request-id` 查 `~/.devdock/logs/server.log`。详见 [502](docs/guide/troubleshooting.md#502-bad_gateway)                                                                                 |
| **504 Gateway Timeout**                                                | 上游慢或卡住；`curl -w '%{time_total}'` 直连测量；调大 `gateway.upstreamTimeoutMs`（≤600000）并重启；SSE 要 `curl -N` 确认上游分块；前置代理关闭缓冲。详见 [504](docs/guide/troubleshooting.md#504-gateway-timeout)                                                                                           |
| **403 UPSTREAM_NOT_ALLOWED**                                           | 目标不在默认允许范围（公网/链路本地/元数据等）；确需公网则把主机名/IP/CIDR 加入 `security.allowedUpstreamHosts`（不要带端口）并重启；查看 `details.reason`。详见 [403](docs/guide/troubleshooting.md#403-upstream_not_allowedssrf-拒绝)                                                                       |
| **404 NO_ROUTE / path 模式 Gitea 404**                                 | `host` 只写主机名、用 `localhost` 或 `-H 'Host: ...'`；`prefix` 按段边界；Gitea path 模式自动路由必须是 `prefix=/gitea` + **`stripPrefix: true`**（Gitea 1.26 路由仍在根）。详见 [path 模式 Gitea 的 404](docs/guide/troubleshooting.md#path-模式-gitea-的-404最常见)                                         |
| **503 NO_HEALTHY_UPSTREAM**                                            | 所有 upstream 被健康检查剔除；检查 `healthCheck.path` 是 upstream 自身的路径（如 `/api/healthz`）、返回 2xx/3xx；临时 `enabled: false` 或 `removeUnhealthy: false`；等待 `recoverThreshold` 或重启。详见 [503](docs/guide/troubleshooting.md#503-no_healthy_upstream)                                         |
| **Web 未构建**：`/` 返回 404 JSON                                      | `pnpm --filter @devdock/web build`（或 `pnpm build`）后重启/刷新；`init` 通常自动构建，失败只警告；开发时用 `pnpm dev:server` + `pnpm dev:web` 打开 5173。详见 [Web 未构建](docs/guide/troubleshooting.md#web-未构建--页面异常)                                                                               |
| **日志在哪**                                                           | daemon：`~/.devdock/logs/server.log`；前台：终端；容器：`pnpm devdock logs gitea\|runner --tail N`；`DEVDOCK_LOG_FILE` 写文件；`DEVDOCK_LOG_LEVEL=debug`；用 `x-request-id` 在日志中对齐。详见 [日志位置与采集](docs/guide/troubleshooting.md#日志位置与采集)                                                 |
| **runner 未上线 / 作业一直等待**                                       | `pnpm devdock logs runner`、`status`；检查 token 是否过期/重跑 `up`、Gitea Actions 是否启用、`runner.labels` 与 workflow 的 `runs-on` 是否匹配、`dockerJobs` 与标签是否匹配（`init` 默认 host-only 标签）；改配置后 `up`。详见 [Runner 未上线](docs/guide/troubleshooting.md#runner-未上线--作业一直-waiting) |
| **管理员忘记密码 / 无法登录**                                          | 密码在 `config.yaml`（0600）中；或改 `gitea.admin.password` 后 `pnpm devdock up` 同步（`change-password`）。详见 [管理员无法登录](docs/guide/troubleshooting.md#管理员无法登录--忘记密码)                                                                                                                     |
| **图片不显示 / 启用 token 后 401**                                     | 确认图片在文档根内、扩展名在白名单、相对路径正确；启用 `apiToken` 时 Web 会自动带 token 取图片，外部客户端需带 `x-api-token`；刷新/重新输入 token；非图片资源直链 401 属已知限制。详见 [图片不显示](docs/guide/troubleshooting.md#图片不显示)                                                                 |
| **文档没出现 / 搜索不到**                                              | 看 `GET /api/v1/docs/stats` 的 `errors` 与 `/index`；检查 frontmatter YAML、分类、大小、忽略目录、root 路径；修正后 `pnpm devdock index`；短查询（<3 字）走 LIKE 且有 5000 行扫描上限。详见 [索引与搜索](docs/guide/troubleshooting.md#索引与搜索)                                                            |
| **重置 / 清理**                                                        | `serve --stop` → `down --volumes`（删卷不可恢复）→ `rm -rf ~/.devdock ~/.config/devdock`（确认路径）；只重建索引用 `pnpm devdock index`；不要动 `local-workbench-*` 容器。详见 [重置与清理](docs/guide/troubleshooting.md#重置与清理)                                                                         |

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
- 代码分层（见 `docs/engineering-contract.md`）：`routes → controller → service → repository`；`packages/shared` 只放纯 schema/常量/纯函数（不导入 Node 内置）；`packages/core` 不依赖 Fastify/React；`apps/server` 负责 Fastify + 网关；`apps/cli` 负责命令与向导；
- ESM + TypeScript strict（`noUncheckedIndexedAccess`、`noImplicitOverride` 等）；相对导入带 `.js` 后缀；不使用 `any`；服务端日志用 pino；CLI 输出封装在 `apps/cli/src/ui`。

### 检查与构建

```bash
pnpm typecheck       # 所有包 tsc --noEmit
pnpm lint            # ESLint 9 flat config，--max-warnings=0
pnpm test            # 各包 Vitest（core/markdown/indexing/search/proxy/config/docker、server、cli、web 纯函数/组件/主题测试）
pnpm build           # web → server → cli 等全部构建（tsup / vite）
pnpm check           # typecheck + lint + test
pnpm format:check    # Prettier 格式检查（pnpm format 可自动修复）
```

- 单包：`pnpm --filter @devdock/core test`、`pnpm --filter @devdock/server test`、`pnpm --filter @devdock/web test`、`pnpm --filter @devdock/cli test`；
- 构建产物：`apps/web/dist/index.html` + assets、`apps/server/dist/server.js`、`apps/cli/dist/index.js`（带 shebang）；
- 构建后可直接运行：`node apps/cli/dist/index.js --help`、`DEVDOCK_CONFIG=... node apps/server/dist/server.js`；
- 文档自检：`node scripts/check-docs.mjs`（`--verbose`）；真实 YAML 合法性、渲染与清洗、索引与搜索由 core 单测与真实运行验证；
- **黑盒 smoke 测试**（仓库自带 `tests/e2e/smoke.mjs`）：针对**已启动**实例运行，覆盖 health/Web、索引统计、文档详情与清洗、assets 越界、中文 FTS + 短查询 LIKE、路由 CRUD 热更新、HTTP 代理头/request-id/2MB 上传、connection-listed 逐跳头剥离与 upstream 主动 reset → 502、404/SSRF、SSE 流式、WebSocket 往返、Docker/Gitea 经网关验证。它会自行创建并清理临时 echo/WS 路由，不触碰已有路由与容器：

  ```bash
  E2E_CONTROL_URL=http://127.0.0.1:13001 \
  E2E_GATEWAY_URL=http://127.0.0.1:18080 \
  E2E_GITEA_PATH=/gitea \
  node tests/e2e/smoke.mjs
  ```

  可用环境变量：`E2E_API_TOKEN`（启用 apiToken 时）、`E2E_CHECK_GITEA=0`（跳过 Gitea 网关断言）、`E2E_NO_DOCKER=1`（不要求容器已部署）。真实 e2e（Docker、Gitea/Runner、网关 HTTP/SSE/WS）使用独立配置、独立 `dataDir`、独立 `DEVDOCK_COMPOSE_PROJECT`（如 `devdock-e2e`）与独立端口（如 13001/18080），不要影响已有 `local-workbench-*` 容器与真实部署；最终实测结果见下节。

### 验证方法与结果

> 以下为 **v0.2.0 最终验收（2026-12-22，WSL）**，并保留 **v0.1.0 真实 Docker e2e 基线（2026-12-22）**。环境：Node 26.15.1 / pnpm 12.30.1 / Docker 29.10.2 / Compose 5.8.1。除特别注明外，命令均在仓库根执行，真实输出/数字如下。
>
> **范围说明**：v0.2.0 只改 Web（三态主题）与版本/文档；`server/core/cli` 逻辑未改。本轮新跑：`typecheck` / `lint` / `test` / `build`、docs-only 最终构建冒烟（临时 server 13101/18180，真实 server 托管 dist）、Web 主题专项（Vitest + Chromium headless 视觉 QA）。**v0.2.0 未重跑 Docker**；下表的 SQLite / Postgres 真实 Docker e2e（含 runner、Postgres、网关 HTTP/SSE/WS）与 docs-import、CLI 真实执行是 **v0.1.0 基线**（`server/core/cli` 未改；本轮以全量测试 + Web 构建 + docs-only smoke 回归验证兼容性）。
>
> 基线 Docker e2e 使用三套互相独立的环境，未触碰 `/root/devdock` 旧服务、project=devdock 既有容器或 `local-workbench-*` 容器：
>
> - **SQLite**：`HOME=/tmp/devdock-e2e-home`、`DEVDOCK_DATA_DIR=/tmp/devdock-e2e-home/data`、`DEVDOCK_COMPOSE_PROJECT=devdock-e2e`，端口 13001（控制）/18080（网关）/3000（Gitea Web），2222 被占自动改用 SSH 2223；启用 runner。
> - **Postgres**：`HOME=/tmp/devdock-e2e-pg/home`、`--config /tmp/devdock-e2e-pg/config.yaml`（`gitea.database: {type: postgres, image: postgres:16-alpine, database: gitea, username: gitea, password: ...}`）、`DEVDOCK_COMPOSE_PROJECT=devdock-e2e-pg`、dataDir `/tmp/devdock-e2e-pg/data`，端口 13011（控制）/18090（网关）/13010（Gitea Web）/12232（SSH）；`runner.deploy=false`。
> - **docs-import**：本地 `git http-backend`（smart-HTTP）+ 构建产物 CLI；`docs add/sync/list` 真实执行（见下表）。
>
> 开发期间执行过普通 `pnpm install`；下表「依赖安装」沿用 v0.1.0 最终验收的 `pnpm install --frozen-lockfile` 结果。

| 验证项                                                               | 命令 / 方法                                                                                                                                                                                                                                                                                                    | 真实结果                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 依赖安装                                                             | `pnpm install --frozen-lockfile`                                                                                                                                                                                                                                                                               | **rc=0**；lockfile up to date，1.9s；better-sqlite3 可用（v0.1.0 基线值，v0.2.0 沿用）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 类型检查                                                             | `pnpm -r typecheck`                                                                                                                                                                                                                                                                                            | **rc=0**；43s；全部 5 个包完成                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Lint                                                                 | `pnpm -r lint`                                                                                                                                                                                                                                                                                                 | **rc=0**；107s；0 error / 0 warning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 单元/集成测试                                                        | `pnpm -r test`                                                                                                                                                                                                                                                                                                 | **rc=0**；219s；**48 test files / 720 tests** 全部通过：shared 1 文件/9 用例、core 15/256、server 10/90、cli 8/228（其中 docs-import 105）、web **14/137**（原 98 + 新增 39：theme 16、theme-boot 9、theme-toggle 13、app-smoke +1）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 构建                                                                 | `pnpm -r build`                                                                                                                                                                                                                                                                                                | **rc=0**；7s；`apps/server/dist/server.js` 256,395 B；`apps/cli/dist/index.js` 34,850 B + 64 个 dist 文件；`apps/web/dist` **536K**：`index.html` 1,194 B、**`theme-boot.js` 1,996 B**、JS `index-CBca4TA5.js` 427,095 B（gzip 129.69 kB）、CSS `index-DMeAM96w.css` 110,289 B（gzip 21.27 kB）；产物存在                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 文档自检                                                             | `node scripts/check-docs.mjs`；`pnpm exec prettier --check .`                                                                                                                                                                                                                                                  | docs 自检 **0 errors / 0 warnings**：13 篇示例（research 3 / course 3 / literature 3 / book 3 / other 1）、88 条相对 `.md` 链接（13 篇有出链）、4 条本地图片引用、2 张 SVG；docs/guide 8 篇；README/指南本地链接 179。`prettier --check .` 全过                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 真实启动 / docs-only 冒烟                                            | **v0.1.0 基线**：SQLite e2e 环境 `init --yes` → daemon；`curl /api/v1/health`、`/`。**v0.2.0 回归**：docs-only 最终构建冒烟（临时 server 13101/18180，真实 server 托管 dist）                                                                                                                                  | **v0.1.0 基线**：SQLite `init --yes` rc=0 48s；daemon、`/api/v1/health` 200、`/` 与 `/services` 200。**v0.2.0 回归**：server **9s** 就绪；`GET /` 200 HTML；`GET /theme-boot.js` **200 `application/javascript`，1,996 B** 且 sha256 与 dist 一致；JS/CSS 200；`health=ok v0.2.0`；临时资源已清理                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 文档索引                                                             | `GET /api/v1/docs/stats`；`index --json`                                                                                                                                                                                                                                                                       | 13 篇入库、无索引错误、**tags=39**、分类 3/3/3/3/1；TOC=9、相对链接=4；`index --json` 实测 **0 indexed / 13 unchanged**、rc=0（v0.1.0 基线）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 中文搜索                                                             | smoke：`q=梯度下降`（FTS）、`q=科研`（2 字 LIKE）                                                                                                                                                                                                                                                              | `梯度下降` → `mode=fts`、**total=5**；`科研` → `mode=like`、**total=6**；snippet 含安全 `<mark>`（v0.1.0 基线）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 文档详情/资源/链接                                                   | 详情 HTML/TOC、中文文件名/图片路径、SVG、越界资源                                                                                                                                                                                                                                                              | 详情 HTML/TOC 正常；SVG 资源 200 + 沙箱 CSP + nosniff；assets 越界请求被拒（400/404）；相对 `.md` 链接重写（links=4）；中文文档 `文献卡片模板.md` 与 `assets/文献阅读闭环.svg` 路径编码正常（v0.1.0 基线）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Web 主题（浅色/深色/跟随系统）                                       | web 单测 + Chromium headless 视觉 QA + v0.2.0 docs-only smoke                                                                                                                                                                                                                                                  | web **14 files / 137 tests** 全过（新增 39：theme 16、theme-boot 9、theme-toggle 13、app-smoke +1）；覆盖 vm 真实执行 boot 脚本、三态切换、OS 变化、跨标签页 `storage`、storage 抛错、无 `matchMedia`、StrictMode、键盘（`←`/`→`/Home/End/Enter/Space）、CSP 顺序。真实 Chromium headless 加载 `/` 后 `html[data-theme=light][data-theme-preference=system]`、meta `#f3f5f8`、**0 CSP 错误**；20 张 light/dark 截图（1440 桌面、390/320 移动；文档库、富 Markdown、路由/modal、服务、API 令牌、索引等）人工检查通过；首屏由 `theme-boot.js` 同步设置属性防闪烁、无内联脚本/无外部请求；浅色与之前一致；未做真实 OS 深浅切换的浏览器驱动（由 hook/boot VM/DOM 测试覆盖）；v0.2.0 docs-only smoke 14/14                                                                                                                                                                                                                                                                                                                                                          |
| 网关 HTTP                                                            | 路由 CRUD 热更新；headers/request-id；2MB 上传；upstream reset→502；未知路径 404；SSRF                                                                                                                                                                                                                         | 路由 CRUD 热更新通过；HTTP 头/request-id 断言通过；**2MB 上传**通过；上游主动 reset → **502 JSON**；未知路径 → **404 NO_ROUTE**；元数据 `169.254.169.254` → **403**；connection-listed `x-hop-secret` 与 `proxy-connection` 被剥离，代理自身到上游的 keep-alive 允许（v0.1.0 基线）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 网关 SSE / WS                                                        | SSE 流式；WS echo、子协议、关闭码；`upstreamTimeoutMs` 200ms 小于 SSE 事件间隔 600ms                                                                                                                                                                                                                           | SQLite e2e：SSE 首 chunk **155ms**、WS echo **129ms**；Postgres e2e：SSE **155ms**、WS **116ms**；短超时下 SSE 持续收到事件；子协议按上游选择回显、关闭码双向透传；无路由/SSRF/503/502 在升级前返回 HTTP JSON 后关闭（v0.1.0 基线）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 黑盒 smoke                                                           | `E2E_CONTROL_URL=http://127.0.0.1:13001 E2E_GATEWAY_URL=http://127.0.0.1:18080 E2E_GITEA_PATH=/gitea node tests/e2e/smoke.mjs`（Postgres 用 13011/18090 同脚本）；v0.2.0 docs-only 用临时 server 13101/18180（`E2E_NO_DOCKER=1 E2E_CHECK_GITEA=0`）                                                            | **v0.1.0 基线**：SQLite **All 14 smoke checks passed**（SSE 155ms、WS 129ms、docs=13/tags=39、FTS=5/LIKE=6、TOC=9、links=4 等）；Postgres **All 14 smoke checks passed**（SSE 155ms、WS 116ms、docs=13/tags=39、FTS=5/LIKE=6、gitea running/healthy 等）。**v0.2.0 回归**：docs-only smoke **All 14 smoke checks passed**（`health=ok v0.2.0`；dist 托管 `/`、`/theme-boot.js`、JS/CSS 200；临时资源已清理）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Docker 部署 / `init --yes`（v0.1.0 真实 Docker 基线；v0.2.0 未重跑） | **SQLite**：`HOME=/tmp/devdock-e2e-home DEVDOCK_DATA_DIR=/tmp/devdock-e2e-home/data DEVDOCK_PORT=13001 DEVDOCK_GATEWAY_PORT=18080 DEVDOCK_COMPOSE_PROJECT=devdock-e2e node apps/cli/dist/index.js init --yes`。**Postgres**：`node apps/cli/dist/index.js --config /tmp/devdock-e2e-pg/config.yaml init --yes` | **SQLite（rc=0，48s）**：Gitea Web 3000；2222 被占自动改用 SSH **2223**；配置 0600；随机管理员密码只显示一次（不写入本文档）；Gitea running/healthy；runner running，Gitea API 显示 `devdock-runner` **online**、label `ubuntu-latest`；路由 `name=gitea`、`prefix=/gitea`、**`stripPrefix=true`**、upstream `http://127.0.0.1:3000`、`health=/api/healthz`；`GET .../gitea/api/healthz` → **200**；runner 日志 `Runner registered successfully.` / `declare successfully`。**Postgres（rc=0，47s）**：拉取 `postgres:16-alpine`；`devdock-e2e-pg-gitea-1` running/healthy（13010→3000、12232→22）；`devdock-e2e-pg-postgres-1` **healthy**、仅 `5432/tcp`（**无宿主端口映射**）；Gitea env 实测 `DB_TYPE=postgres`、`HOST=postgres:5432`、`NAME=gitea`、`USER=gitea`、`PASSWD=<redacted>`、`SSL_MODE=disable`；网关 `/gitea/api/healthz` → **200**；admin 创建/daemon 启动/路由创建正常；**`init --yes` 保留已有 `gitea.database`**；smoke **14/14** 通过；runner 在 Postgres e2e 中未启用（由 SQLite e2e + 单测覆盖）；`down --volumes` 删除 `postgres_data` |
| GitHub/Gitea 导入（`docs add/sync/list`，v0.1.0 基线）               | CLI 单测；本地 `git http-backend` smart-HTTP + 构建产物 CLI                                                                                                                                                                                                                                                    | CLI 8 文件/228 用例通过（其中 docs-import 105，含真实本地 `file://` sparse clone/sync + CLI）；`docs add http://127.0.0.1:<port>/acme/handbook --path docs --no-index --json` 成功（仅检出 `.git`+`docs`，`src`/根 README 不存在）；`docs list` 成功；上游 push 后 `docs sync handbook --json` 成功（更新 + 本地索引 2 篇）；错误仓库 rc=1 无残留；`file://` 生产入口 rc=2 拒绝                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 清理                                                                 | 基线两套 e2e 后 `down --volumes`、`serve --stop`；v0.2.0 docs-only 临时 server 清理；检查容器/卷/网络/端口/pid/临时目录                                                                                                                                                                                        | **SQLite 与 Postgres 两套均无残留**：`devdock-e2e*`、`devdock-e2e-pg*` 容器/卷/网络（含 `postgres_data`）已清理；所有 e2e 端口释放、pid 消失、`/tmp/devdock-e2e-home` 与 `/tmp/devdock-e2e-pg`（含配置密码）已删除；**v0.2.0 docs-only 临时 server/资源（13101/18180）已清理**；未触碰 `/root/devdock` 旧服务、project=devdock 既有容器与 `local-workbench-*` 容器                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

> **v0.2.0 范围说明**：v0.2.0 未重跑 Docker；SQLite / Postgres 真实 e2e 为 v0.1.0 基线（`server/core/cli` 未改）；本轮新增 Web 三态主题，并完成全量 typecheck/lint/test/build、docs-only 构建冒烟与主题专项（Vitest + Chromium headless 视觉 QA）回归。主题的限制：未做真实 OS 深浅切换的浏览器驱动（由 hook/boot VM/DOM 测试覆盖）；`theme-boot.js` 无内联脚本/无外部请求；无 JS 时回退浅色。
>
> **Postgres 验证说明**：SQLite 与 Postgres 两条路径均已在 2026-12-22 通过真实 Docker 验证（v0.1.0 基线）；SQLite e2e 启用了 runner，Postgres e2e 为聚焦数据库路径设置 `runner.deploy=false`（runner 由 SQLite e2e 与单测覆盖）。Postgres 的限制仍适用：仅配置文件设置（`init` 不询问）、无 SQLite ↔ Postgres 自动迁移、已初始化卷后修改 `password` 不自动同步、`status` 不显示 postgres 容器、`down --volumes` 删除 `postgres_data`、`postgres:16-alpine` 为浮动 tag。
>
> 补充：开发期间另在隔离临时配置（`dataDir=/tmp/...`、端口 23001/28080、`gitea/runner.deploy=false`）下实测 41 项文档/搜索/资源断言全部通过，并验证 `DEVDOCK_SERVER_MODE=dist pnpm devdock serve --daemon` 可正常启动与 `serve --stop` 停止；作为最终验收的补充证据。
>
> 已知本机环境说明：本机曾有 `/root/devdock` 旧服务占用 3001/3002（非本项目 schema，未触碰）、`local-workbench-*` 容器占用 2222 等端口；e2e 均使用独立项目名/端口；真实 Gitea 镜像本地已有 `gitea/gitea:1.26` 与 `gitea/act_runner:latest`。

## 依赖选型说明

> 原则：**以 Node ≥20 为最低运行时，选择同一代互相验证过、API 稳定的工具链**；不盲目追最新 major，避免新 major 提高最低 Node 版本、改变配置格式或与插件生态错位，导致安装/构建不可复现。实际版本以 `package.json` / `pnpm-lock.yaml` 为准。

### 为什么 pin 这些版本，而不是都用最新 major

- **Node ≥20、推荐 22 LTS**：`engines.node: >=20`；tsup 目标 `node20`。Vite 6、Vitest 3、TypeScript 5.9、ESLint 9、tsup 8、better-sqlite3 12 这一组在 Node 20/22 上成熟稳定；更新的 major（TypeScript 6、ESLint 10、Vite 7+、Vitest 4+ 等）往往抬高 Node 下限或带来配置/插件迁移成本，会让「Node 20 也能跑」这一目标变得脆弱；本项目当前不需要这些新 major 的特性；
- **TypeScript 5.9**（`typescript-eslint` 8.x 配套）：支持项目使用的 strict 选项（`noUncheckedIndexedAccess`、`noImplicitOverride`、`verbatimModuleSyntax` 等），与 ESLint 9 flat config + typescript-eslint 8、Vite 6 工具链配合稳定；不上 TS 6 以免与类型插件/编辑器行为产生不必要差异；
- **ESLint 9**（flat config，`@eslint/js` 9 + globals 16）：配置集中在根 `eslint.config.js`；与 typescript-eslint 8、eslint-plugin-react-hooks 7 配套；`--max-warnings=0`；
- **Vite 6 + @vitejs/plugin-react 4 + Vitest 3**：Vite 6 与 Vitest 3 属同一代兼容组合（Vitest 的 Vite 依赖对齐），React 19 与 plugin-react 4 可用；避免混用 Vite 7 与旧版 Vitest/插件造成 peer/行为不一致；
- **better-sqlite3 12**（^12.11.1）：同步 API 适合单进程 CLI/server 与事务化索引；对 Node 20/22 提供预编译/可编译支持；与 FTS5（SQLite 内置）配合直接执行原始 SQL；`pnpm-workspace.yaml` 的 `allowBuilds` 明确允许 `better-sqlite3` 与 `esbuild`，禁用 `cpu-features`、`protobufjs`、`ssh2` 的构建脚本以减少不必要的原生依赖；
- **tsup 8**（esbuild）：配置简单、启动快；server/cli 用 `tsup` 将 `@devdock/*` workspace 源码内联（`noExternal: [/^@devdock\//]`），第三方依赖保持 external 以尊重 pnpm 严格依赖布局；产物 ESM、`target: node20`、带 sourcemap；CLI 通过 banner 加 shebang。没有引入 Turborepo/Nx 等更重的 monorepo 编排；
- 其它：Fastify 5、React 19、React Router 7、TanStack Query 5、zod 4、yaml 2、chokidar 4、markdown-it 15、sanitize-html 2、highlight.js 11、gray-matter 4、ipaddr.js 2、dockerode 5、ws 8、pino 10、commander 15、@clack/prompts 1、picocolors 1 —— 这些均为各库当前稳定 major/兼容组合，按功能最小化引入（未引入 Tailwind、组件库、ORM 之外的重型框架；未使用 drizzle-kit、shiki、@fastify/http-proxy、@fastify/websocket）。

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

| 依赖                                                                                  | 作用 / 选择理由                                                                                                                                                |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zod` 4                                                                               | `packages/shared` 中统一的配置/DTO/请求校验 schema；服务端/CLI/Web 共用，错误可转为安全字段摘要                                                                |
| `gray-matter` + `yaml`                                                                | frontmatter 解析（支持 YAML/JSON）；配置序列化 round-trip                                                                                                      |
| `markdown-it` + `markdown-it-anchor` + `markdown-it-task-lists` + `sanitize-html`     | GFM 渲染、中文友好标题锚点、TOC、严格清洗（allowlist）                                                                                                         |
| `chokidar` 4                                                                          | 跨平台文件监听（v4 轻量、无 glob 依赖）；事件去抖后增量索引                                                                                                    |
| `dockerode` + `docker` CLI                                                            | dockerode 仅用于读取容器状态（socket API）；编排/日志/exec 走 `docker compose` CLI（与用户手动命令一致、便于排障）；Docker 不可用或缺少 CLI 时给出明确中文错误 |
| `ws` 8                                                                                | 网关 WebSocket 升级、双向转发、背压与关闭清理；与 `@fastify/reply-from` 解耦                                                                                   |
| `pino` 10（`pino-pretty` dev）                                                        | 结构化 JSON 日志；每条带 requestId/method/path/status/durationMs；可写文件                                                                                     |
| `commander` 15 + `@clack/prompts` 1 + `picocolors` 1                                  | CLI 参数解析、交互向导与终端 UI；向导纯逻辑（`wizard.ts`）与展示分离，便于单测                                                                                 |
| `@fastify/*`（cors 11、helmet 13、static 11、swagger 9、swagger-ui 6、reply-from 12） | 与 Fastify 5 配套的官方/生态插件；CORS、安全头、静态 Web、Swagger 文档、代理底层                                                                               |
| `Playwright` 等浏览器自动化                                                           | **未引入**：Web 以纯函数/组件/jsdom 测试为主；主题视觉 QA 用 Chromium headless 截图人工抽查（未加入 Playwright 依赖）；减少重依赖                              |

## 安全边界与明确不做范围

> 完整威胁模型、加固清单与逐项说明见 [安全边界](docs/guide/security.md)。这里给出结论。

**做了什么**：

- 默认仅监听 `127.0.0.1`（控制 API/Web 与网关）；未配置 `apiToken` 时管理 API 仅回环可访问；配置 `apiToken` 后所有管理 API（`/health` 除外，含 assets）强制 `x-api-token`/Bearer（本机也一样）——常量时间比较，token 不写日志/错误；
- CORS 仅允许 `server.corsOrigins`；helmet 安全头（CSP、`nosniff`、frameguard、referrer policy 等）；CSP 为兼容本地开发与 Swagger UI 允许 inline 脚本/样式（图片允许 `data:`/`blob:`），XSS 主防线是服务端 Markdown 清洗；启用 TLS 时发送 HSTS；
- Markdown 严格白名单清洗 + `rel="noopener noreferrer"` + 外链 `target="_blank"`；资源接口 `realpath` 越界校验、扩展名白名单、SVG 沙箱 CSP；`/docs/*` 路径安全校验；搜索 snippet 先转义后只插 `<mark>`；
- 网关 SSRF：默认只允许本机/内网/`localhost`/`*.localhost`；默认拒绝公网、链路本地（含云元数据）、CGNAT、`0.0.0.0`、组播；白名单显式追加（精确 host、`*.suffix`、IP、CIDR）；每次连接/探测前校验；逐跳头剥离；请求体上限；错误不泄露堆栈；
- TLS 支持：手工 cert/key，控制 API 与网关都启用 HTTPS，WS 为 `wss`；非 ACME；
- Docker：`gitea.bindHost` 默认回环；禁用 Gitea 自助注册、安装锁；生成文件与配置 `0600`；token/密码（含可选 Postgres 密码）不打印、不进错误消息；`down` 默认保留卷；postgres 服务不发布宿主端口，仅在项目私有网络内可达；
- `dockerJobs` 默认在向导中关闭（host-only）；文档明确其 root 等价风险。

**明确不做 / 非目标**（当前版本）：

- 多用户账户、OAuth/OIDC/LDAP、RBAC、多租户/团队隔离、审计日志、细粒度路由权限；
- 网关认证、WAF、速率限制、IP 黑名单、DDoS 防护；网关按设计是「谁能访问端口谁就能用路由」，默认只监听回环；
- 公网级暴露：对外请自备前置代理/防火墙与访问控制；`server.tls` 只加密客户端 ↔ devdock 监听端（控制 API 与网关；WS 为 `wss`），网关 → upstream（如 Gitea）与 Gitea direct 端口默认仍是 HTTP，且网关本身没有认证；
- ACME/Let's Encrypt 自动签发/续期/证书热加载（**手工 cert/key 支持**，ACME 不做）；
- Kubernetes/Helm、多机高可用、副本复制、自动故障切换、Windows 服务/systemd 单元/开机自启；
- 镜像仓库（Registry）、Git 镜像同步/远端克隆；
- 语义/向量搜索、中文分词、同义词、拼写纠错、LLM 问答（当前仅 BM25 trigram + LIKE 回退）；
- Markdown 的 Math/LaTeX、Mermaid、目录嵌入渲染；
- 密钥管理/Vault、静态数据加密、自动备份、日志轮转、自动升级/依赖巡检；
- 不可信 workflow 的沙箱；`runner.dockerJobs` 与 Docker socket 的风险由使用者承担；
- Gitea/Runner 镜像内漏洞修复或隔离保证（上游镜像与你的 Docker 配置决定）。

## 已知限制与下一步

### 已知限制

- **搜索**：trigram 不做中文分词；中文查询需 ≥3 字才走 FTS，两字词/短英文走 LIKE 且最多扫描 5000 行（旧文档可能漏召回）；整 token 子串匹配，查询越长越可能不命中；不支持 `OR`/`NEAR` 等运算符；不提供同义词、纠错、语义向量检索；无结果高亮加权学习。
- **文档渲染**：不渲染 Math/LaTeX、Mermaid、自定义容器；正文内原生 HTML 仅白名单子集；TOC 仅来自标题；`date` 只做字符串规范化，不做本地化显示；不索引 `.txt`/`.pdf` 等（仅作为资源提供）。
- **GitHub / Gitea 导入**：只接受 http/https 仓库链接（拒绝 URL 中凭据/查询串/片段；SSH 远端需用 git `url.<ssh>.insteadOf` 改写）；只导入单个 docs 子目录（不支持整仓/多目录/glob）；依赖系统 git（建议 ≥ 2.25；partial clone 不被服务端支持时 git 自动退回普通克隆）；不自动定期同步、无 Web 导入/同步按钮、无 `docs remove` 命令；`docs sync` 会 `git reset --hard` 覆盖导入目录内的本地修改；`docs.roots` 变更后需重启 `serve` 才能被其加载/监听（服务 roots 过期时命令会改用本地 DocIndexer 并提示）；git 命令默认 120s 超时；非 GitHub 主机按 Gitea 链接规则解析。
- **资源与 token**：`/api/v1/assets/*` 与其他管理 API 一样受 `apiToken` 保护；Web 对图片做了带 token 的 fetch→blob 处理，但文档内**非图片资源**（PDF/音视频等）的直接链接点击可能 401；外部客户端访问 assets 需要 token。Web 端图片请求不再直接使用原始 URL，复制图片地址/在新标签打开可能需 token。
- **TLS/端点 URL**：v1 的 `server.tls` 仅用于服务端监听（同时作用于控制 API 与网关）；`status`、`/api/v1/docker/status` 等返回的 `controlUrl`/`gatewayUrl`/`giteaUrl` 仍按 `http://` 拼接，启用 TLS 时需自行改用 `https://`/`wss://`；无 ACME、无证书热加载、无自动续期；内置 Docker HEALTHCHECK 假定 HTTP。
- **单机单用户**：SQLite 单机；多写者靠 WAL + `busy_timeout` 重试，非多机/高可用方案；两个 server 不应共用同一 DB；无多用户/权限隔离；无审计日志；无速率限制。
- **网关**：无认证（依赖回环绑定/前置代理）；`host` 路由依赖 DNS/hosts 解析（`*.localhost` 大多数环境可用，Windows 可能需手写 hosts）；`upstreamTimeoutMs` 为统一值，不能按路由单独配置；不支持 HTTP/2 上游、gRPC、请求/响应改写、缓存、压缩、限流；WS 不协商 `permessage-deflate`；`removeUnhealthy: false` 时仍可能轮询到坏 upstream；健康探测为固定 `GET`（不能自定义方法/头/期望状态）。
- **Docker**：镜像使用浮动 tag（`gitea/gitea:1.26`、`act_runner:latest`）；不做自动升级/回滚；`DockerService` 依赖宿主机 `docker` CLI + Compose v2（仅 dockerode 不够）；容器镜像**不含** Docker CLI，容器内无法编排 Gitea/Runner（见 [Dockerfile 边界](#dockerfile容器化运行-server)）；`gitea.domain`/`ROOT_URL` 为 HTTP，远程需前置 TLS；`up` 期间会重建生成的 compose，不保留手工改动；`dockerJobs: false` 不会自动改 `runner.labels`；`runner.labels` 与 workflow `runs-on` 不匹配时作业一直 waiting；自动获取的 runner token 不落盘，重启/`down` 后需 `up` 重新获取（若手工 token 被撤销需更新配置）。 Gitea 可选 Postgres（`gitea.database`，仅配置文件设置，`init` 不询问）：SQLite 与 Postgres 两条路径均已在 2026-12-22 真实 Docker 验证；Postgres e2e 未启用 runner（runner 由 SQLite e2e + 单测覆盖）；`status` 不显示 postgres 容器；SQLite ↔ Postgres 切换不会自动迁移数据；已初始化数据卷后修改 `gitea.database.password` 不会自动更新 Postgres 角色密码；`postgres:16-alpine` 为浮动 tag。
- **平台/交互**：Windows 原生非首选（推荐 WSL2）；`/mnt/c` 上 watcher 可能不可靠；未做系统服务/开机自启；CLI 交互向导在非 TTY 必须 `--yes`；`doctor` 是辅助检查，不替代真实排查；`init` 自动构建 Web 失败时只警告（可能打开 `/` 看到 404 JSON）。
- **日志/运维**：pino JSON 日志不自动轮转；无内置备份调度；无 Web 多语言（中文界面）。
- **测试**：未做自动化浏览器 E2E；Web 以 Vitest/jsdom 测试为主，并已用 Chromium headless 做主题视觉抽查（20 张 light/dark 截图）与 docs-only 冒烟回归；未做真实 OS 深浅切换的浏览器驱动（由 hook/boot VM/DOM 测试覆盖）。真实 Docker/Gitea/Runner e2e 依赖本机 Docker 环境并在独立项目名下执行（见 [验证方法与结果](#验证方法与结果)）；部分平台差异（Windows 原生、macOS）未在所有环境实测。

### 下一步（候选方向）

- 搜索：混合排序/语义召回的可选实验模块（保持本地与可解释）、查询类型路由、摘要窗口与字段高亮增强；放宽/可配置 LIKE 扫描上限或为短查询建立额外索引。
- 文档：Math/Mermaid 可选渲染（安全沙箱）、更多资源类型、多根/标签管理 UI、批量导入/导出。
- 代理：按路由超时与健康方法/期望状态、上游 mTLS、限流；更细的 SSRF 审计日志；WebSocket 压缩协商。
- 认证：真正的多用户/OIDC、路由级权限、审计日志、密钥托管（属于新范围，需单独设计）。
- 部署：ACME/证书自动续期、HTTPS 端点 URL 完整支持、可选的 Docker CLI 镜像变体、`act_runner` 镜像固定 tag/digest、日志轮转与备份命令。
- 运维：systemd 单元/Windows 服务、Prometheus 指标、健康检查端点细分；更多平台 CI 矩阵。
- 质量：Playwright E2E、真实 Docker e2e 脚本化、依赖自动升级与安全巡检。

## 相关文档

- [docs/README.md](docs/README.md)：文档索引
- [安装与快速开始](docs/guide/installation.md)
- [配置参考](docs/guide/configuration.md)
- [反向代理与路由](docs/guide/proxy.md)
- [文档库、索引与搜索](docs/guide/search.md)
- [GitHub / Gitea 文档导入](docs/guide/docs-import.md)
- [Docker 部署：Gitea 与 Runner](docs/guide/docker.md)
- [故障排查](docs/guide/troubleshooting.md)
- [安全边界](docs/guide/security.md)
- [示例文档库导览](docs/sample/README.md)
- [engineering-contract.md](docs/engineering-contract.md)：内部实现约定（开发依据，不是用户指南）
- [`.env.example`](.env.example)、[`Dockerfile`](Dockerfile)、[`scripts/check-docs.mjs`](scripts/check-docs.mjs)

> 仓库当前未附带 `LICENSE` 文件；在维护者明确许可证之前，请勿默认其可对外再分发。问题反馈时请先脱敏（不要贴 `config.yaml`、token、密码或未脱敏日志）。
