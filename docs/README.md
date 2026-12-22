# sciwork 文档（原 devdock）

本目录包含面向使用者的中文指南与示例文档库；项目总览、功能、架构、完整命令表与验证结果在仓库根目录的 [README](../README.md)。

## 用户指南（7 篇）

| 文档                                                  | 内容                                                                                                                                                                                                                   |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [安装与快速开始](./guide/installation.md)             | 前置条件（Node/pnpm；git 仅 docs 导入可选）、Node/CLI `init` 向导、**可选 Docker Compose 部署（sciwork + Gitea、手动 `/gitea` 路由、旧 Gitea 迁移）**、添加第一个文档仓库、首次启动验证、主题、WSL/Linux/macOS/Windows |
| [配置参考](./guide/configuration.md)                  | 配置文件位置与优先级、v0.8.0 全部字段/默认值（含 `server.workbenchPath`、网关默认 `0.0.0.0:80`、控制 `127.0.0.1:3001`；`docs` 仅 `ignore`/`maxFileBytes`）、Docker 配置入口、环境变量、TLS、从旧版升级、修改配置流程   |
| [反向代理与路由](./guide/proxy.md)                    | 通用路由字段、匹配优先级、轮询、健康检查、SSE/WS、请求头、错误码、SSRF 白名单；**网关工作台 `/devdock/`、根门户、保留前缀、手动 `/gitea`（含 Docker upstream `http://gitea:3000`）**                                   |
| [文档库、索引与搜索](./guide/search.md)               | 仓库卡片/任意深度文件夹树、扫描规则、frontmatter/分类、**数学公式（KaTeX：`$...$`/`$$...$$`、MathML、安全/索引）**、相对链接与资源、增量索引（无 watcher）、FTS5 trigram 与 LIKE 回退、`docs stats` 新结构             |
| [GitHub / Gitea 文档仓库导入](./guide/docs-import.md) | 仓库化文档来源：`docs discover/add/list/sync/remove`（纯控制 API）、候选发现与自动选择、`doc_repos`、`repos/<name>/<folder>`、错误码、同步失败处理、私有仓库服务端凭据                                                 |
| [故障排查](./guide/troubleshooting.md)                | 端口/80 权限、域名/防火墙、工作台 401/403/令牌、保留前缀、根门户被覆盖、Gitea `/gitea` 502/ROOT_URL、**Docker 部署/Gitea 裸页/旧 Gitea 迁移**、代理错误码、Web/主题/数学公式、索引/搜索、旧配置迁移、日志、重置清理    |
| [安全边界](./guide/security.md)                       | 威胁模型、token/TLS/CORS、Markdown 清洗、**数学公式 KaTeX 信任边界**、SSRF、本机限制、仓库导入 Git 凭据（服务端）、**Docker 部署安全（.env/配置/数据、Gitea SSH/管理员、ROOT_URL）**、明确不做范围                     |

## 示例文档库

[docs/sample/](./sample/README.md) 是一套可直接阅读的中文示例库（13 篇 Markdown）：

- 科研项目：`research/`（项目进度、参考文献、IDEA、实验记录）
- 课程笔记：`course/`（本科两篇 + 研究生一篇，含中文文件名）
- 文献库：`literature/`（Attention、RAG 文献卡片与卡片模板）
- 图书章节：`book/`（DDIA、D2L、统计学习方法阅读笔记）
- 本地资源：`assets/` 下两张安全 SVG（含一个中文文件名，用于验证路径编码）

示例文档包含 GFM 表格、任务列表、代码块、引用、相对 `.md` 互链与本地图片；所有示例日期为 2026 年，frontmatter 字段为 `title` / `tags` / `date` / `category` / `description`。

> **v0.4.0 起示例文件不会自动被索引**：sciwork 文档来源只有 GitHub / Gitea 仓库。要查看示例库被索引后的效果，请将包含这些 Markdown 的仓库推送到 GitHub/Gitea，再通过 Web「添加仓库」或 `pnpm sciwork docs add <url> --path <folder>` 导入（例如 folder 指向 `docs/sample`）。

快速自检：

