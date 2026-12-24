# 文档库、索引与搜索

> 适用于 sciwork **0.10.x**（含 0.10.0 同版本内的仓库分类/标签改造，schema v3）。示例文档见 [docs/sample/](../sample/README.md)；导入 GitHub/Gitea 仓库见 [docs-import.md](./docs-import.md)；代理见 [proxy.md](./proxy.md)；Docker 可选部署见 [README Docker 章节](../../README.md#docker-部署可选v091) 与根 [`Dockerfile`](../../Dockerfile)（单应用 sciwork 镜像，无其它服务容器）。升级前请先读 [仓库分类/标签迁移](../../README.md#从-v0100仓库分类标签改造前升级)。

sciwork 把 **GitHub / Gitea 文档仓库**中选定的文件夹检出到本机并索引进 SQLite，提供中文可用的全文搜索与 KaTeX 数学渲染。**索引与搜索全部在本机完成**，不调用外部搜索服务，也不会上传文档。v0.4.0 起文档来源只有仓库，不再索引本地 Markdown 目录、没有 `docs.roots`/`docs.watch`、没有文件 watcher；**v0.9.x 无 CLI**——用 Web 工作台、HTTP API 或 MCP 工具管理文档仓库、仓库分类、仓库标签与索引。

## 1. 数据流与入口

```text
Web「添加仓库」 / POST /api/v1/docs/repos / MCP add_doc_repo
        ↓ 服务端 git sparse clone（核心 RepoManager）
<dataDir>/repos/<name>/<folder>/（只含所选 docs 文件夹）
        ↓ 登记 doc_repos（含 category_id / auto_register_tags）
DocIndexer：扫描 folder → frontmatter + markdown-it + highlight.js + sanitize-html + KaTeX
        ↓ 按仓库标签字典解析 frontmatter tags（未定义忽略/自动登记）；保留 raw_tags
SQLite docs / docs_fts（触发器同步）/ index_errors / doc_repos
       / repo_categories / repo_tags / taxonomy_events
        ↓
GET /api/v1/docs · /docs/* · /search · /assets/*；Web 页面；MCP search_docs/list_docs/get_doc 等
```

- **Web 入口（v0.7.0 起）**：网关工作台 `http://localhost/sciwork/`（服务器 `http://<域名>/sciwork/`；根 `/` 是导航门户）；本机直连 `http://127.0.0.1:3001/` 仍可用；配置 `apiToken` 后需在右上角「API 令牌」填入。未配置 token 时经网关 `/sciwork/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`（`/sciwork/api/v1/health` 除外）。
- **HTTP API 基址**：直连 `http://127.0.0.1:3001/api/v1`（默认仅本机）；经网关 `http://<host>/sciwork/api/v1`（同一 API，去前缀）。除 health 外管理 API 需 `x-api-token` 或 `Authorization: Bearer`。
- **MCP**：`http://<host>/mcp`；文档/搜索工具 `search_docs`/`list_docs`/`get_doc`/`get_doc_stats`/`reindex_docs`，文档仓库工具，以及 14 个仓库分类/标签/历史工具（共 31 个，见 [README MCP](../../README.md#mcp-服务)）。
- **无 CLI**：旧 CLI 已删除，不再提供；用 Web、curl 或 MCP；`/index` 是 Web 页面（不是 CLI 命令），可查看统计并重建索引。
- **破坏性变化提醒**：旧文档分类（frontmatter `category`、路径推断、旧分类统计字段）已移除；`GET /api/v1/docs` 与 `/search` 不再接受 `category` 查询参数（传入会被 `.strict()` 校验为 `400 VALIDATION_ERROR`），改用 `tag` 单值或 `tags` 多选（AND）。

## 2. 文档仓库来源、卡片与扫描规则

- **仅仓库来源**：通过 Web「添加仓库」或 `POST /api/v1/docs/repos`（MCP `add_doc_repo`）导入；`docs/sample/` 只是示例文件，不会被自动索引（需放到 GitHub/Gitea 仓库再导入）。
- 服务端用系统 git（建议 ≥2.25）克隆/检出；`sync` 执行 fetch+reset 后重索引；`remove` 删除该仓库 docs/索引错误/检出/登记（**保留该仓库的 `repo_tags` 与 `taxonomy_events` 历史**）；没有本地目录扫描/自动监听；上游更新后必须同步。
- **一卡 = 一个 `doc_repos`（仓库 + 所选文件夹）**：同一仓库可多次添加不同 folder → 多张卡片；卡片保留 docs 根内任意深度文件夹树（`folders` 含 `name/parent/docCount/directDocs`，`rootDocs` 顶层直接文档数）；文档 ID 为 `<name>/<docs 根内相对路径>`。`DocRepoView` 还包含 `category`（活跃仓库分类或 `null`）、`autoRegisterTags`、`counts { docs, folders, tags }`（`counts.tags` 为活跃 `repo_tags` 定义数）；详情接口还附带 `files[]`（`{ id, path, title }`，已索引 Markdown 文件清单，用于右侧目录与文件树；列表卡片省略）。
- Web `/` 默认按卡片展示（仓库分类徽标、标题/来源/分支/文件夹/文档数/文件夹数/标签定义数/最近同步/错误/顶层文件夹预览/同步与移除）；提供**仓库分类筛选**（全部/未分类/各活跃分类，按仓库当前分类客户端筛选）与「分类管理」Modal；添加仓库 Modal 支持自动发现候选 docs、选择/手动 folder、可选标题、仓库分类下拉与自动登记标签开关；仓库详情 `/repos/<name>` 有可折叠目录与文件树（文件夹下展示可点击的 Markdown 文件）+ 目录/文档列表、仓库分类切换、「管理标签」Modal（标签 CRUD/软删恢复/发现导入/历史）与多选标签筛选（AND，URL `?tags=a,b`）；文档详情 `/docs/<id>` 含 HTML/TOC/frontmatter/已解析标签/数学/图片，**不再有文档分类徽标**。
- **扫描规则**：仅 `.md`/`.markdown`（细节见 core 扫描器）；`docs.ignore` 默认 `.git .obsidian .trash node_modules dist coverage`，以 `.` 开头路径段总跳过；`docs.maxFileBytes` 默认 2MiB（超过记入 `index_errors`）。
- **Markdown frontmatter**：仅解析 `title` / `tags` / `date` / `description`；`category` 字段被**有意忽略**（不进入 `frontmatter`、文档详情、列表、统计或筛选，旧 JSON 中的 `$.category` 在 v3 迁移时移除）。`tags` 支持数组或字符串（逗号、中文逗号、分号/中文分号、空白分隔），大小写不敏感去重，最多 40 个、单个最长 60 字符（超长截断）；解析后的原始标签保存到 `docs.raw_tags`。
- **文档标签与仓库标签字典**：`docs.tags` 不是直接来自 frontmatter，而是索引/刷新时按**所属仓库的活跃 `repo_tags` 字典**解析后的显示名列表（按 slug 不区分大小写匹配；未定义标签默认忽略；`autoRegisterTags=true` 时索引/sync 自动登记；详见 §5）。`frontmatter.tags` 在文档详情中返回同样的已解析列表。

## 3. 添加/同步/移除（Web 或 curl，无 CLI）

**Web**：`http://localhost/sciwork/` → 填 token →「添加仓库」→ 输入 GitHub/Gitea URL（可带 ref）→ 自动发现推荐 docs 文件夹或手动输入 folder → 可选仓库分类与「自动登记新标签」开关 → 添加；成功后进入仓库详情，可切换分类、管理标签、按标签筛选、同步/移除。

**HTTP API**（`TOKEN` 从配置 `server.apiToken`；以下直连 3001；经网关把基址换成 `http://<host>/sciwork/api/v1`）：

```bash
TOKEN='<server.apiToken>'
BASE='http://127.0.0.1:3001/api/v1'

# 列出已导入仓库（卡片数据）；可按仓库分类 slug 过滤（未知/已删除分类返回空列表）
curl -sS -H "x-api-token: $TOKEN" "$BASE/docs/repos"
curl -sS -H "x-api-token: $TOKEN" "$BASE/docs/repos?category=research"

# 发现候选 docs 文件夹（GitHub/Gitea URL；可带 ref）
curl -sS -X POST "$BASE/docs/repos/discover" \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo"}'

# 添加（folder 可省略；categoryId 可空；autoRegisterTags 默认 true，仅导入时选择）
curl -sS -X POST "$BASE/docs/repos" \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo","folder":"docs","title":"团队手册","ref":"main","categoryId":"repo-cat-research","autoRegisterTags":true}'

# 单仓 / 切换或清空仓库分类 / 同步 / 移除
curl -sS -H "x-api-token: $TOKEN" "$BASE/docs/repos/<name>"
curl -sS -X PATCH "$BASE/docs/repos/<name>" \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"categoryId":"repo-cat-software"}'          # 清空用 {"categoryId":null}
curl -sS -X POST -H "x-api-token: $TOKEN" -H 'content-type: application/json' -d '{}' "$BASE/docs/repos/<name>/sync"
curl -sS -X DELETE -H "x-api-token: $TOKEN" "$BASE/docs/repos/<name>"

# 重建索引（增量重扫 DB 中 doc_repos；不是重新克隆）
curl -sS -X POST -H "x-api-token: $TOKEN" -H 'content-type: application/json' -d '{}' "$BASE/docs/reindex"
```

- 请求字段：`discover {url, ref?}`；`add {url, folder?, ref?, title?, description?, categoryId?, autoRegisterTags?}`；`PATCH /docs/repos/:name {categoryId: string | null}`；`sync` body `{}` 可选；`remove` 无 body。`categoryId` 非 null 时必须是未删除分类（否则 404 `CATEGORY_NOT_FOUND`）；仓库不存在返回 404 `REPO_NOT_FOUND`。
- `autoRegisterTags` 默认 `true`；**只在添加时写入，之后不可修改**（`PATCH` 仅接受 `categoryId`）；关闭后仅使用已定义标签，未定义标签在索引时忽略，可通过后续创建/导入标签并刷新文档标签来恢复命中。
- 私有仓库凭据由服务端运行用户的 git credential helper/SSH 提供；不要把 token 写进 URL/日志；仓库导入是显式出站，不受网关 SSRF 白名单限制。
- **MCP 仓库与分类/标签工具**：`list_doc_repos {category?}`、`discover_doc_repo`、`add_doc_repo {…, categoryId?, autoRegisterTags?}`、`sync_doc_repo`、`remove_doc_repo`，以及 §4/§5 的 14 个分类/标签/历史工具（与 HTTP 同一套 service/校验）；无 CLI。

## 4. 仓库分类字典（全局）

仓库分类是**全局字典**，每个文档仓库最多归属一个分类（单选、可空）。初始迁移会写入三个默认分类（可改名/改色/排序/软删）：

| id（种子）          | slug       | 默认名称     | 默认颜色  | sortOrder |
| ------------------- | ---------- | ------------ | --------- | --------- |
| `repo-cat-research` | `research` | 科研仓库     | `#0969da` | 0         |
| `repo-cat-software` | `software` | 软件仓库     | `#8250df` | 1         |
| `repo-cat-course`   | `course`   | 课程笔记仓库 | `#1a7f37` | 2         |

- **字段**：`RepoCategoryView = { id, slug, name, color, sortOrder, createdAt, updatedAt, deletedAt, repoCount }`。`slug` 由名称规范化而来（NFKC、trim、空白折叠、转小写；CJK 保留），创建/改名会同步更新 slug；名称最长 60 字符且**不能包含逗号或分号**；颜色为 `#RRGGBB` 或 `null`；`sortOrder` 为非负整数（≤1,000,000，默认追加到末尾）。活跃分类最多 **100** 个。
- **软删/恢复**：删除分类为软删（`deletedAt` 非空），并**清空所有引用该分类的仓库 `categoryId`**（返回 `{ id, deleted: true, clearedRepos }`；重复删除已删分类返回 `clearedRepos: 0`）；分类本身与仓库/文档不会删除。恢复只恢复分类字典项，**不会自动恢复**之前被清空的仓库归属；恢复已活跃分类为幂等返回，恢复已删分类受活跃分类上限约束（400 `CATEGORY_LIMIT_EXCEEDED`）。名称/slug 冲突（**包含已软删分类**）返回 409 `CATEGORY_ALREADY_EXISTS`；更新不存在/已软删分类或删除/恢复不存在分类返回 404 `CATEGORY_NOT_FOUND`。已软删分类不可更新。
- **列表**：`GET /docs/repo-categories` 默认仅返回未删除项；`?includeDeleted=true`（也接受 `1`）返回含软删墓碑，按 `sortOrder`、创建时间、id 排序；每项带 `repoCount`。
- **仓库筛选/赋值**：`GET /docs/repos?category=<slug>` 按活跃分类 slug 过滤，未知或已删除分类返回空列表；`PATCH /docs/repos/:name {categoryId}` 赋值或清空（`null`），并触发 `repo_category_assigned`/`repo_category_cleared` 历史事件；添加仓库也可带 `categoryId`。**旧文档分类不会自动映射为仓库分类**，迁移后仓库初始为未分类。
- **Web**：文档库首页有「全部/未分类/各分类」筛选 chip 与「分类管理」Modal（新建名称/可选颜色、编辑名称/颜色、软删、恢复墓碑）；添加仓库 Modal 可选分类；仓库详情可切换分类（清空为未分类）。

| 动作 | HTTP 方法与路径                                 | MCP 工具                | 主要入参/返回                                           |
| ---- | ----------------------------------------------- | ----------------------- | ------------------------------------------------------- |
| 列表 | `GET /api/v1/docs/repo-categories`              | `list_repo_categories`  | `?includeDeleted=` → `{ items: RepoCategoryView[] }`    |
| 创建 | `POST /api/v1/docs/repo-categories`             | `create_repo_category`  | `{ name, color?, sortOrder? }` → 201 `RepoCategoryView` |
| 更新 | `PATCH /api/v1/docs/repo-categories/:id`        | `update_repo_category`  | `{ name?, color?, sortOrder? }` → `RepoCategoryView`    |
| 软删 | `DELETE /api/v1/docs/repo-categories/:id`       | `delete_repo_category`  | `{ id }` → `{ id, deleted: true, clearedRepos }`        |
| 恢复 | `POST /api/v1/docs/repo-categories/:id/restore` | `restore_repo_category` | `{ id }` → `RepoCategoryView`（不自动恢复仓库引用）     |
| 赋值 | `PATCH /api/v1/docs/repos/:name`                | `set_repo_category`     | `{ categoryId: string \| null }` → `DocRepoView`        |

## 5. 按仓库标签与文档标签

标签定义**按仓库隔离**（同一标签名可在不同仓库分别定义、颜色/显示名独立）。文档标签只来自 Markdown frontmatter `tags`；**不提供修改文档标签归属的 API**。

- **定义字段**：`RepoTagView = { id, repoName, slug, name, color, createdAt, updatedAt, deletedAt, docCount }`；`docCount` 为 `docs.tags` 中包含该标签（按 slug）的文档数。名称规则同分类（≤60 字符、不能含逗号/分号，规范化 slug）；颜色 `#RRGGBB` 或 `null`；每仓库活跃标签最多 **500** 个。
- **冲突与软删**：同仓库内 slug 唯一（**包含软删墓碑**），创建或改名冲突返回 409 `TAG_ALREADY_EXISTS`；不存在/已软删更新返回 404 `TAG_NOT_FOUND`。删除为**软删（tombstone）**，保留记录与历史，`docCount` 随刷新变为 0；**sync/reindex 不会自动复活墓碑**，必须显式调用 restore。删除/恢复/创建/改名/导入都会 `refreshRepoDocsTags`（刷新文档标签快照；**刷新时不自动登记**，避免旧 raw 标签被复活）。
- **自动登记（`autoRegisterTags`）**：添加仓库时选择，默认 `true`，之后不可修改。开启时，首次导入索引与后续 sync/索引会把文档 frontmatter 中尚未定义的合法标签自动登记为该仓库的活跃 `repo_tags`（记 `repo_tag_auto_registered` 事件；受 500 上限约束；非法名称忽略）；关闭时未定义标签在索引时忽略，`docs.tags` 只保留已定义标签。
- **解析规则**：索引/刷新时按 slug（NFKC + 小写）匹配活跃定义，文档 `tags` 使用定义的显示名（去重）；未定义或已软删标签被忽略；`docs.raw_tags` 始终保留 frontmatter 原始标签数组；`docs.frontmatter.tags` 在详情中返回解析后的标签列表。标签改名后旧 raw 名不再匹配（旧标签从文档快照移除，直到原文改为新名或定义改回）；恢复墓碑会按当前定义的 slug 重新匹配 raw 标签。
- **发现与导入**：`discover` 只读扫描该仓库文档的原始标签（`raw_tags`；为空时回退 `docs.tags`），返回尚未在任何 `repo_tags`（含墓碑）中定义的未知标签及 `docCount`（`{ unknown: [{ name, slug, docCount }] }`，按文档数降序、slug 升序），不写入数据。`import` 接收 `{ names: string[] }`（1–500 项），创建新标签并刷新文档标签；非法名称、请求内重复、已存在、已存在墓碑、超过 500 上限分别进入 `skipped`（`reason` 为 `invalid_name` / `duplicate` / `already_exists` / `tombstone_exists` / `limit_exceeded`），返回 `{ created, skipped }`。

| 动作     | HTTP 方法与路径                                  | MCP 工具             | 主要入参/返回                                                                           |
| -------- | ------------------------------------------------ | -------------------- | --------------------------------------------------------------------------------------- |
| 列表     | `GET /api/v1/docs/repos/:name/tags`              | `list_repo_tags`     | `?includeDeleted=` → `{ items: RepoTagView[] }`                                         |
| 创建     | `POST /api/v1/docs/repos/:name/tags`             | `create_repo_tag`    | `{ name, color? }` → 201 `RepoTagView`                                                  |
| 更新     | `PATCH /api/v1/docs/repos/:name/tags/:id`        | `update_repo_tag`    | `{ name?, color? }` → `RepoTagView`                                                     |
| 软删     | `DELETE /api/v1/docs/repos/:name/tags/:id`       | `delete_repo_tag`    | `{ repo, id }` → 更新后的 `RepoTagView`（`deletedAt` 非空）                             |
| 恢复     | `POST /api/v1/docs/repos/:name/tags/:id/restore` | `restore_repo_tag`   | `{ repo, id }` → 更新后的 `RepoTagView`                                                 |
| 发现     | `POST /api/v1/docs/repos/:name/tags/discover`    | `discover_repo_tags` | `{ repo }` → `{ unknown: [{ name, slug, docCount }] }`                                  |
| 批量导入 | `POST /api/v1/docs/repos/:name/tags/import`      | `import_repo_tags`   | `{ repo, names: string[] }` → `{ created: RepoTagView[], skipped: [{ name, reason }] }` |

- 仓库不存在返回 404 `REPO_NOT_FOUND`；名称非法/参数非法返回 400 `VALIDATION_ERROR`；重复调用 `DELETE` 已删标签是幂等的（返回当前墓碑视图），恢复活跃标签同理。
- **Web**：仓库详情「管理标签」Modal 支持新建（可选颜色）、改名/改色、软删、查看已删除并恢复、发现未知标签并勾选批量导入、查看当前仓库分类/标签审计历史；文档列表上方可按激活标签多选筛选（**AND**，即文档需同时包含所有选中标签），选择状态保存在 URL 查询 `?tags=a,b`。

## 6. 审计历史

`taxonomy_events` 为追加式历史记录（`{ id, repoName, entityType, entityId, action, summary, details, createdAt }`），动作包含：`repo_added`、`repo_removed`、`repo_category_assigned`、`repo_category_cleared`、`repo_category_created`、`repo_category_updated`、`repo_category_deleted`、`repo_category_restored`、`repo_tag_created`、`repo_tag_updated`、`repo_tag_deleted`、`repo_tag_restored`、`repo_tag_auto_registered`、`repo_tag_imported`、`legacy_doc_categories`。

- `GET /api/v1/docs/taxonomy/history?repo=<name>&limit=<1-200>`（MCP `list_taxonomy_history`）按时间倒序返回 `{ items: TaxonomyEvent[] }`；`limit` 默认 50；`repo` 可选且必须是合法仓库名格式。
- 移除仓库会记录 `repo_removed`（含标题、folder、移除文档数与标签快照）；该仓库的 `repo_tags`（含墓碑）与历史事件不会被删除，便于审计/追溯。删除分类会写 `repo_category_deleted`，并为每个被清空的仓库写 `repo_category_cleared`。
- v3 迁移会为每个有记录的仓库写入 `legacy_doc_categories` 事件，`details.categories` 为旧 `category → 篇数` 分布、`details.total` 为总数；这是旧分类唯一保留形式。

## 7. 索引、统计与刷新

- **索引**：`POST /api/v1/docs/reindex`（或 Web `/index`「重建索引」）执行一次增量重扫并等待完成，返回 `indexed/unchanged/removed/errors/total/durationMs/completedAt`；启动时也会对 `doc_repos` 做初始重扫；没有 watcher；上游更新用 `sync`。重建/同步时按各仓库 `autoRegisterTags` 解析标签（开启则自动登记新标签，关闭则忽略未定义；已软删墓碑不复活）。
- **统计**：`GET /api/v1/docs/stats` → `DocStats = { totalDocs, totalTags, byDirectory[], tags[], lastIndexedAt, indexing, errors[], repos[{ name, title, docCount }], dbSizeBytes, fts: { tokenizer, minMatchLength, fallback } }`。**不含旧分类统计字段**；`tags` 为已解析文档标签的聚合（`{ value, count }`，按文档数降序、值升序，最多 200 项）；Web `/index` 展示文档总数、标签、目录、仓库、数据库大小、上次索引、标签分布与索引错误；MCP `get_doc_stats` 同形状。
- **文档列表**：`GET /api/v1/docs?page=&pageSize=&repo=&folder=&directory=&tag=&tags=`（`docListQuerySchema`，`.strict()`）。`repo` 按仓库命名空间过滤；`folder` 为精确目录过滤（`folder=""` 表示仓库 docs 根，不递归；**使用 `folder` 必须同时指定 `repo`**）；`directory` 为前缀过滤（按路径段边界）；`tag` 单标签过滤；`tags` 多标签 **AND** 过滤（支持 `?tags=a,b` 或 `?tags=a&tags=b`，空段忽略、大小写不敏感去重，最多 40 个）。**没有 `category` 参数**，传入返回 `400 VALIDATION_ERROR`。返回 `{ items, total, page, pageSize, totalPages }`（摘要不含 html）。
- **全文搜索**：`GET /api/v1/search?q=&page=&pageSize=&repo=&directory=&tag=&tags=`（`searchQuerySchema`，`.strict()`；**没有 `folder`、没有 `category`**）。`q` 为空返回 `mode: "empty"`；所有 token ≥3 字符走 FTS5 trigram（title/tags/path/body 权重，BM25），含短 token 用 LIKE 回退（最多 5000 行）；`tag`/`tags` 过滤同样为大小写不敏感精确标签匹配（`tags` 为 AND）；返回 `{ query, mode, items, total, page, pageSize, totalPages, tookMs }`；`snippet` 中仅 `<mark>` 是可信 HTML；分页 `pageSize` ≤100（`LIMITS`）；`q` ≤200 字符。MCP `search_docs` 同参（无 `folder`/`category`）。
- **标签过滤为何可能不命中**：文档标签在索引/刷新时按仓库标签字典解析；未定义标签在 `autoRegisterTags=false` 时被忽略，已软删标签不参与匹配；需在仓库详情创建/导入标签或恢复墓碑并刷新后才命中。
- **刷新策略（v0.6.1 起，仍适用）**：Web **不自动轮询**——`/`「刷新仓库」（重取 repos+stats+repo-categories）、`/index`「刷新统计」、`/routes`「刷新」、顶栏 API 状态 pill 点击重取 `/api/v1/health`；首屏/路由挂载加载、搜索 250ms 防抖、mutation 成功后的 `invalidateQueries` 保留；`QueryClient` 关闭 `refetchOnWindowFocus`/`refetchOnReconnect`；**服务端 `ProxyRegistry` 仍按 `healthCheck.intervalMs` 探测 upstream**（索引/搜索无后台定时器）；Web 显示最近一次拉取快照。
- **搜索 UI**：页头搜索框（250ms 防抖）；`/` 搜索结果按文档显示（带仓库 badge、已解析标签与摘要）；点击进入 `/docs/<id>`；分词/摘要高亮；空/错误状态；`?q=` 可分享。
- **文档详情/资源**：`GET /api/v1/docs/<url-encoded-id>` → `{ id, html, toc, frontmatter, ... }`（无顶层 `category`；`tags`/`frontmatter.tags` 为已解析标签）；`GET /api/v1/assets/<repo>/<rel>`（图片/附件；白名单扩展名、realpath 越界校验、SVG 沙箱 CSP）；`/sciwork/docs/...` 与 `/sciwork/api/v1/assets/...` 由网关工作台 base 前缀（直连保持 `/docs/...`、`/api/v1/assets/...`；不写回 DB；无双重前缀）。

## 8. 数学公式（KaTeX，v0.5.0）

- 支持行内 `$...$` 与块级 `$$...$$`（含多行/单行/带空格；段落中的 `$$...$$` 也按 display）；货币金额/未闭合/代码块中的 `$` 不误解；原始 HTML `<math>` 仍被 sanitize-html 清洗，KaTeX 输出在 sanitize 后以随机占位符注入（`trust:false`）。
- 渲染：KaTeX 0.16.47 同步生成 HTML + MathML；`katex/dist/katex.min.css` 与字体（woff2/woff/ttf）由 Vite 本地打包（`dist/public/assets/KaTeX_*`），无 CDN/外链；主题继承 `currentColor`；标题/TOC/搜索保留 TeX 源，`bodyText` 不重复 MathML。
- 安全/边界详见 [security.md §3](./security.md#3-文档markdown-与资源安全)；不支持 `\(...\)`/`\[...\]`、宏定义/任意 HTML；`maxExpand:1000`、`maxSize:20`、`strict:'ignore'`、`throwOnError:false`。
- 示例：`docs/sample/course/graduate/凸优化笔记.md`（按仓库导入后可查看）。

## 9. 搜索/索引排障（详见 troubleshooting）

- 搜不到：确认仓库已成功添加/同步、`docs/reindex` 是否成功、`docs/stats` 的 `errors`；短词（<3 字符）走 LIKE，仍可能受分词/内容影响；检查 `q`/`tag`/`tags`/`repo`/`directory`/`folder` 过滤是否过窄；旧 `category` 查询参数已不再支持（会 400）。
- 标签不显示/不命中：确认 frontmatter 使用 `tags`（不是 `category`）、标签名在所属仓库 `repo_tags` 中已定义或 `autoRegisterTags=true`、未被软删（墓碑需 restore）、`discover` 是否仍有未知标签、筛选是否多选过窄（`tags` 是 AND）。
- 仓库分类异常：`GET /docs/repo-categories?includeDeleted=true` 查看是否软删；删除分类会清空仓库 `categoryId`，恢复分类不会自动回填；`GET /docs/repos?category=<slug>` 对未知/已删分类返回空列表；旧文档分类不会自动映射为仓库分类。
- 索引为空/旧：`POST /api/v1/docs/reindex` 或 Web `/index` 重建；服务端启动时的初始重扫日志/错误；文件过大（`maxFileBytes`）或 frontmatter 错误会记入 `index_errors`；上游改动需 `sync`。
- 迁移后异常：确认已备份并成功跑到 schema v3（启动日志/DB `user_version`）；旧分类分布可在 `GET /api/v1/docs/taxonomy/history` 的 `legacy_doc_categories` 事件查看；回滚需恢复旧 DB 与旧代码。
- 文档 HTML/资源 404：确认仓库 name/folder；ID 按 `<name>/<相对路径>` URL 编码；直连 `/docs/...` vs `/sciwork/docs/...`；assets 扩展名白名单/realpath；token（图片由 Web 带 token fetch→blob）；直接浏览器打开非图片附件可能 401（已知限制）。
- 搜索仍是本机 SQLite FTS5 + LIKE，不是语义/向量/LLM；不调用外部服务。

## 10. 相关阅读

- [GitHub / Gitea 文档仓库导入](./docs-import.md)（Web/curl/MCP、错误码、私有仓库、分类/标签字段）
- [README：MCP 服务](../../README.md#mcp-服务)（31 个工具清单/示例）
- [README：仓库分类/标签迁移](../../README.md#从-v0100仓库分类标签改造前升级)
- [配置参考](./configuration.md)（`docs.ignore`/`maxFileBytes`、token、schema v3 迁移）
- [安全边界](./security.md)（Markdown/KaTeX/资源/导入/标签解析）
- [故障排查](./troubleshooting.md#文档导入搜索与索引)
- [README：验证方法与结果](../../README.md#验证方法与结果)（v0.10.0 历史基线与当前说明）
- 回到 [README](../../README.md)
