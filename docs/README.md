# sciwork 文档（v0.9.1）

本目录包含面向使用者的中文指南与示例文档库；项目总览、架构、部署、MCP、命令/脚本与验证结果在仓库根目录的 [README](../README.md)。**v0.9.1 为单应用、无 CLI 版本**：使用 `node scripts/init-config.mjs` + `node dist/server/index.js`（或 systemd / 可选根 Dockerfile 单应用镜像），通过 Web、HTTP API 与 MCP 管理；旧 `sciwork`/`devdock` CLI 已删除。Docker 在 v0.9.1 简化为根 `Dockerfile` 单应用镜像（不再提供多容器部署/其它服务容器）。

## 用户指南（7 篇）

| 文档                                                  | 内容                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [安装与快速部署](./guide/installation.md)             | 前置条件（Node ≥20、pnpm 10.18.0、单 package、`onlyBuiltDependencies`）、**方式一 Node 部署**（`pnpm install --frozen-lockfile` → `node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js`）、开发模式 `pnpm dev`/`pnpm dev:web`、**systemd 示例**、Docker 可选入口、首次添加文档仓库、健康检查、重置、WSL/Windows 注意 |
| [配置参考](./guide/configuration.md)                  | 配置位置/优先级、**`scripts/init-config.mjs` 全部参数/幂等/`--force`/0600/令牌一次打印**、全部字段/默认值、`DEVDOCK_*` 环境变量、TLS、apiToken/MCP、从 v0.8/v0.4/v0.3/v0.2 升级、修改/轮换流程                                                                                                                                             |
| [反向代理与网关](./guide/proxy.md)                    | 通用路由字段、host/prefix 匹配、轮询/健康检查、SSE/WS、请求头、错误码、SSRF 白名单；**网关工作台 `/devdock/`、根门户、`/mcp` 与 `/devdock` 保留前缀**；**手动 `/gitea` 路由（Web 或 curl，无 CLI）**、外部 Gitea（Docker 时用容器内可达地址）、根路由覆盖门户                                                                              |
| [文档库、索引与搜索](./guide/search.md)               | 仓库卡片/任意深度文件夹树、扫描规则、frontmatter/分类、**KaTeX 数学公式（`$...$`/`$$...$$`、MathML、安全/索引）**、相对链接与资源、无 watcher 的索引/重建（Web 或 API）、FTS5 trigram 与 LIKE 回退、刷新策略（仅手动刷新）                                                                                                                 |
| [GitHub / Gitea 文档仓库导入](./guide/docs-import.md) | 仓库化文档来源；**Web「添加仓库」或 curl API**（无 CLI）：discover/add/list/sync/remove、候选发现与自动选择、`doc_repos`、`repos/<name>/<folder>`、错误码、同步失败、私有仓库服务端凭据、MCP 仓库工具                                                                                                                                      |
| [故障排查](./guide/troubleshooting.md)                | **方式一启动/构建/`init-config`、systemd/journald**、80 端口/域名/防火墙、工作台 401/403/令牌、**`/mcp` 401/403/协议/初始化问题**、保留前缀、根门户被覆盖、Gitea `/gitea` 502/ROOT_URL、文档导入/搜索、旧 CLI/旧配置迁移、根 Dockerfile 可选部署、日志与重置                                                                               |
| [安全边界](./guide/security.md)                       | 单应用威胁模型、默认监听、**API token / MCP 鉴权 / 无 token 回环**、`/devdock` 与 `/mcp` 保留前缀、门户公开字段、CSP、Markdown/KaTeX 清洗、SSRF、systemd 加固、单应用 Docker 安全、明确不做范围                                                                                                                                            |

## 示例文档库

[docs/sample/](./sample/README.md) 是一套可直接阅读的中文示例库（13 篇 Markdown）：

- 科研项目：`research/`（项目进度、参考文献、IDEA、实验记录）
- 课程笔记：`course/`（本科两篇 + 研究生一篇，含中文文件名）
- 文献库：`literature/`（Attention、RAG 文献卡片与卡片模板）
- 图书章节：`book/`（DDIA、D2L、统计学习方法阅读笔记）
- 本地资源：`assets/` 下两张安全 SVG（含一个中文文件名，用于验证路径编码）

