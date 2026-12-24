# sciwork

> **单应用本地开发坞**：GitHub / Gitea 仓库文档库、中文全文搜索、**MCP 工具服务**、热更新反向代理与 Web 网关工作台。

sciwork 是一个单进程、单 package 的 Node.js 应用：把 GitHub / Gitea 仓库里的 Markdown 文档克隆到本机并索引成可搜索的文档库，提供一个反向代理网关与静态导航门户，同时通过 **HTTP API / Web 工作台 / MCP（Streamable HTTP）** 管理文档、仓库与代理路由。数据、检出副本、索引与配置都在自己的机器上。

> **v0.10.0 标识全面统一（当前，破坏性）**：配置/数据/环境变量/协议/浏览器标识全部统一为 sciwork：`SCIWORK_*` 环境变量、`~/.config/sciwork/config.yaml`、`~/.sciwork`、`sciwork.db`、默认工作台 `/sciwork`、`x-sciwork-workbench-path` 请求头、`sciwork.apiToken` / `sciwork.theme` 浏览器键、日志 service `sciwork-server`。**旧前缀、旧默认路径、旧文件名不再读取，也不会自动迁移**；旧配置里显式写死的 `workbenchPath` 若仍是旧值需改为 `/sciwork`。**该标识迁移本身未改数据 schema**（当前工作区的仓库分类/标签改造另将 schema 升至 v3，见下），需停服务→备份→移动/重命名配置与数据→更新 env/systemd/Docker→重启→Web 重新填令牌/主题；详见 [从 v0.9.x 升级到 v0.10.0](#从-v09x-升级到-v0100破坏性标识统一)。当前版本/health **0.10.0**；方式一 Node/systemd 与根 Dockerfile 单应用仍适用。
>
> **仓库分类与标签改造（0.10.0 同版本内，schema v3）**：旧文档分类（frontmatter `category`、路径推断、旧分类统计字段等）已移除；新增全局**仓库分类字典**（默认种子：科研仓库 `research`、软件仓库 `software`、课程笔记仓库 `course`；每个仓库单选、可空）与**按仓库隔离的标签定义**（文档标签仍只来自 Markdown frontmatter `tags`；未定义标签默认忽略，可在导入时选择是否自动登记；删除为软删墓碑，需显式恢复）。新增 HTTP 端点、Web 管理界面与 14 个 MCP 工具（共 **31** 个）；`GET /api/v1/docs` 与 `/api/v1/search` 不再接受 `category` 过滤，改用单值 `tag` 或多选 `tags`（AND，`?tags=a,b` 或重复参数）。SQLite schema **v3** 在启动时自动迁移：新增 `repo_categories`/`repo_tags`/`taxonomy_events`，`docs` 移除 `category` 并新增 `raw_tags`，`doc_repos` 新增 `category_id`/`auto_register_tags`，旧 `docs.tags` 全部转为各仓库 active `repo_tags`，旧分类分布写入 `taxonomy_events` 的 `legacy_doc_categories` 历史事件；**迁移不可回滚，升级前请备份 DB/dataDir**，详见 [从 v0.10.0（仓库分类/标签改造前）升级](#从-v0100仓库分类标签改造前升级)。版本号仍为 **0.10.0**（未 bump）。
>
> **v0.9.1 历史基线**：Docker 简化为根 `Dockerfile` 单应用（`docker build -t sciwork:local .`；挂载 `<config-dir>:/config` 的 `/config/sciwork.yaml` 与 `<data-dir>:/data`）；根镜像约 405 MB 真实构建/短测与 v0.9.0 单应用重构/MCP 见 [验证表](#验证方法与结果)；v0.9.0 当时的多容器 Docker 部署已移除（仅 CHANGELOG 历史）。
>
> **v0.9.0 单应用重构（历史基线）**：代码合并为根单 package（无 pnpm workspace、无 `apps/` / `packages/` / `apps/cli`）；构建产物 `dist/server/index.js` + `dist/public`；**CLI 已删除，不再提供**（v0.8 及更早命令已全部删除）；新增 **MCP 服务**（`/mcp`，与 `/sciwork` 同为保留前缀；v0.9.0 当时 17 个工具，当前 31 个）。其余 API/MCP 行为见下方与 [验证基线](#验证方法与结果)。
>
> **v0.8.0 历史**：曾引入可选的多容器 Docker 部署（v0.9.1 已移除，仅 CHANGELOG 历史）；v0.8.0 仍有 `apps/cli`（v0.9.0 已整体删除）。详见 [历史升级](docs/01-指南/01-配置参考.md#72-从-v08x-升级到-v09x历史) 与 CHANGELOG。
>
> **v0.7.0 历史**：新配置网关默认 `0.0.0.0:80`、控制 API `127.0.0.1:3001`（仅本机）、工作台 `server.workbenchPath=/sciwork`；根路径 `/` 在无根路由时为静态导航门户；`init`（当时的 CLI）自动生成 32 字符 API 令牌；`open` 默认打开工作台；`routes` 不能占用 `/sciwork` 子树；手动添加 `/gitea` 路由（不会自动创建）。
>
> **v0.6.1 / v0.6.0 / v0.5.0 / v0.4.0 / v0.3.0 历史**：v0.6.1 取消 Web 自动轮询（仅手动刷新）；v0.6.0 使用 Atom One Light/Dark + Gitea 式简洁界面、仓库详情右树、主题按钮只显示「浅色 / 深色 / 系统」；v0.5.0 支持 KaTeX 行内/块级数学公式（本地打包、无 CDN）；v0.4.0 文档来源改为仅 GitHub/Gitea 仓库并采用仓库卡片；v0.3.0 移除 CLI 的旧 Docker 编排（`up/down/restart/logs` 等）与自动 `gitea` 路由。

**文档入口**：[用户指南](docs/README.md) · [示例文档库](docs/02-文档示例/00-支持的文档语法.md) · [安装与部署](docs/01-指南/00-安装与快速部署.md) · [配置参考](docs/01-指南/01-配置参考.md) · [反向代理与网关](docs/01-指南/02-反向代理与网关.md) · [MCP 服务](#mcp-服务) · [文档库与搜索](docs/01-指南/03-文档库索引与搜索.md) · [GitHub/Gitea 导入](docs/01-指南/04-文档仓库导入.md) · [故障排查](docs/01-指南/05-故障排查.md) · [安全边界](docs/01-指南/06-安全边界.md) · [Mermaid 图表类型](docs/01-指南/07-Mermaid 图表类型.md)

## 目录

- [功能简介](#功能简介)
- [架构与目录](#架构与目录)
- [前置条件与端口](#前置条件与端口)
- [快速开始（方式一：Node 直接部署，主推）](#快速开始方式一node-直接部署主推)
- [配置初始化：`scripts/init-config.mjs`](#配置初始化scriptsinit-configmjs)
- [systemd 服务（Linux 服务器）](#systemd-服务linux-服务器)
- [反向代理、域名与 HTTPS](#反向代理域名与-https)
- [MCP 服务](#mcp-服务)
- [网关工作台、导航门户与保留前缀](#网关工作台导航门户与保留前缀)
- [命令与脚本（无 CLI）](#命令与脚本无-cli)
- [配置参考](#配置参考)
- [数据目录与数据库](#数据目录与数据库)
- [文档库、索引与搜索](#文档库索引与搜索)
- [GitHub / Gitea 文档仓库导入（Web / curl）](#github--gitea-文档仓库导入web--curl)
- [Docker 部署（可选，v0.9.1）](#docker-部署可选v091)
- [安全边界](#安全边界)
- [已知限制与历史升级](#已知限制与历史升级)
- [开发与测试](#开发与测试)
- [验证方法与结果](#验证方法与结果)
- [相关文档](#相关文档)

## 功能简介

- **仓库化文档库**：仅从 GitHub / Gitea 仓库导入所选文件夹（服务端 git sparse clone 到 `<dataDir>/repos/<name>/<folder>`）；一卡 = 一个「仓库 + 文件夹」，保留任意深度文件夹树；不索引本地目录、无文件 watcher、无 `docs.roots`/`docs.watch`。
- **仓库分类与按仓库标签**：全局**仓库分类字典**（默认 科研仓库/软件仓库/课程笔记仓库；可新增/改名/改色/排序/软删/恢复，仓库单选可空，可按分类 slug 过滤仓库）；文档标签只来自 Markdown frontmatter `tags`（数组或字符串），按仓库隔离定义，支持自动登记开关（仅导入时选择）、CRUD、软删墓碑与显式恢复、从未知原始标签发现/批量导入；`taxonomy_events` 记录分类/标签/仓库生命周期历史。旧文档分类（frontmatter `category`、路径推断、旧分类统计）已移除。
- **中文全文搜索、KaTeX 与 Mermaid mindmap**：SQLite FTS5 trigram（短 token 回退 LIKE）；标题/标签/路径/正文加权与摘要；文档列表/搜索支持 `tag` 单值与 `tags` 多选（AND，`?tags=a,b` 或重复参数）；行内 `$...$` 与块级 `$$...$$` 数学公式由 KaTeX 0.16.47 同步渲染为 HTML+MathML，CSS/字体本地打包、无 CDN；`mermaid`/`mindmap` 围栏由 Mermaid 按需在客户端渲染（严格安全模式、主题同步、失败回退源码）。
- **Web 网关工作台**：同一 `dist/public` 构建同时支持控制端 `/` 与网关 `/sciwork/`（Vite `base: './'`、按请求注入 `<base href>`、SPA 深链、文档链接/资源前缀）；Atom One Light/Dark、Gitea 式简洁界面、三态主题；**Web 不自动轮询**（仅首屏与点击刷新）。
- **通用热更新反向代理**：host/prefix 路由、每路由 1–8 upstream 轮询、健康状态机、SSE/WebSocket、SSRF 策略、请求头/请求体限制；CRUD 热生效；`/` 在无根路由时为静态导航门户（列出工作台与启用路由/健康摘要，不展示 upstream URL）。
- **MCP 服务（v0.9.0 引入）**：`http://<host>/mcp` 提供官方 MCP SDK 的 **Streamable HTTP** 服务，当前 **31 个工具**覆盖文档/搜索、文档仓库、仓库分类与标签、代理路由与系统状态；与 HTTP API **共用同一组 service 实例**；支持 `Authorization: Bearer` 与 `x-api-token`。
- **安全默认**：控制 API/Web 默认 `127.0.0.1:3001`（仅本机）；网关默认 `0.0.0.0:80`（服务器可直接部署，对网络可见）；`apiToken` 默认自动生成；配置后除 `/api/v1/health` 外的管理 API（含 `/sciwork/api/*`、`/mcp`）都需令牌；未配置时仅回环可用（经网关的工作台 API 返回 403 `WORKBENCH_TOKEN_REQUIRED`）。
- **单应用 / 无 CLI / 可选 Docker**：根单 package（pnpm 10.18.0，无 workspace）；`src/server`、`src/client`、`src/shared`；`scripts/init-config.mjs` 只做配置/令牌初始化；`pnpm dev` / `pnpm dev:web` / `pnpm build` / `pnpm test`；**Docker 仅可选的根 `Dockerfile` 单应用镜像**（不含其它服务容器，见 [Docker 部署](#docker-部署可选v091)）。
- **可核验的工程性**：严格 TypeScript（`@server/*` / `@shared/*` / `@client/*` 别名，server/client 独立 tsconfig）、Vitest 三 project（server / shared / client）、ESLint、Prettier、文档自检 `scripts/check-docs.mjs`；真实 smoke 与 MCP 协议验证（v0.9.1 根 Dockerfile 实测与 v0.9.0 基线数字见 [验证](#验证方法与结果)；最终全量数字见下方验证表）。

## 架构与目录

```mermaid
flowchart LR
    Browser["浏览器 / curl / MCP 客户端"] --> GW["网关 0.0.0.0:80"]
    GW -->|"/ 导航门户（无根路由时）"| Portal["静态导航门户"]
    GW -->|"/sciwork/* 去前缀"| API["控制 API + Web + /mcp<br/>127.0.0.1:3001"]
    GW -->|"/mcp Streamable HTTP"| API
    GW -->|"用户路由（如 /gitea）"| Up["upstream 服务（Gitea 等）"]
    API --> DB[("sciwork.db（SQLite）")]
    API --> Repos["dataDir/repos/ 检出副本"]
    Web["Web 工作台（/sciwork/）"] --> GW
    MCP["MCP 客户端"] --> GW
```

- **单进程**：`node dist/server/index.js`（或 `pnpm dev`）在同一个 Node 进程中启动控制端（默认 `127.0.0.1:3001`）与网关（默认 `0.0.0.0:80`）；关闭时一起优雅退出。
- 控制端提供 `/api/v1/*`、`/api/docs` Swagger UI、静态 Web 与 SPA fallback；网关提供 `/` 门户、`/sciwork/` 工作台、`/mcp`（MCP，仅网关）与用户动态代理路由。控制端 `127.0.0.1:3001` **没有** `/mcp`。
- **MCP 与 HTTP 共用服务**：MCP 工具直接调用与 HTTP controllers 相同的一组 `DocsService` / `ReposService` / `ProxyService` 等 feature services（同一数据库/仓库管理器/索引器/代理 registry），不经过内部 HTTP 回环；仓库分类/标签工具同样复用 `ReposService` 的校验与事务。

```text
.
├─ src/
│  ├─ server/                 # 单应用后端（Fastify）：index.ts / app.ts / routes.ts / gateway /
│  │  ├─ config/              #   env.ts（SCIWORK_* 覆盖与校验）
│  │  ├─ core/                #   config、db、indexing、markdown、proxy、repos、search、taxonomy（核心逻辑）
│  │  ├─ modules/             #   docs（含仓库分类/标签）/ proxy 等 feature 模块（service/repository/controller/routes/schema）
│  │  ├─ mcp/                 #   MCP：Streamable HTTP、鉴权、tools/{docs,taxonomy,proxy,system}.ts
│  │  ├─ gateway/             #   网关、门户、工作台内置代理、WebSocket
│  │  ├─ lib/ middlewares/ types/
│  │  └─ index.ts             #   生产入口：dist/server/index.js
│  ├─ client/                 # React SPA（Vite 根）；index.html、public/theme-boot.js、组件/页面/样式
│  └─ shared/                 # 前后端共享 schema/constants/types（config、proxy、api、doc、repo、search、taxonomy）
├─ tests/                     # Vitest：server（含 core/shared）、client、e2e
├─ scripts/
│  ├─ init-config.mjs         # 方式一配置/令牌初始化（唯一“init”入口）
│  └─ check-docs.mjs          # 文档自检
├─ docs/                      # 01-指南（8 篇）+ 02-文档示例（5 篇）+ assets
├─ dist/                      # 构建产物：dist/server/index.js、dist/public/
├─ package.json               # 根单 package（无 workspace）
├─ pnpm-lock.yaml
├─ tsconfig.base.json / tsconfig.server.json / tsconfig.client.json / tsconfig.json
├─ tsup.config.ts / vite.config.ts / vitest.config.ts
├─ Dockerfile / .dockerignore # 可选根 Dockerfile 单应用镜像（sciwork:local；仅 sciwork）
├─ eslint.config.js / .prettierrc / .env.example
└─ CHANGELOG.md
```

> **没有** `apps/`、`packages/`、`apps/cli`、`pnpm-workspace.yaml` 或 CLI；v0.9.0 起为单 package 单应用，代码全部在 `src/` 与 `tests/`；`@server/*`、`@shared/*`、`@client/*` 只是 TypeScript 路径别名。v0.8.0 及更早的多包布局仅历史。

### 单 package、pnpm 与构建配置

- **pnpm 10.18.0**：根 `package.json` 的 `packageManager` 为 `pnpm@10.18.0`，`engines` 要求 `node >= 20`、`pnpm >= 9`；推荐 Node 22 LTS + corepack 启用 pnpm 10.18.0。`pnpm install --frozen-lockfile` 可在无 workspace 的单 package 下安装；`pnpm -r ...` 的历史写法不再需要（直接 `pnpm typecheck/lint/test/build`）。
- **`pnpm.onlyBuiltDependencies`**：pnpm 10 默认阻止依赖的安装脚本；根 `package.json` 明确把 `better-sqlite3` 与 `esbuild` 列入 `pnpm.onlyBuiltDependencies`，允许它们执行原生的下载/编译步骤。安装时若看到 ignored build scripts 警告，请确认 pnpm 版本与 lockfile 一致，不要用 `--ignore-scripts` 跳过原生模块；WSL/`/mnt/c` 上无预编译时需 `python3 make g++`。
- **TypeScript 别名**（`tsconfig.base.json` 的 `paths`，Vite/Vitest/tsup 同步）：
  - `@server/*` → `src/server/*`
  - `@shared/*` → `src/shared/*`
  - `@client/*` → `src/client/*`
- `tsconfig.server.json` 检查 `src/server/**`、`tests/server/**`、`tsup.config.ts`、`vitest.config.ts`；`tsconfig.client.json` 检查 `src/client/**`、`src/shared/**`、`tests/client/**`、`vite.config.ts`（`jsx: react-jsx`）；`tsconfig.json` 为根基础配置，`pnpm typecheck` 分别运行两者。
- `tsup.config.ts`：唯一入口 `src/server/index.ts`，ESM、`target: node20`、输出 `dist/server/index.js`（sourcemap，`clean` 只清 `dist/server`，保留 `dist/public`）；server 依赖（含 KaTeX/markdown-it/better-sqlite3 等）由 Node 运行时从 `node_modules` 解析。
- `vite.config.ts`：`root: src/client`、`base: './'`、`outDir: dist/public`；别名同上；开发服务器 `http://localhost:5173`，`/api` 代理到 `VITE_API_PROXY_TARGET`（默认 `http://127.0.0.1:3001`）；`preview` 4173。
- `vitest.config.ts`：三个 project——`server`（`tests/server/**`，node，排除 `tests/server/shared/**`）、`shared`（`tests/server/shared/**`）、`client`（`tests/client/**`，jsdom，`tests/client/setup.ts`）。
- **产物**：`pnpm build` = `pnpm build:server && pnpm build:client` → `dist/server/index.js` + `dist/public/`（`index.html`、`assets/*`、`theme-boot.js` 等）。运行时默认从入口旁的 `dist/public`（或 `SCIWORK_WEB_DIST_DIR`）读取前端；未构建 Web 时 `/` 会提示未构建。

## 前置条件与端口

| 依赖            | 要求                                                                                                                                                                                             | 说明                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js         | **≥ 20，推荐 22 LTS**                                                                                                                                                                            | `engines.node >=20`；tsup `node20`；请使用 WSL/Linux/macOS 的 Node；systemd 示例中的 `/usr/bin/node` 按 `command -v node` 调整                                |
| pnpm            | **10.18.0**（`packageManager`；`engines.pnpm >=9`）                                                                                                                                              | 单 package、无 workspace；`corepack enable && corepack prepare pnpm@10.18.0 --activate`；`pnpm install --frozen-lockfile`；原生依赖见 `onlyBuiltDependencies` |
| git（可选）     | 建议 ≥ 2.25                                                                                                                                                                                      | 仅 `docs` 仓库导入/同步（服务端克隆）需要；缺失只影响导入，不影响服务启动                                                                                     |
| 浏览器          | 现代浏览器                                                                                                                                                                                       | 工作台 `http://localhost/sciwork/`；导航门户 `http://localhost/`；本机直连 `http://127.0.0.1:3001/`                                                           |
| systemd（可选） | Linux systemd                                                                                                                                                                                    | 服务器常驻推荐；见 [systemd 服务](#systemd-服务linux-服务器)；也可用其它 supervisor 或前台运行                                                                |
| Docker（可选）  | 根 `Dockerfile`：`docker build -t sciwork:local .`；宿主机 `init-config` 生成 `<config-dir>/sciwork.yaml`；`docker run` 挂载 `/config`、`/data`；无部署脚本（见 [Docker](#docker-部署可选v091)） |

- **CLI 已删除**：v0.9.0 不再提供旧 CLI 命令行/入口（v0.8 及更早的全部子命令已删除）。旧 CLI 的功能改由 `node scripts/init-config.mjs`（仅配置初始化）＋ `node dist/server/index.js`（运行）＋ Web/HTTP API/MCP（管理）＋ 系统进程管理（systemd 等）承担。旧 v0.8 文档中的 CLI 命令均为历史。
- **端口/入口默认值**（新配置；已有配置显式值保留）：

| 用途                         | 默认                                                           | 说明                                                                                                               |
| ---------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 控制 API / Web / MCP（直连） | `127.0.0.1:3001`                                               | 仅本机；**不直接对外**；`server.host`/`server.port` 可改                                                           |
| 网关                         | `0.0.0.0:80`                                                   | 服务器可直接部署；本机用 `localhost`（80 省略端口）；80 需 root 或 `CAP_NET_BIND_SERVICE`                          |
| 导航门户                     | `http://<域名>/`（本机 `http://localhost/`）                   | 网关根路径；无匹配根路由时显示；根路由可覆盖                                                                       |
| 内置工作台                   | `http://<域名>/sciwork/`                                       | `server.workbenchPath` 默认 `/sciwork`；`/sciwork` → 308 `/sciwork/`                                               |
| MCP 端点                     | `http://<域名>/mcp`                                            | Streamable HTTP（无状态、JSON 响应）；**只挂载在网关**；`/mcp` 与 `/mcp/*` 为保留前缀；本机 `http://localhost/mcp` |
| 用户路由（示例 Gitea）       | `/gitea` → 常见 `127.0.0.1:3000`                               | **手动**添加（Web 或 curl）；Gitea 端口示例，由你自管；不会自动创建                                                |
| HTTPS（可选）                | 443                                                            | 建议 Caddy/Nginx 前置 → 网关，或 `server.tls`；未默认启用证书                                                      |
| Vite 开发服务器              | 5173                                                           | 仅开发：`pnpm dev:web`；`/api` 代理到 3001                                                                         |
| Docker 可选                  | 容器内 80 / 3001（宿主映射 `-p 80:80 -p 127.0.0.1:3001:3001`） | 根 `Dockerfile` 单应用；容器内配置 `/config/sciwork.yaml`、数据 `/data`；Gitea 等外部服务自行运行                  |

## 快速开始（方式一：Node 直接部署，主推）

在仓库根目录的 Linux/WSL/macOS shell 中执行：

```bash
# ① 安装依赖（单 package；better-sqlite3/esbuild 的原生构建见 onlyBuiltDependencies）
pnpm install --frozen-lockfile

# ② 生成/更新配置与 API 令牌（仅配置初始化；默认 ~/.config/sciwork/config.yaml、~/.sciwork）
node scripts/init-config.mjs

# ③ 构建 server + client → dist/server/index.js、dist/public/
pnpm build

# ④ 启动单进程（控制 API + 网关）；Ctrl+C 优雅退出
node dist/server/index.js
```

启动后：

- 打开 **网关工作台** `http://localhost/sciwork/`（或先打开导航门户 `http://localhost/`；本机直连 `http://127.0.0.1:3001/` 也可）；
- 首次在右上角「**API 令牌**」填入 `init-config` 输出的 token（只打印一次，请立即保存）；
- 在 Web 首页点「添加仓库」，或按下方 [GitHub / Gitea 导入](#github--gitea-文档仓库导入web--curl) 用 HTTP API 添加一个 GitHub/Gitea 文档仓库（`docs/02-文档示例` 只是示例文件，**不会自动索引**）；
- 根 `/` 是导航门户；**除内置工作台 `/sciwork/`、门户与 MCP `/mcp` 外，不会自动创建任何用户路由**——Gitea 等请用 Web `/routes` 或 curl 手动添加 `/gitea`；
- 健康检查（免 token）：`curl -s http://127.0.0.1:3001/api/v1/health` → `{"status":"ok","name":"sciwork","version":"0.10.0",...}`；经网关：`curl -s http://localhost/sciwork/api/v1/health`（MCP 详情见下）。

> **端口说明**：网关默认 `0.0.0.0:80`；80 被占用/无权限或只想本机使用时可 `node scripts/init-config.mjs --gateway-host 127.0.0.1 --gateway-port 18480`（新配置），或编辑已有配置后重启。**已有配置的显式值保留**（旧 `127.0.0.1:8080` 等不会强制改）；`/sciwork` 工作台路径、token 也不变。`init-config` **不会**启动服务、不会构建前端；它只写配置。
>
> **API 令牌**：`init-config` 首次生成 32 字符随机 token（写入 0600 的 `server.apiToken`）且只打印一次；`/api/v1/health` 免 token。配置 token 后本机直连与网关工作台都需在 Web 右上角「API 令牌」填入；MCP 用 `Authorization: Bearer <token>` 或 `x-api-token: <token>`。忘记 token：查看配置中的 `server.apiToken`（0600，勿外传）；更换：`node scripts/init-config.mjs --force`（或编辑配置）后重启并重新填入。
>
> **没有 `--yes`、没有 `init --force` 别名、没有 serve/stop/open/status 命令**：交互式向导、daemon、pid 管理都已随 CLI 删除。服务由 systemd/supervisor 或前台进程管理；配置文件由 `init-config` 维护。

### 开发模式

```bash
# 终端 A：后端源码热重载（tsx watch src/server/index.ts；需已有配置）
pnpm dev

# 终端 B：Vite 前端开发服务器 http://localhost:5173（/api 代理到 127.0.0.1:3001）
pnpm dev:web
```

- `pnpm dev` 使用 `tsx watch src/server/index.ts`；`pnpm dev:web` 是 Vite（root `src/client`，端口 5173）；浏览器打开 `http://localhost:5173` 进行前端开发；需要 3001 上的 API 正在运行；
- 也可以 `pnpm build && pnpm start`（= `node dist/server/index.js`）；`pnpm build:server` / `pnpm build:client` 可单独构建；
- 默认 CORS 允许 `http://localhost:5173`、`http://127.0.0.1:5173`；Vite 开发服务器不经过 `/sciwork` 工作台 base（生产构建才由 server 按入口注入 `<base href>`）。

### 运行失败时

- 启动前会校验配置/环境变量（端口冲突、非回环 `server.host` 缺 token、工作台/MCP 保留前缀等）；失败时退出码非 0，stderr 输出中文错误（不输出 token 明文/堆栈在默认日志级别）；先看 `journalctl -u sciwork -n 100`（systemd）或终端输出；
- 缺 Web 产物：`/` 会提示未构建，执行 `pnpm build` 后重启；`dist/public/index.html` 应存在；`SCIWORK_WEB_DIST_DIR` 可指向自定义构建目录（默认 `dist/public`）；
- 数据目录/配置权限：确保运行用户可读写 `dataDir`（SQLite/WAL）与 `repos/`；`config.yaml` 应 0600 且运行用户可读；详见 [故障排查](docs/01-指南/05-故障排查.md)。

## 配置初始化：`scripts/init-config.mjs`

这是当前（v0.10.x）**唯一**的“init”入口（替代旧 CLI 的初始化/状态/诊断/打开等子命令；旧 CLI 已删除）；只生成/更新 `config.yaml` 与 API token，**不启动服务、不构建、不打印帮助之外的运维信息**。

```bash
node scripts/init-config.mjs [选项]
node scripts/init-config.mjs --help
```

| 选项                      | 默认                                                                      | 说明                                                                                     |
| ------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `--config <path>`         | `~/.config/sciwork/config.yaml`（也读 `SCIWORK_CONFIG`；`--config` 优先） | 配置文件路径；目录自动创建（0700）；支持 `--flag=value` 形式                             |
| `--data-dir <path>`       | `~/.sciwork`                                                              | 数据目录（SQLite、`repos/`）；相对路径按**当前目录**解析，写入配置时用绝对路径           |
| `--host <host>`           | `127.0.0.1`                                                               | 控制 API/Web 监听地址（`server.host`）；非回环时需 token（自动生成）                     |
| `--port <port>`           | `3001`                                                                    | 控制端口（`server.port`）；1–65535，且不能等于网关端口                                   |
| `--gateway-host <host>`   | `0.0.0.0`                                                                 | 网关监听地址（`server.gatewayHost`）；只想本机可 `127.0.0.1`                             |
| `--gateway-port <port>`   | `80`                                                                      | 网关端口（`server.gatewayPort`）；1–65535；不能等于控制端口                              |
| `--workbench-path <path>` | `/sciwork`                                                                | 网关工作台路径（非根 `/`、以 `/` 开头、无尾斜杠、无 `.`/`..`、URL 安全字符；<120 字符）  |
| `--force` / `force`       | 关                                                                        | 重新生成 `apiToken` 并覆盖已有配置；**保留已有配置里的其它字段**（未指定的字段沿用旧值） |
| `-h` / `--help`           | —                                                                         | 显示帮助并退出                                                                           |

**行为与幂等性**（按 `scripts/init-config.mjs` 实际实现）：

1. **首次运行（无配置文件）**：生成完整配置（`version: 1`、`dataDir`、`docs` 默认 ignore/maxFileBytes、`server`（含 host/port/gatewayHost/gatewayPort/workbenchPath/corsOrigins/apiToken/logLevel）、`gateway`、`security`）；token 默认 **24 随机字节 base64url（32 字符）**；若设置了 `SCIWORK_API_TOKEN`（16–256、无换行）则用该值（不回显）；写入 `server.apiToken`；构造有效配置后**原子写入**（临时文件 + rename）并 `chmod 0600`，父目录 0700；stdout 打印配置路径、数据目录、监听/工作台、**API 令牌（仅本次显示）**；WSL DrvFs 等未保留 0600 时 stderr 警告；不写入日志/其它文件。
2. **已有配置且已有合法 `apiToken`（未加 `--force`）**：**不覆盖配置、不重新生成、不重新打印 token**；只提示“配置已存在…默认不覆盖…如需重新生成请加 --force”并成功退出。**注意：此路径下传入的 `--host/--port/--data-dir/...` 等合法参数不会应用**（需要改配置请用 `--force` 并带全部所需参数，或直接编辑配置）；**但脚本会先校验所有选项并试构造合并配置，非法参数（如 `--port abc`）仍会报错不写**。即使设置了 `SCIWORK_API_TOKEN` 也不会覆盖已有 token。
3. **已有配置但没有 `apiToken`**（或不足 16 字符）：保留已有字段/数据目录/监听等，补写 token（默认随机 32 字符；若设置 `SCIWORK_API_TOKEN` 则用该值、不回显）并保存；默认随机 token 只本次打印一次；其它未指定字段沿用旧值。
4. **`--force`**：重新生成 token（默认随机 24 字节/32 字符；若设置 `SCIWORK_API_TOKEN` 则用该值、不回显）并重写配置；保留已有配置的其它字段（包括 `tls`、自定义 `docs`/`gateway`/`security` 等），但命令行显式参数会覆盖对应字段；默认随机新 token 只打印一次。旧 token 立即失效，所有 Web/MCP/API 客户端需更新。
5. **参数/校验错误**（未知参数、缺值、非法端口、控制=网关端口、非法 `workbenchPath`、已有配置 YAML 损坏、写入时 `SCIWORK_API_TOKEN` 长度/换行非法等）：stderr 输出中文错误、退出码 **1**，**不会写入半成品配置**（在写入前完成校验/构造）；已有坏 YAML 请先修复或备份后处理（`--force` 不会绕过）。
6. **不启动服务**：初始化后仍需 `pnpm build`（首次/更新后）与 `node dist/server/index.js`（或 systemd 重启）；`init-config` 也不重新加载运行中的进程。
7. **路径/配置优先级**：`--config` > `SCIWORK_CONFIG` > `~/.config/sciwork/config.yaml`；`--data-dir` 相对当前 cwd，写入绝对路径；配置文件默认路径由 `HOME`/`USERPROFILE` 决定。
8. **`SCIWORK_API_TOKEN`（init 侧）**：仅在**新建配置、补写 token 或 `--force`** 时作为新 token 使用（16–256、不含换行；非法则报错不写；有效则不回显，stdout 只提示已使用环境变量）；它同时是服务端运行时覆盖变量（见 [环境变量](docs/01-指南/01-配置参考.md#4-环境变量服务端)）。已有合法 token 且未 `--force` 时初始化提前返回、不读取/不覆盖。不需要固定 token 时不要设置它。

示例：

```bash
# 服务器标准路径（systemd 用；建议用运行用户执行，或执行后 chown 给运行用户）
sudo -u sciwork node scripts/init-config.mjs \
  --config /etc/sciwork/config.yaml --data-dir /var/lib/sciwork \
  --host 127.0.0.1 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80
# 首次输出 token 一次：保存后填到 Web 右上角「API 令牌」/ MCP Authorization

# 轮换 token（保留其它配置；旧 token 失效，之后重启服务）
node scripts/init-config.mjs --config /etc/sciwork/config.yaml --force
# 查看帮助
node scripts/init-config.mjs --help
```

> `init-config` **不会**自动读取 `.env`；`SCIWORK_CONFIG`/`HOME`/`SCIWORK_API_TOKEN` 等要由 shell 或 systemd 传入。`.env.example` 是**服务端环境变量**示例（不是 init-config 参数）。**新建配置/补写 token/`--force` 时可用 `SCIWORK_API_TOKEN`（16–256 字符、无换行）指定新 token**：此时不回显 token，只提示已使用环境变量；未设置则自动生成 32 字符随机 token 并在本次 stdout 打印一次。已有合法 token 且未加 `--force` 时**不覆盖、不重印**（即使设置了 `SCIWORK_API_TOKEN` 也不生效）。旧 CLI-only 变量（`SCIWORK_DATA_DIR`、`SCIWORK_SKIP_WEB_BUILD`、`SCIWORK_SERVE_TIMEOUT_MS`、`SCIWORK_NO_OPEN`、`SCIWORK_DEBUG`、`SCIWORK_SERVER_MODE` 等）**不再被读取/忽略**。

## systemd 服务（Linux 服务器）

以下示例假设仓库/构建产物在 `/opt/sciwork`，配置在 `/etc/sciwork/config.yaml`，数据在 `/var/lib/sciwork`，以专用用户 `sciwork` 运行（推荐；也可按实际改路径/用户）。

```bash
# 1) 创建运行用户与目录（示例）
sudo useradd --system --home /var/lib/sciwork --shell /usr/sbin/nologin sciwork || true
sudo mkdir -p /opt/sciwork /etc/sciwork /var/lib/sciwork
# 将仓库/build 放到 /opt/sciwork（或 git clone 后在那里执行下列命令）
sudo chown -R sciwork:sciwork /opt/sciwork /etc/sciwork /var/lib/sciwork

# 2) 在 /opt/sciwork 以运行用户安装、初始化、构建
sudo -u sciwork -H bash -lc 'cd /opt/sciwork && pnpm install --frozen-lockfile'
sudo -u sciwork -H bash -lc 'cd /opt/sciwork && node scripts/init-config.mjs \
  --config /etc/sciwork/config.yaml --data-dir /var/lib/sciwork \
  --host 127.0.0.1 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80'
# ↑ 首次会打印 API token 一次；立即保存。之后 chmod 0600 应保持（Linux ext4；WSL /mnt/c 可能不保留）
sudo -u sciwork -H bash -lc 'cd /opt/sciwork && pnpm build'
```

`/etc/systemd/system/sciwork.service`：

```ini
[Unit]
Description=sciwork document dock (control API + gateway + MCP)
Documentation=file:/opt/sciwork/README.md
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=sciwork
Group=sciwork
WorkingDirectory=/opt/sciwork
Environment=NODE_ENV=production
Environment=SCIWORK_CONFIG=/etc/sciwork/config.yaml
# 可选：把额外环境变量（SCIWORK_API_TOKEN 等）放这里；文件权限 0600、属主 sciwork
# EnvironmentFile=-/etc/sciwork/sciwork.env
ExecStart=/usr/bin/node /opt/sciwork/dist/server/index.js
Restart=on-failure
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=20

# 非 root 绑定 80：保留 CAP_NET_BIND_SERVICE（需要 systemd 支持 AmbientCapabilities；或用端口转发/root）
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE

# 基础加固（按需调整；ReadWritePaths 必须包含 dataDir）
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=/var/lib/sciwork

[Install]
WantedBy=multi-user.target
```

```bash
# 3) 启用与检查
sudo systemctl daemon-reload
sudo systemctl enable --now sciwork
sudo systemctl status sciwork --no-pager
journalctl -u sciwork -f                 # 实时日志（pino JSON；systemd 下默认 stdout → journald）
curl -s http://127.0.0.1:3001/api/v1/health   # {"status":"ok","name":"sciwork","version":"0.10.0",...}
sudo systemctl restart sciwork           # 改配置/换 token/更新代码后重启
```

- **ExecStart 的 node 路径**：用 `command -v node` 的结果替换 `/usr/bin/node`（nvm/volta 的 Node 不在 systemd 默认 PATH 时尤其注意）；`WorkingDirectory` 必须是含 `dist/server/index.js` 与 `dist/public` 的仓库根目录（或设 `SCIWORK_WEB_DIST_DIR` 指向 `dist/public`）。
- **权限**：`/etc/sciwork/config.yaml` 必须能被 `sciwork` 用户读取（0600、属主 `sciwork`）；`/var/lib/sciwork` 可写（SQLite/WAL、`repos/`）。`ProtectSystem=strict` 会让 `/opt`/`/etc` 只读，`ReadWritePaths=/var/lib/sciwork` 放开数据目录；若使用其它 dataDir 请同步修改。
- **80 端口**：`AmbientCapabilities=CAP_NET_BIND_SERVICE` 允许非 root 绑定 80；若你的 systemd 不支持或想用 root，可去掉这两行并以 root 运行（不推荐）或前置代理转发到非 80 网关端口（改 `server.gatewayPort`/`SCIWORK_GATEWAY_PORT`）。`ProtectHome=true` 不适用于 dataDir 放在 `/home/...` 的情况，请改用 `/var/lib/sciwork` 或调整该行。
- **升级**：`sudo -u sciwork -H bash -lc 'cd /opt/sciwork && pnpm install --frozen-lockfile && pnpm build'` → `sudo systemctl restart sciwork`；配置/数据无需重跑 `init-config`（要换 token 才 `--force`）。回滚时切回旧代码并重建/重启；升级前备份 `dataDir` 与配置。
- **日志**：不设置 `SCIWORK_LOG_FILE` 时 systemd 收到 stdout JSON 日志（`journalctl -u sciwork` 查看）；设置 `SCIWORK_LOG_FILE=/var/log/sciwork/server.log` 会写文件（需给运行用户目录权限），此时不再写 stdout。`SCIWORK_LOG_LEVEL` 可调级别。
- **停止**：`sudo systemctl stop sciwork`（SIGTERM 优雅关闭，等待 SQLite/连接清理）。旧 v0.8 CLI 的 daemon/pid 机制已随 CLI 删除，不再使用。

## 反向代理、域名与 HTTPS

网关默认 `0.0.0.0:80`（服务器直接部署、对网络可见），控制 API 默认只监听 `127.0.0.1:3001`。**不要把 3001 直接暴露到公网**。

1. **DNS**：域名 A/AAAA 指向服务器；确认公网 IP/安全组/防火墙。
2. **放行端口**：通常只放行 80/443（SSH 按运维策略）；80 权限见 [systemd](#systemd-服务linux-服务器) 或前置代理。控制端 3001 不对外；网关用户路由（`/gitea` 等）无 sciwork 认证，由各服务自身登录/授权负责；工作台 API 与 `/mcp` 由 `apiToken` 保护。
3. **HTTPS（建议）**：Caddy/Nginx 在 443 终止 TLS 并反代到网关（默认 `127.0.0.1:80`），或配置 `server.tls`（手工证书；控制端与网关同时 HTTPS，WS 为 `wss`；无 ACME/自动续期）。示例：

   ```caddyfile
   example.com {
       reverse_proxy 127.0.0.1:80
   }
   ```

   Nginx 等价配置需转发到网关并保留 `Host`/`X-Forwarded-*`；若反代到非 80 端口，同步改 `server.gatewayPort` 或 `SCIWORK_GATEWAY_PORT`。MCP 端点 `/mcp` 也经同一网关，反代时不要剥离 `/mcp` 路径；Bearer/`x-api-token` 头需透传。

4. **访问入口**：`https://example.com/` = 导航门户；`https://example.com/sciwork/` = 工作台（填 API 令牌）；`https://example.com/mcp` = MCP；`https://example.com/gitea/` = 你手动添加的用户路由。
5. **手动添加 Gitea 路由（无 CLI；不自动）**：Gitea 自行部署，常见监听 `127.0.0.1:3000`。用 Web `/routes` 新增，或 curl 调控制 API（在服务器本机；token 来自配置）：

   ```bash
   TOKEN='<server.apiToken>'
   curl -sS -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
     -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
     -d '{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://127.0.0.1:3000"],"healthCheck":{"path":"/api/healthz"}}'
   ```

   - Gitea 的 `ROOT_URL` 必须与外部访问地址一致（如 `https://example.com/gitea/`）；Gitea 1.26 在 `ROOT_URL` 带子路径时 HTTP 路由仍在自身根路径，所以路由需 `stripPrefix: true`；健康检查路径是 upstream 自身路径（`/api/healthz`，不是 `/gitea/api/healthz`）。
   - 添加后立即热生效；`/` 门户出现 `gitea` 卡片（门户每次请求读取 registry 实时路由）；`GET /api/v1/proxy/routes` 可看健康状态。若 Gitea 在公网/其它主机，需加入 `security.allowedUpstreamHosts`（默认只允许本机/内网；SSRF 策略详见 [反向代理与网关](docs/01-指南/02-反向代理与网关.md)）。
   - **Docker 可选部署（根 Dockerfile 单应用）**时，upstream 必须是**容器内可达的 Gitea 地址**：Gitea 在宿主机可用 `http://host.docker.internal:3000`（必要时 `docker run --add-host=host.docker.internal:host-gateway`）或宿主机内网 IP；不要写宿主 `127.0.0.1` 或其它容器服务名。详情见 [Docker 部署](#docker-部署可选v091)。
   - SSH/克隆地址：Gitea 的 SSH 域名/端口由 Gitea 自身与防火墙配置；sciwork 只代理 HTTP/WS，不代理 git SSH。

6. **保留前缀（v0.9.0 起含 `/mcp`）**：用户路由 `prefix` 不能等于或位于 **`server.workbenchPath`**（默认 `/sciwork`）或 **`/mcp`** 之下——`/sciwork`、`/sciwork/x`、`/mcp`、`/mcp/x` 等被拒绝，API 返回 400 `ROUTE_PREFIX_RESERVED`（中文错误说明保留前缀）；`/gitea`、`/sciwork-extra`、`/mcp-extra`、`/`（根/host 路由，可覆盖门户）允许。`GET /mcp` 等内置端点优先于用户动态路由；工作台 `/sciwork/` 与 `/mcp` 都不在 `proxy_routes` 表里。
7. **根门户与根路由**：`/` 仅在没有匹配根路由时渲染门户；手动添加 host 限定或 `prefix: /` 的根路由后，根路由优先（门户让位）。门户是服务端静态 HTML（无 JS/外链、One Light/Dark、`prefers-color-scheme`；显示工作台与启用用户路由名称/prefix·host/健康摘要；**不展示 upstream URL**；动态字段转义、CSP/HEAD/无缓存）。
8. **工作台**：`/sciwork` → 308 `/sciwork/`；`/sciwork/` 是同一 Web 构建，注入 `<base href="/sciwork/">`，`/sciwork/api/*` 去前缀代理到控制端；配置 token 后 `/sciwork/api/v1/health` 免 token，其余管理 API 需 token；未配置 token 时网关对 `/sciwork/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`（health 豁免），本机直连在未配置时仍可用。文档详情 HTML 的 `/docs/`、`/api/v1/assets/` 链接由 server 按网关头加 `/sciwork` 前缀（直连不变，不写回 DB；无双重前缀）。

## MCP 服务

sciwork v0.10.0 在**网关根路径 `/mcp`**（以及 `/mcp/`）提供 **MCP（Model Context Protocol）Streamable HTTP** 服务（官方 `@modelcontextprotocol/sdk` 1.32.3；`GET` 等非 POST 返回 405 JSON-RPC 错误）。**MCP 只挂载在网关**，控制端 `127.0.0.1:3001` 没有 `/mcp`；本机用 `http://localhost/mcp`（若网关端口非 80，用 `http://localhost:<gatewayPort>/mcp`），服务器用 `http://<域名>/mcp` / `https://<域名>/mcp`。

- **无状态、JSON 响应模式**：每个 POST 独立创建官方 `Server` + `StreamableHTTPServerTransport`（`sessionIdGenerator: undefined`、`enableJsonResponse: true`）；**不返回/不要求 `Mcp-Session-Id`**，响应为 JSON（不是 SSE），客户端无需保持会话；按协议可先 `initialize`，客户端 SDK 通常自动完成；`notifications/initialized` 可发但无会话状态；`tools/list`/`tools/call`/`ping` 可用。请求体 ≤1 MiB。
- 协议：`initialize`、`notifications/initialized`、`tools/list`、`tools/call`、`ping`；独立读取/解析 JSON body（不影响普通代理/网关转发），每个请求直接调用与 HTTP API 相同的 feature services（同一数据库、仓库管理器、索引器与代理 registry，不经内部 HTTP）。服务名 `sciwork`、版本 **0.10.0**。
- 工具失败/未知工具/参数校验失败/业务错误都以普通 MCP 结果 **`isError: true`** 返回（`content[0].text` 为安全中文错误，**不含堆栈/token/内部路径**）；成功时 `content[0].text` 为 JSON 文本，对象结果同时带 `structuredContent`。协议级错误（鉴权/方法/解析/过大）返回 JSON-RPC error（HTTP 4xx）。

### 连接与鉴权

| 场景                                                                                           | 行为                                                                                             |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 已配置 `server.apiToken`，请求带正确 `Authorization: Bearer <token>` 或 `x-api-token: <token>` | 允许（**本机回环也一样需要**）；两种头等价，`x-api-token` 优先                                   |
| 已配置 token，缺失或错误                                                                       | **HTTP 401** + JSON-RPC error（`code: -32001`；响应带 `www-authenticate: Bearer`）；常量时间比较 |
| **未配置 token**，来源为回环（`127.0.0.1`/`::1`/`::ffff:127.0.0.1`）                           | 允许                                                                                             |
| **未配置 token**，远程来源                                                                     | **HTTP 403** + JSON-RPC error（`code: -32003`）                                                  |
| 非 POST（GET/HEAD/…）                                                                          | HTTP 405 + JSON-RPC error（`code: -32000`；`Allow: POST`）                                       |
| 空 body / 非法 JSON / 过大 / 服务未初始化                                                      | HTTP 400（`-32700` 等）/ 413 / 503 JSON-RPC error                                                |
| 工具层错误（未知工具、zod 校验、业务异常）                                                     | HTTP 200 MCP 结果，`result.isError: true`（不泄漏堆栈/token/路径）                               |

> **重要**：未配置 token 时网关按 TCP 对端地址判断回环；若经**同机** Caddy/Nginx 反向代理，远端请求会显示为回环而可能被放行——**对外提供 MCP 必须配置 token**（`node scripts/init-config.mjs` 生成/补写，或编辑配置后重启）。已配置 token 时所有客户端（含本机）都必须带 token。常量时间比较、token 不写日志。

- **端点**：`http://<host>/mcp`（HTTPS 下 `https://<host>/mcp`；本机 `http://localhost/mcp`；自定义网关端口带 `:<gatewayPort>`）。不要用 `http://127.0.0.1:3001/mcp`（控制端无 MCP）。进入 `/mcp` 的请求由网关先于用户动态路由处理，根 `/` 路由也不能覆盖它。
- **MCP 客户端配置**（字段名因客户端而异；`url` + 自定义 header）：

  ```json
  {
    "mcpServers": {
      "sciwork": {
        "type": "http",
        "url": "http://localhost/mcp",
        "headers": { "Authorization": "Bearer <server.apiToken>" }
      }
    }
  }
  ```

  远程用 `https://<域名>/mcp`；token 存在客户端配置中，不要提交到仓库/日志。客户端只要 Streamable HTTP 支持；无 session、JSON 响应，兼容常见 MCP SDK/客户端。

- **保留前缀**：`/mcp` 与 `/mcp/*` 是内置保留路径；用户路由不能等于/位于其下（HTTP 400 `ROUTE_PREFIX_RESERVED`，中文错误 `路由前缀 /mcp 是 MCP 保留路径（/mcp）…`；MCP `create/update_proxy_route` 同样 `isError`）；`/mcp-extra` 等不保留；`/sciwork`（或自定义 `workbenchPath`）及其子树同样保留。`/mcp` 不在 `proxy_routes` 表/门户卡片里。
- **Docker 可选部署（根 Dockerfile 单应用）**同样只暴露网关 `http://<host>/mcp`；token 在挂载的 `/config/sciwork.yaml`（或容器 env `SCIWORK_API_TOKEN`）；控制端仅映射到宿主 `127.0.0.1`。见 [Docker 部署](#docker-部署可选v091)。
- **无 CLI**：MCP 不依赖 CLI；旧的 `sciwork` 命令已删除；客户端直接连 HTTP `/mcp`，不需要 stdio 启动器或本地安装 CLI。

### 31 个工具（精确名称）

共 **10 文档/搜索 + 14 仓库分类与标签 + 6 代理 + 1 系统 = 31**（`src/server/mcp/tools/{docs,taxonomy,proxy,system}.ts`；`MCP_TOOL_NAMES` 与以下一致）：

| 分组                 | 工具                    | 入参（zod/shared schema）                                                                                                  | 返回/行为                                                                                                                                              |
| -------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 文档/搜索（5）       | `search_docs`           | `searchQuerySchema`：`q`、`page`、`pageSize`、`repo`、`directory`、`tag`、`tags`（多标签 AND；**无 folder、无 category**） | `SearchResponse`；FTS5 trigram + LIKE 回退                                                                                                             |
| 文档/搜索            | `list_docs`             | `docListQuerySchema`：`page`、`pageSize`、`repo`、`folder`、`directory`、`tag`、`tags`（**无 category**）                  | `DocListResponse`（摘要，不含 html）                                                                                                                   |
| 文档/搜索            | `get_doc`               | `{ id }`（docId = `<repo>/<相对路径>`）                                                                                    | `DocDetail`（html、toc、frontmatter 等）                                                                                                               |
| 文档/搜索            | `get_doc_stats`         | 无/`{}`                                                                                                                    | `DocStats`（`totalDocs`/`totalTags`/`byDirectory`/`tags`/`repos` 等；无旧分类统计）                                                                    |
| 文档/搜索            | `reindex_docs`          | 无/`{}`                                                                                                                    | `ReindexResponse`（增量重扫）                                                                                                                          |
| 文档仓库（5）        | `list_doc_repos`        | `{ category? }`（仓库分类 slug；未知/已删除分类返回空列表）                                                                | `{ items: DocRepoView[] }`                                                                                                                             |
| 文档仓库             | `discover_doc_repo`     | `{ url, ref? }`（`docRepoDiscoverRequestSchema`）                                                                          | 候选 docs 文件夹（`path/title/markdownCount/recommended`）                                                                                             |
| 文档仓库             | `add_doc_repo`          | `{ url, folder?, ref?, title?, description?, categoryId?, autoRegisterTags? }`（`autoRegisterTags` 默认 `true`）           | sparse clone + `doc_repos` + 索引 → `DocRepoView`                                                                                                      |
| 文档仓库             | `sync_doc_repo`         | `{ name }`                                                                                                                 | `{ repo, reindex }`（fetch + reset + 重索引）                                                                                                          |
| 文档仓库             | `remove_doc_repo`       | `{ name }`                                                                                                                 | 移除文档/索引错误/登记/检出；`repo_tags` 与 `taxonomy_events` 保留                                                                                     |
| 仓库分类与标签（14） | `list_repo_categories`  | `{ includeDeleted? }`                                                                                                      | `{ items: RepoCategoryView[] }`（带 `repoCount`）                                                                                                      |
| 仓库分类与标签       | `create_repo_category`  | `{ name, color?, sortOrder? }`                                                                                             | `RepoCategoryView`；名称/slug 冲突（含软删）→ `CATEGORY_ALREADY_EXISTS`                                                                                |
| 仓库分类与标签       | `update_repo_category`  | `{ id, name?, color?, sortOrder? }`                                                                                        | `RepoCategoryView`；仅未软删分类可更新                                                                                                                 |
| 仓库分类与标签       | `delete_repo_category`  | `{ id }`                                                                                                                   | 软删并清空引用该分类的仓库 `categoryId` → `{ id, deleted: true, clearedRepos }`                                                                        |
| 仓库分类与标签       | `restore_repo_category` | `{ id }`                                                                                                                   | `RepoCategoryView`；只恢复字典项，之前被清空的仓库引用不自动恢复                                                                                       |
| 仓库分类与标签       | `set_repo_category`     | `{ name, categoryId: string \| null }`                                                                                     | 设置/清空仓库分类 → `DocRepoView`                                                                                                                      |
| 仓库分类与标签       | `list_repo_tags`        | `{ repo, includeDeleted? }`                                                                                                | `{ items: RepoTagView[] }`（带 `docCount`）                                                                                                            |
| 仓库分类与标签       | `create_repo_tag`       | `{ repo, name, color? }`                                                                                                   | `RepoTagView`；同仓库 slug 冲突（含墓碑）→ `TAG_ALREADY_EXISTS`；刷新文档标签                                                                          |
| 仓库分类与标签       | `update_repo_tag`       | `{ repo, id, name?, color? }`                                                                                              | `RepoTagView`；改名会改 slug 并刷新文档标签                                                                                                            |
| 仓库分类与标签       | `delete_repo_tag`       | `{ repo, id }`                                                                                                             | 软删（保留墓碑，不自动复活）并刷新文档标签 → `RepoTagView`                                                                                             |
| 仓库分类与标签       | `restore_repo_tag`      | `{ repo, id }`                                                                                                             | 恢复墓碑并刷新文档标签 → `RepoTagView`                                                                                                                 |
| 仓库分类与标签       | `discover_repo_tags`    | `{ repo }`                                                                                                                 | 只读发现未知原始标签 → `{ unknown: [{ name, slug, docCount }] }`                                                                                       |
| 仓库分类与标签       | `import_repo_tags`      | `{ repo, names: string[] }`                                                                                                | 批量导入 → `{ created, skipped }`（非法/重复/已存在/墓碑/超限进入 `skipped`），并刷新文档标签                                                          |
| 仓库分类与标签       | `list_taxonomy_history` | `{ repo?, limit? }`（limit 1–200，默认 50）                                                                                | 按时间倒序返回 `{ items: TaxonomyEvent[] }`                                                                                                            |
| 代理（6）            | `list_proxy_routes`     | 无/`{}`                                                                                                                    | `ProxyRoutesResponse`（含健康/网关信息）                                                                                                               |
| 代理                 | `get_proxy_route`       | `{ id }`                                                                                                                   | 单条路由（含实时健康）                                                                                                                                 |
| 代理                 | `create_proxy_route`    | `proxyRouteCreateSchema`：`name`、`host?`、`prefix`、`upstreams`、`stripPrefix`、`headers`、`healthCheck?`、`enabled`      | 创建并热生效；SSRF/保留前缀（`/sciwork`、`/mcp`）校验                                                                                                  |
| 代理                 | `update_proxy_route`    | **`{ id, route }`**，`route` 是完整的 `proxyRouteUpdateSchema`（与 HTTP PUT body 相同）                                    | 更新并热生效；同样校验                                                                                                                                 |
| 代理                 | `delete_proxy_route`    | `{ id }`                                                                                                                   | 删除并热生效，`{ id, deleted: true }`                                                                                                                  |
| 代理                 | `get_proxy_whitelist`   | 无/`{}`                                                                                                                    | `ProxyWhitelist`（SSRF 默认/额外允许范围）                                                                                                             |
| 系统（1）            | `get_status`            | 无/`{}`                                                                                                                    | `{ status:'ok', name:'sciwork', version:'0.10.0', uptimeSeconds, timestamp, docs: DocStats, proxy: { gateway: { host, port, baseUrl }, routeCount } }` |

- 写操作（`add_doc_repo`、`sync_doc_repo`、`remove_doc_repo`、`reindex_docs`、仓库分类/标签的创建/更新/删除/恢复/赋值/导入、`create_proxy_route`、`update_proxy_route`、`delete_proxy_route`）与 HTTP 对应 API 行为一致：真实修改 SQLite/仓库/代理 registry；无干跑；无自动路由（Gitea 仍需手动创建 `/gitea`）。
- 仓库分类/标签工具与 HTTP 共用同一组 `ReposService` 校验与错误码（如 `CATEGORY_NOT_FOUND`、`TAG_NOT_FOUND`、`CATEGORY_ALREADY_EXISTS`、`TAG_ALREADY_EXISTS`、`REPO_NOT_FOUND`）；名称最长 60 字符且不能包含逗号/分号，颜色为 `#RRGGBB` 或 `null`；分类最多 100 个活跃项、每个仓库标签最多 500 个活跃项；文档标签最多 40 个、单个标签最长 60 字符。
- `update_proxy_route` 不是 `{id, ...fields}`，而是 `{ "id": "<routeId>", "route": { ...完整更新对象 } }`；`create_proxy_route` 直接传路由字段。
- 参数/字段与 shared zod 校验完全一致；`tools/list` 返回每个工具的 `description` 与 JSON Schema `inputSchema`；工具列表/描述以实际 `tools/list` 为准。

### curl 示例（initialize → tools/list → tools/call）

**无状态 JSON 响应**：不需要 `Mcp-Session-Id`，也不需要 SSE；下面的 `Accept` 头可带（服务端会为缺失的 Accept 补全 JSON/SSE，推荐仍显式带），`Content-Type: application/json` 必须有；`-H "Authorization: Bearer $TOKEN"` 可换成 `-H "x-api-token: $TOKEN"`。`BASE` 指向**网关**（本机 `http://localhost`；自定义端口 `http://localhost:18480`；服务器 `https://<域名>`）。

```bash
TOKEN='<server.apiToken>'
BASE='http://localhost'      # 网关；MCP 不存在于 127.0.0.1:3001

# 1) initialize（协议握手；返回 JSON，无会话 id）
curl -sS "$BASE/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl-demo","version":"0.1.0"}}}'

# 2) tools/list（应返回 31 个工具）
curl -sS "$BASE/mcp" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# 3) tools/call：搜索文档
curl -sS "$BASE/mcp" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_docs","arguments":{"q":"向量","page":1,"pageSize":5}}}'

# 4) tools/call：列出文档仓库（换 x-api-token 头；空参数用 {}）
curl -sS "$BASE/mcp" -H "x-api-token: $TOKEN" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_doc_repos","arguments":{}}}'

# 5) tools/call：创建 /gitea 路由（无 CLI；手动、不自动）
curl -sS "$BASE/mcp" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"create_proxy_route","arguments":{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://127.0.0.1:3000"],"healthCheck":{"path":"/api/healthz"}}}}'

# 6) tools/call：列出仓库分类字典（默认种子 科研仓库/软件仓库/课程笔记仓库）
curl -sS "$BASE/mcp" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"list_repo_categories","arguments":{}}}'
```

> 非 POST 会收到 405 JSON-RPC 错误；`Accept` 缺失会被服务端补全（但请保留 Content-Type）。`notifications/initialized` 在无状态模式下无会话状态，可不发；`initialize` 仍按协议建议先发。`tools/list` 因无状态可独立调用，但客户端 SDK 会自动处理初始化顺序。`/mcp` 路径本身不可加 `/sciwork` 前缀。

### Python 示例（标准库，JSON 响应）

```python
import json
import os
import urllib.request

BASE = os.environ.get("SCIWORK_BASE", "http://localhost")   # 网关；如 http://localhost:18480 / https://<域名>
TOKEN = os.environ["SCIWORK_TOKEN"]                          # server.apiToken
URL = f"{BASE}/mcp"
HEADERS = {
    "Authorization": f"Bearer {TOKEN}",
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
}

def rpc(method, params=None, rid=None, notify=False):
    msg = {"jsonrpc": "2.0", "method": method}
    if not notify:
        msg["id"] = rid
    if params is not None:
        msg["params"] = params
    req = urllib.request.Request(
        URL, data=json.dumps(msg).encode("utf-8"), headers=HEADERS, method="POST"
    )
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode("utf-8"))

# 1) initialize（无状态 JSON 响应；无 session 头）
init = rpc("initialize", {
    "protocolVersion": "2025-03-26",
    "capabilities": {},
    "clientInfo": {"name": "python-demo", "version": "0.1.0"},
}, rid=1)
print("initialize:", init["result"]["serverInfo"])

# 2) tools/list → 31 个工具
tools = rpc("tools/list", rid=2)
print("tools:", [t["name"] for t in tools["result"]["tools"]])

# 3) tools/call：搜索文档（换 list_doc_repos 时 arguments 用 {}）
result = rpc("tools/call", {
    "name": "search_docs",
    "arguments": {"q": "向量", "page": 1, "pageSize": 5},
}, rid=3)
print(json.dumps(result, ensure_ascii=False, indent=2))
```

> 运行前 `export SCIWORK_TOKEN='<server.apiToken>'`；`SCIWORK_BASE` 只填**网关地址**（如 `http://localhost`、`http://localhost:18480`、`https://example.com`），**不要**填 `http://127.0.0.1:3001`（控制端无 `/mcp`）。工具失败时 `result.isError` 为 true，`content` 内为安全错误信息；鉴权失败会抛 `HTTPError`（401/403）；不要把 token 写进仓库或日志。

## 网关工作台、导航门户与保留前缀

- **根 `/` 导航门户**：无匹配根路由时显示；服务端静态 HTML（无 JS/外链、One Light/Dark、响应式）；展示工作台卡片 `/sciwork/` 与启用用户路由（名称、prefix/host、健康摘要），**不展示 upstream URL**；空态提示用 Web `/routes` 或 API 添加；每次请求读取 registry；有根路由（host 或 `prefix: /`）时根路由优先。
- **工作台 `/sciwork/`**：`/sciwork` → 308 `/sciwork/`；`<base href="/sciwork/">`、SPA 深链、`/sciwork/theme-boot.js`、`/sciwork/assets/...`、`/sciwork/api/*`（去前缀到控制端）；文档 HTML 的 `/docs/`、`/api/v1/assets/` 按网关头加前缀；直连 `/` 保持 `/docs/`、`/api/v1/assets/`（不写回 DB；无双重前缀）。`server.workbenchPath` 可自定义（如 `/console`），`/console` 及子树保留；`SCIWORK_WORKBENCH_PATH` 可覆盖；不能为根、不能尾斜杠、仅 URL 安全字符。
- **保留前缀**：`/sciwork`（或自定义 `workbenchPath`）与 `/mcp` 及各自子树；路由前缀冲突返回 `ROUTE_PREFIX_RESERVED`（中文错误，400）；`/`、`/gitea`、`/sciwork-extra`、`/mcp-extra` 允许。
- **刷新策略（v0.6.1 起）**：Web 不自动轮询——`/`「刷新仓库」（repos+stats+repo-categories）、`/index`「刷新统计」、`/routes`「刷新」、顶栏 API 状态 pill 点击刷新；首屏/操作后 invalidate 保留；搜索 250ms 防抖；**服务端 `ProxyRegistry` 仍按 `healthCheck.intervalMs` 探测**，Web 仅显示最近一次拉取的快照。
- **主题/界面（v0.6.0 起）**：Atom One Light/Dark + Gitea 式简洁平面；主题三态「浅色 / 深色 / 系统」（本地存储 `sciwork.theme`）；仓库详情桌面端右侧目录与文件树（文件夹 + Markdown 文件）；无外部字体/图标/CDN。

## 命令与脚本（无 CLI）

**CLI 已删除**：v0.9.0 起**不再提供**旧 CLI（v0.8 及更早的命令、`apps/cli` 均已删除）。请使用：

| 用途            | 方式                                                                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 配置/令牌初始化 | `node scripts/init-config.mjs [选项]`（见 [上文](#配置初始化scriptsinit-configmjs)）                                                                                                             |
| 构建            | `pnpm build`（= `pnpm build:server && pnpm build:client`）                                                                                                                                       |
| 启动/停止       | `node dist/server/index.js` 或 `pnpm start`；systemd 用 `systemctl start/stop/restart sciwork`（见 [systemd](#systemd-服务linux-服务器)）                                                        |
| 开发            | `pnpm dev`（server 热重载）；`pnpm dev:web`（Vite 5173）                                                                                                                                         |
| 质量检查        | `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm format:check`；`pnpm check` = typecheck+lint+test                                                                                              |
| 文档自检        | `node scripts/check-docs.mjs`                                                                                                                                                                    |
| Docker（可选）  | 根 `Dockerfile`：`docker build -t sciwork:local .`；宿主机 `init-config` 生成 `<config-dir>/sciwork.yaml`；`docker run` 挂载 `/config`、`/data`；无部署脚本（见 [Docker](#docker-部署可选v091)） |

**package.json 脚本**：

| 脚本                      | 命令                                                                           | 说明                                                       |
| ------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `dev`                     | `tsx watch src/server/index.ts`                                                | 后端开发热重载                                             |
| `dev:web`                 | `vite`                                                                         | 前端开发服务器（5173；`/api` 代理到 3001）                 |
| `build`                   | `pnpm build:server && pnpm build:client`                                       | 构建 `dist/server/index.js` + `dist/public/`               |
| `build:server`            | `tsup`                                                                         | server 入口 `src/server/index.ts` → `dist/server/index.js` |
| `build:client`            | `vite build`                                                                   | `src/client` → `dist/public/`                              |
| `start`                   | `node dist/server/index.js`                                                    | 生产启动                                                   |
| `typecheck`               | `tsc --noEmit -p tsconfig.server.json && tsc --noEmit -p tsconfig.client.json` | server/client 分别检查                                     |
| `lint`                    | `eslint . --max-warnings=0 ...`                                                | 0 warning                                                  |
| `test`                    | `vitest run`                                                                   | server / shared / client 三 project                        |
| `format` / `format:check` | `prettier --write .` / `prettier --check .`                                    | 格式化                                                     |
| `check`                   | `pnpm typecheck && pnpm lint && pnpm test`                                     | 本地质量门                                                 |

**退出码/信号**：`init-config` 成功 0 / 校验或 IO 错误 1；server 启动失败退出码 1，SIGINT/SIGTERM 优雅清理后退出；`pnpm` 脚本透传子进程退出码。`scripts/init-config.mjs` 不写 stdout 以外的日志文件。

## 配置参考

配置文件默认 `~/.config/sciwork/config.yaml`（`SCIWORK_CONFIG` 可指定；`--config` 用于 `init-config`）；优先级：**进程环境变量（`SCIWORK_*` 覆盖） > `config.yaml` > 字段默认值**；配置只在进程启动时读取，修改后需重启（systemd `restart` 或重新 `node dist/server/index.js`）。sciwork 不会自动加载 `.env`；`.env.example` 仅是服务端环境变量示例，需自行 export 或写入 systemd `EnvironmentFile`。

完整字段/校验/示例见 [配置参考](docs/01-指南/01-配置参考.md)；要点：

| 字段                                                 | 默认                                                           | 说明                                                                                                                                                                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                                            | `1`                                                            | 配置版本                                                                                                                                                                                                   |
| `dataDir`                                            | `~/.sciwork`（`init-config` 默认）                             | SQLite（`sciwork.db`）、`repos/`；可绝对/相对（相对配置文件目录解析）；运行时必需且可写                                                                                                                    |
| `docs.ignore` / `docs.maxFileBytes`                  | `.git .obsidian .trash node_modules dist coverage` / `2097152` | 仓库检出文件夹内忽略/单文件上限（1024–50MiB）；最多 100 项                                                                                                                                                 |
| `server.host` / `server.port`                        | `127.0.0.1` / `3001`                                           | 控制 API/Web/MCP 监听；仅本机默认                                                                                                                                                                          |
| `server.gatewayHost` / `server.gatewayPort`          | `0.0.0.0` / `80`（新配置）                                     | 网关/门户/工作台/MCP 入口；已有配置显式值保留；不能与控制端口相同                                                                                                                                          |
| `server.workbenchPath`                               | `/sciwork`                                                     | 网关工作台路径（非根、以 `/` 开头、无尾斜杠、无 `.`/`..`、URL 安全字符）；不能与 `/mcp` 冲突；路由不可占用                                                                                                 |
| `server.corsOrigins`                                 | `http://localhost:5173`、`http://127.0.0.1:5173`               | 浏览器 CORS 白名单；最多 50                                                                                                                                                                                |
| `server.apiToken`                                    | `init-config` 自动生成（32 字符）                              | 16–256 字符；设置后除 `/api/v1/health` 外的管理 API（含 assets、`/sciwork/api/*`、`/mcp`）都需 `x-api-token` 或 `Authorization: Bearer`；未设置时仅回环可用（经网关工作台 API 403）；`status`/日志不输出值 |
| `server.tls`                                         | 未设置                                                         | `{certFile,keyFile}` 手工证书；控制端与网关同时 HTTPS（WS→wss）；无 ACME/自动续期；证书路径相对配置目录                                                                                                    |
| `server.logLevel`                                    | `info`                                                         | fatal/error/warn/info/debug/trace/silent                                                                                                                                                                   |
| `gateway.upstreamTimeoutMs` / `gateway.maxBodyBytes` | `30000` / `10485760`                                           | 上游超时/请求体上限（100–600000 / 1024–1GiB）                                                                                                                                                              |
| `security.allowedUpstreamHosts`                      | `[]`                                                           | SSRF 额外允许的精确主机/`*.suffix`/IP/CIDR；最多 100 条                                                                                                                                                    |

**环境变量（服务端，`src/server/config/env.ts`）**：`SCIWORK_CONFIG`、`SCIWORK_HOST`、`SCIWORK_PORT`、`SCIWORK_GATEWAY_HOST`、`SCIWORK_GATEWAY_PORT`、`SCIWORK_WORKBENCH_PATH`、`SCIWORK_LOG_LEVEL`、`SCIWORK_API_TOKEN`（运行时覆盖；`init-config` 新建/补写/`--force` 时也读取它作为新 token，不回显）、`SCIWORK_WEB_DIST_DIR`（默认 `dist/public`）、`SCIWORK_LOG_FILE`（设置后日志写文件、不再 stdout）、`NODE_ENV`。未知 `SCIWORK_*` 被忽略；空字符串按未设置处理；覆盖后重新整体校验；`SCIWORK_API_TOKEN` 仅运行时覆盖，不写回配置。`SCIWORK_DATA_DIR`、`SCIWORK_SKIP_WEB_BUILD`、`SCIWORK_SERVE_TIMEOUT_MS`、`SCIWORK_NO_OPEN`、`SCIWORK_DEBUG`、`SCIWORK_SERVER_MODE`、`SCIWORK_GITEA_*` 等旧 CLI/旧编排部署变量**不再读取**。

**校验要点**：`server.port !== server.gatewayPort`；非回环 `server.host` 必须有 `apiToken`；`workbenchPath` 合法；路由前缀不能与 `workbenchPath`/`/mcp` 冲突；`docs`/`gateway`/`security` 各字段范围；配置未知字段拒绝（旧版已移除的配置段——v0.2 的 Gitea 编排字段与 v0.3 的 `docs.roots`/`docs.watch`——加载时忽略并移除）。非法 `SCIWORK_*`/配置启动失败（中文错误，不输出 token 明文）。TLS 注意：`sciwork status` 已随 CLI 删除；HTTPS 下请使用 `https://` URL；`SCIWORK_WEB_DIST_DIR` 建议绝对路径。

## 数据目录与数据库

```text
<dataDir>/                      # 默认 ~/.sciwork
  sciwork.db                    # SQLite：docs、docs_fts、doc_repos、index_errors、proxy_routes、meta、repo_categories、repo_tags、taxonomy_events
  sciwork.db-wal / -shm         # WAL 运行时
  repos/<name>/<folder>/        # 服务端稀疏检出副本（只含所选 docs 文件夹与 .git）
  logs/                         # 仅当设置 SCIWORK_LOG_FILE（如 logs/server.log）时
```

- 启动时自动打开/迁移 SQLite：v0.10.0 标识迁移不改 schema；当前仓库分类/标签改造执行 **migration v3**（新增 `repo_categories`/`repo_tags`/`taxonomy_events`；`docs` 移除 `category`、新增 `raw_tags`；`doc_repos` 新增 `category_id`/`auto_register_tags`；旧 `docs.tags` 全部转为各仓库 active `repo_tags`；旧分类分布写入 `taxonomy_events` 的 `legacy_doc_categories` 事件；重建 FTS 与触发器）。迁移在事务中自动执行，但**提交后不可回滚**；升级前请备份 DB。`dataDir` 不存在会自动创建；运行用户需可写；`repos/` 由 `docs` 仓库 API/工具维护（sparse clone）。
- 文档/索引/路由/仓库登记/分类与标签字典/审计历史都在 DB；**删除 DB 不会删你的上游仓库**，但会丢失导入登记/路由/索引/分类标签与历史，需要重新添加仓库与路由；`repos/` 是服务端检出副本。
- 备份：停止服务后复制 `dataDir`（SQLite/WAL 一致性）与 `config.yaml`；或 SQLite online backup；**不要把 `config.yaml`/DB/`.env`/`repos/` 提交到 Git**。升级前建议备份；**从 v0.9.x 升级到 v0.10.0 需手动迁移配置与数据（标识/默认路径已统一，旧前缀/旧路径不自动读取）**，见 [v0.10.0 迁移](#从-v09x-升级到-v0100破坏性标识统一)；从改造前的 0.10.0 升级到含仓库分类/标签的版本会执行 schema v3 迁移，见 [仓库分类/标签迁移](#从-v0100仓库分类标签改造前升级)。
- 重置：`systemctl stop sciwork` → 确认路径后删除 `dataDir`（如 `~/.sciwork` 或 `/var/lib/sciwork`）与配置（如 `~/.config/sciwork/config.yaml`），按 [方式一](#快速开始方式一node-直接部署主推) 重新初始化/启动；不要动上游仓库或旧 `local-workbench-*`；Docker 可选部署的数据在宿主 `<data-dir>`（挂载 `/data`），清理前确认路径并按 [Docker 部署](#docker-部署可选v091) 处理。

## 文档库、索引与搜索

- **来源**：仅 GitHub / Gitea 仓库。`docs/02-文档示例` 是示例库（5 篇 + assets，按编号组织为语法导览与四类主题示例），**不会自动索引**；推送到 GitHub/Gitea 后用 Web「添加仓库」或 HTTP/MCP 添加。没有本地目录索引/文件 watcher；上游更新需 Web「同步」或 `POST /api/v1/docs/repos/:name/sync`。
- **仓库分类与标签**：仓库分类是全局字典（默认种子 `research` 科研仓库、`software` 软件仓库、`course` 课程笔记仓库），每个仓库单选、可空；文档标签只来自 frontmatter `tags`（数组或字符串），按仓库隔离定义；导入时 `autoRegisterTags` 默认 `true`（首次索引自动登记全部文档标签，并在后续 sync/索引自动登记新标签），关闭后仅使用已定义标签且之后不可修改；手动删除标签为软删墓碑，sync/reindex 不自动复活，需显式恢复；`raw_tags` 保留原文标签，标签创建/改名/删除/恢复/导入会刷新文档标签快照。**不提供修改文档标签归属的 API**，要调整请改 Markdown frontmatter 后同步/重建或管理仓库标签定义。
- **卡片/详情**：Web `/` 默认仓库卡片（一卡 = 仓库+所选文件夹；仓库分类徽标、标题/来源/分支/文件夹/文档数/文件夹数/标签数/最近同步/错误）；顶部/列表有仓库分类筛选 chip（全部/未分类/各分类）与「分类管理」Modal；「添加仓库」Modal 有分类下拉与自动登记标签开关；仓库详情 `/repos/:name` 有可折叠目录与文件树（文件夹下展示可点击的 Markdown 文件）+ 目录/文档列表、仓库分类切换、「管理标签」Modal（自动列出仓库文档中的全部标签与已定义标签，勾选显示/隐藏、直接改色、重命名、新建与历史）与多选标签筛选（AND，URL `?tags=a,b`）；文档详情 `/docs/<id>` 展示 HTML/TOC/frontmatter/标签/KaTeX/Mermaid mindmap/图片，不再有文档分类徽标；`/index` 查看统计/标签分布/重建索引（无分类分布）；`/routes` 管理代理路由。
- **添加/同步/移除（Web 或 curl；无 CLI）**：

  ```bash
  TOKEN='<server.apiToken>'
  # 发现候选 docs 文件夹（GitHub / Gitea URL；可带 ref）
  curl -sS -X POST http://127.0.0.1:3001/api/v1/docs/repos/discover \
    -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
    -d '{"url":"https://github.com/owner/repo"}'
  # 添加（folder 可省略；title/ref/description 可选；categoryId 可空；autoRegisterTags 默认 true）
  curl -sS -X POST http://127.0.0.1:3001/api/v1/docs/repos \
    -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
    -d '{"url":"https://github.com/owner/repo","folder":"docs","categoryId":"repo-cat-research","autoRegisterTags":true}'
  # 列表（可按分类 slug 过滤）/ 单仓 / 同步 / 移除 / 重建索引
  curl -sS -H "x-api-token: $TOKEN" "http://127.0.0.1:3001/api/v1/docs/repos?category=research"
  curl -sS -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/repos/<name>
  curl -sS -X POST -H "x-api-token: $TOKEN" -H 'content-type: application/json' -d '{}' \
    http://127.0.0.1:3001/api/v1/docs/repos/<name>/sync
  curl -sS -X DELETE -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/repos/<name>
  curl -sS -X POST -H "x-api-token: $TOKEN" -H 'content-type: application/json' -d '{}' \
    http://127.0.0.1:3001/api/v1/docs/reindex
  # 仓库分类字典 / 仓库分类赋值 / 仓库标签 / 历史（节选；完整端点见 docs/01-指南/03-文档库索引与搜索.md）
  curl -sS -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/repo-categories
  curl -sS -X PATCH -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
    -d '{"categoryId":"repo-cat-research"}' http://127.0.0.1:3001/api/v1/docs/repos/<name>
  curl -sS -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/repos/<name>/tags
  curl -sS -H "x-api-token: $TOKEN" "http://127.0.0.1:3001/api/v1/docs/taxonomy/history?repo=<name>&limit=50"
  ```

  Web 工作台入口 `http://localhost/sciwork/`（根 `/` 门户 → 工作台；填 token）；也可经网关 `/sciwork/api/...`（同一管理 API）。`docs` 仓库由服务端 git 克隆/同步（需要 git；私有仓库用凭据/SSH）；路径/错误/限制详见 [文档仓库导入](docs/01-指南/04-文档仓库导入.md) 与 [文档库索引与搜索](docs/01-指南/03-文档库索引与搜索.md)。

- **全文搜索**：`GET /api/v1/search?q=...&page=...&pageSize=...&tag=...&tags=a,b&repo=...&directory=...`（**不再接受 `category` 过滤**；`tag` 单值，`tags` 多选 AND，支持逗号分隔或重复参数；`folder` 精确目录过滤属于 `docs` 列表/仓库 API）；FTS5 trigram（所有 token ≥3 字符）与 LIKE 回退；`snippet` 仅 `<mark>`；搜索摘要/标题/TOC 保留 TeX 源；文档列表与搜索均只返回已解析的仓库标签，未定义/已删标签在索引时被忽略；统计用 `GET /api/v1/docs/stats`；详见 [文档库索引与搜索](docs/01-指南/03-文档库索引与搜索.md)。
- **数学**：行内 `$...$`、块级 `$$...$$`（含多行/段落内 display）；KaTeX 0.16.47 + MathML；原始 HTML `<math>` 仍清洗；`trust:false`、`strict:'ignore'`、`throwOnError:false`、后置随机占位符注入；CSS/字体本地打包。
- **Callout 折叠引用**：Obsidian 语法 `> [!type]- 标题`（`-` 默认折叠、`+`/省略默认展开；第一行为 `<summary>`，其余为正文；常见类型配色与未知类型回退；支持 Markdown/KaTeX；`details`/`summary` 经 sanitize-html 白名单且仅允许受限 `callout*` class；TOC/hash 跳转自动展开；旧文档需重建索引）。详见 [文档库索引与搜索](docs/01-指南/03-文档库索引与搜索.md#81-可折叠引用obsidian-callout-语法)。
- **Mermaid mindmap**：支持 `mermaid`（Mermaid 完整语法，含 `mindmap`、`flowchart` 等）与 `mindmap`/`mindmp` 简写围栏（自动补 `mindmap` 关键字）；服务端只保存转义后的源码占位 `pre.mermaid`，客户端按需加载 Mermaid、使用当前主题并开启 `securityLevel:'strict'` 渲染；失败时回退源码。Markdown 渲染版本变化时，下次重建索引/同步会自动强制重渲染现有文档。详见 [文档库索引与搜索 §8.2](docs/01-指南/03-文档库索引与搜索.md#82-mermaid-mindmap-思维导图)。
- **Web 刷新**：不自动轮询；`/` 刷新仓库、`/index` 刷新统计/重建、`/routes` 刷新、API 状态 pill 点击；服务端健康探测仍按 `intervalMs` 周期进行。

### 示例文档库（5 篇）

`docs/02-文档示例/` 是可直接阅读的中文示例库（[支持的文档语法](docs/02-文档示例/00-支持的文档语法.md)）；**不会自动索引**——推送到 GitHub/Gitea 后用 Web/curl 导入，导入后可验证仓库分类与标签管理、文件夹树、搜索、互链、图片、KaTeX、Callout 与 Mermaid mindmap。示例按编号组织为语法导览与四类主题示例（编号与文件名仅作内容组织）；示例 frontmatter 只使用当前支持的 `title`/`tags`/`date`/`description`（旧 `category` 字段已废弃并被索引器忽略）。

- 语法导览：[支持的文档语法](docs/02-文档示例/00-支持的文档语法.md)（frontmatter、GFM、KaTeX、Obsidian Callout、Mermaid mindmap、相对链接、本地图片与导航）
- 书籍类文档示例：[书籍类文档示例](docs/02-文档示例/01-书籍类文档示例.md)（DDIA、D2L、统计学习方法阅读笔记）
- 课程类文档示例：[课程类文档示例](docs/02-文档示例/02-课程类文档示例.md)（操作系统、数据库、凸优化笔记）
- 文献类文档示例：[文献类文档示例](docs/02-文档示例/03-文献类文档示例.md)（Attention、RAG 文献卡片与卡片模板）
- 科研类文档示例：[科研类文档示例](docs/02-文档示例/04-科研类文档示例.md)（项目 Alpha、IDEA、实验记录）

## GitHub / Gitea 文档仓库导入（Web / curl）

完整说明见 [文档仓库导入](docs/01-指南/04-文档仓库导入.md)。要点：

- 支持 GitHub / Gitea 仓库 URL、`/tree/<ref>/<folder>`、Gitea `/src/branch/<ref>/<folder>` 等；候选发现返回推荐 docs 文件夹；`folder` 省略时自动选唯一/推荐 docs；一卡 = 仓库 + folder；同名冲突/URL 非法/无候选等错误见指南。
- 服务端 git 克隆到 `<dataDir>/repos/<name>/<folder>` 并登记 `doc_repos`；`sync` fetch+reset 后重索引；`remove` 清理文档/索引错误/登记/检出（`repo_tags` 与 `taxonomy_events` 保留用于审计）；`reindex` 只重扫 DB 中的 `doc_repos`。
- Web：`/` →「添加仓库」→ 输入 URL → 自动发现/选择 folder → 选择仓库分类与自动登记标签开关 → 添加；仓库卡片有分类徽标、分类筛选、同步/移除；仓库详情可切换分类、管理标签、按标签多选筛选；`/index` 可重建索引。
- **无 CLI**：旧 CLI 的文档命令已删除，不再提供；请用 Web 或上述 curl；MCP 工具 `list_doc_repos`/`discover_doc_repo`/`add_doc_repo`/`sync_doc_repo`/`remove_doc_repo` 以及 14 个仓库分类/标签工具等价可用（共 31 个 MCP 工具）。
- 私有仓库凭据：服务端 git 使用运行用户/系统的 credential helper 或 SSH；不要把 token 写进仓库 URL；`docs add`/sync 的出站访问不受网关 SSRF 白名单限制（属显式用户操作）。仓库分类/标签的端点与行为见 [文档库索引与搜索](docs/01-指南/03-文档库索引与搜索.md)，MCP 共 31 工具。
- Docker 可选部署（根 Dockerfile 单应用）：Web/curl 调用同样的 API；数据/仓库在挂载的 `/data`；详见 [Docker 部署](#docker-部署可选v091)。

## Docker 部署（可选，v0.9.1）

> **主推仍是方式一 Node**（上文）；Docker 仅是一个**可选的单应用 `sciwork` 镜像**（根 `Dockerfile`），不改变业务逻辑、不自动创建任何用户路由；**镜像只包含 sciwork**，不包含其它服务容器、自动路由或部署脚本，也没有单独的 Docker 配置目录。Gitea 等外部服务由你自行运行，再通过手动 `/gitea` 路由接入（见下）。镜像内只运行 sciwork：文档库/搜索、Web 工作台、网关/门户、MCP、通用代理。

**镜像内容**（`Dockerfile` 在仓库根；多阶段构建，默认 `node:22-alpine`）：builder 用 pnpm **10.18.0** 执行 `pnpm install --frozen-lockfile` → `pnpm build`（`dist/server/index.js` + `dist/public/`），再只保留生产 `node_modules`；runtime 含 `dist/`、生产依赖、`git`/`ca-certificates`/`openssh-client`/`libstdc++`，入口 `node dist/server/index.js`，`EXPOSE 80 3001`，`ENV NODE_ENV=production SCIWORK_CONFIG=/config/sciwork.yaml`，`VOLUME ["/config","/data"]`。`scripts/`、`docs/`、`tests/` 不进入镜像。

```bash
# ① 构建镜像（仓库根；构建上下文 = 根目录；.dockerignore 已排除 node_modules/dist/docs/tests/scripts 等）
docker build -t sciwork:local .

# ② 在宿主机生成配置（在镜像外执行；镜像内没有 scripts/；需 Node ≥20 且仓库依赖已安装）
mkdir -p ./sciwork-config ./sciwork-data
node scripts/init-config.mjs \
  --config ./sciwork-config/sciwork.yaml \
  --data-dir /data \
  --host 0.0.0.0 --port 3001 \
  --gateway-host 0.0.0.0 --gateway-port 80
# 首次会打印 32 字符 API 令牌（仅本次，立即保存）；配置写入 ./sciwork-config/sciwork.yaml（0600）。
# dataDir 写为容器内路径 /data（不是宿主机路径）；config 的 host/gatewayHost 为 0.0.0.0 以便容器端口映射。

# ③ 启动（配置目录 → /config，数据目录 → /data；控制口只映射到宿主回环）
docker run -d --name sciwork \
  -p 80:80 -p 127.0.0.1:3001:3001 \
  -v "$PWD/sciwork-config:/config" \
  -v "$PWD/sciwork-data:/data" \
  sciwork:local

# ④ 健康检查 / 日志
curl -s http://127.0.0.1:3001/api/v1/health       # {"status":"ok","name":"sciwork","version":"0.10.0",...}
curl -s http://localhost/sciwork/api/v1/health     # 经网关工作台 API；health 免 token
docker logs -f sciwork
```

- **容器内路径**：配置文件固定为 **`/config/sciwork.yaml`**（镜像 `ENV SCIWORK_CONFIG=/config/sciwork.yaml`；宿主 `<config-dir>` 挂载到 `/config`，所以宿主机 `./sciwork-config/sciwork.yaml` 对应容器 `/config/sciwork.yaml`）；数据目录 **`/data`**（配置 `dataDir: /data`；宿主 `<data-dir>` 挂载到 `/data`，SQLite `sciwork.db`、`repos/` 都在这里）。如不用 `sciwork.yaml` 这个名字，需要自行传 `-e SCIWORK_CONFIG=/config/<文件名>`；推荐按上述命令用 `sciwork.yaml`。
- **为什么 `init-config` 在宿主机执行**：`scripts/` 被 `.dockerignore` 排除，镜像内没有 `init-config`；它在宿主机只写配置/令牌（不启动服务），不会创建 `/data`。`--config` 用宿主机路径（如 `./sciwork-config/sciwork.yaml`），`--data-dir /data` 是**容器内路径**；宿主数据目录通过 `-v "$PWD/sciwork-data:/data"` 提供。
- **令牌**：`init-config` 首次生成并只打印一次（若配置已存在且有 token，默认不覆盖/不重印；`--force` 轮换后需 `docker restart sciwork` 并更新所有客户端）；查看 `<config-dir>/sciwork.yaml` 的 `server.apiToken`（0600，勿外传）。Web 工作台右上角「API 令牌」填入；MCP 用 `Authorization: Bearer <token>` 或 `x-api-token`；`/api/v1/health` 与 `/sciwork/api/v1/health` 免 token。**没有 CLI 读取/打印 token**。
- **访问入口（与方式一相同）**：`http://localhost/` 门户；`http://localhost/sciwork/` 工作台；`http://localhost/mcp` MCP（无状态 JSON Streamable HTTP，31 工具，仅网关）；`http://127.0.0.1:3001/` 控制端直连（仅宿主回环）；`/sciwork` 与 `/mcp` 为保留前缀。80 被占用可改映射 `-p 18080:80`，访问 `http://localhost:18080/sciwork/` 与 `http://localhost:18080/mcp`（容器内仍 80）。
- **手动 `/gitea` 路由（无 CLI；不自动）**：Gitea 由你自行运行，不在本镜像/本仓库中。用 Web `/routes` 或宿主机 curl 调控制端（token 来自 `<config-dir>/sciwork.yaml`）：

  ```bash
  TOKEN='<sciwork-config/sciwork.yaml 的 server.apiToken>'
  curl -sS -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
    -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
    -d '{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://host.docker.internal:3000"],"healthCheck":{"path":"/api/healthz"}}'
  ```

  `upstreams` 必须是**容器内可达的 Gitea 地址**（不是其它容器服务名；本镜像不运行 Gitea）：Gitea 在宿主机时可用 `http://host.docker.internal:3000`（Linux 建议 `docker run` 加 `--add-host=host.docker.internal:host-gateway`，Docker Desktop/WSL 通常已可解析）或宿主机内网 IP；Gitea 在其它主机用其地址。Gitea 的 `ROOT_URL` 与外部访问地址一致；`ROOT_URL` 带子路径（如 `https://example.com/gitea/`）时 Gitea 1.26 的 HTTP 路由仍在自身根路径，路由用 `stripPrefix: true`；健康路径是 `/api/healthz`。加路由后 `/gitea/` 200、门户出现 gitea 卡片；`/sciwork`、`/mcp` 保留前缀拒绝。Gitea 的登录/授权、SSH、域名/HTTPS 由 Gitea 自身与你的网络配置负责（sciwork 只代理 HTTP/WS）。

- **配置/数据/备份**：修改 `<config-dir>/sciwork.yaml` 或重新 `node scripts/init-config.mjs --config ./sciwork-config/sciwork.yaml ...`（已有 token 默认不覆盖；`--force` 轮换）后 `docker restart sciwork`；`server.apiToken` 变更要同步客户端。数据在宿主 `<data-dir>`（`sciwork.db`、`repos/`）；备份/迁移直接备份/移动这两个宿主目录；`docker rm -f sciwork` 不会删除 bind mount 数据；重建镜像 `docker build -t sciwork:local .` 后重新 `docker run`（数据保留）。旧版多容器 Docker 部署（v0.8–v0.9.0）已在 v0.9.1 移除，仅历史/CHANGELOG；如仍在使用，请备份数据后改为本根 Dockerfile 或方式一 Node；配置/数据目录兼容（旧部署中 `dataDir: /data` 的 `sciwork.db`/`repos` 可复制到新 `<data-dir>`，旧 Gitea 数据不由本项目管理）。
- **安全**：容器内以 root 运行（可绑定 80/读写挂载）；只把网关 80 对所需网络暴露，控制端 `127.0.0.1:3001` 仅映射到宿主回环；**不要**把 3001 映射到 `0.0.0.0`；`config`/`data` 目录 0600/仅运行用户可读、备份加密，`docker inspect`/`docker cp` 可能暴露 token；**用户路由（Gitea 等）无 sciwork 认证**，由外部服务自身认证 + 防火墙/TLS/前置认证；工作台 API 与 `/mcp` 由 token 保护；镜像 tag/基础镜像/系统包更新与漏洞巡检由你负责；不挂载 Docker socket。HTTPS 建议 Caddy/Nginx 终止 TLS 后反代到宿主 80（`/mcp`、`/sciwork`、`/gitea` 路径与 Authorization 头透传），或前端直接终止；可参考 [反向代理、域名与 HTTPS](#反向代理域名与-https)。不含 Gitea 等其它服务容器、自动路由或部署脚本；Docker 是可选方案，方式一（Node/systemd）仍为主推。
- **Docker 验证（v0.9.1，已通过）**：根 Dockerfile 真实构建成功，镜像约 **405 MB**（404,807,326 B）；隔离容器短测：health v0.9.1、`/` 门户 200、`/sciwork/` base、token 401/200、`/mcp` 鉴权/initialize/ping/GET 405、控制端直连 401/200、清理/端口释放均通过。详见 [验证方法与结果](#验证方法与结果)。

## 安全边界

> 完整威胁模型/加固清单见 [安全边界](docs/01-指南/06-安全边界.md)。

- **单用户、本地优先、也可直接服务器部署**：不是面向公网的多租户平台；没有用户账户/角色/审计/多租户隔离。
- **监听**：控制 API/Web/MCP 默认仅 `127.0.0.1:3001`（不直接对外）；网关默认 `0.0.0.0:80` 对网络可见；**用户路由（Gitea 等）无 sciwork 认证**，由服务自身认证负责；网关/工作台/门户默认对网络开放，请用防火墙/TLS/前置认证，或把 `gatewayHost` 改为 `127.0.0.1`。80 端口按需用 capability/前置代理；不要暴露 3001。
- **API 令牌/鉴权**：`init-config` 生成 32 字符随机 token 并写入 0600 配置，只打印一次；**配置 token 后**除 `/api/v1/health` 外的管理 API（含 assets、`/sciwork/api/*`、`/mcp`）都需要 `x-api-token` 或 `Authorization: Bearer`（**本机回环也一样**；缺失 401/错误 403）；**未配置 token** 时管理 API 仅回环可访问，经网关 `/sciwork/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`（health 豁免），`/mcp` 仅允许回环（远程拒绝）；常量时间比较；token 不写日志/错误/HTML/`status` 类输出。
- **网关**：`/sciwork`（或自定义 `workbenchPath`）与 `/mcp` 是内置保留前缀，不能在 user routes 中占用；工作台/门户/MCP 优先于动态代理；根路由可覆盖门户（由你配置）；`GET /api/v1/health`（含 `/sciwork/api/v1/health`）免 token；其它管理 API 受 `localOnlyGuard` 保护（作用域 `/api/v1`，`/api/docs` Swagger 页面可打开但调用 API 仍需 token）。
- **MCP**：端点 `http://<host>/mcp` 与 HTTP 共用 token 语义；未配置 token 仅回环；工具直接调用 service（同权限边界），仓库分类/标签工具会真实修改 DB 并记录 `taxonomy_events`；错误 `isError`/JSON 错误不泄漏堆栈、token、内部路径；`/mcp` 请求体独立解析，不影响普通代理；客户端配置里的 token 不要提交到仓库/日志。
- **SSRF**：网关默认只允许本机/内网/`localhost`/`*.localhost`；拒绝公网、链路本地（云元数据 `169.254.169.254`）、CGNAT、`0.0.0.0`、组播等；`security.allowedUpstreamHosts` 可追加精确主机/`*.suffix`/IP/CIDR（命中即信任）；每次连接/探测前校验；逐跳头剥离、请求体上限、超时；错误不泄露堆栈。文档仓库导入是显式出站 git 访问，不经过网关 SSRF 白名单。
- **Web/Markdown**：sanitize-html 白名单、外链 `rel="noopener noreferrer"`、CSP/helmet、assets realpath/扩展名白名单、SVG 沙箱 CSP；KaTeX 输出在 sanitize 后注入、`trust:false`；Mermaid 仅在客户端按需加载并以 `securityLevel:'strict'` 渲染，服务端只输出转义源码占位且失败回退源码；图片用带 token 的 fetch→blob；CORS 仅 `server.corsOrigins`；HSTS 仅在 TLS 时。
- **文件/凭据**：`config.yaml` 0600、父目录 0700；`.env`/config 不要提交；备份加密；共享浏览器清除 localStorage `sciwork.apiToken`；`SCIWORK_LOG_FILE` 权限由运行用户控制；systemd 加固（`NoNewPrivileges`/`ProtectSystem=strict`/`ReadWritePaths`/`PrivateTmp`）；Docker 时挂载的 `<config-dir>`（含 `/config/sciwork.yaml`）与 `<data-dir>`（`/data`）权限、token、外部 Gitea 认证/SSH 暴露面由部署者负责；
- **明确不做**：多用户/OIDC/RBAC/审计；运行时 CLI/容器编排 API（Docker 仅可选的根 Dockerfile 单应用镜像，无其它服务容器/部署脚本）；网关用户路由认证/WAF/限流/DDoS；ACME/自动续期；语义/向量搜索/LLM 问答（MCP 只是工具接口）；Windows 服务/systemd 自动安装；对自行部署 Gitea 等服务的漏洞修复；Git 镜像同步等。详见 [安全边界](docs/01-指南/06-安全边界.md)。

## 已知限制与历史升级

### 从 v0.9.x 升级到 v0.10.0（破坏性标识统一）

**v0.10.0 是一次破坏性标识统一**：配置/数据/环境变量/HTTP 头/浏览器键/日志 service 全部改为 sciwork 命名。**旧环境变量前缀不再读取；旧默认配置/数据路径不再使用；旧数据库文件名、旧默认工作台路径、旧 localStorage 键、旧 HTTP 头与旧日志 service 均不再被识别，也不会自动迁移。该标识迁移本身未改数据 schema 与配置字段结构**，但必须手工完成迁移。旧的→新的完整名称/路径映射以发布说明（lead 给用户的回复）为准；下表/步骤只写新名称，避免误用旧值。

| 类别                  | v0.10.0 新值                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 默认配置              | `~/.config/sciwork/config.yaml`（`SCIWORK_CONFIG` 覆盖；`--config` 优先）                                                                                                                                                       |
| 默认数据目录 / 数据库 | `~/.sciwork/` / `<dataDir>/sciwork.db`（WAL/SHM 同名前缀）                                                                                                                                                                      |
| 默认工作台路径        | `server.workbenchPath: /sciwork`（保留前缀 `/sciwork`）                                                                                                                                                                         |
| 环境变量前缀          | `SCIWORK_*`（`SCIWORK_CONFIG`、`SCIWORK_HOST`、`SCIWORK_PORT`、`SCIWORK_GATEWAY_HOST`、`SCIWORK_GATEWAY_PORT`、`SCIWORK_WORKBENCH_PATH`、`SCIWORK_LOG_LEVEL`、`SCIWORK_API_TOKEN`、`SCIWORK_WEB_DIST_DIR`、`SCIWORK_LOG_FILE`） |
| HTTP 头 / 浏览器键    | `x-sciwork-workbench-path`；`sciwork.apiToken`、`sciwork.theme`（localStorage）                                                                                                                                                 |
| 日志 service          | `sciwork-server`（pino `service` 字段；日志 service/采集规则需同步）                                                                                                                                                            |

**迁移步骤（请先备份、停服务后再操作）**：

1. **停服务**：`sudo systemctl stop sciwork`（或前台 `Ctrl+C` / `docker stop sciwork`）；确认没有旧进程占用 `3001`/`80`。
2. **备份**：完整备份旧配置（`config.yaml`）、旧 dataDir（含 DB、`-wal`/`-shm`、`repos/`）及 systemd unit、env 文件、Docker 启动命令/挂载；不要只覆盖旧数据。
3. **迁移配置**：把配置文件移动到新默认位置 `~/.config/sciwork/config.yaml`（或你希望的新 `--config`/`SCIWORK_CONFIG` 路径）；如配置里显式写了旧默认 `dataDir`、或 `server.workbenchPath` 仍是旧默认值，分别改为新的 `~/.sciwork`（或实际新 dataDir）与 `/sciwork`；自定义的 `gatewayHost`/`gatewayPort` 等配置字段语义不变，按需保留。若旧配置没有 token，可迁移后运行 `node scripts/init-config.mjs` 补写。
4. **迁移数据**：把旧 dataDir 内容移到 `~/.sciwork`（或新 dataDir）；数据库文件改名为 **`sciwork.db`**，对应 WAL/SHM 一并改名/随停服务一并移动；保留 `repos/`。若你坚持在原 dataDir 路径运行，也必须把 DB 改为 `sciwork.db` 并在新配置里显式写该 `dataDir`；推荐整体迁到 `~/.sciwork`。该标识迁移本身不改数据 schema，无需重建库；若随后首次启动包含仓库分类/标签改造的 0.10.0 构建，还会自动执行 schema v3 迁移（不可回滚，见下一节）。旧库中若存在占用新保留前缀 `/sciwork` 的自定义路由，请在迁移前/后改为其它前缀（`/sciwork-extra` 等可用）。
5. **更新部署配置**：env 全部改为 `SCIWORK_*`（旧前缀不再读取）；systemd 的 `Environment=`/`EnvironmentFile=` 中 `SCIWORK_CONFIG=/etc/sciwork/config.yaml` 等同步；日志 service 改名后更新采集/告警规则；Docker 用户按 [Docker 部署](#docker-部署可选v091) 更新宿主 `<config-dir>/sciwork.yaml`、`dataDir: /data`、`SCIWORK_*` 环境变量、挂载与 `docker rm -f`/重建；如反代/脚本自定义或依赖 `x-sciwork-workbench-path`，同步为新的头名（普通反代只需透传，无需手写）。
6. **启动并验证**：`node dist/server/index.js` / `sudo systemctl start sciwork` / `docker run ...`；`curl -s http://127.0.0.1:3001/api/v1/health` 应为 `{"name":"sciwork","version":"0.10.0",...}`；打开 `http://localhost/sciwork/` 工作台与 `http://localhost/` 门户、`http://localhost/mcp`；验证 `/sciwork/api/v1/health` 免 token、管理 API 401/200、手动 `/gitea` 路由仍生效、根门户卡片正常。
7. **Web 端重新设置**：`localStorage` 的令牌键与主题键已改名，**旧浏览器键不再读取**；打开 Web 右上角「API 令牌」重新填入新配置的 token，主题（浅色/深色/系统）重新选择；如使用共享浏览器，建议清理旧键；MCP 客户端/脚本中的 token、`/sciwork/...` URL 与 `SCIWORK_*` env 同步更新。
8. **Docker 用户补充**：根 `Dockerfile`/镜像不变；容器内配置仍是 `/config/sciwork.yaml`、数据 `/data`；宿主机 `init-config --config <宿主机>/sciwork.yaml --data-dir /data --host 0.0.0.0 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80` 重新生成/更新配置（token 默认不覆盖，`--force` 轮换后同步客户端）；把旧数据中的 DB 重命名为 `sciwork.db` 再挂载；旧环境变量不再被容器读取；`docker rm -f` 后重新 `docker run`；Gitea 等外部服务不受影响（需确认 upstream 地址仍容器内可达）。
9. **回滚**：保留迁移前完整备份；回滚需旧版本代码 + 旧配置/旧数据（原始文件名/路径），因为 v0.10.0 不会读取旧标识。

> **不要**只替换文档/命令而保留旧的 env、默认路径、DB 文件名、旧工作台路径或旧 localStorage 键；它们在新版本中不再被读取。v0.9.x 及更早版本升级到 v0.9.x 的历史细节（单应用重构、MCP、CLI 删除、Docker 根镜像）见 CHANGELOG；v0.10.0 起按本节迁移。

### 从 v0.10.0（仓库分类/标签改造前）升级

**版本号仍为 0.10.0，但本改造改变了数据 schema（v3）与 HTTP/MCP/前端行为**。升级前请停服务并完整备份 `sciwork.db`（含 `-wal`/`-shm`）、`repos/` 与 `config.yaml`；迁移在启动时自动执行，**提交后不可回滚**（回滚需恢复旧 DB 并切回旧代码）。

**自动数据迁移（schema v3）**：

- 新增 `repo_categories`、`repo_tags`、`taxonomy_events` 表；`doc_repos` 新增 `category_id`（默认空）与 `auto_register_tags`（默认 `1`）。
- `docs` 移除 `category` 列并新增 `raw_tags`；`docs.tags` 的原始值复制到 `raw_tags`，frontmatter JSON 移除 `$.category` 并重建 FTS 与触发器。
- 旧 `docs.tags` 中的每个标签按仓库转为 active `repo_tags` 定义（同仓库 slug 去重）；因此旧文档标签仍可搜索/筛选。
- 旧文档分类的分布（每个仓库的 `category → 篇数`）写入 `taxonomy_events` 的 `legacy_doc_categories` 历史事件（`details.categories`/`details.total`）；**不会自动映射为新的仓库分类**，迁移后所有仓库 `categoryId` 为空，需要时在 Web/API/MCP 手动设置。
- 种子仓库分类：`research` 科研仓库、`software` 软件仓库、`course` 课程笔记仓库（可改名/改色/排序；删除为软删）。
- `repo_tags` 与 `taxonomy_events` 在移除仓库后仍保留（移除事件含标签快照）；手动删除标签保留墓碑。

**破坏性 API / 消费者变化**：

- **HTTP**：`GET /api/v1/docs` 与 `GET /api/v1/search` 不再接受 `category` 查询参数（schema `.strict()`，传入返回 `400 VALIDATION_ERROR`）；改用 `tag`（单值）或 `tags`（多选 AND；`?tags=a,b` 或重复参数），匹配不区分大小写。文档列表/详情/frontmatter 不再包含 `category`；`DocStats` 移除 `categories`/旧 `byCategory`（当前字段：`totalDocs`、`totalTags`、`byDirectory`、`tags`、`lastIndexedAt`、`indexing`、`errors`、`repos`、`dbSizeBytes`、`fts`）。
- `GET /api/v1/docs/repos?category=<slug>` 的 `category` 现在是**仓库分类 slug**（未知或已删除分类返回空列表 `items: []`，不是旧文档分类）。`POST /api/v1/docs/repos` body 新增 `categoryId?`（string 或 null，须为未删除分类）与 `autoRegisterTags?`（默认 `true`，仅导入时选择，之后不可修改）；`PATCH /api/v1/docs/repos/:name` 接受 `{ categoryId: string | null }`。
- 新增端点（均 `/api/v1`）：`GET/POST /docs/repo-categories`、`PATCH/DELETE /docs/repo-categories/:id`、`POST /docs/repo-categories/:id/restore`、`GET /docs/taxonomy/history?repo=&limit=`、`GET/POST /docs/repos/:name/tags`、`PATCH/DELETE /docs/repos/:name/tags/:id`、`POST /docs/repos/:name/tags/:id/restore`、`POST /docs/repos/:name/tags/discover`、`POST /docs/repos/:name/tags/import`。**不再提供修改文档标签归属的 API**：文档标签由 frontmatter `tags` + 仓库标签字典解析，调整标签请修改 frontmatter 后同步/重建，或管理仓库标签定义（删除标签为软删墓碑，sync/reindex 不自动复活，显式 restore 才恢复）。
- **MCP**：工具从 17 增至 **31**（新增 14 个仓库分类/标签/历史工具）；`search_docs`/`list_docs` 改用 `tags`（AND）且移除 `category`；`list_doc_repos` 可传 `category`（仓库分类 slug）；`add_doc_repo` 支持 `categoryId`/`autoRegisterTags`。依赖旧 17 工具清单、`category` 过滤或旧文档分类字段的 MCP 客户端需同步更新。
- **Web/前端**：文档列表/详情的文档分类徽标已移除，首页旧分类分布已移除（改为标签分布）；文档库新增仓库分类筛选与「分类管理」Modal；添加仓库 Modal 新增分类下拉与自动登记标签开关；仓库详情新增分类切换、标签管理（CRUD/软删恢复/发现导入/历史）与多选标签筛选（AND，URL `?tags=a,b`）。
- **运维**：版本号未 bump（仍 0.10.0）；旧 `docs.category` 与旧分类归一化逻辑不再存在；如客户端/脚本/反代缓存依赖旧响应字段或旧查询参数，请在上线前更新。

### 其它限制与历史

- **仓库分类/标签限制**：名称最长 60 字符且不能包含逗号/分号；颜色 `#RRGGBB` 或空；分类最多 100 个活跃项、每个仓库标签最多 500 个活跃项；文档标签最多 40 个、单个最长 60 字符；文档标签只来自 Markdown frontmatter `tags`（数组或字符串，逗号/空白分隔，大小写不敏感去重），未定义标签默认忽略（`autoRegisterTags=true` 时索引/sync 自动登记，导入后不可改该开关）；手动删除标签为软删墓碑，不自动复活；删除分类会清空仓库引用，恢复分类不自动恢复引用；`taxonomy_events` 是追加审计历史，不是通用安全审计；旧文档分类不会自动映射为仓库分类。
- **单应用 / 无 CLI**：v0.9.0 起删除旧 CLI（v0.8 及更早）与 `apps/cli`/`apps/`/`packages/`/`pnpm-workspace.yaml`；请用 `node scripts/init-config.mjs` + `node dist/server/index.js` + Web/HTTP/MCP/systemd。旧 CLI 命令均不再提供（历史文档仅作迁移参考）。
- **Docker 可选（v0.9.1 起）**：根 `Dockerfile` 单应用镜像；不自动建路由；容器内 `/config/sciwork.yaml`、`/data`；Gitea 等外部服务自行运行并用手动 `/gitea` 路由；旧多容器 Docker 部署已移除；镜像 tag/基础镜像升级由部署者负责。
- **运行环境**：Node ≥20；pnpm 10.18.0；80 需 root/`CAP_NET_BIND_SERVICE`；WSL `/mnt/c` 可能不保留 chmod/chown（生产用 ext4/Linux 并 `stat` 核对）；无 systemd 自动安装器/自动 TLS 续期/多机 HA；无内置进程守护（用 systemd/supervisor/容器）；Web 不自动轮询；无 MCP 资源订阅/prompt/采样等其它协议能力（仅 initialize/initialized/tools/list/tools/call/ping）。
- **历史（详见 CHANGELOG）**：v0.10.0 全面统一 sciwork 标识（破坏性，旧前缀/旧默认路径/旧文件名不读）；0.10.0 同版本内的仓库分类/标签改造（移除旧文档分类、新增仓库分类字典与按仓库标签、MCP 31 工具、schema v3 自动迁移）；v0.9.1 Docker 简化为根 Dockerfile 单应用（移除多容器部署）；v0.9.0 单应用重构+MCP；v0.8.0 曾引入可选多容器 Docker 部署（已移除）且 CLI 仍存在（v0.9.0 已删）；v0.7.0 网关 80/0.0.0.0、`/sciwork` 工作台、根门户、API token、保留前缀（当时 CLI）；v0.6.1 仅手动刷新；v0.6.0 One Light/Dark + 右树；v0.5.0 KaTeX；v0.4.0 仓库化文档库；v0.3.0 移除旧 Docker 编排。

## 开发与测试

```bash
pnpm install --frozen-lockfile
pnpm dev                 # 后端热重载（tsx watch src/server/index.ts）
pnpm dev:web             # 前端 Vite http://localhost:5173（/api → 127.0.0.1:3001）
pnpm typecheck           # tsc server + client
pnpm lint                # eslint --max-warnings=0
pnpm test                # vitest run（server/shared/client 三 project）
pnpm build               # dist/server/index.js + dist/public
pnpm format:check        # prettier --check .
pnpm check               # typecheck + lint + test
node scripts/check-docs.mjs
docker build -t sciwork:local .    # 可选：根 Dockerfile 单应用镜像（无其它服务容器/部署脚本）
```

- **测试目录**：`tests/server/**`（API/网关/安全/工作台/MCP 等；`tests/server/core/**` 为核心逻辑测试；`tests/server/shared/**` 为 shared 测试）、`tests/client/**`（jsdom + Testing Library）、`tests/e2e/**`（黑盒 smoke/MCP 等；按需实际执行）。Vitest config 的 project 名 `server` / `shared` / `client`。
- **MCP 测试**：initialize/tools/list/tools/call/ping、鉴权（token/无 token 回环/错误）、保留前缀/路由冲突、错误 `isError` 不泄漏、与 HTTP service 共用、31 工具与仓库分类/标签工具（以最终 `tests/server/mcp*`、`tests/server/taxonomy-api.test.ts`、`tests/server/core/taxonomy-manager.test.ts` 为准）。
- **开发约定**：使用 TS 别名 `@server/*`、`@shared/*`、`@client/*`；server/client tsconfig 分开；不要恢复 `apps/`/`packages/`/`pnpm-workspace.yaml`/CLI；`pnpm.onlyBuiltDependencies` 保留 `better-sqlite3`/`esbuild`；不要提交 `dist`/`node_modules`/真实 token/挂载的 config 与 data（按 `.gitignore`）。
- 文档自检：`node scripts/check-docs.mjs` 检查 5 篇示例、frontmatter、相对链接/图片与 README/指南本地链接（01-指南 8 篇）；改文档后运行并保持 0 errors/0 warnings；`pnpm exec prettier --check README.md docs`。

## 验证方法与结果

> **当前工作区（0.10.0 同版本内）包含仓库分类/标签改造（schema v3、31 个 MCP 工具）**；下表的 **v0.10.0 标识统一全量 gates/方式一 smoke 与 v0.9.1/v0.9.0/v0.8.0 行是改造前历史基线**（2026-12-22，WSL：Node 26.15.1 / pnpm 10.18.0；`@modelcontextprotocol/sdk` 1.32.3）。改造后的 `typecheck`/`lint`/`test`/`build`、文档自检与隔离黑盒 smoke 已在当前工作区实跑并记录在下表“当前工作区”行；**Docker v0.10.0 未重新构建镜像（仅标识同步），v0.9.1 根 Dockerfile 约 405 MB 真实构建/短测保留为历史基线**。

| 验证项                                                             | 方法                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 结果                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **v0.10.0 标识统一 / 全量 gates（历史基线，仓库分类/标签改造前）** | `pnpm install --frozen-lockfile`；`pnpm typecheck`；`pnpm lint`；`pnpm test`；`pnpm build`；`init-config` 默认 `~/.config/sciwork/config.yaml`/`~/.sciwork`；方式一：`SCIWORK_CONFIG=... node dist/server/index.js` + 黑盒 smoke；health/MCP/get_status 版本 0.10.0；标识迁移（`SCIWORK_*`、`~/.config/sciwork`、`~/.sciwork`、`sciwork.db`、`/sciwork/`、`x-sciwork-workbench-path`、`sciwork.apiToken`/`sciwork.theme`、`sciwork-server`）                                                    | **通过**：frozen install **1.9s**；typecheck **30s**；lint **82s，0 error / 0 warning**；build **12s**；`pnpm test` **228s，54 files / 643 tests 全通过**（server 34/467：server 16/158 含 MCP 14 + init-config 8、core 17/297、shared 1/12；client 20/176）；产物 `dist/server/index.js` **341,240 B**、`dist/public` 1.8M（`index.html` 1,180 B、`theme-boot.js` 2,007 B、JS `index-BmOzWGuC.js` **444,128 B**、CSS `index-f_USZmj5.css` **198,007 B**）；方式一真实链路 + 黑盒 smoke：**All 20 smoke checks passed**，`health=ok v0.10.0 \| repo=handbook docs=13`；`/` 门户 200、`/sciwork/` 200（`<base href="/sciwork/">`）、`/mcp` 无 token 401/带 token 200；临时目录/端口清理。**Docker v0.10.0 未重跑镜像构建（仅 env/路径标识同步；v0.9.1 的 405 MB 根 Dockerfile 实测保留为历史）** |
| **仓库分类/标签改造（当前工作区）**                                | `pnpm typecheck`；`pnpm lint`；`pnpm test`；`pnpm build`；MCP `tools/list`（31）；方式一隔离实例 + 黑盒 smoke（21 checks）；`node scripts/check-docs.mjs`；`pnpm exec prettier --check .`                                                                                                                                                                                                                                                                                                       | **通过**：`pnpm typecheck` 通过；`pnpm lint` 通过（0 error/0 warning）；`pnpm test` **58 files / 694 tests 全通过**（server 35/489：core 18/318、shared 1/17，client 22/188）；`pnpm build`（tsup + Vite）通过；MCP `tools/list` **31** 工具；隔离端口/临时数据 + 本地 git fixture 黑盒 smoke **All 21 checks passed**（覆盖仓库分类赋值/筛选、标签自动登记/discover/软删/恢复/refresh、历史、MCP taxonomy 工具）；`node scripts/check-docs.mjs` 0 errors / 0 warnings；全仓 Prettier 通过；**Docker 镜像未重新构建/短测**                                                                                                                                                                                                                                                                      |
| 文档自检 / 格式（当前工作区）                                      | `node scripts/check-docs.mjs`；`pnpm exec prettier --check README.md docs`                                                                                                                                                                                                                                                                                                                                                                                                                      | docs/01-指南 **8 篇**；示例 **5 篇**（语法导览 + 4 类主题示例）/54 `.md` 链接/4 图片/2 SVG；README/指南本地链接 **195**；**0 errors / 0 warnings**；文档 Prettier 通过（含 Obsidian Callout、Mermaid mindmap/全部类型指南、标签管理重做与 01-指南/02-文档示例 迁移；示例已移除旧 `category` frontmatter，`scripts/check-docs.mjs` 不再检查旧文档分类）                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 单应用类型 / 安装 / Lint / 构建（v0.9.1）                          | `pnpm install --frozen-lockfile`；`pnpm typecheck`；`pnpm lint`；`pnpm build`                                                                                                                                                                                                                                                                                                                                                                                                                   | **通过**：frozen install 2s（已完成，无需改动）；typecheck **33s**；lint **88s，0 error / 0 warning**；build **12s**（TSup + Vite）；产物 `dist/server/index.js` **341,239 B**（gzip 86,129 B）+ `dist/public/` **1.8M**（`index.html` 1,180 B、`theme-boot.js` 2,007 B、JS `index-C6Gd1TxU.js` **444,127 B**、CSS `index-f_USZmj5.css` **198,007 B**）；无 `apps/`/`packages/`/CLI 构建                                                                                                                                                                                                                                                                                                                                                                                                        |
| 单应用测试（v0.9.1）                                               | `pnpm test`（Vitest projects: server / shared / client）                                                                                                                                                                                                                                                                                                                                                                                                                                        | **rc=0，233s，54 files / 643 tests 全通过**：server 侧 **34 files / 467 tests**（server 16 files/158：原 134 + MCP 14 + init-config 8；core 17/297；shared 1/12），client **20 files / 176**；新增 MCP 14、init-config 8、shared +2、proxy-api +2；原 CLI 9 files/166 随 CLI 删除（未删除其它测试绕过失败）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 方式一真实部署 / 黑盒 smoke（v0.9.1）                              | `node scripts/init-config.mjs --config /tmp/... --data-dir /tmp/... --host 127.0.0.1 --port 13401 --gateway-host 127.0.0.1 --gateway-port 18080` → `SCIWORK_CONFIG=... node dist/server/index.js` → smoke                                                                                                                                                                                                                                                                                       | **通过**：init-config 输出 32 字符 token（仅本次）、config 0600（/tmp ext4）、dataDir 指向 /tmp；服务启动后 `/api/v1/health` → `{"status":"ok","name":"sciwork","version":"0.9.1",...}`；`/` 门户 200、`/sciwork/` 200（`<base href="/sciwork/">`）、`/mcp` 无 token **401** / Bearer token **200**；**smoke All 20 checks passed**（新增 MCP initialize/tools-list/tools-call/get_status；portal/workbench/token/仓库/数学/代理/SSE/WS/SSRF 等原 19 项保留）；`health=ok v0.9.1 · repo=handbook docs=13`；测试端口/临时目录已清理。                                                                                                                                                                                                                                                            |
| `init-config` 实测（v0.9.1）                                       | `tests/server/init-config.test.ts`（8 tests）+ 手工验证：默认/全参数/`--force`/幂等/已有 token/已有无 token/非法参数/损坏 YAML/`SCIWORK_CONFIG`/`SCIWORK_API_TOKEN`                                                                                                                                                                                                                                                                                                                             | **8/8 tests 通过**；默认生成 `~/.config/sciwork/config.yaml`（/tmp 下 0600）、32 字符随机 token 只打印一次、`dataDir=~/.sciwork`、`127.0.0.1:3001`、`0.0.0.0:80`、`/sciwork`；全参数（config/data-dir/host/port/gateway-host/gateway-port/workbench-path）与 `SCIWORK_CONFIG` 生效；已有 token 默认不覆盖/不重印；`--force` 只改 token（保留其它字段）；已有无 token 补写并保留字段；非法端口/相等端口/非法 workbench/未知参数/缺值 exit 1 且不写坏文件；WSL DrvFs 警告实际权限、/tmp 真实 0600。                                                                                                                                                                                                                                                                                               |
| MCP 协议实测（v0.9.1 历史基线，当时 17 工具）                      | 官方 `@modelcontextprotocol/sdk` 1.32.3；`tests/server/mcp.test.ts`（14 tests）+ 真实 dist 隔离实例 curl/Python 实测                                                                                                                                                                                                                                                                                                                                                                            | **通过**：网关 `POST /mcp`（及 `/mcp/`）stateless Streamable HTTP + JSON 响应（无 session）；initialize → `serverInfo={name:"sciwork",version:"0.9.1"}`；`tools/list` 17 个工具（10 docs + 6 proxy + 1 system）；tools/call 的 search_docs/list_doc_repos/get_status/create_proxy_route 等均成功，`update_proxy_route` 入参 `{id, route}`；配置 token 时缺/错 token **401**（-32001 + WWW-Authenticate）、无 token 配置仅回环（远程 403 -32003，由 auth 单测覆盖）；非 POST **405**；坏 JSON/空 body 400；>1MiB 413；错误 `isError:true` 脱敏（不泄漏堆栈/token/路径）；`/mcp`、`/mcp/*` 用户路由创建被拒 **400 ROUTE_PREFIX_RESERVED**，root 用户路由也不截获 `/mcp`；MCP 与 HTTP 共享同一组 service 实例（双向可见）；GET 等非 POST 不进入代理。                                              |
| 根 Dockerfile 单应用（v0.9.1）                                     | 根 `Dockerfile`（node:22-alpine、pnpm 10.18.0、`pnpm install --frozen-lockfile` → `pnpm build` → 生产依赖；runtime git/ssh；`SCIWORK_CONFIG=/config/sciwork.yaml`；CMD `node dist/server/index.js`）；`docker build -t sciwork:local .`；宿主机 `init-config --config <宿主机>/sciwork.yaml --data-dir /data --host 0.0.0.0 --port 13001 --gateway-host 0.0.0.0 --gateway-port 80`；`docker run -p 18080:80 -p 127.0.0.1:13001:13001 -v <config-dir>:/config -v <data-dir>:/data sciwork:local` | **通过（真实构建/短测）**：`docker build` 成功，镜像 **404,807,326 B（约 405 MB）**；容器 `/app/package.json` version **0.9.1**；生产 `node_modules` 无 vite/tsup/typescript/vitest/react，better-sqlite3 原生可用；`/api/v1/health` 200 v0.9.1；`/` 200；`/sciwork/` 200 且 base `/sciwork/`；无 token `/sciwork/api/v1/docs/stats` 401、带 token 200；`/mcp` POST ping 无 token/错 token 401（-32001）、Bearer 或 x-api-token 200、initialize 200（serverInfo sciwork/0.9.1）、GET 405；控制端 13001 直连同样 401/200；`docker rm -f` 清理、临时 config/data 删除、端口释放；旧容器/端口未动                                                                                                                                                                                                  |
| 文档自检 / 格式（v0.9.1 历史）                                     | `node scripts/check-docs.mjs`；`pnpm exec prettier --check README.md docs`                                                                                                                                                                                                                                                                                                                                                                                                                      | docs/guide **7 篇**；示例 **13 篇**/88 `.md` 链接/4 图片/2 SVG；README/指南本地链接 **163**；**0 errors / 0 warnings**；文档 Prettier 通过；全仓 `pnpm exec prettier --check .`、`pnpm lint`（0 error/0 warning）通过                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **v0.8.0 全量验收基线（历史）**                                    | 2026-12-22 WSL，Node 26.15.1 / pnpm 12.30.1；`pnpm -r typecheck/lint/test/build`；CLI/Docker/smoke                                                                                                                                                                                                                                                                                                                                                                                              | 安装通过；typecheck 37s；lint 111s（0 err/0 warn）；**61 files / 783 tests**（shared 1/10、core 17/297、server 14/134、**cli 9/166**、web 20/176）；build 9s；server 317,720 B（gzip 80,243 B）；CLI 43,296 B + 48 dist 文件（v0.8 有 CLI，v0.9 已删除）；web JS 444,095 B / CSS 198,007 B；smoke **19/19**；Docker 镜像 `sciwork:local` **396,263,482 B**（约 396 MB，node:22-alpine）；Docker 短测/`/gitea` 路由/ROOT_URL/门户卡片通过                                                                                                                                                                                                                                                                                                                                                        |
| v0.7.0 / v0.6.x 历史基线                                           | 见 CHANGELOG 对应版本                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | v0.6.1: 54 files/718 tests；v0.6.0: 36 张截图/主题 40 测试；v0.7.0: 61 files/783 tests、19 smoke、门户/工作台 base 等（v0.8 延续）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

> **说明**：v0.10.0 是破坏性标识统一（旧前缀/旧默认路径/旧文件名不再读取、不自动迁移；该标识迁移本身 schema 不变）；当前工作区的仓库分类/标签改造新增 schema v3 自动迁移与 31 个 MCP 工具（破坏性 API 变化见 [仓库分类/标签迁移](#从-v0100仓库分类标签改造前升级)）。v0.10.0 全量 gates 与方式一 smoke 为改造前历史基线；**Docker v0.10.0 未重跑镜像构建（仅标识同步）**，v0.9.1 根 Dockerfile 405 MB 实测保留为历史；v0.9.1 其它行、v0.9.0/v0.8.0 及更早的 CLI/Docker 方案仅历史。

## 相关文档

- [docs/README.md](docs/README.md)：文档索引（8 篇用户指南 + 示例）
- [安装与快速部署（方式一 / systemd / Docker 可选）](docs/01-指南/00-安装与快速部署.md)
- [配置参考（init-config / 配置字段 / 环境变量 / TLS / 升级）](docs/01-指南/01-配置参考.md)
- [反向代理与网关（手动 `/gitea`、保留前缀、SSRF）](docs/01-指南/02-反向代理与网关.md)
- [文档库、索引与搜索（仓库分类/标签、KaTeX、刷新策略）](docs/01-指南/03-文档库索引与搜索.md)
- [GitHub / Gitea 文档仓库导入（Web / curl）](docs/01-指南/04-文档仓库导入.md)
- [故障排查（方式一 / systemd / 工作台 / MCP / 旧 CLI 迁移）](docs/01-指南/05-故障排查.md)
- [安全边界（token/MCP/SSRF/Docker/加固）](docs/01-指南/06-安全边界.md)
- [Mermaid 图表类型（全部类型与示例）](docs/01-指南/07-Mermaid 图表类型.md)
- [Docker 部署（可选，根 Dockerfile 单应用）](#docker-部署可选v091)、[`Dockerfile`](Dockerfile)、[`.dockerignore`](.dockerignore)
- [支持的文档语法](docs/02-文档示例/00-支持的文档语法.md)、[书籍类文档示例](docs/02-文档示例/01-书籍类文档示例.md)、[课程类文档示例](docs/02-文档示例/02-课程类文档示例.md)、[文献类文档示例](docs/02-文档示例/03-文献类文档示例.md)、[科研类文档示例](docs/02-文档示例/04-科研类文档示例.md)
- [`scripts/init-config.mjs`](scripts/init-config.mjs)、[`scripts/check-docs.mjs`](scripts/check-docs.mjs)
- [`.env.example`](.env.example)、[`CHANGELOG.md`](CHANGELOG.md)

> 仓库当前未附带 `LICENSE` 文件；在维护者明确许可证之前，请勿默认其可对外再分发。问题反馈时请先脱敏（不要贴 `config.yaml`、token、MCP 配置或未脱敏日志）。
