# sciwork

> **本地文档坞**：GitHub / Gitea 仓库文档库 + 中文全文搜索 + 通用热更新反向代理 + Web 管理台。

sciwork 面向个人与小团队的本地知识库场景：从 GitHub / Gitea 仓库选择文档文件夹，由本机 server 克隆并索引成可搜索、可互链的文档库；用通用动态路由把本地多个服务统一到 `localhost` 网关；控制 API/Web 在 `3001`。数据、检出副本与索引都留在自己的机器上。

> **项目与 CLI 更名说明**：项目由 **devdock** 更名为 **sciwork**（仓库：`chongze-han/sciwork`）。**CLI 命令现为 `sciwork`**（原 `devdock` 命令不再提供）：根脚本 `pnpm sciwork`，子命令如 `sciwork init` / `serve` / `status` / `routes` / `docs` / `index` / `open` / `doctor`；旧文档中的 `pnpm devdock` 均为历史写法。为兼容已有配置与数据，`@devdock/*` 包名、`DEVDOCK_*` 环境变量、`~/.config/devdock` / `~/.devdock`、`/devdock` 工作台路径、`devdock.db`/`devdock.pid`/`devdock.theme`/`devdock-server` 等**技术标识保留不变**，旧配置/数据无需迁移；产品显示名称、Web/门户品牌、`APP_NAME` 与仓库名已是 sciwork。