示例文档包含 GFM 表格、任务列表、代码块、引用、相对 `.md` 互链与本地图片；所有示例日期为 2026 年，frontmatter 字段为 `title` / `tags` / `date` / `category` / `description`。

> **示例文件不会自动被索引**：文档来源只有 GitHub / Gitea 仓库。把包含这些 Markdown 的仓库推送到 GitHub/Gitea 后，用 Web「添加仓库」或 `POST /api/v1/docs/repos` 导入（folder 指向 `docs/sample` 等）。`docs/sample` 只是示例文件；v0.4.0 起无本地目录索引，v0.9.x 仍如此。

快速自检：

```bash
node scripts/check-docs.mjs          # 检查 frontmatter、相对链接、图片与四类覆盖
node scripts/check-docs.mjs --verbose
```

> 该脚本是轻量静态检查（不依赖第三方包）；真正的 YAML 校验、渲染、清洗与索引由 `src/server/core` 及真实运行验证。

## 常用入口

- 首次使用：从 [安装与快速部署](./guide/installation.md) 开始，或直接阅读 [README 的快速开始](../README.md#快速开始方式一node-直接部署主推)
- **方式一部署命令**：`pnpm install --frozen-lockfile` → `node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js`；开发用 `pnpm dev` / `pnpm dev:web`；**没有 CLI**（旧 CLI 已删除）
- 添加第一个文档仓库：[GitHub / Gitea 文档仓库导入](./guide/docs-import.md)（Web 或 curl；先运行服务并填 token）
- 网关/工作台/门户：看 [proxy.md](./guide/proxy.md) 与 [故障排查](./guide/troubleshooting.md)；默认网关 `0.0.0.0:80`、控制 `127.0.0.1:3001`、工作台 `/devdock/`、根 `/` 门户
- **MCP**：`http://<host>/mcp`（Streamable HTTP；`Authorization: Bearer` / `x-api-token`；17 工具）；见 [README 的 MCP 章节](../README.md#mcp-服务) 与 [故障排查 MCP 段](./guide/troubleshooting.md#mcp-服务问题)
- **Docker（可选）**：看 [README Docker 章节](../README.md#docker-部署可选v091) 与根 [`Dockerfile`](../Dockerfile)（单应用 `sciwork:local`；挂载 `/config/sciwork.yaml` 与 `/data`；Gitea 等外部服务自行运行并手动 `/gitea` 路由；无其它服务容器/部署脚本）
- 从 v0.9.0 升级到 v0.9.1（Docker 简化为根 Dockerfile；Node/systemd 不变）：看 [README：v0.9.1 升级说明](../README.md#已知限制与历史升级)
- 从 v0.8.x 升级（单应用/无 CLI/MCP；v0.9.1 沿用以 v0.9.0 为基线）：看 [配置参考 §7.1](./guide/configuration.md#71-从-v08x-升级到-v09x) 与 [故障排查：从 v0.8 升级](./guide/troubleshooting.md#从-v08-升级到-v091)
- 从 v0.6.x 升级（网关默认 80/工作台/令牌）：看 [配置参考 §7.2](./guide/configuration.md#72-从-v06x-升级到-v070) 与 [故障排查：从 v0.6 升级](./guide/troubleshooting.md#从-v06-升级--网关工作台)
- 从 v0.3 升级（`docs.roots`/`docs.watch`/`index --watch` 移除）：看 [配置参考 §7.3](./guide/configuration.md#73-从-v040506-的历史变更配置侧) 与 [故障排查：从 v0.3 升级](./guide/troubleshooting.md#从-v03-升级--v04-文档仓库化)
- 从 v0.2.x（含 Docker/Gitea 部署）升级：看 [配置参考 §7.4](./guide/configuration.md#74-从-v02x-升级到-v030) 与 [故障排查：Docker 移除](./guide/troubleshooting.md#从-v02-升级--docker-移除)
- 想了解安全边界：看 [security.md](./guide/security.md)

## 说明（版本历史）

- **v0.9.1 Docker 简化（当前）**：Docker 改为**根 `Dockerfile` 单应用 `sciwork` 镜像**（`docker build -t sciwork:local .`；仅 sciwork，无多容器部署/其它服务容器/独立部署脚本）；宿主机 `init-config --config <宿主机>/sciwork.yaml --data-dir /data ...` 生成配置，`docker run` 挂载 `<config-dir>:/config`（容器内 `/config/sciwork.yaml`）与 `<data-dir>:/data`；控制口仅映射宿主回环；`/mcp`、`/devdock/`、手动 `/gitea`（外部 Gitea）与方式一相同；当前版本/health **0.9.1**；配置/数据格式兼容；Node/systemd 方式不变。
- **v0.9.0 单应用重构（历史基线）**：代码合并为根单 package（无 workspace、无 `apps/`/`packages/`、无 CLI）；`src/server` + `src/client` + `src/shared` + `tests`；构建 `dist/server/index.js` + `dist/public`；**CLI 已删除**（旧 CLI 命令/`apps/cli`/`@devdock/cli` 不再存在）；新增 **MCP**（`/mcp`，17 工具、Streamable HTTP、Bearer/`x-api-token`、无 token 仅回环、`/mcp` 与 `/devdock` 保留前缀）；`scripts/init-config.mjs` 成为唯一配置初始化入口（全部参数/幂等/`--force`/0600/token 一次打印）；主推**方式一 Node** + systemd；兼容 `DEVDOCK_*`、`~/.config/devdock`、`~/.devdock`、`/devdock`、`devdock.db`、`x-devdock-workbench-path` 等旧标识，旧配置/数据免迁移；v0.9.0 当时的多容器 Docker 部署已在 v0.9.1 移除（仅 CHANGELOG）。
- **v0.8.0 历史**：CLI 命令由 `devdock` 更名为 `sciwork`；曾引入可选多容器 Docker 部署（v0.9.1 已移除，仅 CHANGELOG 历史）；v0.8 的 CLI 在 v0.9 已删除（仅历史）。
- **v0.7.0 历史**：新配置网关默认 `0.0.0.0:80`、控制 `127.0.0.1:3001`（仅本机）、工作台 `/devdock`；根 `/` 导航门户；API 令牌默认生成；`/devdock` 保留前缀；手动 `/gitea`（不自动）；`open` 默认工作台（当时 CLI）。
- **v0.6.1 仅手动刷新**：Web 取消所有自动轮询；`/` 刷新仓库、`/index` 刷新统计、`/routes` 刷新、API 状态 pill 点击才重取；`refetchOnWindowFocus/reconnect=false`、无 `setInterval`/`refetchInterval`；服务端健康探测仍按 `intervalMs`（Web 显示最近快照）。
- **v0.6.0 配色与界面**：Atom One Light / One Dark（light `#fafafa`/dark `#21252b`、accent `#4078f2`/`#61afef`）；Gitea 式简洁平面；主题按钮只显示「浅色 / 深色 / 系统」；仓库详情桌面端右树；v0.6.0 36 张 light/dark/移动/Modal 截图 QA。
- **v0.5.0 数学公式**：KaTeX 0.16.47 HTML+MathML；本地 CSS/字体、无 CDN；`$...$`/`$$...$$`；原始 HTML `<math>` 清洗、sanitize 后占位符注入（`trust:false`）；搜索/TOC 保留 TeX 源。
- **v0.4.0 文档仓库卡片**：仅 GitHub/Gitea 仓库来源；一卡 = 仓库+所选文件夹；任意深度文件夹树；Web 仓库卡片/详情/添加 Modal；`doc_repos`、`repos/<name>/<folder>`；无本地 docs roots/watch、无 `index --watch`、无 sidecar。
- **v0.3.0 移除旧 Docker 编排**：CLI 不再提供 `up/down/restart/logs` 与自动 `gitea` 路由、Web `/services`、`/api/v1/docker/*`；Gitea 作为外部 upstream/仓库来源。v0.9.1 的 Docker 仅是根 Dockerfile 单应用镜像，不自动建路由、不提供其它服务容器。
- 旧 v0.2 的 Gitea 编排配置段与 v0.3 的 `docs.roots`/`docs.watch` 会被自动忽略（配置保存时移除）；旧 Docker 容器/卷与旧本地文档目录不在当前单应用管理范围，请自行评估处理（根 Dockerfile 单应用的数据在宿主 `<data-dir>`，挂载 `/data`）。
- 用户指南共 **7 篇**；示例库 **13 篇** + 2 张 SVG；文档自检结果以 `node scripts/check-docs.mjs` 实际输出为准（v0.9 当前 README+指南链接数见 README 验证表）。
