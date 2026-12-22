# 文档库、索引与搜索

> 适用于 sciwork **0.10.x**。示例文档见 [docs/sample/](../sample/README.md)；导入 GitHub/Gitea 仓库见 [docs-import.md](./docs-import.md)；代理见 [proxy.md](./proxy.md)；Docker 可选部署见 [README Docker 章节](../../README.md#docker-部署可选v091) 与根 [`Dockerfile`](../../Dockerfile)（单应用 sciwork 镜像，无其它服务容器）。

sciwork 把 **GitHub / Gitea 文档仓库**中选定的文件夹检出到本机并索引进 SQLite，提供中文可用的全文搜索与 KaTeX 数学渲染。**索引与搜索全部在本机完成**，不调用外部搜索服务，也不会上传文档。v0.4.0 起文档来源只有仓库，不再索引本地 Markdown 目录、没有 `docs.roots`/`docs.watch`、没有文件 watcher；**v0.9.x 无 CLI**——用 Web 工作台、HTTP API 或 MCP 工具管理文档仓库与索引。

## 1. 数据流与入口

```text
Web「添加仓库」 / POST /api/v1/docs/repos / MCP add_doc_repo
        ↓ 服务端 git sparse clone（核心 RepoManager）
<dataDir>/repos/<name>/<folder>/（只含所选 docs 文件夹）
        ↓ 登记 doc_repos
DocIndexer：扫描 folder → frontmatter + markdown-it + highlight.js + sanitize-html + KaTeX
        ↓ upsert
SQLite docs / docs_fts（触发器同步）/ index_errors / doc_repos
        ↓
GET /api/v1/docs · /docs/* · /search · /assets/*；Web 页面；MCP search_docs/list_docs/get_doc 等
```

- **Web 入口（v0.7.0 起）**：网关工作台 `http://localhost/sciwork/`（服务器 `http://<域名>/sciwork/`；根 `/` 是导航门户）；本机直连 `http://127.0.0.1:3001/` 仍可用；配置 `apiToken` 后需在右上角「API 令牌」填入。未配置 token 时经网关 `/sciwork/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`（`/sciwork/api/v1/health` 除外）。
- **HTTP API 基址**：直连 `http://127.0.0.1:3001/api/v1`（默认仅本机）；经网关 `http://<host>/sciwork/api/v1`（同一 API，去前缀）。除 health 外管理 API 需 `x-api-token` 或 `Authorization: Bearer`。
- **MCP**：`http://<host>/mcp`；`search_docs`/`list_docs`/`get_doc`/`get_doc_stats`/`reindex_docs` 等（见 [README MCP](../../README.md#mcp-服务)）。
- **无 CLI**：旧 CLI 已删除，不再提供；用 Web、curl 或 MCP；`/index` 是 Web 页面（不是 CLI 命令），可查看统计并重建索引。

## 2. 文档仓库来源与卡片

- **仅仓库来源**：通过 Web「添加仓库」或 `POST /api/v1/docs/repos`（MCP `add_doc_repo`）导入；`docs/sample/` 只是示例文件，不会被自动索引（需放到 GitHub/Gitea 仓库再导入）。
- 服务端用系统 git（建议 ≥2.25）克隆/检出；`sync` 执行 fetch+reset 后重索引；`remove` 删除该仓库 docs/索引错误/检出/登记；没有本地目录扫描/自动监听；上游更新后必须同步。
- **一卡 = 一个 `doc_repos`（仓库 + 所选文件夹）**：同一仓库可多次添加不同 folder → 多张卡片；卡片保留 docs 根内任意深度文件夹树（`folders` 含 `name/parent/docCount/directDocs`，`rootDocs` 顶层直接文档数）；文档 ID 为 `<name>/<docs 根内相对路径>`。
- Web `/` 默认按卡片展示（标题/来源/分支/文件夹/文档数/文件夹数/tags/最近同步/顶层文件夹预览/同步与移除）；添加仓库 Modal 支持自动发现候选 docs、选择/手动 folder、可选标题；仓库详情 `/repos/<name>` 有可折叠文件夹树 + 目录/文档列表；文档详情 `/docs/<id>` 含 HTML/TOC/frontmatter/数学/图片。
- 扫描规则：仅 `.md`/`.markdown`（细节见 core 扫描器）；`docs.ignore` 默认 `.git .obsidian .trash node_modules dist coverage`，以 `.` 开头路径段总跳过；`docs.maxFileBytes` 默认 2MiB（超过记入 `index_errors`）；frontmatter 支持 `title/tags/date/category/description` 等；分类归一化 `research/course/literature/book/other`（中英文别名）。

## 3. 添加/同步/移除（Web 或 curl，无 CLI）

**Web**：`http://localhost/sciwork/` → 填 token →「添加仓库」→ 输入 GitHub/Gitea URL（可带 ref）→ 自动发现推荐 docs 文件夹或手动输入 folder → 添加；成功后首页卡片出现，仓库详情可浏览/同步/移除。

**HTTP API**（`TOKEN` 从配置 `server.apiToken`；以下直连 3001；经网关把基址换成 `http://<host>/sciwork/api/v1`）：

```bash
TOKEN='<server.apiToken>'
BASE='http://127.0.0.1:3001/api/v1'

# 列出已导入仓库（卡片数据）
curl -sS -H "x-api-token: $TOKEN" "$BASE/docs/repos"

# 发现候选 docs 文件夹（GitHub/Gitea URL；可带 ref）
curl -sS -X POST "$BASE/docs/repos/discover" \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo"}'

# 添加（folder 可省略；成功 201 返回 DocRepoView；同仓库不同 folder 可多卡）
curl -sS -X POST "$BASE/docs/repos" \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo","folder":"docs","title":"团队手册","ref":"main"}'

# 单仓 / 同步 / 移除
curl -sS -H "x-api-token: $TOKEN" "$BASE/docs/repos/<name>"
curl -sS -X POST -H "x-api-token: $TOKEN" -H 'content-type: application/json' -d '{}' "$BASE/docs/repos/<name>/sync"
curl -sS -X DELETE -H "x-api-token: $TOKEN" "$BASE/docs/repos/<name>"

# 重建索引（增量重扫 DB 中 doc_repos；不是重新克隆）
curl -sS -X POST -H "x-api-token: $TOKEN" -H 'content-type: application/json' -d '{}' "$BASE/docs/reindex"
```

- 请求字段：`discover {url, ref?}`；`add {url, folder?, ref?, title?, description?}`；`sync` body `{}` 可选；`remove` 无 body。
- 私有仓库凭据由服务端运行用户的 git credential helper/SSH 提供；不要把 token 写进 URL/日志；仓库导入是显式出站，不受网关 SSRF 白名单限制。
- **MCP 仓库工具**：`list_doc_repos`、`discover_doc_repo`、`add_doc_repo`、`sync_doc_repo`、`remove_doc_repo`（与 HTTP 同一套 service/校验）；无 CLI。

## 4. 索引、统计与刷新

- **索引**：`POST /api/v1/docs/reindex`（或 Web `/index`「重建索引」）执行一次增量重扫并等待完成，返回 `indexed/unchanged/removed/errors/...`；启动时也会对 `doc_repos` 做初始重扫；没有 watcher；上游更新用 `sync`。
- **统计**：`GET /api/v1/docs/stats` → `DocStats`（`totalDocs`、`repos[]`、`tags`、`categories`、`folders`、`indexErrors`、`dbSizeBytes`、`lastReindexedAt` 等，最终形状见 `src/shared`/API）；Web `/index` 展示；MCP `get_doc_stats`。
- **搜索**：`GET /api/v1/search?q=...&page=1&pageSize=20&tag=...&category=...&repo=...&directory=...`（`searchQuerySchema`：`q`/`page`/`pageSize`/`repo`/`directory`/`tag`/`category`；**没有 `folder`**；精确 `folder` 过滤用于 `list_docs`/`docs` 列表）；`q` 为空返回 `empty`；所有 token ≥3 字符走 FTS5 trigram（title/tags/path/body 权重），短 token 用 LIKE 回退；`snippet` 中仅 `<mark>` 是可信 HTML；分页 `pageSize` ≤100（`LIMITS`）；`query` ≤200 字符；返回 `{ query, mode, items, total, page, pageSize, totalPages, tookMs }`。MCP `search_docs` 同参（无 `folder`）。
- **刷新策略（v0.6.1 起，仍适用）**：Web **不自动轮询**——`/`「刷新仓库」（重取 repos+stats）、`/index`「刷新统计」、`/routes`「刷新」、顶栏 API 状态 pill 点击重取 `/api/v1/health`；首屏/路由挂载加载、搜索 250ms 防抖、mutation 成功后的 `invalidateQueries` 保留；`QueryClient` 关闭 `refetchOnWindowFocus`/`refetchOnReconnect`；**服务端 `ProxyRegistry` 仍按 `healthCheck.intervalMs` 探测 upstream**（索引/搜索无后台定时器）；Web 显示最近一次拉取快照。
- **搜索 UI**：页头搜索框（250ms 防抖）；`/` 搜索结果按文档显示（带仓库 badge）；点击进入 `/docs/<id>`；分词/摘要高亮；空/错误状态；`?q=` 可分享。
- **文档详情/资源**：`GET /api/v1/docs/<url-encoded-id>` → `{ id, html, toc, frontmatter, ... }`；`GET /api/v1/assets/<repo>/<rel>`（图片/附件；白名单扩展名、realpath 越界校验、SVG 沙箱 CSP）；`/sciwork/docs/...` 与 `/sciwork/api/v1/assets/...` 由网关工作台 base 前缀（直连保持 `/docs/...`、`/api/v1/assets/...`；不写回 DB；无双重前缀）。

## 5. 数学公式（KaTeX，v0.5.0）

- 支持行内 `$...$` 与块级 `$$...$$`（含多行/单行/带空格；段落中的 `$$...$$` 也按 display）；货币金额/未闭合/代码块中的 `$` 不误解；原始 HTML `<math>` 仍被 sanitize-html 清洗，KaTeX 输出在 sanitize 后以随机占位符注入（`trust:false`）。
- 渲染：KaTeX 0.16.47 同步生成 HTML + MathML；`katex/dist/katex.min.css` 与字体（woff2/woff/ttf）由 Vite 本地打包（`dist/public/assets/KaTeX_*`），无 CDN/外链；主题继承 `currentColor`；标题/TOC/搜索保留 TeX 源，`bodyText` 不重复 MathML。
- 安全/边界详见 [security.md §3](./security.md#3-文档markdown-与资源安全)；不支持 `\(...\)`/`\[...\]`、宏定义/任意 HTML；`maxExpand:1000`、`maxSize:20`、`strict:'ignore'`、`throwOnError:false`。
- 示例：`docs/sample/course/graduate/凸优化笔记.md`（按仓库导入后可查看）。

## 6. 搜索/索引排障（详见 troubleshooting）

- 搜不到：确认仓库已成功添加/同步、`docs/reindex` 是否成功、`docs/stats` 的 `indexErrors`；短词（<3 字符）走 LIKE，仍可能受分词/内容影响；检查 `q`/tag/category/repo/folder 过滤是否过窄。
- 索引为空/旧：`POST /api/v1/docs/reindex` 或 Web `/index` 重建；服务端启动时的初始重扫日志/错误；文件过大（`maxFileBytes`）或 frontmatter 错误会记入 `index_errors`。
- 文档 HTML/资源 404：确认仓库 name/folder；ID 按 `<name>/<相对路径>` URL 编码；直连 `/docs/...` vs `/sciwork/docs/...`；assets 扩展名白名单/realpath；token（图片由 Web 带 token fetch→blob）；直接浏览器打开非图片附件可能 401（已知限制）。
- 搜索仍是本机 SQLite FTS5 + LIKE，不是语义/向量/LLM；不调用外部服务。

## 7. 相关阅读

- [GitHub / Gitea 文档仓库导入](./docs-import.md)（Web/curl/MCP、错误码、私有仓库）
- [README：MCP 服务](../../README.md#mcp-服务)（工具清单/示例）
- [配置参考](./configuration.md)（`docs.ignore`/`maxFileBytes`、token）
- [安全边界](./security.md)（Markdown/KaTeX/资源/导入）
- [故障排查](./troubleshooting.md#文档导入搜索与索引)
- [README：验证方法与结果](../../README.md#验证方法与结果)（v0.9 已补全）
- 回到 [README](../../README.md)