```bash
node scripts/check-docs.mjs          # 检查 frontmatter、相对链接、图片与四类覆盖
node scripts/check-docs.mjs --verbose
```

> 该脚本是轻量静态检查（不依赖第三方包）；真正的 YAML 校验、渲染、清洗与索引由 `@devdock/core` 及真实运行验证。

## 常用入口

- 首次使用：从 [安装与快速开始](./guide/installation.md) 开始，或直接阅读 [README 的快速开始](../README.md#快速开始3-步)
- 添加第一个文档仓库：[GitHub / Gitea 文档仓库导入](./guide/docs-import.md)；先 `pnpm sciwork serve --daemon`，再 `docs discover/add`
- 只想写文档/了解索引与搜索：看 [文档库、索引与搜索](./guide/search.md) 与 [示例库导览](./sample/README.md)
- 网关/工作台/门户有问题：看 [proxy.md](./guide/proxy.md) 与 [故障排查](./guide/troubleshooting.md)；v0.7.0 默认网关 `0.0.0.0:80`、工作台 `/devdock/`、根 `/` 门户
- **Docker 部署（推荐 / 可选，v0.8.0）**：看 [README Docker 章节](../README.md#docker-部署推荐--可选v080) 与 [`dockers/README.md`](../dockers/README.md)（sciwork + Gitea、手动 `/gitea` 路由、`ROOT_URL`、旧 Gitea 迁移）
- Web 顶栏右侧可切换三态主题（浅色 / 深色 / 跟随系统）；排错见 [主题切换 / 深色模式不生效](./guide/troubleshooting.md#主题切换--深色模式不生效)
- 从 v0.6.x 升级（网关默认 80/workbenchPath/API 令牌/工作台）：看 [配置参考 §7.1](./guide/configuration.md#71-从-v06x-升级) 与 [故障排查：从 v0.6 升级](./guide/troubleshooting.md#从-v06-升级--网关工作台)
- 从 v0.3 升级（`docs.roots`/`docs.watch`/`index --watch` 移除）：看 [配置参考 §7.2](./guide/configuration.md#72-从-v0456-的历史变更配置侧) 与 [故障排查：从 v0.3 升级](./guide/troubleshooting.md#从-v03-升级--v04-文档仓库化)
- 从 v0.2.x（含 Docker/Gitea 部署）升级：看 [配置参考 §7.3](./guide/configuration.md#73-从-v02x-升级) 与 [故障排查：Docker 移除](./guide/troubleshooting.md#从-v02-升级--docker-移除)
- 想了解安全边界：看 [security.md](./guide/security.md)

## 说明

- **v0.8.0 CLI 更名 sciwork + Docker 部署**：CLI 命令现为 **`sciwork`**（根脚本 `pnpm sciwork`；原 `devdock` 命令不再提供；`DEVDOCK_*`、`~/.config/devdock`、`~/.devdock`、`/devdock`、`@devdock/*`、`devdock.db/pid/theme` 等技术标识保留，旧配置/数据无需迁移）。新增可选 Docker Compose 部署：`dockers/`（Dockerfile/compose.yaml/.env.example/config/data/README）+ `pnpm run deploy-docker.mjs`（脚本 `scripts/deploy-docker.mjs`；`init`/`up`/`down`/`restart`/`logs`/`ps`/`help`）；`sciwork` + `gitea`（`gitea/gitea:1.26`），配置/数据绑定在 `dockers/`；**不自动创建路由**，手动 `/gitea` 路由（`--strip-prefix`、upstream `http://gitea:3000`）；Gitea `ROOT_URL=${SCIWORK_PUBLIC_URL}/gitea/`；默认网关 80、控制 `127.0.0.1:3001`、Gitea HTTP 3000/SSH 2223；不含 act_runner；Node/CLI 部署仍保留。
- **v0.7.0 网关化部署 / 网关工作台**：新配置默认网关 `0.0.0.0:80`、控制 API `127.0.0.1:3001`（仅本机）、工作台 `/devdock`；根 `/` 为导航门户；`/devdock/` 去前缀代理到控制端（同一 Web 构建，`<base href="/devdock/">`）。`init --yes` 自动生成 32 字符 `apiToken` 并只打印一次；配置后本机直连 Web 与工作台都需右上角「API 令牌」；未配置时网关 `/devdock/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`；`open` 默认打开工作台；`routes` 不能占用 `/devdock` 子树（`ROUTE_PREFIX_RESERVED`；`/`、`/devdock-extra` 允许）；**除内置工作台/门户（不在路由表）外不自动创建任何路由**，Gitea 手动 `routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000`；已有配置显式值保留（旧 `127.0.0.1:8080` 不强制改）；服务器部署 `http://<域名>/devdock/`（80 省略端口）。
- **v0.6.1 仅手动刷新**：Web 取消所有自动轮询；`/`「刷新仓库」（repos+stats）、`/index`「刷新统计」、`/routes`「刷新」、顶栏 API 状态 pill（点击）才重取；`refetchOnWindowFocus/reconnect=false`、无 `setInterval`/`refetchInterval`；首屏加载、搜索 250ms 防抖、mutation 后 invalidate 保留；**服务端健康探测仍按 `intervalMs`**（Web 仅显示点击后的快照）。v0.6.1 无新依赖、无视觉重设计。
- **v0.6.0 配色与界面重构**：Atom One Light / One Dark 配色（light `#fafafa`/dark `#21252b`，accent `#4078f2`/`#61afef`）；Gitea 式简洁平面风格（去渐变/光晕/glass/深色侧栏；light 侧栏 `#fff`）；主题切换器只显示「浅色 / 深色 / 系统」（可见界面无“主题”文字，aria 组名仍为“主题模式”）；meta `#fafafa`/`#282c34`；仓库详情桌面端文件夹树移到**右侧**（≤1024px 折叠）；v0.6.0 已做 36 张 light/dark/移动/Modal 截图 QA。
- **v0.5.0 数学公式渲染**：支持行内 `$...$` 与块级 `$$...$$`（KaTeX 0.16.47 HTML + MathML；CSS/字体本地打包、无 CDN）；货币金额/未闭合/代码块中的 `$` 不解析；原始 HTML `<math>` 仍被清洗、KaTeX 输出在 sanitize 后以占位符注入（`trust:false`）；搜索/摘要、标题/TOC 保留 TeX 源。示例：`course/graduate/凸优化笔记.md`。
- **v0.4.0 文档仓库卡片化**：文档来源仅 GitHub / Gitea 仓库；**一卡 = 一个「仓库 + 所选文件夹」**（同一仓库不同 folder 可多卡，如 `docs` 与 `CR-2026-001/docs`）；卡片保留 docs 根内任意深度文件夹树；Web 首页仓库卡片、添加仓库 Modal（自动发现/自动选择/手动 folder）、仓库详情文件夹树；`docs discover/add/list/sync/remove` 全部通过控制 API（先 `serve`）；服务端克隆到 `<dataDir>/repos/<name>/<folder>` 并登记 `doc_repos`；无本地文档目录、`docs.roots`/`docs.watch`、`index --watch`、`source.json`/sidecar。
- **v0.3.0 移除 Docker 编排**：CLI 不再提供 `up/down/restart/logs`、`gitea.*`/`runner.*` 配置、自动 `gitea` 路由、Web `/services` 页面或 `/api/v1/docker/*` 接口。**v0.8.0 起另提供可选 Docker Compose 部署**（`dockers/` + `scripts/deploy-docker.mjs`，sciwork + Gitea，手动路由）；Node/CLI 部署仍不需要 Docker；Gitea 仍可作为外部仓库来源或自建 upstream。
- 旧 v0.2 的 `gitea`/`runner` 与 v0.3 的 `docs.roots`/`docs.watch` 会被自动忽略（`init --yes` 重写后移除）；旧 Docker 容器/卷/数据与旧本地文档目录不在 sciwork 管理范围，请自行评估处理。
- 用户指南共 7 篇；示例库 13 篇 + 2 张 SVG；文档自检结果以 `node scripts/check-docs.mjs` 实际输出为准。