> **v0.8.0 CLI 更名 sciwork + Docker 部署**：CLI 命令由 `devdock` 正式更名为 **`sciwork`**（`pnpm sciwork`、`sciwork <子命令>`；原 `devdock` 命令不再提供；`DEVDOCK_*`、`~/.config/devdock`、`~/.devdock`、`/devdock` 工作台路径等**技术标识兼容保留**，旧配置/数据无需迁移）。新增可选的 **Docker Compose 部署**（`dockers/` + `pnpm run deploy-docker.mjs`，脚本位于 `scripts/deploy-docker.mjs`）：`sciwork` + `gitea` 两服务、数据/配置绑定在 `dockers/` 下；**不自动创建任何路由**，需手动添加 `/gitea` 路由（`--strip-prefix`、upstream `http://gitea:3000`）；Gitea `ROOT_URL` 固定带 `/gitea/`。详见 [Docker 部署（推荐 / 可选）](#docker-部署推荐--可选v080)。
>
> **v0.7.0 服务器部署 / 网关工作台**：新配置默认 **网关 `0.0.0.0:80`**、控制 API `127.0.0.1:3001`（仅本机）、工作台 `server.workbenchPath=/devdock`；根路径 `/` 是**网关导航门户**，工作台在 `http://localhost/devdock/`（服务器部署用 `http://<域名>/devdock/`，80 省略端口）。`init --yes` 默认自动生成 32 字符 API 令牌并**只打印一次**；配置后本机直连 Web 与网关工作台都需在右上角「API 令牌」填入（CLI 自动读配置）；`open` 默认打开工作台；`routes add` 禁止占用 `/devdock` 子树（保留前缀，`/` 与 `/devdock-extra` 可用）；**除内置工作台/门户（不在路由表）外不会自动创建任何用户路由**（Gitea 手动 `routes add`）。**已有配置显式值保留**（旧 `127.0.0.1:8080` 等不会被强制改）。
>
> **v0.6.1 仅手动刷新（取消 Web 自动轮询）**：Web 端不再有任何自动刷新/轮询：`/`「刷新仓库」（同时重取 repos+stats）、`/index`「刷新统计」、`/routes`「刷新」、顶栏 **API 状态 pill 改为可点击按钮**（重取 `/api/v1/health`）都只在首次加载或点击时更新；`QueryClient` 关闭 `refetchOnWindowFocus`/`refetchOnReconnect`，`apps/web/src` 无 `setInterval`/`refetchInterval`。搜索 250ms 防抖与操作成功后的 `invalidateQueries` 刷新保留。**服务端 `ProxyRegistry` 仍按 `healthCheck.intervalMs` 周期探测 upstream**，Web 仅在你点击刷新后取最新快照。
>
> **v0.6.0 配色与界面重构**：改用 **Atom One Light / One Dark** 配色（light 背景 `#fafafa` / dark `#21252b`，强调色 `#4078f2` / `#61afef`）与 **Gitea 式简洁平面风格**（去渐变/光晕/glass/深色侧栏；浅色侧栏 `#fff`、深色 `#21252b`）；主题切换器只显示「**浅色 / 深色 / 系统**」（可见界面不再显示“主题”文字，无障碍组名仍为“主题模式”）；仓库详情桌面端把文件夹树移到**右侧**（`全局左栏 | 内容 | 右侧树`，≤1024px 折叠）；meta 主题色 `#fafafa` / `#282c34`。
>
> **v0.5.0 新增数学公式渲染**：支持行内 `$...$` 与块级 `$$...$$`（含多行/单行/带空格；段落中的 `$$...$$` 同样 display），由 KaTeX 0.16.47 生成 HTML + MathML；CSS/字体本地打包、无 CDN；货币金额/未闭合/代码块中的 `$` 不误解；原始 HTML 的 `<math>` 仍被清洗，KaTeX 输出在 sanitize 后以占位符注入（`trust:false`）。标题/TOC/搜索保留 TeX 源（详见下文「数学公式」）。
>
> **v0.4.0 文档来源改为仓库化**：文档来源**仅支持 GitHub / Gitea 仓库**中的文件夹，由服务端克隆到 `<dataDir>/repos/<name>/<folder>` 并登记 `doc_repos`；**不再索引本地 Markdown 目录**，配置不再有 `docs.roots` / `docs.watch`，`init` 不再询问/创建本地文档目录；`docs` 命令全部通过控制 API（需先 `serve`），新增 `docs discover` / `docs remove`，`docs sync` 不再使用 `source.json`，`index --watch` 已移除。详见 [从 v0.3 升级](#从-v03-升级到-v040)。

> **v0.3.0 变更**：不再编排 Docker / Gitea / act_runner。`up` / `down` / `restart` / `logs` 命令、Gitea/runner/管理员/token/Postgres 配置与自动 `gitea` 路由均已移除。详见 [从 v0.2.x 升级](#从-v02x-升级到-v030)。

**文档入口**：[用户指南](docs/README.md) · [示例文档库](docs/sample/README.md) · [配置参考](docs/guide/configuration.md) · [反向代理](docs/guide/proxy.md) · [搜索](docs/guide/search.md) · [GitHub/Gitea 导入](docs/guide/docs-import.md) · [故障排查](docs/guide/troubleshooting.md) · [安全边界](docs/guide/security.md)

## 目录

- [功能简介](#功能简介)
- [架构与目录](#架构与目录)
- [前置条件](#前置条件)
- [快速开始（3 步）](#快速开始3-步)
- [Docker 部署（推荐 / 可选，v0.8.0）](#docker-部署推荐--可选v080)
- [服务器与域名部署（v0.7.0）](#服务器与域名部署v070)
- [命令参考](#命令参考)
- [配置参考](#配置参考)
- [数据目录与数据库](#数据目录与数据库)
- [文档库与搜索](#文档库与搜索)
- [GitHub / Gitea 文档仓库导入](#github--gitea-文档仓库导入)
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

- **仓库化文档来源**：`sciwork docs add <url>`（或 Web「添加仓库」）从 GitHub / Gitea 选择仓库内文件夹；服务端用 git 克隆并只检出所选文件夹到 `<dataDir>/repos/<name>/<folder>`，登记 `doc_repos` 并索引。不再读取本地文档目录，也不依赖 `docs.roots` 配置。
- **仓库卡片与文件夹树**：**一张卡片 = 一个导入的「仓库 + 所选文件夹」**（例如根 `docs` 与 `CR-2026-001/docs` 可各成一张卡；同一仓库可多次 `docs add` 选不同 folder → 多张卡）。卡片保留该 docs 根内**任意深度**的文件夹层级：`DocRepoView.folders` 树含 `name/parent/docCount/directDocs`，`rootDocs` 为顶层直接文档数；`docs` ID 为 `<name>/<docs 根内相对路径>`。
- **frontmatter 与自动分类**：`title` / `tags` / `date` / `category` / `description`；`category` 支持中英文别名并按路径推断为 `research`、`course`、`literature`、`book`、`other` 五类（仓库内文件夹路径）。
- **安全的 GFM 渲染**：表格、删除线、任务列表、代码高亮（highlight.js）、标题锚点与 TOC；`details/summary` 等白名单 HTML；服务端 `sanitize-html` 严格清洗，默认屏蔽脚本/样式/iframe/事件属性/危险协议。
- **数学公式（v0.5.0，KaTeX）**：行内 `$...$`、块级 `$$...$$`（多行/单行/带空格；段落中的 `$$...$$` 也按 display 渲染）；生成 KaTeX HTML + MathML（`katex-mathml`/`katex-html`）；货币金额/未闭合/转义 `\$`/code span 与围栏代码块中的 `$` 不解析；不支持的 TeX 命令显示红色错误文本不影响其它内容；CSS/字体本地打包无 CDN；搜索/摘要与标题/TOC 均保留 **TeX 源**。详见下文「数学公式（KaTeX，v0.5.0）」。
- **相对链接与本地图片重写**：相对 `.md` 链接 → 站内 `/docs/<id>`（保留 hash/query）；相对资源 → `/api/v1/assets/<id>`；越出仓库文件夹自动失效，支持中文/空格路径；资源接口做 `realpath` 越界检查与白名单扩展名限制，SVG 加沙箱 CSP。
- **中文全文搜索**：SQLite FTS5 **trigram**；查询词按空白拆分、全部 ≥3 字符走 FTS，BM25 字段权重 **标题 8 / 标签 4 / 路径 2 / 正文 1**；任一短词（如两字中文）回退 LIKE（最多扫描 5000 行）；结果带安全高亮摘要（只允许 `<mark>`）。
- **增量索引**：`mtime+size` 快速跳过 → 内容 `sha256` 比对；另有 inode `ctime` 安全网；错误隔离并可在 `/index` 或仓库详情查看；`docs sync` 由服务端 fetch+reset 后重索引，`docs remove` 清理该仓库文档/错误/检出目录。
- **GitHub / Gitea 仓库导入**：`docs discover` 发现候选 docs 文件夹；`docs add` 添加（自动选唯一/推荐候选，或 `--path` 指定）；`docs list` 查看；`docs sync` 同步更新；`docs remove` 移除。详见 [导入指南](docs/guide/docs-import.md)。

### Web 管理台与主题

- **仓库卡片首页 `/`**：默认展示**仓库卡片**（一卡 = 一个 `doc_repos` 项）：provider/owner/repo、所选 folder、ref、文档/文件夹/标签统计、顶层文件夹预览、同步/移除/打开详情；不再一个 md 一个卡片。空态提示仅支持 GitHub/Gitea，并提供「添加仓库」按钮与 CLI 示例。搜索框**非空**才切换到文档级结果（带仓库 badge、`<mark>` snippet）；清空恢复卡片。
- **添加仓库 Modal**：输入仓库 URL、可选 ref/title →「自动发现目录」→ 候选单选（推荐 badge）/「由服务端自动选择」/「手动输入文件夹」→ 提交（POST `/api/v1/docs/repos`）；含 loading、错误提示（`REPO_FOLDER_REQUIRED` 时把 `details.candidates` 变成可选候选重试）、重复 409 提示。
- **仓库详情 `/repos/:name`**：桌面端布局 **全局左侧栏 | 主内容 | 右侧文件夹树**（`.repo-sidebar`，sticky，236px；DOM 顺序 `toggle → repo-content → repo-sidebar`；grid `minmax(0,1fr) 236px`，hero 横跨整行）：右侧任意深度文件夹树（展开/折叠、根目录、计数、active）；主内容面包屑、当前目录直接子文件夹 tiles（auto-fill `minmax(205px,1fr)`；1440 4 列、1280/1024 3 列、320/390 1 列）与直接文档行（compact doc-row，非大卡片）、分页/空态/404/非法 folder；**≤1024px 单列**，文件夹树折叠为内容上方 toggle，打开后在内容下方；文档详情 `/docs/*` 保留「返回仓库」与右 TOC。同步/移除按钮带确认与查询失效刷新；`/index` 不再有 watcher/roots，显示仓库来源列表 + 统计/重建；`/routes` 路由管理保留；320–1440 无横向溢出。
- **三态主题（v0.2.0 引入；v0.6.0 配色重构）**：顶栏右侧三段控件：**浅色 / 深色 / 系统**（桌面显示文字、≤1120px/移动端仅图标；**可见界面不显示“主题”文字**；无障碍组 `role="group" aria-label="主题模式"`、按钮 `aria-label="浅色模式/深色模式/跟随系统"`、`aria-pressed`；支持键盘 `←`/`→`、Home/End、Enter/Space）。默认 `system`：首次访问跟随 `prefers-color-scheme`，OS 切换实时响应；选浅色/深色后固定，不再受 OS 影响；偏好写入 `localStorage['devdock.theme']`（`light` / `dark` / `system`），跨标签页 `storage` 同步；非法或不可用存储回退 `system`；清除站点数据恢复跟随系统。
- **首屏防闪烁与主题色**：`apps/web/public/theme-boot.js`（外部静态脚本，无内联脚本、无外部请求）在 `<head>` 中、样式与主脚本之前同步设置 `html[data-theme]`、`html[data-theme-preference]`、`color-scheme` 与 `<meta name="theme-color">`（**浅色 `#fafafa` / 深色 `#282c34`**；`index.html` 默认 `#fafafa`）；无 JS 回退浅色。
- **深色适配**：`apps/web/src/theme.css` 重写 Atom One Dark tokens，`styles.css` 基础层系统性换色；覆盖侧栏、顶栏、卡片、表单、弹窗、路由、仓库详情、文档 Markdown（表格、引用、行内代码、代码块、hljs tokens、`mark` 高亮、任务列表、图片）、移动导航、滚动条；KaTeX 继承 `currentColor`。

### 配色与界面（v0.6.0）

- **Atom One Light / One Dark**：v0.6.0 重写 `theme.css` 的 159 个 tokens 并对 `styles.css` 基础层系统性换色；旧 teal/navy 在源码与 dist 中 0 命中，计算样式审计 `oldColors=0 / gradients=0 / backdrops=0`。关键色值：

  | 角色                         | One Light                                | One Dark                          |
  | ---------------------------- | ---------------------------------------- | --------------------------------- |
  | `--bg` / `--surface`         | `#fafafa` / `#ffffff`                    | `#21252b` / `#282c34`             |
  | `--text` / `--text-strong`   | `#383a42` / `#202124`                    | `#abb2bf` / `#d7dae0`             |
  | `--accent` / `--border`      | `#4078f2` / `#e5e5e6`                    | `#61afef` / `#3e4451`             |
  | 次要底/悬停；muted/soft 文本 | `#f5f5f6`/`#f0f0f1`；`#696c77`/`#a0a1a7` | `#2c313a`；`#7f848e`/`#5c6370`    |
  | success / warning / danger   | `#50a14f` / `#c18401` / `#e45649`        | `#98c379` / `#e5c07b` / `#e06c75` |
  | purple / cyan / orange       | `#a626a4` / `#0184bc` / `#986801`        | `#c678dd` / `#56b6c2` / `#d19a66` |
  | 代码底 / selection           | `#f6f6f7` / `#d7d4f0`                    | `#21252b` / `#3e4451`             |

- **代码高亮（hljs）**：keyword `#a626a4`/`#c678dd`、string `#50a14f`/`#98c379`、number `#986801`/`#d19a66`、title `#4078f2`/`#61afef`、comment `#a0a1a7`/`#5c6370`（light/dark）；主按钮 light `#4078f2` + 白字、dark `#61afef` + 深字（`#1e2228` 系）。
- **Gitea 式简洁平面风格**：去掉装饰性 hero 渐变/光晕、`sidebar-glow`、深色侧栏渐变、glass `backdrop-filter`、大阴影/重圆角；**light 下侧栏为 `#fff`（不再深色侧栏）**、dark 为 `#21252b` + 1px 右边框；顶栏 56px、无 blur/大阴影、1px 底边；导航项 36px/6px 圆角/active 蓝色淡 tint + 2px 左条；卡片/按钮/输入 6px、badge/chip 4px、轻 tint；flat 白卡/深色卡 + 细边框；路由 gateway 由 navy 渐变改扁平卡；index 统计/FTS/错误卡统一；Modal backdrop light `rgba(31,35,40,.35)` / dark `rgba(10,12,16,.65)`、surface + 1px 边 + 轻 shadow。
- **仓库详情右树**：桌面端 `全局左栏 | 主内容 | 右侧文件夹树`；树在 `.repo-sidebar`（sticky，236px），DOM 顺序 `toggle → repo-content → repo-sidebar`；≤1024px 单列并把树折叠为内容上方 toggle（打开后在内容下方）；320–1440 无横向溢出；首页/仓库/文档/路由/索引/所有 Modal 统一新主题，KaTeX 数学块仍可横向滚动。
- **主题控件与无障碍**：可见三段 **浅色 / 深色 / 系统**（不显示“主题”文字；≤1120px/窄屏仅图标）；`role="group" aria-label="主题模式"`、按钮 `aria-label` 浅色模式/深色模式/跟随系统、`aria-pressed`、键盘 `←`/`→`/Home/End/Enter/Space`保留；持久化/跨标签/首屏防闪烁保留（meta`#fafafa`/`#282c34`）。
- **无外部资源 / 无新依赖**：无外部字体、图标或图片库（系统字体 + 现有 Icon；favicon 换 One 蓝）；KaTeX CSS/字体仍本地打包；无 CDN/外链；v0.6.0 未新增 npm 依赖。

### 刷新策略（v0.6.1：仅手动刷新）

Web 端已**取消所有自动刷新/轮询**：首次进入/路由挂载仍正常加载数据；**停留页面期间不会自动更新**。刷新入口：

| 位置               | 刷新入口                  | 刷新内容                                                                         |
| ------------------ | ------------------------- | -------------------------------------------------------------------------------- |
| `/` 文档库         | **「刷新仓库」**          | 同时 `refetch` 仓库列表（`/docs/repos`）与统计（`/docs/stats`）                  |
| `/index` 索引      | **「刷新统计」**          | 仅重取 `/docs/stats`；重建索引成功仍 `invalidateQueries` 相关查询                |
| `/routes` 路由     | **「刷新」**              | 重取 `/api/v1/proxy/routes`（含健康状态/延迟/最后检查时间）                      |
| 顶栏 API 状态 pill | **点击 pill**（现为按钮） | 重取 `/api/v1/health`；tooltip 说明点击刷新、不自动轮询；无 spinner 变更行为正常 |

- **机制**：移除 `useHealth` 30s、`useProxyRoutes` 5s、Docs/Index 的 `useDocStats` 30s/5s 等 `refetchInterval`；`useDocStats`/`useDocRepos` 不再接受 interval 参数；`QueryClient` 设置 `refetchOnWindowFocus:false` + `refetchOnReconnect:false`；`apps/web/src` 无 `setInterval`/`refetchInterval`。`/routes`、`/index` 页面文案已改（“不自动轮询：仅在页面加载或点击「刷新统计」时更新”“健康状态在点击「刷新」后更新”“仅在点击「刷新」后更新（不会自动轮询）”）；全局不再出现“每 5 秒/每 30 秒自动刷新”。
- **仍会触发的加载/刷新（用户操作）**：首屏/路由挂载加载；搜索输入 **250ms 防抖** 后按输入搜索；添加/同步/移除仓库、增删改路由、重建索引等 mutation 成功后 `invalidateQueries` 自动刷新相关查询。
- **服务端与 UI 的区别**：网关 `ProxyRegistry` **仍按每条路由的 `healthCheck.intervalMs` 周期探测 upstream**，并在 `GET /api/v1/proxy/routes` / CLI `routes list` 返回最新快照；Web `/routes` 只在你点击「刷新」（或首次加载）时读取该快照，所以 `lastCheckedAt` 可能在两次点击之间变化，而页面数值保持不变直到你刷新。索引/搜索服务端没有后台定时任务（除用户触发 `docs add/sync/remove`、`index`、重建索引）。
- **测试**：新增 `apps/web/tests/manual-refresh.test.tsx` **5 用例**（fake timers 前进 120s 后 health/routes/repos/stats 请求数保持 4；显式 refetch 后变 8；`/`「刷新仓库」repos+stats 1→2；`/index`「刷新统计」stats 1→2；`/routes`「刷新」routes 1→2；点击 API 状态 pill health 1→2）。Web **18 files / 165 tests**，40 个主题测试保留。
- v0.6.1 仅行为/文案改动，**无新依赖、无视觉重设计**；v0.6.0 的 36 张截图仍代表当前配色/布局。

### 动态反向代理与网关

- **host + prefix 路由**：`host` 只写主机名（忽略端口），精确 host 优先，其次最长路径段前缀；`stripPrefix` 可选；CRUD 后**热生效**。路由是**通用**的：把本地 dev server、自己的 Gitea、容器服务等任意 HTTP/WS 上游挂到网关即可（不自动创建 Gitea 路由）。
- **多 upstream 轮询 + 健康检查**：同一路由 1–8 个 upstream；跳过不健康目标；连续失败/连续成功阈值状态机（`unknown → healthy ↔ unhealthy`）；`removeUnhealthy` 可关闭。
- **SSE 与 WebSocket**：不缓冲的流式转发（SSE 收到响应头后取消空闲超时）；WS 走独立的 `upgrade` 处理，同一套匹配/健康/SSRF 策略，透传子协议。
- **请求头卫生**：`x-request-id` 校验/透传/回显；`X-Forwarded-For/Proto/Host`；剥离逐跳头；路由自定义头禁止覆盖保留头。
- **请求体上限**：`Content-Length` 与 chunked 流双重检查，超限 413；请求体不解析、不缓冲。
- **SSRF 防护**：默认只允许本机/内网/`localhost`/`*.localhost`；默认拒绝公网、链路本地（含云元数据 `169.254.169.254`）、CGNAT 等；`security.allowedUpstreamHosts` 可追加精确主机名、`*.suffix`、IP、CIDR（`ipaddr.js`）。
- **统一错误信封**：`{error:{code,message,details?,requestId}}`；`NO_ROUTE` 404、`UPSTREAM_NOT_ALLOWED` 403、`NO_HEALTHY_UPSTREAM` 503、`BAD_GATEWAY` 502、`GATEWAY_TIMEOUT` 504、`PAYLOAD_TOO_LARGE` 413、`INVALID_PATH` 400。
- **内置工作台与导航门户（v0.7.0）**：网关根路径 `/` 在**没有根路由**时渲染导航门户（列出工作台与启用路由/健康状态）；工作台在 `server.workbenchPath`（默认 `/devdock`），经网关去前缀代理到控制端口（`/devdock` 308→`/devdock/`；`/devdock/theme-boot.js` 等静态资源与 `/devdock/api/*` 走同一入口）；无前缀的 `/devdock/api/*` 在配置 `apiToken` 时需令牌（`/health` 免 token），未配置令牌时经网关的工作台 API 被拒绝（仅静态资源/health 可用）。`routes` 的 `prefix` 不能占用 workbenchPath 及其子树；服务端工作台/门户不计入 `proxy_routes`。
- **API 令牌与服务器部署**：`init --yes` 在无 `DEVDOCK_API_TOKEN` 且无现有 token 时自动生成 32 字符（192-bit）令牌并写入 `server.apiToken`，**仅 stdout 打印一次**；`DEVDOCK_API_TOKEN` 有值时 init 也会写入 0600 配置（运行时 env 仍覆盖；若不想持久化 env secret 可留意/事后调整配置）。配置后所有管理 API（含 assets）需 `x-api-token`/Bearer，**本机直连与网关工作台都一样**；Web 右上角「API 令牌」填入；`/health` 与 `/devdock/api/v1/health` 免 token；未配置 token 时经网关 `/devdock/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`。`DEVDOCK_WORKBENCH_PATH` 可覆盖工作台路径（如 `/console`）。

### CLI、管理台与服务端

- **CLI（`sciwork`）**：`init`、`serve [--daemon|--stop]`、`status [--json]`、`routes list|add|remove`、`docs discover|add|list|sync|remove`、`index [--json]`、`open [web]`、`doctor [--json]`、`help` / `version`。`open` 默认打开网关工作台 URL（`http://localhost/devdock/`；`0.0.0.0→localhost`、80 省略端口；`DEVDOCK_NO_OPEN=1` 仅打印该 URL），不再默认打开 3001 控制台；已移除 `up` / `down` / `restart` / `logs`、`index --watch`；`open gitea` 报用法错（rc=2）——请用 `routes add` 把 Gitea 挂到网关。
- **控制 API（Fastify 5）**：`/api/v1/*` 覆盖文档、文档仓库、搜索、路由；Swagger UI 在 `/api/docs`；统一错误信封、requestId、CORS、helmet、日志脱敏。
- **Web 管理台（React 19 + Vite 6）**：`/` 文档库、`/docs/*` 详情、`/repos/:name` 仓库详情、`/routes` 路由、`/index` 索引；中文响应式界面，无外部字体/网络依赖；支持浅色 / 深色 / 跟随系统三态主题（见上文）。
- **本地优先与安全默认**：控制 API/Web 默认只监听 `127.0.0.1:3001`（仅本机）；**网关默认 `0.0.0.0:80`**（服务器可直接部署）；根路径 `/` 为导航门户，`/devdock/` 为工作台。`apiToken` 默认由 `init` 自动生成；配置后除 `/health` 外的管理 API（含 assets、docs repos）都需 token（本机直连与网关工作台均如此；Web 自动带 token，图片用带 token 的 fetch→blob 渲染）。**网关上的用户路由仍无认证**；工作台/门户默认对网络可见，请按需加防火墙/TLS/前置认证。支持手工 TLS（非 ACME）；`config.yaml` 为 `0600`。

### 从 v0.3 升级到 v0.4.0

- **文档来源改为仓库化**：不再支持本地 Markdown 目录；配置中的 `docs.roots` / `docs.watch` 被自动剥离，只保留 `docs.ignore` / `docs.maxFileBytes`；`init` 不再询问/创建本地文档目录。旧本地文档不再被索引（`docs/sample` 仅为示例文件，需作为仓库导入或另行使用）。
- **`docs` 命令改为纯控制 API 客户端**：必须先运行 `sciwork serve --daemon`（或前台 `serve`）；离线时约 0.9s 预检后给出中文提示并 rc=1，不写配置/不碰 DB。新增 `docs discover`、`docs remove`；不再有 `--name` / `--no-index` / 旧 `--path` 语义（`--path` 现在是仓库内文件夹 folder）；`docs sync` 不再读写 `source.json`；服务端克隆到 `<dataDir>/repos/<name>/<folder>` 并登记 `doc_repos`。
- **`index --watch` 已移除**（unknown option，rc=1）；`index` 只重建 DB 中 `doc_repos` 的索引；`docs sync` 负责更新仓库内容（无自动定期同步）。
- **`status` 的 docs 数据**：`repos:[{name,title,docCount}]`，不再有 `roots`/`watching`；`docs` 命令/DB `doc_repos` 变更由服务端加载。
- **旧配置兼容**：v0.2 顶层 `gitea`/`runner` 与 v0.3 的 `docs.roots`/`docs.watch` 都会被 core loader 忽略；`init --yes` 检测到后会提示并移除，其它字段保留；其它未知键仍报错；坏配置会 warning 并按全新初始化处理。DB 自动 migration v2 只新增 `doc_repos`（`docs`/`docs_fts`/`proxy_routes` 等既有表保留）；旧本地 roots 下的索引不会迁移；旧 v0.3 CLI 导入的 sidecar 仓库不会自动注册为卡片，需重新 `docs add`（或 Web 添加）；旧 Docker 容器/卷/旧本地文档目录不在管理范围。

### 从 v0.6.x 升级到 v0.7.0

- **新默认仅用于新配置**：控制 API `127.0.0.1:3001`；网关 `0.0.0.0:80`；`server.workbenchPath=/devdock`。**已有配置的显式值保留**：旧配置里的 `gatewayHost: 127.0.0.1` / `gatewayPort: 8080` 不会被强制改；`open`/`status` 按实际配置生成 URL（如 `http://localhost:8080/devdock/`）。想采用 80/0.0.0.0 默认值，可编辑配置或重新 `init`。
- **新增 `server.workbenchPath`**（默认 `/devdock`；非根、以 `/` 开头、无尾斜杠、无 `..`/`?`/`#`；环境变量 `DEVDOCK_WORKBENCH_PATH`）。根路径 `/` 在无根路由时为导航门户；`/devdock/` 内置工作台代理到控制 API；路由 `prefix` 不能占用 workbenchPath 及其子树（`ROUTE_PREFIX_RESERVED`；`/`、`/devdock-extra` 可用）。
- **API 令牌**：`init --yes` 在无 `DEVDOCK_API_TOKEN` 且无现有 `apiToken` 时自动生成 32 字符令牌并**只打印一次**；已有 token/env 优先且保留；交互向导默认询问“是否为工作台生成 API 令牌”（默认是）。配置后本机直连 Web 与网关工作台都需在右上角「API 令牌」填入；未配置时经网关 `/devdock/api/*` 只能访问 health/静态资源，本机控制台直连仍可用。
- **`open` 默认打开网关工作台**（不再是 3001 控制台）；`status` 输出控制/门户/工作台 URL 与 `apiTokenConfigured`；`doctor` 新增 API 令牌检查（未配置仅 warn、不影响退出码）。
- **除内置工作台/门户（不在路由表）外不会自动创建任何用户路由**（v0.3.0 起；v0.7.0 仍如此）：Gitea 请手动 `sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 或 Web `/routes` 添加。`DEVDOCK_GITEA_*`/`DEVDOCK_COMPOSE_PROJECT` 仍无效。

### 从 v0.2.x 升级到 v0.3.0

- 移除 Docker / Gitea / act_runner / Postgres 部署：`up`/`down`/`restart`/`logs`、`gitea.*`/`runner.*` 配置、管理员/runner token、自动 `gitea` 路由、Web `/services`、`/api/v1/docker/*`、根 `Dockerfile` 等不再存在（**v0.8.0 起另以可选 `dockers/` + `scripts/deploy-docker.mjs` 提供 Docker Compose 部署**，见 [Docker 部署](#docker-部署推荐--可选v080)）；`open gitea` 报用法错（rc=2）。
- `init` 不再检查/创建 Docker 容器，只处理本地配置/DB/Web/daemon；旧配置里的 `gitea`/`runner` 段在加载时忽略、`init --yes` 重写后移除（其它未知键仍报错）；`DEVDOCK_GITEA_*`/`DEVDOCK_COMPOSE_PROJECT` 无效。
- Gitea 等请自行部署并用通用 `routes add` 接入；`docs add` 导入 Gitea/GitHub 仓库继续支持。旧 Docker 容器/卷/数据不自动清理，请自行评估。详见 [故障排查：Docker 移除](docs/guide/troubleshooting.md#从-v02-升级--docker-移除) 与 CHANGELOG。

## 架构与目录

### 架构图

```mermaid
flowchart LR
  subgraph Clients["客户端"]
    Web["Web 管理台"]
    CLI["sciwork CLI"]
    Ext["curl / 浏览器 / WebSocket 客户端"]
  end

  subgraph Server["sciwork server（本机 Node.js 进程）"]
    API["控制 API + 静态 Web<br/>127.0.0.1:3001"]
    GW["反向代理网关<br/>0.0.0.0:80<br/>/ 导航门户 · /devdock/ 工作台"]
    REPOS["RepoManager<br/>docs discover/add/sync/remove"]
    IDX["DocIndexer"]
    SEARCH["SearchService"]
    REG["ProxyRegistry / 健康检查"]
  end

  subgraph Local["本地数据与来源"]
    REMOTE["GitHub / Gitea 仓库"]
    CHECKOUT["<dataDir>/repos/<name>/<folder>"]
    DB[("SQLite devdock.db<br/>docs · docs_fts · doc_repos · proxy_routes · index_errors · meta")]
    FS["~/.devdock<br/>logs · pid"]
  end

  Web -->|"/devdock/ 或直连 3001"| API
  CLI -->|"routes/index/status + docs（均优先 API）"| API
  CLI -.->|"API 不可达时直连 DB（仅 routes/index 等）"| DB
  API --> REPOS
  REPOS -->|"git sparse clone / fetch+reset"| REMOTE
  REPOS --> CHECKOUT
  CHECKOUT --> IDX
  IDX --> DB
  SEARCH --> DB
  REG --> DB
  API --> IDX
  API --> SEARCH
  API --> REG
  API --> FS
  Ext --> GW
  GW -->|"根路径 /（无根路由时）"| PORTAL["导航门户"]
  GW -->|"/devdock/ 去前缀 → 控制端口"| API
  GW -.->|"匹配 / 健康选择 / SSRF 校验"| REG
  GW -->|"HTTP / SSE / WS"| UPS["本地 upstream 服务（含你自己的 Gitea 等）"]
```

> README 中的 Mermaid 图在 GitHub / Gitea 等支持 Mermaid 的查看器中渲染；sciwork 自身的 Markdown 渲染只做代码高亮，不执行 Mermaid。

数据流简述：

1. **文档仓库**：`docs add`（API）→ 服务端 `git clone --sparse` + sparse-checkout 只检出所选文件夹到 `<dataDir>/repos/<name>/<folder>`，写入 `doc_repos` → `DocIndexer` 扫描该文件夹 → 渲染并写入 `docs`（SQLite 触发器同步 `docs_fts`）。`docs sync` 由服务端 fetch+reset 后重索引；`docs remove` 清理文档/错误/检出/登记。
2. **搜索**：`SearchService` 在 `docs` / `docs_fts` 上执行 FTS5 或 LIKE 回退，SQL 分页，生成安全 snippet。
3. **代理**：路由保存在 `proxy_routes`；`ProxyRegistry` 维护健康状态；网关每次请求解析 host+path → 选健康 upstream → SSRF 校验 → 转发；CRUD 后 `refresh()` 立即生效。
4. **CLI**：`routes`、`index`、`status`、`docs` 优先通过运行中的控制 API；API 不可达时，`routes` 可直连 SQLite 回退，`index` 可用本地 DocIndexer 按 DB `doc_repos` 回退；**`docs` 子命令没有离线回退**（必须启动 serve）；`serve` 管理本机 server 进程，不涉及容器。

### 实际目录

```text
.
├─ apps/
│  ├─ cli/                 # `sciwork` 命令：init/serve/status/routes/docs/index/open/doctor（commander + @clack/prompts；tsup 构建）
│  ├─ server/              # Fastify 5 控制 API + 网关 + WS + 静态 Web（tsup 构建）
│  │  └─ src/{server.ts,app.ts,routes.ts,config/,features/{docs,repos,search,proxy},gateway/,middlewares/,lib/,types/}
│  └─ web/                 # React 19 + Vite 6 + React Router 7 + TanStack Query 5
│     ├─ public/theme-boot.js  # 首屏三态主题引导（外部静态脚本）
│     └─ src/{pages/{docs-page,doc-detail-page,repo-detail-page,routes-page,index-page,not-found-page}.tsx,components/,api/,hooks/,lib/,theme.css,styles.css,...}
├─ packages/
│  ├─ core/                # 领域与基础设施（不依赖 Fastify/React）
│  │  ├─ src/config/       # 配置加载/校验/保存/路径解析（兼容 v0.2 gitea/runner、v0.3 docs.roots/watch）
│  │  ├─ src/db/           # better-sqlite3 + Drizzle 表、程序化迁移、FTS5
│  │  ├─ src/repos/        # 文档仓库发现、克隆/同步、doc_repos 管理与索引编排
│  │  ├─ src/markdown/     # frontmatter、渲染、链接重写、安全清洗、资源校验
│  │  ├─ src/indexing/     # 扫描仓库检出目录、增量索引（无本地 watch）
│  │  ├─ src/search/       # FTS5 trigram + LIKE 回退
│  │  ├─ src/proxy/        # SSRF 策略、健康检查、ProxyRegistry 路由解析、路径安全
│  │  └─ src/errors/       # AppError 体系
│  └─ shared/              # 纯契约：zod schema、DTO、常量、纯函数（不导入 Node 内置）
├─ dockers/                # 可选 Docker Compose 部署：Dockerfile、compose.yaml、.env.example、config/、data/、README.md
├─ docs/
│  ├─ README.md            # 文档索引（用户指南 + 示例库）
│  ├─ guide/               # installation / configuration / proxy / search / docs-import / troubleshooting / security（7 篇）
│  └─ sample/              # 13 篇中文示例文档 + assets/ 两张安全 SVG（示例文件，不自动索引；需作为仓库导入）
├─ scripts/check-docs.mjs  # 零依赖文档自检（frontmatter/链接/图片/四类覆盖）
├─ scripts/deploy-docker.mjs # 可选 Docker 部署脚本（init/up/down/restart/logs/ps/help）
├─ tests/e2e/smoke.mjs     # 对已启动实例的黑盒 smoke 测试（无 Docker）
├─ .env.example            # 服务端与 CLI 环境变量示例
├─ package.json / pnpm-workspace.yaml / pnpm-lock.yaml
├─ tsconfig.base.json / eslint.config.js / .prettierrc / .editorconfig
└─ .gitignore              # 忽略 node_modules、dist、.env、.devdock 等
```

构建产物：`apps/web/dist`（静态站点，由 server 托管）、`apps/server/dist/server.js`、`apps/cli/dist/index.js`；`packages/*` 由 server/cli 的 tsup 打进 bundle（`noExternal: [/^@devdock\//]`）。**v0.8.0 的可选 Docker 部署**位于 `dockers/`（`Dockerfile`、`compose.yaml`、`.env.example`、`config/`、`data/`、`README.md`）与 `scripts/deploy-docker.mjs`；历史 `docs/guide/docker.md` / `engineering-contract.md` 仍不存在；CLI 无 `up`/`down`/`restart`/`logs`，也不在运行时编排容器。

## 前置条件

| 依赖        | 要求                               | 说明                                                                                                                               |
| ----------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Node.js     | **≥ 20，推荐 22 LTS**              | `package.json` 的 `engines.node` 为 `>=20`；tsup 目标 `node20`。请使用 WSL/Linux/macOS 的 Node；不要把 Windows 侧 Node 与 WSL 混用 |
| pnpm        | **≥ 9**（仓库锁定 `pnpm@12.30.1`） | 根 `packageManager: pnpm@12.30.1`；建议 corepack 或安装同版本                                                                      |
| git（可选） | 建议 ≥ 2.25                        | 仅 `docs add/sync`（服务端克隆/同步仓库）需要；缺失时 `doctor` 仅警告，不影响文档浏览/搜索/代理                                    |
| 浏览器      | 现代浏览器                         | 访问网关工作台 `http://localhost/devdock/`（导航门户 `http://localhost/`；本机直连 `http://127.0.0.1:3001/`；端口 80 默认）        |

- **Node/CLI 方式不需要 Docker**。本机运行不需要 Docker；sciwork 运行时也不管理容器。**v0.8.0 另提供可选的 Docker Compose 部署**（`dockers/` + `scripts/deploy-docker.mjs`，含 sciwork + Gitea，见 [Docker 部署](#docker-部署推荐--可选v080)）；不用 Docker 时，Gitea 等请自行部署，通过 `routes add` 接入、`docs add` 导入。
- **WSL2（Windows 推荐）**：在 WSL 里装 Node/pnpm（git 按需），命令都在 WSL shell 中执行；Windows 只用浏览器访问。路径与 `/mnt/c` 注意事项见 [安装指南](docs/guide/installation.md#windows--wsl-路径注意事项)。
- **Linux**：原生支持；后台服务用 `pnpm sciwork serve --daemon`（不提供 systemd 单元/开机自启）。
- **macOS**：Homebrew Node 22 即可。
- **Windows 原生**：Node/pnpm 可在 PowerShell 运行，但仓库脚本/文档按 POSIX 编写，推荐统一用 WSL。
- 若 `better-sqlite3` 没有匹配的预编译二进制，`pnpm install` 会走源码编译，需要 `python3`、`make`、`g++`（Linux/WSL 可用 `sudo apt-get install -y python3 make g++`）。
- 参考开发环境（仅参考）：WSL2 + Node 26.15.1、pnpm 12.30.1；请以 `node -v`、`pnpm -v` 为准。推荐基线仍是 Node 22 LTS + pnpm 12。

### 默认端口与入口（v0.7.0）

| 用途                   | 默认                                         | 说明                                                                                                      |
| ---------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 控制 API / Web（直连） | `127.0.0.1:3001`                             | 仅本机/内部；不是对外入口；不要直接暴露                                                                   |
| 网关                   | `0.0.0.0:80`                                 | 服务器可直接部署；本机用 `localhost`（80 省略端口）；80 需 root/capability，冲突时 init 建议/沿用空闲端口 |
| 导航门户               | `http://<域名>/`（本机 `http://localhost/`） | 网关根路径；无匹配根路由时显示；根路由（host 或 prefix `/`）可覆盖                                        |
| 内置工作台             | `http://<域名>/devdock/`                     | 同一 Web 构建；`/devdock` → 308 `/devdock/`；自定义 `server.workbenchPath` 时随之变化                     |
| 用户路由（示例 Gitea） | `/gitea` → 常见 `127.0.0.1:3000`             | **手动** `routes add`；Gitea 端口由你自管（示例，不是 sciwork 端口）                                      |
| 其它服务               | 用户自定                                     | 通过 `routes add` 接入                                                                                    |
| HTTPS（可选）          | 443                                          | 建议 Caddy/Nginx 前置 → 网关（或 `server.tls`）；未默认启用证书                                           |
| Vite 开发服务器        | `5173`                                       | 仅开发（`pnpm dev:web`）                                                                                  |

**已有配置保留显式值**：旧 `gatewayHost: 127.0.0.1` / `gatewayPort: 8080` 不会被强制改；新配置才默认 `0.0.0.0:80` + `/devdock`。`DEVDOCK_GATEWAY_HOST`/`DEVDOCK_GATEWAY_PORT`/`DEVDOCK_WORKBENCH_PATH` 可覆盖。

## 快速开始（3 步）

在仓库根目录的 Linux/WSL/macOS shell 中：

```bash
# ① 安装依赖（首次需要下载/编译 better-sqlite3 等原生模块）
pnpm install

# ② 初始化：写配置 → 初始化 DB → 可选构建 Web → 启动控制台/网关
#    交互向导；脚本/CI 可用 pnpm sciwork init --yes
pnpm sciwork init

# ③ 打开网关工作台（根路径 / 是导航门户）
#    http://localhost/devdock/   （导航门户：http://localhost/；本机直连控制台：http://127.0.0.1:3001/）
```

`pnpm sciwork init` 做什么（v0.8.0；Node/CLI 方式无需 Docker）：

1. 检查 Node.js ≥ 20；git 可用性只做提示（服务端 `docs add/sync` 需要；缺失不阻塞初始化）；
2. 交互向导：数据目录（默认 `~/.devdock`）→ 控制台/网关端口（默认控制 `3001`、网关 `0.0.0.0:80`；冲突时建议空闲端口，已运行的本项目服务沿用）→ **是否为工作台生成 API 令牌**（clack confirm，默认是）→ 是否启动服务（默认是）；**不再询问/创建本地文档目录**；
3. `--yes` 使用默认答案：`dataDir=$DEVDOCK_DATA_DIR` 或 `~/.devdock`、控制端口 3001、网关 `0.0.0.0:80`、工作台路径 `/devdock`、`start=true`；**API 令牌**：`DEVDOCK_API_TOKEN` 有值则用 env；否则已有配置 `apiToken` 保留；否则自动生成 32 字符（24 random bytes base64url，192-bit）写入 `server.apiToken`，**新生成的 token 只在 CLI stdout 打印一次**（提示立即保存并用于 Web 右上角「API 令牌」）；env/现有 token 不打印完整值；非 TTY 环境不带 `--yes` 会报错（退出码 2）；
4. 以 0600 写入 `~/.config/devdock/config.yaml`（`version` / `dataDir` / `docs{ignore,maxFileBytes}` / `server`（含 `workbenchPath`、`apiToken` 如生成/已有） / `gateway` / `security`；**不写 docs.roots / docs.watch / gitea / runner / 管理员 / 自动路由**）；
5. 初始化 SQLite；若 `apps/web/dist/index.html` 缺失，自动尝试 `pnpm --filter @devdock/web build`（失败只警告；`DEVDOCK_SKIP_WEB_BUILD=1` 可跳过）；
6. 后台启动 server（`serve --daemon`，默认最多等待健康检查 120 秒；`DEVDOCK_SERVE_TIMEOUT_MS` 可调），等待 `/api/v1/health` 就绪；
7. 打印三组地址：**本机控制台直连** `http://127.0.0.1:<controlPort>/`、**导航门户** `http://localhost/`（自定义网关端口时 `http://localhost:<gatewayPort>/`）、**网关工作台** `http://localhost/devdock/`（自定义 `workbenchPath`/端口时相应变化；服务器部署把 `localhost` 换成域名）——并说明「根路径 `/` 为导航门户；**除内置工作台/门户（不在路由表）外不会自动创建任何用户路由**，Gitea 等服务请手动 `sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 或 Web `/routes` 添加」；同时提示用 Web「添加仓库」或 `sciwork docs add <url>` 添加 GitHub / Gitea 文档仓库；
8. 若检测到旧配置中的 `gitea` / `runner` / `docs.roots` / `docs.watch`：提示并忽略，保存后移除（其余字段与数据保留）；坏配置会 warning 并按全新初始化处理。

`--yes` 默认值：数据目录 `$DEVDOCK_DATA_DIR` 或 `~/.devdock`；控制 `3001` / 网关 `0.0.0.0:80`；工作台 `/devdock`；`start=true`。常用环境变量：`DEVDOCK_DATA_DIR`、`DEVDOCK_HOST`/`DEVDOCK_PORT`、`DEVDOCK_GATEWAY_HOST`/`DEVDOCK_GATEWAY_PORT`、`DEVDOCK_WORKBENCH_PATH`、`DEVDOCK_API_TOKEN`、`DEVDOCK_CONFIG`、`DEVDOCK_SERVE_TIMEOUT_MS`、`DEVDOCK_SERVER_MODE`、`DEVDOCK_SKIP_WEB_BUILD`、`DEVDOCK_DEBUG`、`DEVDOCK_NO_OPEN`。`DEVDOCK_GITEA_*`、`DEVDOCK_COMPOSE_PROJECT` 仍忽略。

> **本地/端口说明**：网关默认 `0.0.0.0:80` 便于服务器直接部署；本机访问用 `http://localhost/`（80 省略端口）。若 80 被占用/无权限或只想本机使用，可 `init` 交互选择其它端口，或设 `DEVDOCK_GATEWAY_HOST=127.0.0.1 DEVDOCK_GATEWAY_PORT=18480`（之后 URL 为 `http://localhost:18480/devdock/`）。**已有配置保留显式值**：旧配置的 `gatewayHost: 127.0.0.1`/`gatewayPort: 8080` 不会被强制改。
>
> **API 令牌**：`init --yes` 默认自动生成并只打印一次；配置后本机直连 Web 与网关工作台都要在右上角「API 令牌」填入（或 `DEVDOCK_API_TOKEN`）；CLI 自动读取配置中的 token。交互向导选“否”时不写 `apiToken` 并警告：经网关 `/devdock/` 的工作台 API 会被拒绝（仅静态资源/health 可用），本机控制台直连在未配置令牌时可用；可之后设置 `server.apiToken` 或 `DEVDOCK_API_TOKEN`。若已有 token 会保留（不打印完整值）；更换可删除配置值后重新 `init`/编辑配置/改 env。
>
> 失败时：预检（非法端口/非法 `DEVDOCK_WORKBENCH_PATH`、非 TTY 无 `--yes` 等）不会写文件；若在写配置之后的 Web 构建或 daemon 启动阶段失败，`config.yaml`、DB 与可能已启动的 daemon 会保留，CLI 会打印清理提示；修复后重跑 `init --yes` 是幂等的。

**首次启动后还没有文档**：v0.8.0 仍只支持仓库来源，`docs/sample` 只是示例文件。请用 Web「添加仓库」或命令行添加一个 GitHub / Gitea 文档仓库：

```bash
# 先看仓库有哪些 docs 候选文件夹（推荐项带 ★）
pnpm sciwork docs discover https://github.com/owner/repo

# 添加（省略 --path 时自动选唯一/推荐 docs；多候选会用 --path 指定）
pnpm sciwork docs add https://github.com/owner/repo --path docs
# 之后
pnpm sciwork docs list
pnpm sciwork status
```

验证服务（`TOKEN` 为 `init` 输出的 API 令牌；`/api/v1/health` 免 token；管理 API 在配置 token 后需带）：

```bash
TOKEN='<init 输出的 API 令牌>'                       # 或直接 export DEVDOCK_API_TOKEN=...
curl -s http://127.0.0.1:3001/api/v1/health          # → {"status":"ok","name":"sciwork","version":"0.8.0",...}（免 token）
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/stats
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/repos
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/proxy/routes
curl -s -o /dev/null -w 'portal=%{http_code}\n' http://localhost/             # 导航门户
curl -s -o /dev/null -w 'workbench=%{http_code}\n' http://localhost/devdock/ # 网关工作台
curl -s -H "x-api-token: $TOKEN" http://localhost/devdock/api/v1/docs/stats  # 经网关工作台 API
pnpm sciwork status
```

浏览器打开 **网关工作台** `http://localhost/devdock/`（或导航门户 `http://localhost/` 后进入；本机直连 `http://127.0.0.1:3001/` 也可）：首次需在右上角「API 令牌」填入 `init` 输出的令牌；进入后在首页/仓库区点击「添加仓库」（输入 GitHub / Gitea 仓库 URL，选择候选文件夹），或使用上面的 CLI。根路径 `/` 是导航门户，**除内置工作台/门户（不在路由表）外不会自动创建任何用户路由**——Gitea 请手动 `pnpm sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 或 Web `/routes` 添加。`/routes` 管理代理路由、`/index` 查看索引状态。顶栏右侧三段控件：**浅色 / 深色 / 系统**（不显示“主题”文字；无障碍组名仍为“主题模式”；默认跟随系统，偏好保存在本机浏览器；详见 [故障排查 FAQ](docs/guide/troubleshooting.md#主题切换--深色模式不生效)）。Web 页面不会自动轮询：`/` 点「刷新仓库」、`/index` 点「刷新统计」、`/routes` 点「刷新」、顶栏 API 状态 pill 可点击刷新 `/api/v1/health`；详见下文 [刷新策略](#刷新策略v061仅手动刷新)。若 `/` 返回 404 JSON「Web 前端尚未构建」，执行 `pnpm build`（或 `pnpm --filter @devdock/web build`）后重启/刷新。

停止与再次启动：

```bash
pnpm sciwork serve --stop        # 停止 init 启动的后台 server（前台 serve 也写 pid，同样可被 stop）
pnpm sciwork serve --daemon      # 再次后台启动（已在运行则直接成功返回）
pnpm sciwork serve               # 前台运行；Ctrl+C 退出
```

更多： [安装与快速开始](docs/guide/installation.md)

## Docker 部署（推荐 / 可选，v0.8.0）

> 适合想一条命令在服务器上同时运行 **sciwork + Gitea** 的场景；本机 Node/CLI 部署（快速开始）仍完整保留。Docker 部署是**可选**方案，只增加部署文件/脚本，不改业务逻辑；CLI 仍**没有** `up`/`down`/`restart`/`logs` 命令（容器操作由 `pnpm run deploy-docker.mjs` / `docker compose` 负责）。**不会自动创建任何用户路由**（除内置工作台/门户）。

### `dockers/` 目录与脚本

| 路径                                         | 作用                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `dockers/Dockerfile`                         | 多阶段构建 `sciwork:local` 镜像                                                                                                       |
| `dockers/compose.yaml`                       | `sciwork` 服务 + `gitea` 服务（`gitea/gitea:1.26`）                                                                                   |
| `dockers/.env.example`                       | 端口/公开地址/环境变量示例（`init` 生成 `dockers/.env`）                                                                              |
| `dockers/config/sciwork.yaml`                | 运行时配置（`init` 生成，0600；含 API token）                                                                                         |
| `dockers/data/sciwork`、`dockers/data/gitea` | 持久化数据（bind mount，脚本/`.gitignore` 管理）                                                                                      |
| `dockers/README.md`                          | 完整 Docker 部署、迁移与排错说明（**以该文件为准**）                                                                                  |
| `scripts/deploy-docker.mjs`                  | Node 部署脚本（通过 `pnpm run deploy-docker.mjs` 运行）：`init` / `up`（默认）/ `down` / `restart` / `logs [service]` / `ps` / `help` |

```bash
# 1) 幂等初始化：dockers/.env（若缺，从 .env.example 复制）、目录、0600 配置与 32 字符 API token（仅首次显示一次，立即保存）
pnpm run deploy-docker.mjs init
# 2) 构建并启动 sciwork + gitea，等待 sciwork/网关健康；不自动创建路由，打印手动命令
pnpm run deploy-docker.mjs up      # 默认动作；缺少配置时会先自动 init；不带子命令的 `pnpm run deploy-docker.mjs` 等价于 up
# 其他：down（停止并移除容器，不加 -v，保留 dockers/data 数据与配置）/ restart / logs [service] / ps / help
```

- **容器内配置**：`dockers/config/sciwork.yaml` 由 `init` 生成（0600；`dataDir: /data`；`server.host: 0.0.0.0` + `server.port` 便于 compose 端口映射、`apiToken` 已生成/必需、`gatewayHost: 0.0.0.0`、`gatewayPort: 80`、`workbenchPath: /devdock`）；compose 只把控制端口发布到宿主 `127.0.0.1`（不对外）。`init` 在 root 下会把 `dockers/data/gitea` chown 为 `1000:1000`（Gitea 容器用户）；非 root 需按提示手工 chown。
- **端口/变量（`dockers/.env`）**：`SCIWORK_HTTP_PORT`（默认 80，网关 `host:${SCIWORK_HTTP_PORT} → 容器 80`）；控制 API 仅绑定 `127.0.0.1:${SCIWORK_CONTROL_PORT:-3001}`（须与 `dockers/config/sciwork.yaml` 的 `server.port` 一致，`init` 会按此生成）；`GITEA_HTTP_PORT`（默认 3000，绑 `127.0.0.1`）、`GITEA_SSH_PORT`（默认 2223）、`GITEA_SSH_BIND`（默认 `127.0.0.1`；外网 SSH 克隆需改 `0.0.0.0`）；`GITEA_DISABLE_REGISTRATION`（默认 `true`，首次安装向导仍可建管理员）；可选 `SCIWORK_NODE_IMAGE`（默认 `node:22-alpine`；可改 `node:22-bookworm-slim`）、`COMPOSE_PROJECT_NAME`（默认 `sciwork`）、`DEVDOCK_API_TOKEN`（仅首次生成 config 时用；不写入 `.env`）。80 端口/防火墙/HTTPS 与 `服务器与域名部署` 一节同理。
- **`.env` 公开地址必须与实际访问一致**：`.env.example` 默认 `SCIWORK_PUBLIC_URL=http://47.95.1.184`、`SCIWORK_PUBLIC_HOST=47.95.1.184`；用域名/HTTPS 时改成 `https://henize.icu` / `henize.icu`。compose 为 Gitea 设置 `ROOT_URL=${SCIWORK_PUBLIC_URL}/gitea/`、`DOMAIN`/`SSH_DOMAIN=${SCIWORK_PUBLIC_HOST}`——**`/gitea/` 很关键**（否则 Gitea 生成裸 `/assets` 链接会 404/页面无功能）。
- **手动添加 `/gitea` 路由（不自动）**：`init`/`up` 不会创建路由；在宿主机执行（`up` 结束也会打印该命令）：

  ```bash
  DEVDOCK_CONFIG=dockers/config/sciwork.yaml pnpm sciwork routes add \
    --name gitea --prefix /gitea --strip-prefix \
    --upstream http://gitea:3000 --health-path /api/healthz
  ```

  也可在 Web `/devdock/routes` 添加（upstream 填 `http://gitea:3000`；sciwork 容器内可解析 compose 服务名 `gitea`）。

- **Gitea 首次安装**：手动加路由后访问 `http://<Public>/gitea/` 完成安装向导（数据库选 SQLite，数据在 `/data` → `dockers/data/gitea`）；compose 已配好 `ROOT_URL`/`DOMAIN`，无需再按旧 `docker run` 方式手改。
- **从旧 `docker run` Gitea 迁移**：先停旧容器释放 3000/2223 → 把旧容器 `/data`（或原卷）复制到 `dockers/data/gitea` → `chown -R 1000:1000 dockers/data/gitea` → 用本 compose 启动（已设正确 `ROOT_URL`/`DOMAIN`）。**先备份旧卷/数据，别直接覆盖已有数据**；旧外部卷可保留作回滚。
- **域名 / HTTPS / ICP 现实提示**：`henize.icu` 根域名当前无 A/AAAA，`www.henize.icu` → `47.95.1.184` 被阿里云 ICP 403 拦截；**Docker Compose 不会解决 DNS/备案**。在域名解析+备案+反代/证书可用前，先用 `http://47.95.1.184`（或本机地址）；就绪后再改 `SCIWORK_PUBLIC_URL` 为 `https://henize.icu` 并重建/重启 Gitea 容器。
- **不包含 act_runner**（此前已移除/不维护）；Docker 部署不新增业务逻辑、不自动创建路由。完整说明与旧数据迁移见 [`dockers/README.md`](dockers/README.md)。

## 服务器与域名部署（v0.7.0）

1. **DNS**：把域名 A/AAAA 指向服务器；确认服务器公网 IP/防火墙。
2. **放行端口**：只放行需要的端口（通常 80/443；SSH 按你的运维策略）。**控制 API `127.0.0.1:3001` 不直接暴露**；对外入口是网关 `0.0.0.0:80`。若 80 需 root/CAP_NET_BIND_SERVICE：用系统 capability（如 `setcap cap_net_bind_service=+ep` 给 node）、systemd 绑定或前置代理转发到非 80 端口；`init` 遇到冲突会建议/沿用空闲端口（不会静默替换）。
3. **HTTPS（建议）**：用 Caddy/Nginx 在 443 终止 TLS 并反代到 `127.0.0.1:80`（网关），或直接配置 `server.tls`（默认端口仍按 `server.gatewayPort`，可设 443）。不要只把控制 API 3001 暴露到公网。
   ```caddyfile
   # Caddy 示例：整站经网关（门户 /、工作台 /devdock/、用户路由 /gitea/ 等）
   example.com {
       reverse_proxy 127.0.0.1:80
   }
   ```
4. **访问**：`https://example.com/` 是导航门户；`https://example.com/devdock/` 是工作台（首次在右上角「API 令牌」填入 `init` 输出的 token）；`https://example.com/gitea/` 等你手动添加的路由。
5. **Gitea 示例（手动，不会自动创建）**：Gitea 由你部署，常见监听 `127.0.0.1:3000`；让 Gitea 的 `ROOT_URL` 与外部访问地址一致（如 `ROOT_URL=https://example.com/gitea/`），再添加路由（Gitea 1.26 在 ROOT_URL 带子路径时 HTTP 路由仍在自身根路径，需 `--strip-prefix`；健康路径是 upstream 自身路径）：
   ```bash
   pnpm sciwork routes add --name gitea --prefix /gitea --strip-prefix \
     --upstream http://127.0.0.1:3000 --health-path /api/healthz
   ```
   若 Gitea 的 ROOT_URL 是独立域名/根路径，按实际改为 host 或 `/` 路由。**SSH/克隆地址**：Gitea 的 Web/克隆 URL 会带你的 `ROOT_URL` 前缀（如 `https://example.com/gitea/owner/repo.git`）；SSH 地址/端口由 Gitea 自身配置并在防火墙放行；sciwork 只代理 HTTP/WS，不代理 git SSH。
6. **安全**：网关默认 `0.0.0.0:80` 对网络可见；**用户路由（含你挂的 Gitea/其它服务）没有 sciwork 认证**——由各服务自身认证负责；工作台/管理 API 有 `apiToken`；门户公开但只显示服务名称/前缀/host/健康摘要（不展示 upstream URL）。请用防火墙/安全组限制来源，并优先全站 HTTPS。

## 命令参考

所有 CLI 命令通过根脚本 `pnpm sciwork <command>` 运行（等价于 `tsx apps/cli/src/index.ts`，无需全局安装）；也可以 `pnpm build` 后运行 `node apps/cli/dist/index.js`。`--help` 可查看每个命令的完整参数。

**启动速度**：`node apps/cli/dist/index.js --help` / `--version` 采用懒加载 + 代码分割，冷启动约 **0.25 秒**；`pnpm sciwork --help`（tsx 源码模式）约 1 秒级；重命令在 WSL `/mnt/c` 上冷启动仍可能 **5–13 秒**（含 tsx/依赖加载），这是加载耗时而非挂起；命令输出后会 flush 并显式退出。

**全局选项**（可放在命令前或后，含 `routes` / `docs` 子命令）：

```bash
pnpm sciwork --config /path/to/config.yaml status
pnpm sciwork status --config /path/to/config.yaml
```

**退出码**：`0` 成功；`1` 运行失败（API/SSRF 拒绝/未找到/端口冲突/仓库错误等，以及 commander 的命令行解析错误/未知命令/未知选项）；`2` 业务用法/参数错误（非 TTY 运行 `init` 且无 `--yes`、非法 target/参数、`serve --daemon` 与 `--stop` 同时使用、`open gitea` 等已移除目标、非法 `DEVDOCK_SERVE_TIMEOUT_MS` 等）；`130` 用户取消向导（Ctrl+C）。错误写 stderr；`--json` 时 stdout 只输出 JSON、提示信息走 stderr。`DEVDOCK_DEBUG=1` 显示错误堆栈。

> 已移除：`up`、`down`、`restart`、`logs`（unknown command，rc=1）；`index --watch`（unknown option，rc=1）；`open gitea`（用法错，rc=2）；旧 `docs add --name / --no-index` 以及 `docs sync` 的 `source.json` 行为。

### CLI 命令

| 命令                                                                                                                                                                                                        | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init [--yes]`                                                                                                                                                                                              | 初始化向导（无 Docker）：Node 检查 → 数据目录 → 控制台/网关端口（默认控制 `3001`、网关 `0.0.0.0:80`；冲突建议空闲端口）→ **是否为工作台生成 API 令牌**（confirm 默认是）→ 是否启动；不询问/创建本地文档目录。`--yes`：数据目录 `$DEVDOCK_DATA_DIR`/`~/.devdock`、端口 3001/80、`/devdock`、`start=true`；无 `DEVDOCK_API_TOKEN` 且无现有 token 时自动生成 **32 字符** apiToken 并**仅 stdout 打印一次**（env/已有 token 保留且不打印完整值）；写 0600 配置（仅新结构，无 gitea/runner/docs.roots/自动路由）；启动后提示 Web/CLI 添加仓库与手动 `routes add` 示例；旧配置段自动剥离 |
| `serve [--daemon] [--stop]`                                                                                                                                                                                 | 启动控制 API + 网关（托管 Web/工作台/门户）。默认前台；`--daemon` 后台启动并写 `<dataDir>/devdock.pid`、日志到 `<dataDir>/logs/server.log`，等待健康检查默认 **120 秒**（`DEVDOCK_SERVE_TIMEOUT_MS` 可调）；输出本机控制台直连 / 导航门户 / 网关工作台 URL；已在运行则提示并成功返回；`--stop` 停止由 pid 文件管理的 server（前台 `serve` 也写 pid，可被 stop；不影响数据与配置）。`DEVDOCK_SERVER_MODE=auto\|source\|dist` 可强制源码/构建产物                                                                                                                                    |
| `status [--json]`                                                                                                                                                                                           | 显示控制 API（本机直连）、导航门户、网关工作台、API 令牌（已配置（不显示）/未配置）、文档索引统计（`repos:[{name,title,docCount}]` 等）、代理路由（含“内置工作台 /devdock/ 不在路由表；根 / 为门户；Gitea 等手动 routes add，不会自动创建”）与配置/数据目录。API 离线时中文提示并 **rc=1**；`--json` 形状见下（`apiTokenConfigured` 仅布尔，不输出 token）                                                                                                                                                                                                                         |
| `routes list [--json]`                                                                                                                                                                                      | 列出**用户**通用路由（服务运行时含实时健康快照；未运行时从本地 DB 读取）。非 JSON 会额外提示“内置工作台：/devdock/（不在路由表中）；根路径 / 为网关导航门户；Gitea 等服务请手动 routes add，不会自动创建”；`--json` items 仍只含用户路由                                                                                                                                                                                                                                                                                                                                           |
| `routes add --name <name> [--prefix <prefix>] [--host <host>] --upstream <url>... [--strip-prefix] [--no-health-check] [--no-remove-unhealthy] [--header "Name: value"]... [--health-path <path>] [--json]` | 新增路由；`--prefix` 不能占用 `server.workbenchPath` 及其子树（默认 `/devdock`、`/devdock/`、`/devdock/x` → 中文错误 **rc=1**，不写 DB/不发 API；API 400 `ROUTE_PREFIX_RESERVED` 同样映射）；`/`（根路由/host 路由）与 `/devdock-extra` 允许；自定义 workbenchPath（如 `/console`）则 `/console` 子树保留而 `/devdock` 可作普通路由。`--upstream` 可重复；`--prefix` 默认 `/`；`--header` 可重复；`--health-path` 默认 `/`；写入后热生效（API 可达时）                                                                                                                             |
| `routes remove <id\|name> [--json]`                                                                                                                                                                         | 按 ID 或名称删除路由；同样优先走 API 热生效                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `docs discover <url> [--ref <ref>] [--json]`                                                                                                                                                                | 发现 GitHub / Gitea 仓库中可作为文档来源的候选文件夹（path/标题/Markdown 数/★推荐）；输出推荐与可复制的 `sciwork docs add <url> --path <path>`；无候选 warning（可试 `--ref`/`--path`）rc=0。需服务在线                                                                                                                                                                                                                                                                                                                                                                            |
| `docs add <url> [--path <folder>] [--ref <ref>] [--title <title>] [--json]`                                                                                                                                 | 添加文档仓库：POST `/api/v1/docs/repos`；服务端克隆所选文件夹到 `<dataDir>/repos/<name>/<folder>`、登记 `doc_repos` 并索引。省略 `--path` 自动选唯一/推荐候选；多候选/0 候选 → 400 `REPO_FOLDER_REQUIRED`（CLI 列候选 + `--path` 示例，rc=1）；`--title` ≤80。`--json` 仅裸 `DocRepoView`。需服务在线                                                                                                                                                                                                                                                                              |
| `docs list [--json]`                                                                                                                                                                                        | 列出已添加的文档仓库（名称/标题/来源/文件夹/Ref/文档数/文件夹数/最近同步/同步错误）；`--json` 为 `{items: DocRepoView[]}`。需服务在线                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `docs sync [name] [--json]`                                                                                                                                                                                 | 指定 name 同步单个；省略 name 逐个同步全部（串行，无 syncAll 接口）。`--json` 统一 `{synced:[{name,repo,reindex}], failed:[{name,error}], indexSource:"api"}`；部分失败仍输出汇总但 **rc=1**；服务端失败保留旧 docs 并写入 `syncError`（`docs list` 可见），修复后重试可清除。需服务在线                                                                                                                                                                                                                                                                                           |
| `docs remove <name> [--json]`                                                                                                                                                                               | DELETE `/api/v1/docs/repos/:name`；删除该仓库文档/索引错误/检出目录/`doc_repos` 记录（**不改配置文件**）；无交互确认（与 `routes remove` 一致，脚本先 `docs list --json` 确认）；`--json` `{name,deleted:true,removedDocs}`；不存在 404 `REPO_NOT_FOUND`。需服务在线                                                                                                                                                                                                                                                                                                               |
| `index [--json]`                                                                                                                                                                                            | 重建全部文档仓库索引。API 优先 `POST /api/v1/docs/reindex`；服务未运行时本地 DocIndexer 回退（只读 DB `doc_repos` + `<dataDir>/repos/<name>/<folder>`）；输出 `indexed/unchanged/removed/errors/total/durationMs`；**不再有 `--watch`**                                                                                                                                                                                                                                                                                                                                            |
| `open [web]`                                                                                                                                                                                                | 用系统浏览器打开**网关工作台** URL：`http://<publicHost(gatewayHost)>[:gatewayPort]<workbenchPath>/`（默认 `http://localhost/devdock/`；`0.0.0.0→localhost`、80 省略端口、自定义 workbenchPath/gatewayHost/已有配置生效）；**不再默认打开 3001 控制台**（非 `NO_OPEN` 时会提示本机直连地址）。`DEVDOCK_NO_OPEN=1` 时 stdout 仅打印该工作台 URL；`open web` 同默认；`open gitea` 仍用法错（rc=2）。若提示令牌，请填入右上角「API 令牌」                                                                                                                                             |
| `doctor [--json]`                                                                                                                                                                                           | 环境自检：Node.js / 配置 / 数据目录 / SQLite / git（缺失仅警告）/ Web 静态资源 / 服务端入口 / 控制 API / **API 令牌**（未配置→warn：经网关 `/devdock/` 的工作台 API 被拒、本机直连仍可用，提示 `init --yes` 自动生成/配置/env；已配置 config/env→ok；**不输出 token 值、不改变 ok 判定/退出码**）；无 Docker；只读；有 `fail` 才 rc=1                                                                                                                                                                                                                                              |
| `version` / `--version`                                                                                                                                                                                     | 打印 CLI 版本（从 `apps/cli/package.json` 读取）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

`routes add` 的默认健康检查：`enabled=true`、`path=/`、`intervalMs=15000`、`timeoutMs=3000`、`failThreshold=3`、`recoverThreshold=2`、`removeUnhealthy=true`。`--no-health-check` 等价 `enabled=false`；`--no-remove-unhealthy` 等价 `removeUnhealthy=false`。修改已有路由的完整字段（多 upstream、自定义头、阈值等）推荐 Web `/routes` 页面；CLI 的 `routes add` 也支持常用字段。

### GitHub / Gitea 文档仓库工作流

完整规则、候选发现、错误码与排错见 [GitHub / Gitea 文档导入指南](docs/guide/docs-import.md)。所有 `docs` 命令都是**控制 API 客户端**：先 `pnpm sciwork serve --daemon`；服务未运行时约 0.9s 预检后会提示先启动 serve（rc=1），不写配置/不碰 DB。

```bash
# 0) 发现候选文件夹（只读；不写库）
pnpm sciwork docs discover https://github.com/owner/repo

# 1) 添加：省略 --path 时服务端自动选唯一/推荐 docs；多候选需要 --path
pnpm sciwork docs add https://github.com/owner/repo
pnpm sciwork docs add https://github.com/owner/repo --path docs --title "团队手册"
# cr-research 风格：根 docs 与 CR-2026-001/docs 等子项目 docs 可分别成卡
pnpm sciwork docs add https://github.com/owner/repo --path CR-2026-001/docs
# 示例库：本仓库的 docs/sample 作为一个仓库文件夹导入（或换成你的 Gitea 仓库）
pnpm sciwork docs add https://github.com/chongze-han/sciwork --path docs/sample
pnpm sciwork docs add https://gitea.example.com/owner/repo/src/branch/main/docs --json

# 2) 查看（表格或原始 JSON）
pnpm sciwork docs list
pnpm sciwork docs list --json

# 3) 同步：单个或全部（全量逐个串行；部分失败输出汇总并 rc=1）
pnpm sciwork docs sync handbook
pnpm sciwork docs sync
pnpm sciwork docs sync --json

# 4) 移除（无交互确认；删除索引、检出目录与登记，不改配置文件）
pnpm sciwork docs remove handbook
```

- **链接**：GitHub `https://github.com/<owner>/<repo>[.git]`、`.../tree/<ref>[/<subdir>]`；Gitea `http(s)://<host>[/<前缀>]/<owner>/<repo>[.git]`、`.../src/branch|tag/<ref>[/<subdir>]`。Gitea 是你自行部署/托管的外部服务（v0.3.0 起 sciwork 不部署 Gitea）。
- **流程**：`docs add` 由**服务端**用 git 克隆/检出（CLI 不再本地 clone、不写 config、不读写 DB）；成功后 name 由服务端生成（`repo`/`repo-folder` 等，冲突时加后缀；可在 `docs list` 查看）；`--path` 是仓库内文件夹（API 字段 `folder`）；`--title` 仅展示标题。
- **候选**：`docs discover` 只探测不登记；`docs add` 省略 `--path` 时若只有唯一候选或根 docs 优先会自动选择；多候选/0 候选返回 400 `REPO_FOLDER_REQUIRED`（`details.candidates`），CLI 列出候选与 `--path` 示例，rc=1。
- **错误**：`REPO_FOLDER_REQUIRED`、`REPO_FOLDER_NOT_FOUND`、`REPO_ALREADY_EXISTS`（409，同 cloneUrl/folder/ref；可用 `docs sync <name>` 或 `docs remove` 后重加）、`REPO_NOT_FOUND`、`REPO_DIR_MISSING`、`REPO_INVALID_URL/FOLDER/REF`、`REPO_CLONE_FAILED`、`REPO_SYNC_FAILED`、`REPO_INDEX_FAILED`、`GIT_NOT_FOUND`、`GIT_TIMEOUT`、`VALIDATION_ERROR` 等；CLI 映射中文 hint。
- **同步失败**：服务端会保留旧索引并写入脱敏 `syncError`（`docs list` 可见）；修复后重试 `docs sync` 可清除；`docs sync` 全量时部分失败仍输出 `synced`/`failed` 汇总并 rc=1。
- **移除**：`docs remove` 立即删除该仓库文档/错误/检出目录/登记（配置不变）；不可恢复，需要时重新 `docs add`。脚本请先 `docs list --json` 确认 name。
- 私有仓库凭据由**服务端** git 配置（credential helper / `url.<ssh>.insteadOf`）处理；sciwork 不保存凭据。不要将 token 写入 URL。

### `--json` 输出形状

`--json` 时 **stdout 仅输出 JSON**，人类可读提示/警告走 stderr（`open` 例外：无 `--json`，用 `DEVDOCK_NO_OPEN=1` 时 stdout 仅为 URL）。

| 命令                   | JSON 形状                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes list --json`   | `{ source: "api" \| "local", gateway: { host, port, baseUrl }, items: ProxyRouteView[] }`                                                                                                                                                                                                                                                                                                                                        |
| `routes add --json`    | `{ source, route }`                                                                                                                                                                                                                                                                                                                                                                                                              |
| `routes remove --json` | `{ source, id, name, deleted: true }`                                                                                                                                                                                                                                                                                                                                                                                            |
| `index --json`         | 裸 `ReindexResponse`：`{ indexed, unchanged, removed, errors, total, durationMs, completedAt }`                                                                                                                                                                                                                                                                                                                                  |
| `docs discover --json` | 裸 `DocRepoDiscoverResponse`：`{ provider, host, owner, repo, sourceUrl, ref, candidates: [{ path, title, markdownCount, recommended }] }`                                                                                                                                                                                                                                                                                       |
| `docs add --json`      | 仅裸 `DocRepoView`（`name/title/provider/owner/repo/folder/ref/counts/folders/lastCommit/lastSyncedAt/syncError...`）                                                                                                                                                                                                                                                                                                            |
| `docs list --json`     | `{ items: DocRepoView[] }`（含 `folders` 树、`counts`、`lastCommit`、`sourceUrl`、`syncError` 等完整字段）                                                                                                                                                                                                                                                                                                                       |
| `docs sync --json`     | 统一 `{ synced: [{ name, repo, reindex }], failed: [{ name, error }], indexSource: "api" }`（单仓也归入 `synced`/`failed`；部分失败仍输出并 rc=1）                                                                                                                                                                                                                                                                               |
| `docs remove --json`   | `{ name, deleted: true, removedDocs }`                                                                                                                                                                                                                                                                                                                                                                                           |
| `status --json`        | `{ configPath, dataDir, dbPath, serverLogFile, control: { online, url }, gateway: { url, portalUrl, workbenchUrl }, apiTokenConfigured, docs: DocStats \| null, routes: { count, items } \| null, errors: string[] }`；`gateway.url` 保持网关根（= `portalUrl`），`workbenchUrl` 如 `http://localhost/devdock/`；`apiTokenConfigured` 为布尔、**不输出 token**；`docs` 含 `repos:[{name,title,docCount}]`、无 `roots`/`watching` |
| `doctor --json`        | `{ ok, configPath, checks: [{ name, status: "ok" \| "warn" \| "fail", detail, hint? }] }`（有 `fail` 时退出码 1）                                                                                                                                                                                                                                                                                                                |

### 根目录脚本

| 脚本                                | 命令                                       | 说明                                                                                     |
| ----------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `pnpm sciwork`                      | `tsx apps/cli/src/index.ts`                | 运行 CLI（开发/源码模式）                                                                |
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

控制 API 直连前缀 `/api/v1`（控制端 `127.0.0.1:3001`）。除 `GET /api/v1/health` 外均受 `localOnlyGuard` 保护（见 [配置参考：apiToken](#配置参考) 与 [安全边界](docs/guide/security.md)）。**网关内置工作台**在 `/devdock/`（`server.workbenchPath`）把 `/devdock/api/*` 去前缀代理到同一控制 API、`/devdock/` 静态资源同源提供；`/devdock/api/v1/health` 免 token，其余 `/devdock/api/v1/*` 需与管理 API 相同 token；未配置 token 时经网关的工作台 API 被拒绝（本机直连仍可用）。根路径 `/` 在无根路由时为网关导航门户（不是控制台）；`/api/v1/docker/*` 已移除。文档仓库接口返回统一 JSON 错误信封。

| 方法与路径                                                          | 说明                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/health`                                                | 健康检查（免 token）；`{status:"ok",name,version,uptimeSeconds,timestamp}`                                                                                                                                                                   |
| `GET /api/v1/docs/repos`                                            | 列出文档仓库（`{items: DocRepoView[]}`）                                                                                                                                                                                                     |
| `POST /api/v1/docs/repos/discover`                                  | 发现仓库候选 docs 文件夹；body `{url, ref?}`；只读                                                                                                                                                                                           |
| `POST /api/v1/docs/repos`                                           | 添加文档仓库；body `{url, folder?, ref?, title?, description?}`；成功 201；多候选/0 候选 400 `REPO_FOLDER_REQUIRED`；重复 409                                                                                                                |
| `GET /api/v1/docs/repos/:name`                                      | 单个文档仓库详情（含 folders 树/counts/lastCommit/syncError）                                                                                                                                                                                |
| `POST /api/v1/docs/repos/:name/sync`                                | 同步文档仓库（fetch+reset+重索引）；body 可省略；返回 `{repo, reindex}`                                                                                                                                                                      |
| `DELETE /api/v1/docs/repos/:name`                                   | 移除文档仓库（文档/错误/检出目录/登记）；返回 `{name, deleted:true, removedDocs}`                                                                                                                                                            |
| `GET /api/v1/docs?page&pageSize&directory&tag&category&repo&folder` | 文档列表（不含 html）；`pageSize` 默认 20、最大 100；`directory` 前缀匹配（含子目录）、`tag` 不区分大小写；**`repo?`** 限定仓库；**`folder?`** 限定所选根内目录（必须同时给 `repo`；`folder=''` = 所选 docs 根，只列该目录直接文档、不递归） |
| `GET /api/v1/docs/stats`                                            | 文档/标签/仓库统计、索引状态与错误、DB 大小                                                                                                                                                                                                  |
| `POST /api/v1/docs/reindex`                                         | 请求体 `{}`（可省略）；重建全部文档仓库索引并返回结果                                                                                                                                                                                        |
| `GET /api/v1/docs/*`                                                | 文档详情（通配路径 = URL 编码的 `<repoName>/<relPath>`），含 `html`、`toc`、`frontmatter`                                                                                                                                                    |
| `GET /api/v1/assets/*`                                              | 仓库检出文件夹内相对资源（按段编码的仓库内路径）；白名单扩展名、realpath 越界检查                                                                                                                                                            |
| `GET /api/v1/search?q&page&pageSize&category&directory&tag&repo`    | 搜索；`q` ≤200 字符，`pageSize` 最大 100；**`repo?`** 限定仓库                                                                                                                                                                               |
| `GET /api/v1/proxy/routes`                                          | 路由列表 + 网关地址 + 每个 upstream 的健康状态                                                                                                                                                                                               |
| `POST /api/v1/proxy/routes`                                         | 创建路由（201）；SSRF 校验失败 400/403；重名 409；写入后热生效                                                                                                                                                                               |
| `GET/PUT/DELETE /api/v1/proxy/routes/:id`                           | 单条获取/更新/删除（API 仅按 id；CLI `routes remove` 可传 id 或 name）；更新同样校验 SSRF；不存在 404                                                                                                                                        |
| `GET /api/v1/proxy/whitelist`                                       | 默认允许范围与配置的白名单                                                                                                                                                                                                                   |
| `GET /api/docs`                                                     | Swagger UI；OpenAPI JSON 在 `/api/docs/json`；不在 `/api/v1` 下，配置 apiToken 时也可打开（调用 API 需 token）；tags 为 system/docs/repos/search/proxy（14 paths）                                                                           |

示例：

```bash
# 添加一个 GitHub 文档仓库（先 discover 可查看候选）
curl -s -X POST http://127.0.0.1:3001/api/v1/docs/repos/discover \
  -H 'content-type: application/json' -d '{"url":"https://github.com/owner/repo"}'
curl -s -X POST http://127.0.0.1:3001/api/v1/docs/repos \
  -H 'content-type: application/json' -d '{"url":"https://github.com/owner/repo","folder":"docs"}'

# 创建一条本地路由（把 /app 转发到 127.0.0.1:9000）
curl -s -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
  -H 'content-type: application/json' \
  -d '{"name":"app","prefix":"/app","upstreams":["http://127.0.0.1:9000"]}'

# 配置了 apiToken 时（所有管理 API 都要带）
curl -s -H 'x-api-token: <token>' http://127.0.0.1:3001/api/v1/docs/repos
```

## 配置参考

完整字段/约束/示例见 [配置参考](docs/guide/configuration.md)；这里给出全貌。

### 位置与优先级

```text
--config <path>   >   DEVDOCK_CONFIG   >   ~/.config/devdock/config.yaml
```

- 默认位置：`~/.config/devdock/config.yaml`（WSL/Linux 的 `~` 是 Linux 家目录，**不是** `C:\Users\...`）；`HOME` 决定默认路径；
- 配置是 YAML；各层对象都是 strict：**未知字段会被拒绝**（v0.2 的 `gitea`/`runner`、v0.3 的 `docs.roots`/`docs.watch` 例外：加载时自动剥离并在保存后移除）；YAML 语法错误会报行列；校验失败会给出字段路径；
- 配置中的 `dataDir`、`server.tls.certFile/keyFile` 支持 `~` 与相对路径（**相对配置文件所在目录**）；sciwork 保存时写绝对路径；
- `config.yaml` 被 sciwork 写入时为原子替换、POSIX 权限 **0600**（可能含 API token）；不要提交或外传；
- 配置**只在服务启动时读取**；修改后需重启 `serve`（`pnpm sciwork serve --stop` → `pnpm sciwork serve --daemon`）。路由热更新由 API 完成，不写在 `config.yaml`。

### 字段与默认值

| 字段                                        | 默认                                                         | 说明                                                                                                                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `version`                                   | `1`                                                          | 配置版本（字面量 1）                                                                                                                                                                                                     |
| `dataDir`                                   | `~/.devdock`（`init` 默认）                                  | 必填；SQLite、日志、pid、`repos/` 检出目录                                                                                                                                                                               |
| `docs.ignore`                               | `.git` `.obsidian` `.trash` `node_modules` `dist` `coverage` | 仓库检出目录内按路径段忽略；最多 100 条；以 `.` 开头的段总是跳过                                                                                                                                                         |
| `docs.maxFileBytes`                         | `2097152`（2 MiB）                                           | 1024–52428800；超过的文件不解析并记入 `index_errors`                                                                                                                                                                     |
| `server.host` / `server.port`               | `127.0.0.1` / `3001`                                         | 控制 API + Web 监听（**仅本机**，不对外）                                                                                                                                                                                |
| `server.gatewayHost` / `server.gatewayPort` | `0.0.0.0` / `80`（**仅新配置默认**）                         | 网关监听（服务器可直接部署；本机用 `localhost`，80 省略端口）；必须与 `server.port` 不同；**已有配置显式值保留**（旧 `127.0.0.1:8080` 不强制改）                                                                         |
| `server.workbenchPath`                      | `/devdock`（**仅新配置默认**）                               | 网关内置工作台路径；必须非根 `/`、以 `/` 开头、无尾斜杠、无 `..`/`?`/`#`；如 `/console`；`routes` 不能占用该路径及子树；env `DEVDOCK_WORKBENCH_PATH`                                                                     |
| `server.corsOrigins`                        | `http://localhost:5173`、`http://127.0.0.1:5173`             | 允许的浏览器 Origin，最多 50 条                                                                                                                                                                                          |
| `server.apiToken`                           | `init` 默认自动生成（32 字符）；手工未设置时为空             | 16–256 字符；配置后除 `/health` 外的管理 API（含 assets、经网关 `/devdock/api/*`）都需 `x-api-token` 或 `Authorization: Bearer`；**回环直连也一样**；`init --yes` 在无 env/无现有值时会生成并只打印一次；不输出 token 值 |
| `server.tls`                                | 未设置                                                       | `{certFile, keyFile}`；配置后**控制 API 与网关都启用 HTTPS**（WS 为 `wss`）；手工证书，无 ACME                                                                                                                           |
| `server.logLevel`                           | `info`                                                       | `fatal`/`error`/`warn`/`info`/`debug`/`trace`/`silent`                                                                                                                                                                   |
| `gateway.upstreamTimeoutMs`                 | `30000`                                                      | 100–600000；HTTP 转发/WS 握手超时；SSE 收到响应头后取消空闲超时                                                                                                                                                          |
| `gateway.maxBodyBytes`                      | `10485760`（10 MiB）                                         | 1024–1073741824；请求体上限，超限 413                                                                                                                                                                                    |
| `security.allowedUpstreamHosts`             | `[]`                                                         | 最多 100 条；在默认允许范围之上追加；精确 host、`*.suffix`、IP、CIDR；命中即放行（跳过 DNS 结果校验）                                                                                                                    |

> v0.4.0 起 `docs` 只有 `ignore` / `maxFileBytes`：**无 `docs.roots` / `docs.watch`**（本地文档目录不再被索引/监听）；文档来源由 `doc_repos`（通过 `docs add` 或 Web 添加）管理。`init` 不再询问本地文档目录。
>
> **v0.7.0 默认值**：新配置的控制 API 仅 `127.0.0.1:3001`；网关 `0.0.0.0:80`；工作台 `/devdock`；根 `/` 为导航门户（无根路由时）。**已有配置显式值保留**（如旧 `gatewayPort: 8080`）；新字段 `server.workbenchPath` 未显式配置时使用默认 `/devdock`。

**配置校验规则**：

1. `server.port !== server.gatewayPort`；
2. `server.host` 不是 `127.0.0.1` / `localhost` / `::1` 时，必须配置 `apiToken`；
3. 配置了 `apiToken` 时，除 `/api/v1/health` 外全部管理 API 都需要 token（本机直连与网关工作台都一样）；未配置时管理 API 仅回环来源可访问，且**经网关 `/devdock/` 的工作台 API 被拒绝**（仅静态资源/health 可用；本机控制台直连仍可用）；
4. `server.workbenchPath` 必须非根 `/`、以 `/` 开头、无尾斜杠、不含 `..`/`?`/`#`；`DEVDOCK_WORKBENCH_PATH` 非法时中文报错 rc=1；
5. `routes add` 的 `prefix` 不能等于或位于 `workbenchPath` 之下（`/devdock`、`/devdock/`、`/devdock/x` 拒绝，`ROUTE_PREFIX_RESERVED`）；`/` 与 `/devdock-extra` 允许。

### 最小示例与完整示例

```yaml
# 最小可用配置（~/.config/devdock/config.yaml）
version: 1
dataDir: ~/.devdock
docs:
  ignore: ['.git', '.obsidian', '.trash', 'node_modules', 'dist', 'coverage']
  maxFileBytes: 2097152
```

```yaml
# 完整参考（含默认值；注释说明，不是可选项本身）
version: 1
dataDir: ~/.devdock

docs:
  ignore: ['.git', '.obsidian', '.trash', 'node_modules', 'dist', 'coverage']
  maxFileBytes: 2097152
  # 没有 roots / watch：文档仓库通过 docs add 或 Web 添加，由服务端克隆到 <dataDir>/repos/

server:
  host: 127.0.0.1 # 控制 API：仅本机
  port: 3001
  gatewayHost: 0.0.0.0 # 网关：新配置默认 0.0.0.0:80（服务器可直接部署）；已有配置显式值保留
  gatewayPort: 80
  workbenchPath: /devdock # 网关工作台路径；非根、无尾斜杠；根 / 为导航门户
  corsOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173']
  # apiToken: "<16–256 字符随机字符串>"   # init --yes 默认自动生成并只打印一次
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

`pnpm sciwork init` 会生成不含 `docs.roots`/`docs.watch`/`gitea`/`runner` 的新结构；`--yes` 默认数据目录 `~/.devdock`（或 `DEVDOCK_DATA_DIR`）、控制 `3001`、网关 `0.0.0.0:80`、`workbenchPath=/devdock`、`start=true`，并在无 `DEVDOCK_API_TOKEN`/无现有 token 时自动生成 32 字符 `apiToken`（只打印一次）。旧 v0.3 配置中的 `docs.roots` / `docs.watch` 与 v0.2 的 `gitea`/`runner` 会在保存时移除；旧本地文档目录不再被读取。**已有配置的 gatewayHost/gatewayPort 等显式值保留。**

### 环境变量

- **服务端**（启动时读取并校验；覆盖 `config.yaml`，覆盖后重新整体校验）：`DEVDOCK_CONFIG`、`DEVDOCK_HOST`、`DEVDOCK_PORT`、`DEVDOCK_GATEWAY_HOST`、`DEVDOCK_GATEWAY_PORT`、`DEVDOCK_WORKBENCH_PATH`、`DEVDOCK_LOG_LEVEL`、`DEVDOCK_API_TOKEN`、`DEVDOCK_WEB_DIST_DIR`、`DEVDOCK_LOG_FILE`、`NODE_ENV`。
- **CLI / 开发**：`DEVDOCK_NO_OPEN`（只打印 URL）、`DEVDOCK_DEBUG`（错误堆栈）、`DEVDOCK_SERVER_MODE`（`auto|source|dist`）、`DEVDOCK_SKIP_WEB_BUILD`（`init` 跳过自动构建 Web）、`DEVDOCK_SERVE_TIMEOUT_MS`（`serve --daemon`/`init` 等待 server 健康的毫秒数，默认 120000，1000–600000）、`NO_COLOR` / `FORCE_COLOR`。
- **`init` 专用**：`DEVDOCK_DATA_DIR`（新配置的数据目录）、`DEVDOCK_HOST`/`DEVDOCK_PORT`/`DEVDOCK_GATEWAY_HOST`/`DEVDOCK_GATEWAY_PORT`、`DEVDOCK_WORKBENCH_PATH`（写入新配置/覆盖运行时；非法路径 rc=1 且不写文件）、`DEVDOCK_API_TOKEN`（有值则写入/沿用，不打印完整值）；`HOME` 决定默认配置路径（`$HOME/.config/devdock/config.yaml`）与 `~` 展开。
- **已移除/忽略**：`DEVDOCK_GITEA_WEB_PORT`、`DEVDOCK_GITEA_SSH_PORT`、`DEVDOCK_COMPOSE_PROJECT` 等 Docker/Gitea 相关变量不再生效。
- 环境变量为空字符串时按未设置处理；不认识的 `DEVDOCK_*` 变量被忽略。sciwork **不自动加载 `.env`**；模板见 [`.env.example`](.env.example)。

`init --yes` 隔离 e2e 示例（配置写入 `$HOME/.config/devdock/config.yaml`）：

```bash
HOME=/tmp/devdock-e2e-home \
DEVDOCK_DATA_DIR=/tmp/devdock-e2e-home/data \
DEVDOCK_PORT=13401 DEVDOCK_GATEWAY_PORT=18480 \
node apps/cli/dist/index.js init --yes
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
- **v1 已知限制**：`sciwork status`、`/api/v1/...` 返回的端点 URL 仍按 `http://` 拼接；启用 TLS 后请手动使用 `https://`/`wss://`——详见 [已知限制](#已知限制与下一步)。

### apiToken 与文档图片

- **自动生成与一次打印**：`init --yes` 在 `DEVDOCK_API_TOKEN` 未设置且现有配置无 `apiToken` 时自动生成 32 字符（24 random bytes base64url，192-bit）写入 `server.apiToken`；**只向 stdout 打印一次**（“仅显示这一次，请立即保存”+ Web 右上角「API 令牌」提示）；env/已有 token 不打印完整值，stderr/server.log/status 均不输出 token。交互向导默认询问“是否为工作台生成 API 令牌”（默认是）；选否则不写 `apiToken` 并警告：经网关 `/devdock/` 的工作台 API 被拒（仅静态资源/health 可用），本机 3001 直连在未配置令牌时可用。
- 配置 `server.apiToken` 后，**所有管理 API（含 `/api/v1/docs/*`、`/api/v1/search`、`/api/v1/assets/*`、`/api/v1/docs/repos*`，以及经网关的 `/devdock/api/v1/*`）** 需要 `x-api-token` 或 `Authorization: Bearer`（`/api/v1/health` 除外）；**本机直连 Web 与网关工作台都需要**在右上角「API 令牌」填入（或 `DEVDOCK_API_TOKEN`），CLI 自动读取配置中的 token；
- **Web 管理台**会自动把 token 加到 API 请求头；文档正文中的 `<img src="/api/v1/assets/...">` 由 Web 用带 token 的 fetch 转成 blob URL 渲染；
- **外部客户端**（`curl`/脚本/其它站点嵌入）访问 assets 需要自行带 token；
- 文档内**非图片资源**（PDF、音视频等）的直接链接点击可能因浏览器导航无法带自定义头而 401——当前已知限制；可关闭 `apiToken`（仅纯本机使用）或通过已授权的 Web 会话访问；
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
└─ repos/                     # 文档仓库检出目录（由服务端 docs add/sync 管理）
   └─ <name>/                 # git sparse checkout；只含所选 <folder> 与 .git/
      └─ <folder>/            # 被索引的文档文件夹（Markdown/图片/附件）
```

- `doc_repos` 表保存已添加文档仓库的 name/title/provider/host/owner/repo/folder/ref/sourceUrl/addedAt/updatedAt/lastSyncedAt/lastCommit/syncError 等；**每行 = 一张仓库卡片 = 一个「仓库 + 所选文件夹」**，同一仓库可多次 `docs add` 选不同 folder 形成多张卡；`docs` 表的文档 ID 为 `<name>/<所选 docs 根内相对路径>`；`docCount`/`folders` 树（任意深度，`docCount`/`directDocs`/`parent`/`name`）与 `rootDocs` 由 docs 相对路径计算。
- 数据库在首次 `serve` / `index` / `init` 时自动创建并迁移（程序化迁移，无 drizzle-kit 步骤）；主要表：`docs`、`docs_fts`（FTS5 trigram，触发器同步）、`doc_repos`、`index_errors`、`proxy_routes`、`meta`；
- 连接设置：`journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`、`synchronous=NORMAL`；
- 文档源文件 = `<dataDir>/repos/<name>/<folder>` 中的检出副本；**不要手工编辑**（`docs sync` 的 fetch+reset 会覆盖本地修改）；需要更新用 `docs sync`；
- `docs remove <name>` 会删除该仓库的 docs/索引错误/检出目录/`doc_repos` 记录（配置不变）；`docs sync` 失败时保留旧 docs 并写入 `syncError`，修复后重试可清除；
- 删除 `devdock.db*` 会清空索引、文档仓库登记与路由（检出目录/源仓库不受影响）；重建索引/重新同步需通过 `docs add` 或对已有检出目录重新登记（推荐 `docs remove` 后 `docs add`，或 `docs sync`/`index`；DB 丢失后 `doc_repos` 不再存在，`index` 不会自动重新登记）；路由需重新创建；
- 修改配置后：`server.*`/`gateway.*`/`security.*` 重启 `serve`；`docs.ignore`/`maxFileBytes` 需重启并重新索引（`pnpm sciwork index`）；`docs.roots`/`docs.watch` 已不存在；
- 旧 v0.3 的本地文档目录与 `docs.roots`/`docs.watch` 不再使用；`docs/sample` 仅是示例文件，不会被自动索引；旧 v0.2 的 `compose/`/`runner-config.yaml` 不再被读取，可自行确认后清理。
- 详细清理/备份见 [故障排查](docs/guide/troubleshooting.md#重置与清理) 与 [导入指南](docs/guide/docs-import.md)。

## 文档库与搜索

文档来源见 [GitHub / Gitea 文档仓库导入](#github--gitea-文档仓库导入) 与 [导入指南](docs/guide/docs-import.md)；完整索引/搜索规则见 [文档库、索引与搜索](docs/guide/search.md)。

### 示例文档库（`docs/sample/`，13 篇）——示例文件，不自动索引

`docs/sample/` 仍保留 13 篇中文示例（供阅读、写作参考与文档自检），但 **v0.4.0 不再索引本地目录**：新安装后文档库为空，需将包含这些文件的仓库推送到 GitHub / Gitea 后，通过 Web「添加仓库」或 `sciwork docs add` 导入。例如（以本仓库托管在 GitHub 为例）：

```bash
pnpm sciwork docs discover https://github.com/chongze-han/sciwork
pnpm sciwork docs add https://github.com/chongze-han/sciwork --path docs/sample
```

（也可换成你自己的 Gitea 仓库 URL，或把 `docs/sample` 放到其它仓库文件夹；`--path` 接受任意含 Markdown 的文件夹。）

| 分类（目录）                  | 示例                                                                                                                                                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `research/`（科研项目，3 篇） | [project-alpha.md](docs/sample/research/project-alpha.md)（进度/里程碑/参考文献/IDEA）、[idea-semantic-graph.md](docs/sample/research/idea-semantic-graph.md)、[experiment-log.md](docs/sample/research/experiment-log.md)                                                                 |
| `course/`（课程笔记，3 篇）   | [undergraduate/operating-systems.md](docs/sample/course/undergraduate/operating-systems.md)、[undergraduate/databases.md](docs/sample/course/undergraduate/databases.md)、[graduate/凸优化笔记.md](docs/sample/course/graduate/凸优化笔记.md)（中文文件名；含 `$...$`/`$$...$$` 公式示例） |
| `literature/`（文献库，3 篇） | [attention-is-all-you-need.md](docs/sample/literature/attention-is-all-you-need.md)、[rag-lewis-2020.md](docs/sample/literature/rag-lewis-2020.md)、[文献卡片模板.md](docs/sample/literature/文献卡片模板.md)（中文文件名）                                                                |
| `book/`（图书章节，3 篇）     | [reading-notes/ddia-ch05-replication.md](docs/sample/book/reading-notes/ddia-ch05-replication.md)、[d2l-ch03-linear-regression.md](docs/sample/book/reading-notes/d2l-ch03-linear-regression.md)、[sl-perceptron-ch02.md](docs/sample/book/reading-notes/sl-perceptron-ch02.md)            |
| 根目录（其他，1 篇）          | [README.md](docs/sample/README.md) 示例库导览                                                                                                                                                                                                                                              |

- 每篇都带 frontmatter：`title` / `tags` / `date`（2026 年）/ `category` / `description`；包含 GFM 表格、任务列表、代码块、引用、相对 `.md` 互链与本地图片；`assets/research-loop.svg` 与 `assets/文献阅读闭环.svg`（安全静态 SVG，含中文文件名）；
- 静态自检：`node scripts/check-docs.mjs`（检查 frontmatter、四类覆盖、相对 `.md` 链接、图片、GFM 要素；与是否导入仓库无关）。

### frontmatter、分类与渲染

- 字段：`title`（1–200，回退首个 `h1` → 文件名）、`tags`（数组或逗号/空白分隔字符串，≤40 个、每个 ≤60、不区分大小写去重）、`date`（字符串；YAML 日期规范为 ISO 字符串；可为 null）、`category`（别名归一化，≤30 字符）、`description`（≤4000；空视为 null）；
- `category` 优先 frontmatter，否则按**检出文件夹内的相对路径段**推断：`research`/`course`/`literature`/`book` 最稳；支持中文别名与关键字包含；都不匹配 → `other`；
- 解析/校验失败的文件不会进入索引，会出现在 `GET /api/v1/docs/stats` 的 `errors` 与 Web `/index`/仓库详情（错误截断到 1000 字符）；单个错误不阻塞其它文件；
- 渲染：`gray-matter` → `markdown-it`（`html:true`、表格、删除线、任务列表、自动链接、标题锚点、自定义数学行内/块级规则）→ `highlight.js` + KaTeX（数学）→ `sanitize-html`（数学结果以随机占位符保留，sanitize 后注入 KaTeX 输出）；`<pre class="hljs" data-language="…"><code class="hljs language-…">`；未知语言安全转义；标题锚点中文友好；TOC 从标题 tokens 提取（数学保留 TeX 源）；
- 支持白名单原生 HTML：`details`/`summary`、`kbd`、`sup`/`sub`、`figure`/`figcaption` 等；**数学公式支持 KaTeX**（`$...$` / `$$...$$`）；**不渲染** Mermaid、自定义容器；
- 清洗：白名单标签/属性；禁止 `script/style/iframe/object/embed/form/svg/math/link/meta/base`、`on*`、`style`、`javascript:`/`data:`/`vbscript:`、协议相对 URL；外链强制 `target="_blank"` + `rel="noopener noreferrer"`；详见 [安全边界](docs/guide/security.md#3-文档渲染与存储安全)。

### 数学公式（KaTeX，v0.5.0）

- **语法**：行内 `$...$`；块级 `$$...$$`（多行 `$$\n...\n$$`、单行 `$$x^2$$`、带空格 `$$ x + y $$` 均可）；段落中的 `$$...$$` 也按 display 渲染（`<span class="math-block"><span class="katex-display">…`）；行内 `\begin{aligned}...\end{aligned}` 同样按 display。行内单个 `$`：开 `$` 后必须非空白、闭 `$` 前必须非空白且其后不能紧跟数字；`\$` 转义；**货币金额**（如 `价格 $5 和 $10`）不解析；未闭合 `$`/`$$` 保持原文（`$$` 严格匹配闭合，不会吞到文末）；code span / 围栏代码块中的 `$`/`$$` 不解析。**不支持** `\(...\)` / `\[...\]` 定界符，只支持 `$` / `$$`。
- **输出/UI**：KaTeX **0.16.47** 支持的标准 TeX 命令；生成 KaTeX HTML + MathML（`<math>` / `<annotation encoding="application/x-tex">`，`katex-mathml` + `katex-html` 可访问）；块级包裹 `<span class="math-block"><span class="katex-display">…`，行内 `<span class="katex">…`。不支持的 TeX 命令显示红色错误文本（`errorColor #cc0000` / `.math-error`），不抛错、不影响其它内容或索引。
- **本地资源 / 无 CDN**：`katex/dist/katex.min.css` 在 `apps/web/src/main.tsx` 导入，经 Vite 本地打包；KaTeX 字体（woff2/woff/ttf）与 CSS 同源提供，不请求 CDN/外链；主题继承 `currentColor`；v0.6.0 已做 light/dark 视觉 QA 截图（含 KaTeX 文档，`/tmp/devdock-v06-shots/` 不提交）。
- **安全**：原始用户 HTML 的 `<math>` / `<svg>` / `<script>` 等仍被现有 `sanitize-html` 清洗；KaTeX 输出在 sanitize **之后**通过随机占位符注入（只来自 KaTeX 渲染）；选项 `trust:false`（`\href`/`\url`/`\htmlStyle`/`\htmlId` 等不生效）、`strict:'ignore'`、`throwOnError:false`、`maxExpand:1000`、`maxSize:20`；异常 catch 为转义后的 `<code class="math-error">`；`\text{<script>...}` 等被转义；CSP 不新增外链。详见 [安全边界](docs/guide/security.md#35-数学公式katex的信任边界)。
- **索引/搜索/标题**：`bodyText` / 摘要保存公式的 **TeX 源串**（如 `E = mc^2`、`\int_0^1 x^2 dx = \frac{1}{3}`），FTS/LIKE 可按公式文本搜索，摘要显示 TeX（不是渲染后的 HTML）；标题/TOC 文本也使用 TeX（`# 公式 $E = mc^2$` → TOC 文本 `公式 E = mc^2`，TOC id 由含 TeX 的标题文本生成）；MathML 不会重复进入 `bodyText`。
- **示例**：[凸优化笔记.md](docs/sample/course/graduate/凸优化笔记.md) 新增了公式演示段：2 个 `$$` 块（`\theta_{k+1}=...`、`f(\theta_k)-f(\theta^*) \le ...`）与 3 个行内 `$\eta$` / `$L$` / `$\eta = 1/L$`；导入 `docs/sample` 为仓库文件夹后可在 Web 看到。
- **仍不支持**：Mermaid、自定义容器、目录嵌入；仅 KaTeX 标准 TeX 子集（不支持的命令显示红色错误文本）；只认 `$`/`$$` 定界符。

### 相对链接、图片与资源

| 原内容                                                                | 重写                                                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `[标题](./experiment-log.md)`、`../literature/rag-lewis-2020.md#方法` | `/docs/<分段编码后的 targetId>`，保留 `?query#hash`；目标不存在时点击后 404，索引阶段不报错 |
| `![图](../assets/research-loop.svg)` 等相对资源                       | `/api/v1/assets/<编码后的 targetId>`                                                        |
| 以 `/`、`#`、`http(s):`、`mailto:`、`//` 开头                         | 不重写（协议由清洗器校验）                                                                  |
| 越出检出文件夹（仓库文档根）的相对路径                                | 链接 `href` → `#`；图片移除 `src`                                                           |

- `targetId = <repoName> + '/' + normalize(posix.join(dirname(relPath), URL 解码后的路径))`；中文/空格按 `/` 分段 `encodeURIComponent`；
- 资源接口 `/api/v1/assets/*`：只提供文档仓库检出文件夹内普通文件；扩展名白名单（`.png .jpg .jpeg .gif .webp .avif .bmp .ico .svg .pdf .mp3 .wav .ogg .mp4 .webm .woff .woff2 .ttf .otf .txt .csv .json`）；`realpath` 必须在仓库检出文件夹内；拒绝 `..`、反斜杠、NUL、symlink 越界与其它扩展名；`Content-Type`、`Content-Length`、`Cache-Control: private, max-age=60`、`nosniff`；SVG 额外 `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`；不存在 → 404；
- 资源接口受 `apiToken` 守卫；Web 对图片自动带 token fetch→blob；外部客户端需自带 token；非图片资源直接链接在启用 token 时可能 401（已知限制）。

### 索引与同步

- 索引对象是 `doc_repos` 中登记的仓库检出文件夹（`<dataDir>/repos/<name>/<folder>`）；不再扫描本地文档目录、没有文件 watcher；仓库内容更新通过 `docs sync`（服务端 fetch+reset 后重索引）；
- 扫描：只取 `.md` / `.markdown`；`docs.ignore` 按路径段、点开头段跳过；`size > maxFileBytes` 不解析并写入 `index_errors`；符号链接 `realpath` 必须仍在仓库检出文件夹内；错误隔离；
- 文档 ID = `<repoName>/<相对检出文件夹路径>`；`docs remove` 删除该仓库 docs + index_errors + 检出目录 + doc_repos 记录；`docs sync` 失败保留旧 docs 并写 `syncError`；
- 增量：`mtimeMs` + `size` 都没变 → 默认跳过（不读内容）；另做 `stat` 比较 inode `ctime` 安全网；否则 `sha256` 比对内容，变化才重新渲染 + upsert（单文件事务）；
- 重建入口：Web `/index` 按钮、`POST /api/v1/docs/reindex`、`pnpm sciwork index`（API 优先；离线时本地 DocIndexer 按 DB `doc_repos` 回退）；输出 `{indexed, unchanged, removed, errors, total, durationMs, completedAt}`；
- 状态：`GET /api/v1/docs/stats`，包含 `totalDocs/totalTags/byCategory/byDirectory/tags/lastIndexedAt/indexing/errors/repos:[{name,title,docCount}]/dbSizeBytes/fts`（不再有 `watching`/`roots`）。

### 搜索：FTS5 trigram + LIKE 回退

查询 `q` trim 后为空 → `mode:"empty"`、空结果（Web 空查询时直接显示文档/仓库列表，不请求搜索）。否则按**空白**拆 token：

| 条件                                                       | 路径          | 行为                                                                                                                                                                                                                                                |
| ---------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **所有** token 按 Unicode 字符（`Array.from`）长度 **≥ 3** | `mode:"fts"`  | FTS5 trigram MATCH：每个 token 安全转义为双引号短语（`"`→`""`），token 间 AND；`bm25(docs_fts, 0, 8, 4, 2, 1)`（doc_id 权重 0；**title 8 / tags 4 / path 2 / body 1**）；`score = -bm25`（正数，越大越相关）；SQL 分页；过滤 category/tag/directory |
| 任一 token < 3 字符（如两字中文、1–2 字母英文）            | `mode:"like"` | SQL 先做 category/tag/directory 过滤 + title/tags/id/body_text 的转义 `LIKE` 预过滤；按 `indexed_at DESC, id ASC` 取最多 **5000** 行；JS 再做大小写不敏感 AND 复核、内存分页；`total` 为复核后真实命中数；`score` = 命中次数（≥1）                  |

- **中文 ≥3 字才能走 FTS**：trigram 以连续 3 个字符为索引单元；`语义检索`（4 字）走 FTS，`复制`（2 字）走 LIKE；LIKE 回退最多扫描 5000 行；优先 3 字以上关键词或加过滤；
- 查询是**整 token 子串匹配**（不做中文分词/同义词/拼写纠错）；FTS5 运算符（`OR`/`NEAR`/`*`/引号等）不会被当作运算符，也不会导致 SQLite 语法错误；特殊字符均安全；
- 过滤：`category` 五类之一；`tag` 精确标签（SQL `lower()` 比较，不区分大小写）；`directory` 前缀匹配（包含子目录）；`page` ≥1；`pageSize` 1–100 默认 20；`q` ≤200 字符；
- **snippet 安全**：`snippet()` 只对正文列生成；先 HTML 转义，再把控制标记替换为 `<mark>`/`</mark>`；仅标题/标签/路径命中时由 JS 从 `bodyText` 生成同样先转义的高亮摘要；snippet 是唯一允许含 `<mark>` 的响应字段；
- **公式搜索**：公式在 `bodyText`/摘要中以 TeX 源串保存（不是 MathML/渲染 HTML），可用 `E = mc^2`、`\int_0^1 x^2 dx` 等公式文本进行 FTS/LIKE 搜索；标题/TOC 也是 TeX 文本；
- 响应字段：`query, mode, items[{id,title,category,tags,date,directory,snippet,score}], total, page, pageSize, totalPages, tookMs`；
- 文档列表：`GET /api/v1/docs?page&pageSize&directory&tag&category&repo&folder`，按 `directory, title, id` 稳定排序；Web 空搜索时用列表接口。

```bash
curl -s 'http://127.0.0.1:3001/api/v1/search?q=语义检索'        # FTS（需已导入含该词的文档仓库）
curl -s 'http://127.0.0.1:3001/api/v1/search?q=复制'            # 2 字 → LIKE 回退
curl -s 'http://127.0.0.1:3001/api/v1/search?q=rag%20retrieval' # 多 token AND
curl -s 'http://127.0.0.1:3001/api/v1/search?q=transformer&category=literature'
```

## GitHub / Gitea 文档仓库导入

完整说明、候选规则、JSON 形状、私有仓库认证与排错见 [GitHub / Gitea 导入指南](docs/guide/docs-import.md)。

- 文档来源**仅 GitHub / Gitea 仓库**（Gitea 由你自行部署/托管，sciwork 不部署 Gitea，也不依赖 Docker）；服务端使用 git 克隆/稀疏检出所选文件夹到 `<dataDir>/repos/<name>/<folder>`，登记 `doc_repos` 并索引；**CLI 不再本地 clone、不写 config、不读写 DB**。
- **必须服务在线**：所有 `docs` 子命令对应 `/api/v1/docs/repos*`；服务未运行时 CLI 约 0.9s 预检后提示先 `serve --daemon` 并 rc=1，不写配置/不碰 DB。
- **候选与推荐**：`docs discover <url> [--ref]` 只读发现「basename 为 `docs`（不区分大小写）且含 Markdown 的目录」+ URL path hint；推荐顺序：有效 hint > 根 `docs` > 唯一候选 > 无。`docs add <url> [--path <folder>] [--ref <ref>] [--title <title>]` 省略 `--path` 时若为唯一候选或根 `docs` 优先会自动选择；多候选/0 候选返回 `REPO_FOLDER_REQUIRED`（CLI 列候选，rc=1），需 `--path` 手动指定（可指定任意含 Markdown 的文件夹，如 `docs`、`docs/sample`、`CR-2026-001/docs`）。同一 `(cloneUrl, folder, ref)` 重复 → 409 `REPO_ALREADY_EXISTS`；**同一仓库换 folder** 可再 `docs add` 形成另一张卡。
- `docs list [--json]` → `{items: DocRepoView[]}`；`docs sync [name] [--json]` → 单仓或全量（逐个串行）；失败保留旧 docs + `syncError`（list 可见），修复后重试可清除；部分失败仍输出汇总但 rc=1；`docs remove <name>` → 删除索引/错误/检出目录/登记（不改配置，无交互确认；404 提示 `docs list`）。
- 支持的链接：GitHub `https://github.com/<owner>/<repo>[.git]`、`.../tree/<ref>[/<subdir>]`；Gitea `http(s)://<host>[/<前缀>]/<owner>/<repo>[.git]`、`.../src/branch|tag/<ref>[/<subdir>]`。仅 http/https；拒绝 URL 中用户名/密码、查询串/片段；私有仓库凭据由**服务端** git（credential helper 或 `url.<ssh>.insteadOf`）处理，sciwork 不保存；源仓库服务端克隆（CLI 只调用 API）。
- `--path` 是仓库内**文件夹**（映射 API `folder`）；`--title` ≤80（展示标题，覆盖自动 title）；name 是服务端生成的 slug（冲突加后缀，`docs list` 查看），旧 `--name` 已移除。自动 title 规则：根 `docs` → 仓库名；`<parent>/docs` → parent basename（如 `CR-2026-001`）；其它 → 文件夹 basename。
- 无自动定期同步、无 `index --watch`；`docs sync` 是更新仓库内容的唯一方式；Web 提供「添加仓库」、同步/移除、仓库详情；`docs remove` 与 `routes remove` 一样不做交互确认。

## 反向代理与网关

完整细节见 [反向代理与路由](docs/guide/proxy.md)。**新配置默认网关 `http://localhost/`（`0.0.0.0:80`；服务器部署用 `http://<域名>/`；已有配置显式值如 `127.0.0.1:8080` 保留）**；控制台直连仍是 `http://127.0.0.1:3001/`。根路径 `/` 在无根路由时为**导航门户**；`/devdock/` 是**内置工作台**（由 `server.workbenchPath` 决定，自定义如 `/console` 后对应 `/console/`）。

> **网关上的用户路由仍没有认证**——能访问网关端口并匹配路由的人即可使用；默认 `0.0.0.0:80` 会对网络可见，请使用防火墙/TLS/前置认证，或把 `gatewayHost` 改为 `127.0.0.1`（必要时改端口）。内置工作台的 API（`/devdock/api/*`）受 `apiToken` 保护（`/devdock/api/v1/health` 免 token；未配置 token 时经网关的工作台 API 被拒，仅静态资源/health 可用）；导航门户不展示敏感配置但会列出工作台与启用路由/健康状态。

### 内置网关工作台与导航门户（v0.7.0）

- **根路径 `/`**：没有根路由时渲染**服务端静态导航门户**（title `sciwork · 服务导航`；无外部字体/图标/图片/CDN、无 JS；`prefers-color-scheme` 自动 One Light/One Dark + Gitea 式简洁平面、响应式；显示工作台卡片 `/devdock/` 与所有启用用户路由卡片：名称、prefix/host、健康摘要（healthy/部分异常/未知；禁用不显示）与链接；空态提示用 `routes add`/Web `/routes` 手动添加；**不展示 upstream URL**；所有动态字段转义、CSP/安全头/HEAD/无缓存）；每次请求读取 registry 实时路由。若你创建了匹配根路径的路由（如 host 路由或 `prefix: /`）则照常代理，门户让位给路由。门户与工作台都**不计入 `proxy_routes`**。
- **工作台 `/devdock/`**：`/devdock` → 308 `/devdock/`；`/devdock/` 返回控制台 SPA（服务器按 `x-devdock-workbench-path` 动态注入 `<base href="/devdock/">`，静态资源相对/同源；`/devdock/theme-boot.js` 200；直连 `http://127.0.0.1:3001/` 的 `<base href="/">`）；SPA 深链（`/devdock/repos/...` 等）可用；API/静态/字体/文档内链接与图片均带 `/devdock`（文档 HTML 由 server 按网关头把 `/docs/`→`/devdock/docs/`、`/api/v1/assets/`→`/devdock/api/v1/assets/`；直连不变、不写回 DB；无双重前缀）。`/devdock/api/*` 去前缀代理到控制 API：`/devdock/api/v1/health` 免 token；其余在配置 token 后需 `x-api-token`/Bearer（缺失 401）；**未配置 token 时经网关的 `/devdock/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`**（仅 `/devdock/api/v1/health` 豁免），本机直连在未配置时仍可用。Web 右上角「API 令牌」填入后，直接访问 3001 与经 `/devdock/` 都带同一 token。
- **自定义 `workbenchPath`**：`server.workbenchPath` 或 `DEVDOCK_WORKBENCH_PATH`（如 `/console`）；必须非根、以 `/` 开头、无尾斜杠、无 `..`/`?`/`#`。`routes` 的 `prefix` **不能占用 workbenchPath 及其子树**（默认 `/devdock`、`/devdock/`、`/devdock/x` 被拒，`ROUTE_PREFIX_RESERVED`，rc=1，不写 DB/不发 API）；`/`（根/host 路由）与 `/devdock-extra` 允许；自定义 `/console` 时 `/console` 子树保留而 `/devdock` 可作普通路由。
- **手动添加 Gitea 等路由**：`init` 不会自动创建任何用户路由（内置工作台/门户不在路由表）；请用 Web `/routes` 或
  ```bash
  pnpm sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000
  ```
  添加后门户会出现该路由；`routes list` 的非 JSON 输出会提示「内置工作台 /devdock/ 不在路由表；根 / 为门户；Gitea 等手动 routes add，不会自动创建」，`--json` 的 `items` 仍只含用户路由。
- **服务器部署**：默认网关监听 `0.0.0.0:80`，浏览器访问 `http://<域名>/devdock/`（80 省略端口；控制 API 仍只监听服务器本机 `127.0.0.1:3001`）。对外建议在 80/443 前加 TLS/反向代理（或配置 `server.tls`），并在有认证需求时保护门户/用户路由；`open` 默认打开的工作台 URL 会把 `0.0.0.0` 转成 `localhost`、80 省略端口、自定义 `workbenchPath`/已有 `gatewayPort` 生效。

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
- 探针：对 `upstream + healthCheck.path` 发 `GET`，**不跟随重定向**；`2xx/3xx` 健康，`4xx/5xx`、网络错误、超时失败；探测前做 SSRF 校验；
- 状态机：初始 `unknown`；首次成功 → `healthy`；`unknown`/`healthy` 连续失败达 `failThreshold` → `unhealthy`；`unhealthy` 后连续成功达 `recoverThreshold` 才恢复；记录 `consecutiveFailures/consecutiveSuccesses/lastCheckedAt/lastLatencyMs/lastError`；
- `registry.start()` 后到期的探测立即执行，之后按 `intervalMs` 周期；`stop()` 清定时器；`GET /api/v1/proxy/routes` 与 Web `/routes` 展示健康状态；
- **Web 不轮询（v0.6.1）**：`ProxyRegistry` 仍按 `healthCheck.intervalMs` 周期探测 upstream；Web `/routes` 只在页面加载或点击「刷新」时重取并显示最新快照（含 `lastCheckedAt`/延迟）；顶栏 API 状态 pill 改为可点击按钮刷新 `/api/v1/health`；`refetchOnWindowFocus`/`refetchOnReconnect` 关闭。服务端探测不会停止，只是 UI 不再自动拉取；
- **热更新**：通过 API 创建/更新/删除路由后立即 `registry.refresh()`，无需重启；直接改 SQLite 或只写 DB（server 未运行时的 CLI 回退）不会触发热更新——服务下次启动或通过 API/CLI 写入后生效；
- 全部 upstream 被剔除 → `503 NO_HEALTHY_UPSTREAM`。

### SSE 与 WebSocket

- **SSE**：Node `http1` 传输，不缓冲、不压缩；收到上游响应头后取消空闲超时，事件块随到随发；`curl -N` 可验证增量；前置代理需关闭缓冲；
- **WebSocket**：`gateway.server.on('upgrade')` + `ws`（`noServer`），不经过 HTTP 路由；同一套路由匹配、健康选择、SSRF 校验；`http(s)` 上游 ↔ `ws(s)`；保留 path+query；`Sec-WebSocket-Protocol` 全部发给上游，只回显上游选中的协议；不协商 `permessage-deflate`；上游握手超时 = `upstreamTimeoutMs`；转发 `route.headers`、`X-Forwarded-*`、`x-request-id`，`Host` 为上游 host；握手前失败（含无路由/SSRF/无健康 upstream/握手失败或超时）返回 HTTP JSON（404/403/503/502）后关闭；成功后双向转发并处理 close/error/背压；
- 说明：WS 失败返回的是 HTTP JSON（不是 WS 帧），多数客户端只显示握手失败，可看网关日志或 `curl -i` 诊断。

### 请求头、request-id 与 hop-by-hop

- **`x-request-id`**：入站合法（`[A-Za-z0-9._:-]{1,128}`）则沿用，否则 `randomUUID`；响应头回显；透传上游；日志带 `requestId`、`method`、`path`、`status`、`durationMs`；错误体 `error.requestId` 对齐；
- **`X-Forwarded-For`**：已有则追加 `, <remoteAddress>`，否则设为 `remoteAddress`；**`X-Forwarded-Proto`**：按网关与客户端之间是否 TLS 为 `http`/`https`；**`X-Forwarded-Host`**：原始 `Host`；`Host` 改写为上游 host；`route.headers` 合并（可覆盖客户端同名头；但 `x-request-id`、`X-Forwarded-*` 始终由网关写入）；
- **hop-by-hop 不转发/不回传**：`connection`、`keep-alive`、`proxy-connection`、`proxy-authenticate`、`proxy-authorization`、`te`、`trailer`/`trailers`、`transfer-encoding`、`upgrade`，以及 `Connection` 头中列出的头；客户端其余头原样转发；上游响应头（除逐跳）原样返回；3xx 原样透传、不跟随；
- 自定义头不能覆盖：上述逐跳头 + `host`、`content-length`、`expect`；
- 网关错误统一 `{error:{code,message,requestId,details?}}`，不泄露堆栈/内部细节。

### 超时、请求体与错误码

- `gateway.upstreamTimeoutMs`（默认 30000，100–600000）：HTTP 转发连接/空闲超时、WS 上游握手超时；SSE 收到响应头后取消空闲超时；HTTP 超时 → `504 GATEWAY_TIMEOUT`；WS 握手失败或握手超时 → `502 BAD_GATEWAY`（JSON 后关闭）；
- `gateway.maxBodyBytes`（默认 10485760 = 10 MiB；最小 1024，最大 1 GiB）：`Content-Length` 超限转发前直接 413；chunked/未知长度用限长流包装，超限时中止并返回 413；请求体不解析不缓冲；
- 错误码：`400 INVALID_PATH`、`403 UPSTREAM_NOT_ALLOWED`、`404 NO_ROUTE`、`413 PAYLOAD_TOO_LARGE`、`502 BAD_GATEWAY`、`503 NO_HEALTHY_UPSTREAM`、`504 GATEWAY_TIMEOUT`、`500 INTERNAL_ERROR`；路由 CRUD 的 SSRF 失败也是 400（非法 URL/协议/凭据）或 403（不在范围），`details.reason` 有 `invalid-url`/`unsupported-protocol`/`credentials-not-allowed`/`address-not-allowed`/`resolved-address-not-allowed`/`dns-resolution-failed`（网关连接时多候选拒绝原因汇总于 `details.refusals`）。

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
pnpm sciwork routes add --name app --prefix /app --upstream http://127.0.0.1:9000
curl -i http://localhost/app/

# 带 host 的路由（用 app.localhost 访问；host 只写主机名）
pnpm sciwork routes add --name app --host app.localhost --prefix / --upstream http://127.0.0.1:9000
curl -i http://app.localhost/

# 接入你自己部署/托管的 Gitea（示例：https://gitea.example.com 或本机 127.0.0.1:3000）
# 公网目标需先加入 security.allowedUpstreamHosts，或使用本机隧道/内网地址
pnpm sciwork routes add --name my-gitea --host gitea.localhost --prefix / --upstream http://127.0.0.1:3000
# 若 Gitea 的 ROOT_URL 带子路径（如 /gitea/）而自身路由在根路径，按实际行为设置：
pnpm sciwork routes add --name my-gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000

pnpm sciwork routes list
pnpm sciwork routes remove app
```

> v0.3.0 起不再自动创建/维护 `gitea` 路由；Gitea 部署、ROOT_URL、代理前缀与健康路径由你自行配置，sciwork 只负责按路由转发。健康检查路径是相对于 upstream 的路径（如 `/api/healthz`），不包含路由前缀。
>
> **保留前缀（v0.7.0）**：`/devdock` 及其子树默认保留给内置工作台（见上文）；`routes add` 本地预校验/API `ROUTE_PREFIX_RESERVED` 都会以中文报错拒绝（rc=1）。`/` 可作根/host 路由（会覆盖根路径导航门户），`/devdock-extra` 可作普通路由。

## CLI 与 server 的多进程访问策略

sciwork 采用**单机多进程共享 SQLite** 的轻量模型，不引入额外守护进程：

| 访问方                                                                                                   | 数据库连接与行为                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server`（控制 API + 网关 + 仓库管理/索引）                                                              | 启动时用 `openDatabase` 打开 `<dataDir>/devdock.db`：WAL、`foreign_keys=ON`、`busy_timeout=5000`、`synchronous=NORMAL`，自动应用迁移；`doc_repos`/docs 的克隆、同步、索引都由 server 执行 |
| CLI 的 API 优先命令（`routes list/add/remove`、`index`、`status`、`docs discover/add/list/sync/remove`） | 先做约 900ms 的 `/api/v1/health` 快速探测；可达则调用运行中的 API（路由写入立即热生效；docs 全部走 API）                                                                                  |
| `docs` 命令                                                                                              | **纯 API 客户端，无离线回退**：服务未运行时明确提示先 `serve --daemon` 并 rc=1，不写配置/不碰 DB                                                                                          |
| CLI 的离线回退（仅 `routes` 与 `index`）                                                                 | `routes` 可打开同一 `<dataDir>/devdock.db` 写入，服务下次启动后生效；`index` 可本地 DocIndexer 按 DB `doc_repos` 回退（不读本地文档目录）。两者都会做 0.9s 健康预检                       |
| `serve --daemon` 的 server 进程                                                                          | 与 CLI 分离；CLI 只负责 spawn/健康轮询/写 pid/重定向日志；`serve --stop` 依据 pid 文件发送终止信号                                                                                        |
| 仓库索引                                                                                                 | 无 watcher；`docs add/sync/remove` 由 server 执行后自动重索引；`index` 只重建 DB 中 `doc_repos` 的文档                                                                                    |

**并发要点**：

- SQLite WAL 允许读写并发，但**写者串行**；`busy_timeout=5000` 会自动重试最多约 5 秒；通常不会损坏数据，但多写者会偶发 `SQLITE_BUSY` 或延迟；
- **优先让运行中的 server 做写操作**（CLI 默认如此：API 优先）——这是推荐路径；`docs` 命令**只能**走 API；
- 不要同时启动**两个 server** 指向同一数据目录（端口会冲突；即使改端口也会双 indexer/双 registry 争用，`repos/` 操作可能互相覆盖）；不要在网络文件系统/NFS 上让多台机器同时写同一个 SQLite；
- 增量算法有 `mtime+size` 快速跳过与 `sha256` 复核，重复索引是幂等的（`unchanged` 计数增加，不重复渲染）；但仓库内容更新请用 `docs sync`（服务端 fetch+reset），不要手工改 `repos/`；
- server 优雅关闭（SIGINT/SIGTERM）会关闭 listener、WS、indexer/registry 与 DB；WAL 文件正常关闭后可合并；
- `status` / `open` 等只读命令不写 DB；`serve --stop` 通过 pid 文件停止 server，不影响数据与配置。

## 常见问题

更完整的排查步骤（含命令与日志位置）见 [故障排查](docs/guide/troubleshooting.md)；这里是最常见问题的快速索引。

| 问题                                                                                    | 快速处理                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **端口冲突**：3001/80 被占用                                                            | `ss -ltnp \| grep -E ':(3001\|80)'`（自定义端口时替换）查占用；`init` 会建议/自动选空闲端口；改 `server.port`/`gatewayPort` 后重启 `serve`；80 被占用/无权限时可用 `DEVDOCK_GATEWAY_PORT=18480` 或 `gatewayHost: 127.0.0.1`。详见 [端口冲突](docs/guide/troubleshooting.md#端口冲突)                                                                                                                                                              |
| **502 Bad Gateway**                                                                     | 上游没监听/端口或 host 错/只绑了别的地址/WS 握手失败；`curl` 直连 upstream 对比，带 `x-request-id` 查 `~/.devdock/logs/server.log`。详见 [502](docs/guide/troubleshooting.md#502-bad_gateway)                                                                                                                                                                                                                                                     |
| **504 Gateway Timeout**                                                                 | 上游慢或卡住；`curl -w '%{time_total}'` 直连测量；调大 `gateway.upstreamTimeoutMs`（≤600000）并重启；SSE 要 `curl -N` 确认上游分块。详见 [504](docs/guide/troubleshooting.md#504-gateway-timeout)                                                                                                                                                                                                                                                 |
| **403 UPSTREAM_NOT_ALLOWED**                                                            | 目标不在默认允许范围（公网/链路本地/元数据等）；确需公网则把主机名/IP/CIDR 加入 `security.allowedUpstreamHosts`（不要带端口）并重启；查看 `details.reason`。详见 [403](docs/guide/troubleshooting.md#403-upstream_not_allowedssrf-拒绝)                                                                                                                                                                                                           |
| **404 NO_ROUTE**                                                                        | `host` 只写主机名、用 `localhost` 或 `-H 'Host: ...'`；`prefix` 按段边界；检查路由 `enabled`、是否已通过 API/CLI 写入并热生效。详见 [404](docs/guide/troubleshooting.md#404-no_route路由不匹配)                                                                                                                                                                                                                                                   |
| **503 NO_HEALTHY_UPSTREAM**                                                             | 所有 upstream 被健康检查剔除；检查 `healthCheck.path` 是 upstream 自身的路径（如 `/healthz`）、返回 2xx/3xx；临时 `enabled: false` 或 `removeUnhealthy: false`；等待恢复或重启。详见 [503](docs/guide/troubleshooting.md#503-no_healthy_upstream)                                                                                                                                                                                                 |
| **docs 命令报「控制服务未运行」**                                                       | `docs discover/add/list/sync/remove` 必须先 `pnpm sciwork serve --daemon`（或前台 serve）；离线时 rc=1 不写配置/不碰 DB。                                                                                                                                                                                                                                                                                                                         |
| **文档没出现 / 搜索不到**                                                               | 先 `pnpm sciwork docs list` 确认仓库已添加；新 `docs add` 后等待其索引完成；若 `syncError` 按错误修复后 `docs sync <name>`；`docs stats` 看 `repos`/`errors`；再用 `sciwork index` 重建。详见 [索引与搜索](docs/guide/troubleshooting.md#索引与搜索)                                                                                                                                                                                              |
| **多候选/自动选择失败**                                                                 | 先 `pnpm sciwork docs discover <url>` 看候选（path/title/★推荐），再 `pnpm sciwork docs add <url> --path <folder>`；`REPO_FOLDER_REQUIRED`/`REPO_FOLDER_NOT_FOUND` 按提示处理。                                                                                                                                                                                                                                                                   |
| **docs sync 部分失败**                                                                  | 单个失败不影响其它仓库；`docs list` 的 `syncError` 会显示原因（服务端保留旧 docs）；修复 git/网络/权限后 `docs sync <name>` 重试可清除；全量失败会 rc=1。                                                                                                                                                                                                                                                                                         |
| **工作台 401 / 要求 API 令牌**                                                          | v0.7.0 起 `init --yes` 默认自动生成 token（只打印一次，请保存）；在 Web 右上角「API 令牌」填入，本机直连与 `http://localhost/devdock/` 都需要；`/api/v1/health` 与 `/devdock/api/v1/health` 免 token。忘记/更换：看 `config.yaml`（不打印完整值）；删除 `apiToken` 后重新 `init --yes`/编辑/用 `DEVDOCK_API_TOKEN`。未配置时经网关的工作台 API 被拒，本机直连仍可用。详见 [工作台 FAQ](docs/guide/troubleshooting.md#工作台打不开--401--api-令牌) |
| **路由前缀被拒绝（`/devdock`）**                                                        | `routes add --prefix /devdock`、`/devdock/`、`/devdock/x` 是工作台保留路径（`server.workbenchPath`），中文报错 rc=1 且不写 DB/不发 API；改用 `/gitea` 等；`/`（根/host 路由）与 `/devdock-extra` 允许；自定义 workbenchPath（如 `/console`）后 `/console` 子树保留而 `/devdock` 可作普通路由。详见 [路由前缀 FAQ](docs/guide/troubleshooting.md#路由前缀被拒绝reserved-workbench-path)                                                            |
| **Web 未构建**：`/` 返回 404 JSON                                                       | `pnpm --filter @devdock/web build`（或 `pnpm build`）后重启/刷新；`init` 通常自动构建，失败只警告。详见 [Web 未构建](docs/guide/troubleshooting.md#web-未构建--页面异常)                                                                                                                                                                                                                                                                          |
| **主题切换 / 深色模式不生效**                                                           | 顶栏右侧三段控件：**浅色 / 深色 / 系统**（不显示“主题”文字；aria 组名“主题模式”）；默认跟随系统；偏好存 `localStorage['devdock.theme']`，清除站点数据恢复跟随；One Light/Dark + Gitea 平面风格；`/theme-boot.js` 404 时重建 Web 并重启。详见 [主题 FAQ](docs/guide/troubleshooting.md#主题切换--深色模式不生效)                                                                                                                                   |
| **统计/健康状态不自动更新**                                                             | Web 不轮询（v0.6.1）：`/`「刷新仓库」（repos+stats）、`/index`「刷新统计」、`/routes`「刷新」、顶栏 API pill 点击才重取；服务端健康探测仍按 `intervalMs`，页面显示点击后的快照；详见 [刷新 FAQ](docs/guide/troubleshooting.md#统计--健康状态不自动更新--点击刷新没变化)                                                                                                                                                                           |
| **日志在哪**                                                                            | daemon：`~/.devdock/logs/server.log`；前台：终端；`DEVDOCK_LOG_FILE` 写文件；`DEVDOCK_LOG_LEVEL=debug`；用 `x-request-id` 在日志中对齐。详见 [日志位置与采集](docs/guide/troubleshooting.md#日志位置与采集)                                                                                                                                                                                                                                       |
| **旧 v0.3 的 `docs.roots`/`docs.watch`、`index --watch`、`docs add --name/--no-index`** | v0.4.0 已移除：本地文档目录不再索引；`docs.roots`/`docs.watch` 加载时剥离并在保存后移除；`index --watch` unknown option（rc=1）；用 `docs discover/add` 添加仓库、`docs sync` 更新；详见 [从 v0.3 升级](#从-v03-升级到-v040)                                                                                                                                                                                                                      |
| **旧 v0.2 的 `up/down/logs/restart` 报 unknown command**                                | v0.3.0 已移除这些命令与 Docker/Gitea 编排；请自行管理 Gitea 等容器，用 `routes add` 接入、`docs add` 导入；旧 `gitea`/`runner` 配置加载时忽略并在保存后移除。详见 [从 v0.2.x 升级](#从-v02x-升级到-v030)                                                                                                                                                                                                                                          |
| **旧配置加载警告/未知字段**                                                             | 顶层 `gitea`/`runner`、`docs.roots`/`docs.watch` 会被忽略（重写后移除）；其它未知顶层键仍报错，请按错误字段修正。                                                                                                                                                                                                                                                                                                                                 |
| **重置 / 清理**                                                                         | `serve --stop` → 需要时删除 `~/.devdock`（DB、日志、pid、repos）与 `~/.config/devdock/config.yaml`（确认路径）；只重建索引用 `pnpm sciwork index`；旧的 Docker 卷/容器由你自己管理。详见 [重置与清理](docs/guide/troubleshooting.md#重置与清理)                                                                                                                                                                                                   |
| **`doctor` 说 git 缺失**                                                                | `docs add/sync` 由服务端执行 git 克隆/同步，需要 git（建议 ≥2.25）；安装 git 或忽略该警告（其它功能不受影响）。                                                                                                                                                                                                                                                                                                                                   |

## 开发与测试

### 开发

```bash
pnpm install

# 终端 A：后端（源码热重载；需要已有可读配置）
pnpm dev:server

# 终端 B：前端 Vite（http://localhost:5173，/api 代理到 127.0.0.1:3001）
pnpm dev:web
```

- 开发模式下，先用 `pnpm sciwork init`（或手写配置）生成 `config.yaml`；`dev:server` 需要 3001 可用，若 `serve --daemon` 已在运行先 `pnpm sciwork serve --stop`；
- 前端构建产物由 server 在 `apps/web/dist` 托管；`DEVDOCK_WEB_DIST_DIR` 可改路径；
- 代码分层（按现有源码约定）：`routes → controller → service → repository`；`packages/shared` 只放纯 schema/常量/纯函数（不导入 Node 内置）；`packages/core` 不依赖 Fastify/React；`apps/server` 负责 Fastify + 网关；`apps/cli` 负责命令与向导；
- ESM + TypeScript strict（`noUncheckedIndexedAccess`、`noImplicitOverride` 等）；相对导入带 `.js` 后缀；不使用 `any`；服务端日志用 pino；CLI 输出封装在 `apps/cli/src/ui`。

### 检查与构建

```bash
pnpm typecheck       # 所有包 tsc --noEmit
pnpm lint            # ESLint 9 flat config，--max-warnings=0
pnpm test            # 各包 Vitest（core、server、cli、web 等）
pnpm build           # web → server → cli 等全部构建（tsup / vite）
pnpm check           # typecheck + lint + test
pnpm format:check    # Prettier 格式检查（pnpm format 可自动修复）
```

- 单包：`pnpm --filter @devdock/core test`、`pnpm --filter @devdock/server test`、`pnpm --filter @devdock/web test`、`pnpm --filter @devdock/cli test`；
- 构建产物：`apps/web/dist/index.html` + assets（含 `theme-boot.js`）、`apps/server/dist/server.js`、`apps/cli/dist/index.js`（带 shebang）；
- 构建后可直接运行：`node apps/cli/dist/index.js --help`、`DEVDOCK_CONFIG=... node apps/server/dist/server.js`；
- 文档自检：`node scripts/check-docs.mjs`（`--verbose`）；真实 YAML 合法性、渲染与清洗、索引与搜索由 core 单测与真实运行验证；
- 黑盒 smoke：`tests/e2e/smoke.mjs` 针对已启动实例运行（覆盖 health、Web/theme-boot、**网关门户 / `/devdock` 工作台 / API 令牌 401-200**、仓库 discover/add/卡片/文件夹树/folder 过滤、docs、搜索、详情/资源、**数学公式 KaTeX**、route CRUD 热更新与门户路由列表、HTTP 头/2MB、SSE、404/SSRF、WS 等）；`E2E_REPO_URL`（必需）、`E2E_REPO_FOLDER`、`E2E_API_TOKEN`（配置了 token 时）指定测试仓库与令牌，脚本结束时自动删除该仓库；v0.7.0 最终构建后实测 **19/19** 通过；
- 真实 e2e 使用独立 `HOME`、数据目录/配置与端口（如控制 13401、网关 18480，避免占用默认 80）；`docs` 测试可用本地 `git http-backend`（smart-HTTP）作为 GitHub/Gitea 风格仓库，不会触碰已有 `local-workbench-*` 容器或真实数据。

### 验证方法与结果

> 以下为 **v0.8.0 最终验收**（CLI 更名 sciwork + 可选 Docker 部署；不新增业务逻辑）并保留 **v0.7.0 全量基线（2026-12-22，WSL）**。环境：Node 26.15.1 / pnpm 12.30.1。v0.8.0 的 typecheck/lint/test/build、CLI、Docker 构建与短测、黑盒 smoke 均已在最终代码与构建上复核；下方未标注 v0.8.0 的详细 e2e/视觉/刷新行仍是上一轮 v0.7.0 基线。

| 验证项                                                                    | 命令 / 方法                                                                                                                                                  | 真实结果                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI 更名（v0.8.0）                                                        | `pnpm sciwork --help`；`pnpm sciwork --version`；旧 `devdock` 命令                                                                                           | 帮助/`--version` 显示 **sciwork / 0.8.0**；根脚本 `pnpm sciwork`，子命令 `sciwork init/serve/status/routes/docs/index/open/doctor/help/version`；**原 `devdock` 命令不再提供**（非技术标识外一律 sciwork）；`DEVDOCK_*`、`~/.config/devdock`、`~/.devdock`、`/devdock`、`@devdock/*`、`devdock.db`/`devdock.pid`/`devdock.theme`/`devdock-server` 等兼容保留；旧配置/数据**无需迁移**；**无新增业务逻辑**；CLI 测试 9 files / 166 tests 通过、CLI build 成功。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Docker 部署（v0.8.0）                                                     | `dockers/` + `pnpm run deploy-docker.mjs`：`init` → `up` → 手动 `routes add --name gitea ...` → Gitea 安装向导 → 短测                                        | **真实构建/短测通过（`dockers/README.md` §11）**：`docker compose config` 通过；`docker build`（默认 `node:22-alpine`，builder 编译 `better-sqlite3`）成功，最终镜像 `sciwork:local` **396,263,482 B（约 396 MB）**；`up` 启动 `sciwork`+`gitea` 均 healthy，`/devdock/api/v1/health` 返回 `name=sciwork, version=0.8.0`；`/` 门户 200（工作台卡片）、`/devdock/` 200 且 `<base href="/devdock/">`、无 token stats **401**/带 token **200**；手动 `/gitea` 路由（`--strip-prefix`、upstream `http://gitea:3000`）后 `/gitea/` 200、Gitea `appSubUrl=/gitea`、`appUrl=${SCIWORK_PUBLIC_URL}/gitea/`（`PUBLIC_URL_DETECTION=never`）、`/gitea/assets/...` 200、门户出现 gitea 卡片；`init` 二次幂等且不重印令牌；`down` 后测试容器/网络移除、运行时 `.env`/config/data 清理。                                                                                                                                                                                                                                                                                                         |
| 依赖安装 / 类型 / Lint / 构建                                             | `pnpm install --frozen-lockfile`；`pnpm -r typecheck`；`pnpm -r lint`；`pnpm -r build`                                                                       | **v0.8.0 最终**：安装 **rc=0**；typecheck **rc=0，37s**；lint **rc=0，111s，0 error / 0 warning**；build **rc=0，9s**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 全量测试                                                                  | `pnpm -r test`                                                                                                                                               | **v0.8.0 最终：rc=0，216s，61 files / 783 tests**：shared 1/10、core 17/297、server 14/134、cli 9/166、web **20/176**（manual-refresh 5 与主题 40 保留；新增 base-path 等为 v0.7.0 起既有）；v0.7.0 基线同为 61/783                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 真实 e2e（dist CLI→dist server，独立 HOME/data，控制 13401、网关默认 80） | `init --yes` → 门户/工作台/API 令牌 → `open`/`status` → `routes add` → Gitea 风格 upstream → `serve --stop`                                                  | `init --yes` **24.8s**；配置 0600 含 `gatewayHost: 0.0.0.0`、`gatewayPort: 80`、`workbenchPath: /devdock`、32 字符 `apiToken`；`proxy_routes=0`（除内置工作台/门户无自动路由）；**token 仅 stdout 1 次**，stderr/server.log/status 0 次；直连 `/` `<base href="/">`；网关 `/` 门户 200 并列出 `/devdock/`；`/devdock` → **308** `/devdock/`；`/devdock/` 200 且 `<base href="/devdock/">`；`/devdock/theme-boot.js` 200；`/devdock/api/v1/health` 无 token **200**；`/devdock/api/v1/docs/stats` 无 token **401**、带 token **200**；`DEVDOCK_NO_OPEN=1 open` 输出 `http://localhost/devdock/`；`status --json` 的 `gateway` 为 `{url:"http://localhost/", portalUrl:"http://localhost/", workbenchUrl:"http://localhost/devdock/"}`、`apiTokenConfigured: true`；`routes add --prefix /devdock` 与 `/devdock/x` 均 **rc=1** 中文保留错误且未写 DB；`routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:45993`（API source）后门户出现 gitea、`/gitea/hello` **200** `upstream-ok:/hello`、`status` routes=1；`serve --stop` 后 80/13401 释放并清理 |
| 网关工作台 / base path QA（web 真实 dist + mock/真实后端）                | web 测试 + mock QA：`/devdock/` 首页/文档/深链；直连 `/` 对称；文档链接/资产前缀                                                                             | `/devdock/` 下首页/文档/深链全部走 `/devdock/*` 请求、无根路径泄漏/无双重前缀；KaTeX 字体从 `/devdock/assets/...` 200；直连 `/` 对称；文档 HTML 含 `/devdock/docs/...` 与图片 `/devdock/api/v1/assets/...`（由 server 按网关头加前缀，直连保持 `/docs/...`，不写回 DB）；`/devdock/theme-boot.js` 等正常                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 文档自检 / 格式                                                           | `node scripts/check-docs.mjs`；`pnpm exec prettier --check .`                                                                                                | docs 自检 **0 errors / 0 warnings**：13 篇示例（research 3 / course 3 / literature 3 / book 3 / other 1）、88 条相对 `.md` 链接（13 篇有出链）、4 条本地图片引用、2 张 SVG；**docs/guide 7 篇**；README/指南本地链接 **162**；Prettier 全过                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 构建产物（v0.8.0 最终）                                                   | `pnpm -r build`                                                                                                                                              | `apps/server/dist/server.js` **317,720 B**（gzip 80,243 B；KaTeX/markdown-it 等外置）；`apps/cli/dist/index.js` **43,296 B** + 48 个 dist 文件（CLI dist 2.5M，`--version` **0.8.0**）；`apps/web/dist` **1.8M**：`index.html` **1,180 B**、`theme-boot.js` **2,007 B**、JS `index-R1ySyX05.js` **444,095 B**、CSS `index-f_USZmj5.css` **198,007 B**、KaTeX 字体 19×woff2 / 20×woff / 20×ttf                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 黑盒 smoke（v0.8.0 最终构建）                                             | 控制 13401 / 网关 18080（隔离测试实例，避开本机 80）/ `/devdock` / 本地 git smart-HTTP 仓库 + token；`E2E_API_TOKEN`、`E2E_REPO_URL`、`E2E_REPO_FOLDER=docs` | **All 19 smoke checks passed**（最终 dist，v0.8.0）：门户 `/` 200 含 `/devdock/`、`/devdock` 308 重定向、`/devdock/` 带 `<base href="/devdock/">`、theme-boot 200、`/devdock/api/v1/health` 无 token 200、`/devdock/api/v1/docs/stats` 无 token **401** / 带 token **200**；门户列出手动添加的 `e2e-echo` 路由；仓库清理 `[]`；`health=ok v0.8.0 \| repo=handbook docs=13 \| docs=13 tags=39 \| toc=9 links=4 \| fts=5 like=6`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 门户 / 网关工作台视觉 QA（headless Chromium + 真实后端）                  | 真实门户 `/` light/dark（1440×1100，`prefers-color-scheme`）；`/devdock/` 无 token 壳页；真实 dist + mock API 下 `/devdock/` 全流程                          | 门户 light/dark 截图人工查看：One Light/Dark 配色、Gitea 简洁卡片、工作台卡片 + 手动添加的 `/gitea/` 卡片、健康摘要、空态/页脚均正常；`/devdock/` 无 token 时正确显示「API 需要访问令牌」横幅/错误态（`base href="/devdock/"`、资源与 API 走 `/devdock/*`）；真实 dist + mock API 的 `/devdock/` 首页/文档/深链全部请求 `/devdock/*`、无根路径泄漏/双前缀、KaTeX 字体从 `/devdock/assets/` 200；直连 `/` 对称；未用真实 token 在真实浏览器中完成全页渲染（token/API 由 e2e 与 base 集成测试覆盖）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 主题 / 视觉 QA（v0.6.0 基线，仍代表工作台配色/布局）                      | v0.6.0 的 36 张 light/dark/移动/Modal/仓库右树截图（`/tmp/devdock-v06-shots/` 不提交）+ 审计                                                                 | 工作台配色/右树/主题 40 测试保留；v0.7.0 新增门户 light/dark 截图与 `/devdock/` 壳页；旧 CSS 死规则保留（无 TSX 引用、审计无旧色/无渐变）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 安全 / 刷新回归（前几轮基线）                                             | 安全测试；manual-refresh 5；服务端健康探测                                                                                                                   | 原始 HTML `<math>` 仍清洗、KaTeX 后置注入/`trust:false`；Web 仍不轮询（`/`、`/index`、`/routes`、API pill 点击刷新）；服务端 `ProxyRegistry` 仍按 `intervalMs` 探测；v0.7.0 新增：未配置 token 时网关 `/devdock/api/*` 返回 **403 `WORKBENCH_TOKEN_REQUIRED`**（仅 `/devdock/api/v1/health` 豁免）；配 token 后 `/devdock/api/*` 与直连 3001 都按管理 API guard 校验（`/devdock/api/v1/health` 免 token）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

> **说明**：v0.8.0 仅做 CLI 命令名更换与可选 Docker 部署文件，不新增业务逻辑；上表标注 v0.8.0 的为最终复核结果，其余详细行保留为 v0.7.0 最近一次全量基线；v0.3.0 及更早的 Docker/Postgres e2e 仅保留在 CHANGELOG 历史。

## 依赖选型说明

> **v0.6.0** 仅重构 Web 配色/美术与仓库详情布局，**未新增 npm 依赖**，也未引入外部字体、图标或图片库（系统字体 + 现有 Icon；favicon 换 One 蓝）。**v0.6.1** 仅取消前端自动刷新并改为手动刷新，同样无新依赖。**v0.7.0** 起 server 把 KaTeX/markdown-it 等第三方依赖显式声明在 `apps/server/package.json` 并**外置**（不再打进 `server.js`），server dist 因此降至约 310 KB；`pnpm-lock.yaml` 已更新，`pnpm install --frozen-lockfile` 通过，无需用户操作。
>
> 原则：**以 Node ≥20 为最低运行时，选择同一代互相验证过、API 稳定的工具链**；不盲目追最新 major，避免新 major 提高最低 Node 版本、改变配置格式或与插件生态错位，导致安装/构建不可复现。实际版本以 `package.json` / `pnpm-lock.yaml` 为准。

### 为什么 pin 这些版本，而不是都用最新 major

- **Node ≥20、推荐 22 LTS**：`engines.node: >=20`；tsup 目标 `node20`。Vite 6、Vitest 3、TypeScript 5.9、ESLint 9、tsup 8、better-sqlite3 12 这一组在 Node 20/22 上成熟稳定；更新的 major（TypeScript 6、ESLint 10、Vite 7+、Vitest 4+ 等）往往抬高 Node 下限或带来配置/插件迁移成本；本项目当前不需要这些新 major 的特性；
- **TypeScript 5.9**（`typescript-eslint` 8.x 配套）：支持项目使用的 strict 选项（`noUncheckedIndexedAccess`、`noImplicitOverride`、`verbatimModuleSyntax` 等），与 ESLint 9 flat config + typescript-eslint 8、Vite 6 工具链配合稳定；
- **ESLint 9**（flat config，`@eslint/js` 9 + globals 16）：配置集中在根 `eslint.config.js`；`--max-warnings=0`；
- **Vite 6 + @vitejs/plugin-react 4 + Vitest 3**：Vite 6 与 Vitest 3 属同一代兼容组合，React 19 与 plugin-react 4 可用；
- **better-sqlite3 12**（^12.11.1）：同步 API 适合单进程 CLI/server 与事务化索引；对 Node 20/22 提供预编译/可编译支持；与 FTS5 配合直接执行原始 SQL；`pnpm-workspace.yaml` 的 `allowBuilds` 明确允许 `better-sqlite3` 与 `esbuild`，禁用 `cpu-features`、`protobufjs`、`ssh2` 构建脚本；
- **tsup 8**（esbuild）：server/cli 用 `tsup` 将 `@devdock/*` workspace 源码内联（`noExternal: [/^@devdock\//]`），第三方依赖保持 external 以尊重 pnpm 严格依赖布局；产物 ESM、`target: node20`、带 sourcemap；CLI 通过 banner 加 shebang；
- **仓库化文档**：v0.4.0 的仓库发现/克隆/同步由 `packages/core/src/repos` 用系统 `git`（sparse-checkout）实现，**不引入 simple-git/octokit/nodegit 等额外大依赖**；CLI 也不再依赖 `chokidar`（本地 watch 已移除，服务端没有 watcher）；v0.3.0 起已移除 `dockerode` 与所有容器/数据库编排依赖；
- 其它：Fastify 5、React 19、React Router 7、TanStack Query 5、zod 4、yaml 2、markdown-it 15、sanitize-html 2、highlight.js 11、gray-matter 4、ipaddr.js 2、ws 8、pino 10、commander 15、@clack/prompts 1、picocolors 1 —— 按功能最小化引入（未引入 Tailwind、组件库、drizzle-kit、shiki、@fastify/http-proxy、@fastify/websocket）。

### 为什么用 `@fastify/reply-from` + 自写 `ws`，而不是 `@fastify/http-proxy`

- 我们需要**按请求动态解析 upstream**（host+prefix 匹配、轮询、健康剔除、SSRF 校验、路径剥离），而不是「一条路由一个固定 target」；`@fastify/http-proxy` 的高层封装更偏向静态配置与内置 http-proxy 行为，定制动态目标、错误信封、头部卫生与健康选择的成本更高；
- `@fastify/reply-from` 更底层：`reply.from(targetUrl, { timeout, rewriteRequestHeaders, rewriteHeaders, onError })` 可逐请求指定目标与超时，使用 Node `http1` 传输（避免 undici 的 body timeout 切断 SSE），并自动处理逐跳头；我们在此之上用 `onError` 映射 `504 GATEWAY_TIMEOUT`/`502 BAD_GATEWAY` 等统一 JSON；
- WebSocket 用 `ws` 的 `WebSocketServer({ noServer: true })` 监听 `gateway.server` 的 `upgrade` 事件，复用同一套 `ProxyRegistry` 匹配/SSRF/健康逻辑；不引入 `@fastify/websocket`；
- 请求体不解析：网关移除默认 parser 并把原始流交给 `reply.from`；自写 `body-limit` 限长流统一 413；
- 只保留一个代理实现（reply-from）与一个 WS 实现（ws），依赖更少、行为更可控。

### 为什么程序化迁移，而不是 drizzle-kit

- sciwork 需要**开箱即用**：server/CLI 打开数据库（`openDatabase`）时自动应用迁移，不要求用户额外执行 `drizzle-kit migrate`，也不依赖构建时生成的迁移目录；
- Schema 里有 FTS5 虚拟表、同步触发器和 `json_each` 等 SQLite 特性，Drizzle schema 无法完整表达，必须写原始 SQL；在 `migrations.ts` 里按版本管理这些 DDL/DML 更透明、可控、可测试（迁移幂等、触发器同步均有单测）；
- 运行时查询仍用 Drizzle ORM 做类型安全 CRUD；`drizzle-kit` 的交互式迁移生成流程对本项目是额外工具链，并非必需；
- 迁移在事务中幂等应用，测试覆盖 `applyMigrations` 重复执行与 FTS 触发器（中文 trigram MATCH）；`doc_repos` 等新表随迁移自动创建，无需手工数据迁移。

### 为什么 highlight.js，而不是 shiki

- `markdown-it` 的 `highlight` 回调是**同步**的；`highlight.js` 可同步高亮并返回 HTML（`<pre class="hljs" data-language="…"><code class="hljs language-…">…</code></pre>`），未知语言安全转义；`shiki` 需要异步加载/初始化（TextMate 语法、WASM/正则引擎、主题），引入额外的异步渲染管线与较大体积；
- sciwork 只需要服务端同步渲染、CSS 类高亮、离线无网络依赖；主题/令牌类可用少量自定义 CSS 覆盖；
- 安全：高亮输出由 `markdown-it` 生成、经 `sanitize-html` 白名单清洗；未知语言走转义回退，不执行任何语法扩展。

### 为什么用 `ipaddr.js` 做 SSRF 校验

- SSRF 策略需要正确判定 IPv4/IPv6 的 loopback、private、unique-local、link-local 等范围，并支持白名单的**精确 IP 与 CIDR**；手写字符串前缀/数值比较容易在 IPv6、IPv4-mapped IPv6（`::ffff:127.0.0.1`）、非规范写法上出错；
- `ipaddr.js` 提供 `parse`/`parseCIDR`/`range()` 等成熟实现；对主机名解析出的全部 A/AAAA 逐一校验，对白名单条目做归一化与网段匹配；拒绝 `169.254.169.254` 等元数据地址、CGNAT、`0.0.0.0`、组播等；
- 同时用于白名单的 `*.suffix` 等规则，比在业务代码里堆正则更可靠、可单测。

### 为什么自实现 markdown-it 数学规则 + KaTeX，而不是 markdown-it-katex

- **自定义 markdown-it 行内/块级规则**：严格处理 `$`/`$$` 的边界（货币金额、`\$` 转义、未闭合、code span/围栏代码块不解析）；`$$` 严格要求匹配闭合，未闭合保持文本，不会吞到文末；`$$...$$` 在段落中也按 display 渲染；选项/未闭合边界均可单测；
- **未使用 `@vscode/markdown-it-katex` / `markdown-it-katex`**：CJS 插件在 server 的 tsup/tsx 打包路径下存在 `plugin.apply` 互操作问题；自实现规则更可控、无该依赖；
- **KaTeX 0.16.47**：`packages/core` 用于同步渲染 HTML + MathML 并按 TeX 源建索引；`apps/web` 引入 `katex/dist/katex.min.css` 与字体（Vite 本地打包，无 CDN/外链）。`packages/core` 仍无 chokidar/dockerode；CLI 无新直接依赖（core bundle 含 KaTeX）；
- 安全：KaTeX 输出不进 sanitize-html 白名单，而是在 sanitize 之后用随机占位符注入（详见 [安全边界](docs/guide/security.md#35-数学公式katex的信任边界)）；不引入 MathJax（体积/异步/网络字体）或远程渲染服务。

### 其它关键依赖

| 依赖                                                                                  | 作用 / 选择理由                                                                                                                                                      |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zod` 4                                                                               | `packages/shared` 中统一的配置/DTO/请求校验 schema；服务端/CLI/Web 共用，错误可转为安全字段摘要                                                                      |
| `gray-matter` + `yaml`                                                                | frontmatter 解析（支持 YAML/JSON）；配置序列化 round-trip                                                                                                            |
| `markdown-it` + `markdown-it-anchor` + `markdown-it-task-lists` + `sanitize-html`     | GFM 渲染、中文友好标题锚点、TOC、严格清洗（allowlist）                                                                                                               |
| `ws` 8                                                                                | 网关 WebSocket 升级、双向转发、背压与关闭清理；与 `@fastify/reply-from` 解耦                                                                                         |
| `pino` 10（`pino-pretty` dev）                                                        | 结构化 JSON 日志；每条带 requestId/method/path/status/durationMs；可写文件                                                                                           |
| `commander` 15 + `@clack/prompts` 1 + `picocolors` 1                                  | CLI 参数解析、交互向导与终端 UI；向导纯逻辑与展示分离，便于单测                                                                                                      |
| `@fastify/*`（cors 11、helmet 13、static 11、swagger 9、swagger-ui 6、reply-from 12） | 与 Fastify 5 配套的官方/生态插件；CORS、安全头、静态 Web、Swagger 文档、代理底层                                                                                     |
| 系统 `git`（非 npm 依赖）                                                             | v0.4.0 仓库发现/克隆/同步；缺失时仅影响 `docs discover/add/sync`（`doctor` 警告）                                                                                    |
| `katex` ^0.16.47（core + web）                                                        | 数学公式同步渲染（KaTeX HTML + MathML）；web 侧打包 CSS/字体本地提供；`trust:false`、`strict:'ignore'`、`throwOnError:false`、`maxExpand:1000`、`maxSize:20`；无 CDN |
| `Playwright` 等浏览器自动化                                                           | **未引入**：Web 以纯函数/组件/jsdom 测试为主；主题视觉 QA 用 Chromium headless 截图人工抽查；减少重依赖                                                              |

## 安全边界与明确不做范围

> 完整威胁模型、加固清单与逐项说明见 [安全边界](docs/guide/security.md)。这里给出结论。

**做了什么**：

- **控制 API/Web 默认 `127.0.0.1:3001`（仅本机）**；**网关默认 `0.0.0.0:80`**（便于服务器部署，对网络可见）。根 `/` 为导航门户、`/devdock/` 为工作台；`apiToken` 默认由 `init --yes` 自动生成，配置后所有管理 API（`/health` 除外，含 assets、docs repos、经网关的 `/devdock/api/v1/*`）强制 `x-api-token`/Bearer（本机直连也一样）——常量时间比较，token 不写日志/错误/status；未配置 token 时直接控制端仅回环可用，经网关的工作台 API 被拒绝（仅静态资源/health 可用）。**网关上的用户路由仍无认证**；不要默认把带敏感 upstream 的网关暴露到不可信网络。
- CORS 仅允许 `server.corsOrigins`；helmet 安全头（CSP、`nosniff`、frameguard、referrer policy 等）；CSP 为兼容本地开发与 Swagger UI 允许 inline 脚本/样式（图片允许 `data:`/`blob:`），XSS 主防线是服务端 Markdown 清洗；启用 TLS 时发送 HSTS；
- Markdown 严格白名单清洗 + `rel="noopener noreferrer"` + 外链 `target="_blank"`；资源接口 `realpath` 越界校验、扩展名白名单、SVG 沙箱 CSP；`/docs/*` 路径安全校验；搜索 snippet 先转义后只插 `<mark>`；**数学公式**：原始 HTML 的 `<math>`/`<svg>`/`<script>` 仍被清洗；仅 KaTeX 可信输出在 sanitize 后以随机占位符注入，`trust:false` 禁用 `\href`/`\url`/`\htmlStyle` 等，`\text{<script>}` 等被转义；CSP 无新增外链，CSS/字体同源；
- 仓库导入：服务端按 URL 用系统 git 克隆/稀疏检出；拒绝 URL 内凭据/查询串/片段；凭据由服务端 git credential helper/SSH 处理，sciwork 不保存；`repos/`、`doc_repos`、`docs` 都在本机；`docs sync` 会 `fetch+reset` 覆盖检出目录内的本地修改；
- 网关 SSRF：默认只允许本机/内网/`localhost`/`*.localhost`；默认拒绝公网、链路本地（含云元数据）、CGNAT、`0.0.0.0`、组播；白名单显式追加（精确 host、`*.suffix`、IP、CIDR）；每次连接/探测前校验；逐跳头剥离；请求体上限；错误不泄露堆栈；
- TLS 支持：手工 cert/key，控制 API 与网关都启用 HTTPS，WS 为 `wss`；非 ACME；
- 配置/日志/数据：`config.yaml` 原子写入 `0600`；API token 不写日志/错误；文档、检出副本、索引与日志都在本机；**运行时 CLI 不编排/管理 Docker 资源或凭据**（v0.3.0 起移除 `up/down/restart/logs`；旧 `gitea`/`runner` 段加载时忽略、保存后移除）。v0.8.0 的可选 Docker 部署由 `dockers/` + `scripts/deploy-docker.mjs` 管理 sciwork/Gitea 容器；其 `.env`/`config`/`data` 权限与备份由部署者负责；
- 主题偏好（`localStorage['devdock.theme']`）只是外观设置，不含敏感信息；`theme-boot.js` 为本地静态脚本、无外部请求。

**明确不做 / 非目标**（当前版本）：

- 多用户账户、OAuth/OIDC/LDAP、RBAC、多租户/团队隔离、审计日志、细粒度路由权限；
- 运行时 CLI 的 Docker 编排（v0.3.0 起移除 `up/down/restart/logs`）；v0.8.0 只提供**可选** Docker Compose 部署文件（`dockers/`，sciwork + Gitea），不包含 act_runner/Postgres 管理，也不自动创建路由；其它服务请自行部署/托管，用通用路由和 docs 导入接入；
- 网关认证（**用户路由**仍无认证；内置工作台 API 由 `apiToken` 保护）、WAF、速率限制、IP 黑名单、DDoS 防护；网关按设计是「谁能访问端口并匹配路由谁就能用路由」——v0.7.0 默认 `0.0.0.0:80`，只在本机使用请将 `gatewayHost` 改为 `127.0.0.1` 并自选端口；
- 公网级暴露：默认网关 `0.0.0.0:80` 已面向网络，请自备 TLS/前置代理/防火墙与访问控制；`server.tls` 只加密客户端 ↔ sciwork 监听端（控制 API 与网关；WS 为 `wss`），网关 → upstream 默认仍是 HTTP；导航门户与工作台静态资源无认证（工作台 API 由 token 守卫）；
- ACME/Let's Encrypt 自动签发/续期/证书热加载（**手工 cert/key 支持**，ACME 不做）；
- Kubernetes/Helm、多机高可用、副本复制、自动故障切换、Windows 服务/systemd 单元/开机自启；
- 镜像仓库（Registry）、Git 镜像同步/远端克隆、Docker 镜像构建；
- 语义/向量搜索、中文分词、同义词、拼写纠错、LLM 问答（当前仅 BM25 trigram + LIKE 回退）；
- Mermaid、目录嵌入等渲染；数学公式仅支持 KaTeX 标准 TeX（`$`/`$$`，不支持 `\(...\)`/`\[...\]`）；
- 密钥管理/Vault、静态数据加密、自动备份、日志轮转、自动升级/依赖巡检；
- 对自行部署的 Gitea 等服务的漏洞修复或隔离保证；其安全由你选择的部署与配置决定。

## 已知限制与下一步

### 已知限制

- **搜索**：trigram 不做中文分词；中文查询需 ≥3 字才走 FTS，两字词/短英文走 LIKE 且最多扫描 5000 行（旧文档可能漏召回）；整 token 子串匹配，查询越长越可能不命中；不支持 `OR`/`NEAR` 等运算符；不提供同义词、纠错、语义向量检索；无结果高亮加权学习。
- **文档来源/索引**：v0.4.0 仅支持 **GitHub / Gitea 仓库**（不接受任意本地目录）；`docs add` 省略 `--path` 时若多候选或 0 候选必须显式 `--path`；只检出单个文件夹；仓库更新仅通过 `docs sync`（无自动定期同步）；没有文件 watcher，本地改动检出目录会被 `sync` 覆盖；`docs remove` 会彻底删除检出与索引（不可恢复）；`repos/` 下 git 克隆需要服务端 git（建议 ≥2.25；partial clone 不被服务端支持时 git 自动退回普通克隆）；私有仓库凭据由服务端 git 配置。
- **文档渲染**：支持 KaTeX 数学公式（`$...$` / `$$...$$`，HTML+MathML；不支持的命令显示红色错误文本）；不渲染 Mermaid、自定义容器；正文内原生 HTML 仅白名单子集；TOC 仅来自标题；`date` 只做字符串规范化；不索引 `.txt`/`.pdf` 等（仅作为资源提供）。
- **资源与 token**：`/api/v1/assets/*` 与其他管理 API 一样受 `apiToken` 保护；Web 对图片做了带 token 的 fetch→blob 处理，但文档内**非图片资源**（PDF/音视频等）的直接链接点击可能 401；外部客户端访问 assets 需要 token。
- **TLS/端点 URL**：v1 的 `server.tls` 仅用于服务端监听（同时作用于控制 API 与网关）；`status`、`/api/v1/...` 等返回的端点 URL 仍按 `http://` 拼接，启用 TLS 时需自行改用 `https://`/`wss://`；无 ACME、无证书热加载、无自动续期。
- **单机单用户**：SQLite 单机；多写者靠 WAL + `busy_timeout` 重试，非多机/高可用方案；两个 server 不应共用同一 DB；无多用户/权限隔离；无审计日志；无速率限制。
- **网关 / 工作台 / 刷新**：**用户路由无 sciwork 认证**（默认 `0.0.0.0:80` 对网络可见；请用防火墙/TLS/前置认证，或改 `gatewayHost: 127.0.0.1`）；工作台 API 由 `apiToken` 保护，未配置时经网关 `/devdock/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`（`/health` 豁免），本机 3001 直连无 token 时仍仅回环可用；根门户公开服务名称/前缀/host/健康摘要（不显示 upstream URL），根路由可覆盖门户；`routes` 不能占用 workbenchPath 子树。`host` 路由依赖 DNS/hosts 解析；`upstreamTimeoutMs` 为统一值；不支持 HTTP/2 上游、gRPC、请求/响应改写、缓存、压缩、限流；WS 不协商 `permessage-deflate`；`removeUnhealthy: false` 时仍可能轮询到坏 upstream；健康探测为固定 `GET`。**Web UI 不轮询（v0.6.1）**：数据新鲜度靠手动刷新/操作后刷新；服务端健康探测仍按 `intervalMs` 周期运行，页面展示的是最近一次拉取的快照（看 `lastCheckedAt`）；`refetchOnWindowFocus`/`refetchOnReconnect` 关闭。
- **Docker 部署（v0.8.0，可选）**：`dockers/` + `scripts/deploy-docker.mjs` 为新增可选方案，不改变 CLI 业务逻辑；**不含 act_runner**、不自动创建任何用户路由（需手动 `/gitea`）；Gitea `ROOT_URL` 必须带 `/gitea/` 且 `SCIWORK_PUBLIC_URL`/`SCIWORK_PUBLIC_HOST` 与实际访问一致（否则裸页/资源 404）；域名/HTTPS 还受 DNS 与 ICP 备案约束（`henize.icu` 当前根域名无解析、`www` 被 ICP 403）；旧 `docker run` Gitea 数据迁移需手工复制 `/data` 并 `chown -R 1000:1000`；镜像 tag/基础镜像升级与漏洞巡检由部署者负责；默认网关 80 对网络可见。
- **历史兼容/升级**：v0.3.0 起 `up`/`down`/`restart`/`logs`、Docker/Gitea/runner/Postgres 部署、自动 `gitea` 路由、Web `/services` 与 `/api/v1/docker/*` 已移除；v0.4.0 起本地文档目录、`docs.roots`/`docs.watch`、`index --watch`、`docs add --name/--no-index`、`source.json` 与旧本地 git 导入已移除。旧配置段会被忽略/保存后移除；旧 Docker 容器/卷/数据与旧本地文档目录不自动清理（自行评估）；旧 `docs.roots` 索引不会自动转换成文档仓库，需重新 `docs add`。
- **平台/交互**：Windows 原生非首选（推荐 WSL2）；`/mnt/c` 上 `git`/文件 IO 可能较慢；未做系统服务/开机自启；CLI 交互向导在非 TTY 必须 `--yes`；`doctor` 是辅助检查；`init` 自动构建 Web 失败时只警告。
- **日志/运维**：pino JSON 日志不自动轮转；无内置备份调度；无 Web 多语言（中文界面）。
- **测试**：Web 以 Vitest/jsdom 测试为主（v0.7.0：**20 files / 176 tests**（新增 base-path 9 + base integration 2）；manual-refresh 5 用例与主题相关 40 保留）；另用 headless Chromium 对最终 dist + mock API 截 **36 张** light/dark/移动/Modal/仓库右树等截图（v0.6.0 视觉 QA，仍代表当前配色/布局；v0.6.1 仅行为/文案改动、未重做视觉设计；`/tmp/devdock-v06-shots/` 不提交），并对真实后端做 light 截图与 DOM 检查（home/repo/doc；`repo-content` 在 `repo-sidebar` 前、无 `theme-switch-label`）；**未引入 Playwright 自动化浏览器 E2E**，未验证 Firefox/Safari；**旧 CSS 死规则保留**（无 TSX 引用；计算样式审计无旧色/无渐变）；真实后端 UI 验证范围为 light 的 home/repo/doc 截图 + DOM（深色/Modal/移动端由 36 张 mock QA 覆盖）；未做真实 OS 深浅切换的浏览器驱动（由 hook/boot VM/DOM 测试覆盖）。v0.4.0 的 docs 仓库流程通过 CLI 真实 smart-HTTP e2e 验证；自动定期同步、多仓库并发同步、超大仓库性能等未覆盖；部分平台差异（Windows 原生、macOS）未在所有环境实测。

### 下一步（候选方向）

- 搜索：混合排序/语义召回的可选实验模块（保持本地与可解释）、查询类型路由、摘要窗口与字段高亮增强；放宽/可配置 LIKE 扫描上限或为短查询建立额外索引。
- 文档：Mermaid 可选渲染（安全沙箱）、更多 KaTeX 宏/数学增强（如 `\(...\)` 定界符、公式编号）、更多资源类型、标签管理 UI、批量导入/导出、自动/定时同步、多仓库并发同步、导入进度显示。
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
- [Docker 部署说明](dockers/README.md)、[`scripts/deploy-docker.mjs`](scripts/deploy-docker.mjs)（可选 Docker Compose：sciwork + Gitea）
- [`.env.example`](.env.example)、[`scripts/check-docs.mjs`](scripts/check-docs.mjs)

> 仓库当前未附带 `LICENSE` 文件；在维护者明确许可证之前，请勿默认其可对外再分发。问题反馈时请先脱敏（不要贴 `config.yaml`、token、密码或未脱敏日志）。
