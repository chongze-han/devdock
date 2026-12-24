# sciwork 文档（v0.10.0）

本目录包含面向使用者的中文指南与示例文档库；项目总览、架构、部署、MCP、命令/脚本与验证结果在仓库根目录的 [README](../README.md)。**v0.10.0 为单应用、无 CLI 版本**：使用 `node scripts/init-config.mjs` + `node dist/server/index.js`（或 systemd / 可选根 Dockerfile 单应用镜像），通过 Web、HTTP API 与 MCP 管理；旧 CLI 已删除。**v0.10.0 是破坏性标识统一**：默认配置 `~/.config/sciwork/config.yaml`、数据 `~/.sciwork`、DB `sciwork.db`、工作台 `/sciwork`、env `SCIWORK_*`、header `x-sciwork-workbench-path`、localStorage `sciwork.apiToken`/`sciwork.theme`、日志 service `sciwork-server`；旧前缀/旧默认路径/旧文件名不再读取、不自动迁移，请按 [v0.10.0 迁移](../README.md#从-v09x-升级到-v0100破坏性标识统一) 手工迁移（该标识迁移本身 schema 不变）。

**当前工作区（0.10.0 同版本内）包含仓库分类与标签改造**：旧文档分类（frontmatter `category`、路径推断、旧分类统计字段）已全部移除；新增全局**仓库分类字典**（默认种子 科研仓库/软件仓库/课程笔记仓库；仓库单选可空）与**按仓库隔离的标签定义**（文档标签只来自 frontmatter `tags`；未定义标签默认忽略/可自动登记；软删墓碑需显式恢复），MCP 从 17 增至 **31** 工具，SQLite schema **v3** 在启动时自动迁移（**不可回滚，升级前备份 DB**）。数据迁移与 HTTP/MCP/前端破坏性变化见 [仓库分类/标签迁移](../README.md#从-v0100仓库分类标签改造前升级) 与 [配置参考 §7.1.1](./01-指南/01-配置参考.md#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移)。

## 用户指南（8 篇）

| 文档                                                        | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [安装与快速部署](./01-指南/00-安装与快速部署.md)            | 前置条件（Node ≥20、pnpm 10.18.0、单 package、`onlyBuiltDependencies`）、**方式一 Node 部署**（`pnpm install --frozen-lockfile` → `node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js`）、开发模式 `pnpm dev`/`pnpm dev:web`、**systemd 示例**、Docker 可选入口、首次添加文档仓库、健康检查、重置、WSL/Windows 注意                                                                                                                       |
| [配置参考](./01-指南/01-配置参考.md)                        | 配置位置/优先级、**`scripts/init-config.mjs` 全部参数/幂等/`--force`/0600/令牌一次打印**、全部字段/默认值、`SCIWORK_*` 环境变量、TLS、apiToken/MCP（31 工具）、从 v0.9.x/v0.8/v0.4/v0.3/v0.2 升级、v0.10.0 破坏性标识迁移、**仓库分类/标签 schema v3 迁移**、修改/轮换流程                                                                                                                                                                                       |
| [反向代理与网关](./01-指南/02-反向代理与网关.md)            | 通用路由字段、host/prefix 匹配、轮询/健康检查、SSE/WS、请求头、错误码、SSRF 白名单；**网关工作台 `/sciwork/`、根门户、`/mcp` 与 `/sciwork` 保留前缀**；**手动 `/gitea` 路由（Web 或 curl，无 CLI）**、外部 Gitea（Docker 时用容器内可达地址）、根路由覆盖门户                                                                                                                                                                                                    |
| [文档库、索引与搜索](./01-指南/03-文档库索引与搜索.md)      | 仓库卡片/任意深度文件夹树、仓库分类字典与筛选、按仓库标签（管理弹窗列出全部标签、勾选显示/隐藏、改色、历史）、扫描规则、frontmatter `title/tags/date/description`（**`category` 被忽略**）、**KaTeX 数学公式（`$...$`/`$$...$$`、MathML、安全/索引）**、**Mermaid mindmap 思维导图（`mermaid`/`mindmap` 围栏、客户端按需渲染）**、相对链接与资源、无 watcher 的索引/重建（Web 或 API）、FTS5 trigram 与 LIKE 回退、`tag`/`tags` 多选 AND、刷新策略（仅手动刷新） |
| [GitHub / Gitea 文档仓库导入](./01-指南/04-文档仓库导入.md) | 仓库化文档来源；**Web「添加仓库」或 curl API**（无 CLI）：discover/add/list/sync/remove、`categoryId`/`autoRegisterTags`、候选发现与自动选择、`doc_repos`、`repos/<name>/<folder>`、错误码、同步失败、私有仓库服务端凭据、仓库分类/标签/历史 API 与 MCP 工具                                                                                                                                                                                                     |
| [故障排查](./01-指南/05-故障排查.md)                        | **方式一启动/构建/`init-config`、systemd/journald**、80 端口/域名/防火墙、工作台 401/403/令牌、**`/mcp` 401/403/协议/初始化问题（31 工具）**、保留前缀、根门户被覆盖、Gitea `/gitea` 502/ROOT_URL、文档导入/搜索/仓库分类与标签、旧 CLI/旧配置迁移、**schema v3 迁移**、根 Dockerfile 可选部署、日志与重置                                                                                                                                                       |
| [安全边界](./01-指南/06-安全边界.md)                        | 单应用威胁模型、默认监听、**API token / MCP 鉴权 / 无 token 回环**、`/sciwork` 与 `/mcp` 保留前缀、门户公开字段、CSP、Markdown/KaTeX/Mermaid 清洗与渲染安全、frontmatter/标签解析、SSRF、systemd 加固、单应用 Docker 安全、明确不做范围                                                                                                                                                                                                                          |
| [Mermaid 图表类型](./01-指南/07-Mermaid 图表类型.md)        | Mermaid 13.0.0 全部图表类型总览（`mermaid`/`mindmap`/`mindmp` 围栏）、流程图/时序/类/状态/ER/甘特/架构/C4/数据图表与 `-beta` 新类型的最小示例、渲染/安全/排障说明                                                                                                                                                                                                                                                                                                |

## 示例文档库（5 篇）

[docs/02-文档示例/](./02-文档示例/00-支持的文档语法.md) 是一套可直接阅读的中文示例库（5 篇 Markdown），按编号组织为语法导览与四类主题示例：

- 语法导览：`00-支持的文档语法.md`（frontmatter、GFM、KaTeX、Obsidian Callout、Mermaid mindmap、相对链接、本地图片与导航）
- 书籍类文档示例：`01-书籍类文档示例.md`（DDIA、D2L、统计学习方法阅读笔记）
- 课程类文档示例：`02-课程类文档示例.md`（操作系统、数据库、凸优化笔记，含 KaTeX）
- 文献类文档示例：`03-文献类文档示例.md`（Attention、RAG 文献卡片与卡片模板）
- 科研类文档示例：`04-科研类文档示例.md`（项目 Alpha、IDEA、实验记录）
- 本地资源：`assets/` 下两张安全 SVG（含一个中文文件名，用于验证路径编码）

示例文档包含 GFM 表格、任务列表、代码块、引用、相对 `.md` 互链与本地图片；所有示例日期为 2026 年。产品当前解析的 frontmatter 字段为 `title` / `tags` / `date` / `description`；旧 `category` 字段已被索引器忽略（不进入文档详情、列表、统计或筛选），新文档不需要写。示例 `tags` 在导入仓库后按该仓库的标签字典解析（默认 `autoRegisterTags=true` 会自动登记，可在仓库详情管理）。

> **示例文件不会自动被索引**：文档来源只有 GitHub / Gitea 仓库。把包含这些 Markdown 的仓库推送到 GitHub/Gitea 后，用 Web「添加仓库」或 `POST /api/v1/docs/repos` 导入（folder 指向 `docs/02-文档示例` 等）；仓库分类在导入时选择/之后设置。`docs/02-文档示例` 只是示例文件；v0.4.0 起无本地目录索引，v0.10.x 仍如此。

快速自检：

```bash
node scripts/check-docs.mjs          # 检查示例 frontmatter、相对链接、图片与 README/指南链接
node scripts/check-docs.mjs --verbose
```

> 该脚本是轻量静态检查（不依赖第三方包）；真正的 YAML 校验、渲染、清洗与索引由 `src/server/core` 及真实运行验证。

## 常用入口

- 首次使用：从 [安装与快速部署](./01-指南/00-安装与快速部署.md) 开始，或直接阅读 [README 的快速开始](../README.md#快速开始方式一node-直接部署主推)
- **方式一部署命令**：`pnpm install --frozen-lockfile` → `node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js`；开发用 `pnpm dev` / `pnpm dev:web`；**没有 CLI**（旧 CLI 已删除）
- 添加第一个文档仓库：[GitHub / Gitea 文档仓库导入](./01-指南/04-文档仓库导入.md)（Web 或 curl；先运行服务并填 token）
- 网关/工作台/门户：看 [反向代理与网关](./01-指南/02-反向代理与网关.md) 与 [故障排查](./01-指南/05-故障排查.md)；默认网关 `0.0.0.0:80`、控制 `127.0.0.1:3001`、工作台 `/sciwork/`、根 `/` 门户
- **MCP**：`http://<host>/mcp`（Streamable HTTP；`Authorization: Bearer` / `x-api-token`；**31 工具**：10 文档/搜索 + 14 仓库分类/标签 + 6 代理 + 1 系统）；见 [README 的 MCP 章节](../README.md#mcp-服务) 与 [故障排查 MCP 段](./01-指南/05-故障排查.md#mcp-服务问题)
- **Docker（可选）**：看 [README Docker 章节](../README.md#docker-部署可选v091) 与根 [`Dockerfile`](../Dockerfile)（单应用 `sciwork:local`；挂载 `/config/sciwork.yaml` 与 `/data`；Gitea 等外部服务自行运行并手动 `/gitea` 路由；无其它服务容器/部署脚本）
- **从 v0.9.x 升级到 v0.10.0（破坏性标识统一，必读）**：看 [README：v0.10.0 迁移步骤](../README.md#从-v09x-升级到-v0100破坏性标识统一) 与 [配置参考 §7.1](./01-指南/01-配置参考.md#71-从-v09x-升级到-v0100破坏性标识统一)
- **升级到含仓库分类/标签改造的 0.10.0（schema v3，破坏性 API，必读）**：看 [README：仓库分类/标签迁移](../README.md#从-v0100仓库分类标签改造前升级) 与 [配置参考 §7.1.1](./01-指南/01-配置参考.md#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移)；升级前备份 DB/dataDir，迁移不可回滚
- 历史升级（v0.9.1 根 Dockerfile、v0.9.0 单应用重构/MCP、v0.8.x 及更早）：看 [配置参考 §7.2](./01-指南/01-配置参考.md#72-从-v08x-升级到-v09x历史) 与 [故障排查：从 v0.8 升级到 v0.9.1（历史）](./01-指南/05-故障排查.md#从-v08-升级到-v091历史)
- 从 v0.6.x 升级（网关默认 80/工作台/令牌）：看 [配置参考 §7.3](./01-指南/01-配置参考.md#73-从-v06x-升级到-v070) 与 [故障排查：从 v0.6 升级](./01-指南/05-故障排查.md#从-v06-升级--网关工作台)
- 从 v0.3 升级（`docs.roots`/`docs.watch`/`index --watch` 移除）：看 [配置参考 §7.4](./01-指南/01-配置参考.md#74-从-v040506-的历史变更配置侧) 与 [故障排查：从 v0.3 升级](./01-指南/05-故障排查.md#从-v03-升级--v04-文档仓库化)
- 从 v0.2.x（含旧 Docker 编排）升级：看 [配置参考 §7.5](./01-指南/01-配置参考.md#75-从-v02x-升级到-v030) 与 [故障排查：旧 Docker 编排移除](./01-指南/05-故障排查.md#从-v02-升级--docker-移除)
- 想了解安全边界：看 [安全边界](./01-指南/06-安全边界.md)

## 说明（版本历史）

- **0.10.0 同版本内：仓库分类与标签改造（当前工作区，schema v3）**：移除旧文档分类（frontmatter `category`、路径推断、旧分类统计字段）；新增全局仓库分类字典（默认种子 科研仓库/软件仓库/课程笔记仓库；仓库单选可空；可增改色/排序/软删/恢复）与按仓库隔离的标签定义（文档标签只来自 frontmatter `tags`；自动登记默认开启且仅导入时选择；软删墓碑需显式恢复；`raw_tags` 保留原始标签；`taxonomy_events` 记录历史）；MCP 31 工具；HTTP `GET /docs`、`/search` 移除 `category` 过滤并使用 `tag`/`tags`（AND）；schema v3 自动迁移不可回滚，升级前备份 DB。详见 [README 迁移](../README.md#从-v0100仓库分类标签改造前升级)；版本号仍 **0.10.0**。
- **v0.10.0 标识全面统一（历史基线，破坏性）**：所有标识统一 sciwork（`SCIWORK_*`、`~/.config/sciwork/config.yaml`、`~/.sciwork`、`sciwork.db`、`/sciwork`、`x-sciwork-workbench-path`、`sciwork.apiToken`/`sciwork.theme`、日志 service `sciwork-server`）；旧前缀/旧默认路径/旧文件名不再读取、不自动迁移；旧配置显式 `workbenchPath` 旧值须改 `/sciwork`；该标识迁移本身 schema 不变，升级见 [README 迁移](../README.md#从-v09x-升级到-v0100破坏性标识统一)；当前版本/health **0.10.0**。
- **v0.9.1 Docker 简化（历史基线）**：Docker 改为**根 `Dockerfile` 单应用 `sciwork` 镜像**（`docker build -t sciwork:local .`；仅 sciwork，无多容器部署/其它服务容器/独立部署脚本）；宿主机 `init-config --config <宿主机>/sciwork.yaml --data-dir /data ...`，`docker run` 挂载 `<config-dir>:/config`（`/config/sciwork.yaml`）与 `<data-dir>:/data`；`/mcp`、`/sciwork/`、手动 `/gitea`（外部 Gitea）与方式一相同；**v0.10.0 起需按迁移步骤更新标识**。
- **v0.9.0 单应用重构（历史基线）**：代码合并为根单 package（无 workspace、无 `apps/`/`packages/`、无 CLI）；`src/server` + `src/client` + `src/shared` + `tests`；构建 `dist/server/index.js` + `dist/public`；**CLI 已删除**（v0.8 及更早的 CLI/`apps/cli` 已不存在）；新增 **MCP**（`/mcp`，当时 17 工具、Streamable HTTP、Bearer/`x-api-token`、无 token 仅回环、`/mcp` 与 `/sciwork` 保留前缀；当前 31 工具）；`scripts/init-config.mjs` 成为唯一配置初始化入口（全部参数/幂等/`--force`/0600/token 一次打印）；主推**方式一 Node** + systemd；**v0.10.0 起标识统一，旧标识/旧默认路径/旧文件名不再读取，需按迁移章节手工迁移**；v0.9.0 当时的多容器 Docker 部署已在 v0.9.1 移除（仅 CHANGELOG）。
- **v0.8.0 历史**：曾引入可选多容器 Docker 部署（v0.9.1 已移除，仅 CHANGELOG 历史）；v0.8 的 CLI 在 v0.9 已删除（仅历史）。
- **v0.7.0 历史**：新配置网关默认 `0.0.0.0:80`、控制 `127.0.0.1:3001`（仅本机）、工作台 `/sciwork`；根 `/` 导航门户；API 令牌默认生成；`/sciwork` 保留前缀；手动 `/gitea`（不自动）；`open` 默认工作台（当时 CLI）。
- **v0.6.1 仅手动刷新**：Web 取消所有自动轮询；`/` 刷新仓库、`/index` 刷新统计、`/routes` 刷新、API 状态 pill 点击才重取；`refetchOnWindowFocus/reconnect=false`、无 `setInterval`/`refetchInterval`；服务端健康探测仍按 `intervalMs`（Web 显示最近快照）。
- **v0.6.0 配色与界面**：Atom One Light / One Dark（light `#fafafa`/dark `#21252b`、accent `#4078f2`/`#61afef`）；Gitea 式简洁平面；主题按钮只显示「浅色 / 深色 / 系统」；仓库详情桌面端右树；v0.6.0 36 张 light/dark/移动/Modal 截图 QA。
- **v0.5.0 数学公式**：KaTeX 0.16.47 HTML+MathML；本地 CSS/字体、无 CDN；`$...$`/`$$...$$`；原始 HTML `<math>` 清洗、sanitize 后占位符注入（`trust:false`）；搜索/TOC 保留 TeX 源。
- **v0.4.0 文档仓库卡片**：仅 GitHub/Gitea 仓库来源；一卡 = 仓库+所选文件夹；任意深度文件夹树；Web 仓库卡片/详情/添加 Modal；`doc_repos`、`repos/<name>/<folder>`；无本地 docs roots/watch、无 `index --watch`、无 sidecar。
- **v0.3.0 移除旧 Docker 编排**：CLI 不再提供 `up/down/restart/logs` 与自动 `gitea` 路由、Web `/services`、`/api/v1/docker/*`；Gitea 作为外部 upstream/仓库来源。v0.9.1 的 Docker 仅是根 Dockerfile 单应用镜像，不自动建路由、不提供其它服务容器。
- 旧 v0.2 的 Gitea 编排配置段与 v0.3 的 `docs.roots`/`docs.watch` 会被自动忽略（配置保存时移除）；旧 Docker 容器/卷与旧本地文档目录不在当前单应用管理范围，请自行评估处理（根 Dockerfile 单应用的数据在宿主 `<data-dir>`，挂载 `/data`）。**v0.10.0 的旧前缀/旧默认路径/旧 DB 文件名不自动迁移，请按迁移章节处理。**
- 用户指南共 **8 篇**；示例库 **5 篇**（语法导览 + 4 类主题示例）+ 2 张 SVG；文档自检结果以 `node scripts/check-docs.mjs` 实际输出为准（v0.10.0 当前 README+指南链接数见 README 验证表）。
