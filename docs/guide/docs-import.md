# GitHub / Gitea 文档仓库导入（Web / curl / MCP）

> 适用于 sciwork **0.10.x**。相关：[文档库、索引与搜索](./search.md)、[配置参考](./configuration.md)、[反向代理与路由](./proxy.md)、[故障排查](./troubleshooting.md)、[README](../../README.md)；Docker 可选部署见 [README Docker 章节](../../README.md#docker-部署可选v091) 与根 [`Dockerfile`](../../Dockerfile)。

v0.4.0 起，sciwork 的文档来源**只有 GitHub / Gitea 仓库**：在 Web 工作台「添加仓库」、HTTP API（curl）或 MCP 工具中选择仓库里的 docs 文件夹，由**服务端**稀疏克隆到 `<dataDir>/repos/<name>/<folder>`，登记 `doc_repos` 并索引。**不再索引本地 Markdown 目录**（无 `docs.roots`/`docs.watch`）；**v0.9.x 无 CLI**——旧 CLI 已删除，文档命令不再可用。

> Gitea 是自行部署/托管的外部服务（sciwork 不部署 Gitea；根 Dockerfile 镜像只运行 sciwork，Gitea 自行运行后作为外部来源/upstream）。
>
> **一张卡片 = 一个导入的「仓库 + 所选文件夹」**（`doc_repos` 一行）。同一仓库可多次添加不同 folder → 多张卡片。卡片保留 docs 根内**任意深度**文件夹树：`DocRepoView.folders` 树含 `name/parent/docCount/directDocs`，`rootDocs` 为顶层直接文档数；文档 ID 为 `<name>/<docs 根内相对路径>`。
>
> `docs/sample/` 只是示例文件，**不会自动被索引**；需把包含它们的仓库托管到 GitHub / Gitea，再导入。示例按主题分目录组织（`research/`、`course/`、`literature/`、`book/`），目录名仅作内容组织；示例 frontmatter 只使用当前支持字段（`title`/`tags`/`date`/`description`），旧 `category` 字段即使出现也会被索引器忽略。
>
> 导入时可选**仓库分类**（全局字典，默认种子 `research` 科研仓库、`software` 软件仓库、`course` 课程笔记仓库；单选可空）与**自动登记标签**开关（默认开启；关闭后只使用仓库已定义标签）。文档标签只来自 frontmatter `tags`，按仓库标签字典解析；导入后可在仓库详情切换分类、管理标签与按标签多选筛选（AND）。

## 1. 快速开始（无 CLI）

### 方式 A：Web 工作台（推荐）

1. 按 [installation.md](./installation.md) 方式一启动（`node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js` 或 systemd）；
2. 打开 `http://localhost/sciwork/`（或服务器 `http://<域名>/sciwork/`；根 `/` 为导航门户）；首次在右上角「**API 令牌**」填入配置中的 `server.apiToken`；
3. 首页点「添加仓库」→ 输入 GitHub/Gitea 仓库 URL（可带 ref）→ 点发现/等待候选 docs 文件夹（推荐项）→ 选择/手动输入 folder → 可选仓库分类与「自动登记新标签」开关 → 添加；
4. 成功后首页出现仓库卡片（含仓库分类徽标/标签定义数）；点卡片进入 `/repos/<name>` 浏览目录与文件树（文件夹与 Markdown 文件）/文档、切换分类、管理标签、按标签多选筛选；`/` 搜索；`/index` 查看索引/错误/重建；卡片有同步/移除。

### 方式 B：curl（服务端本机；token 来自配置）

```bash
TOKEN='<server.apiToken>'
BASE='http://127.0.0.1:3001/api/v1'     # 经网关工作台：http://<host>/sciwork/api/v1（同一 API）
AUTH="x-api-token: $TOKEN"

# 1) 发现候选 docs 文件夹
curl -sS -X POST "$BASE/docs/repos/discover" \
  -H "$AUTH" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo"}'
# 响应 candidates: [{ path, title, markdownCount, recommended }]

# 2) 添加（folder 可省略：自动选唯一/推荐 docs；可带 ref/title/description/categoryId/autoRegisterTags）
curl -sS -X POST "$BASE/docs/repos" \
  -H "$AUTH" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo","folder":"docs","title":"团队手册","categoryId":"repo-cat-research","autoRegisterTags":true}'
# 成功 201 → DocRepoView（含 category、autoRegisterTags、counts{docs,folders,tags}、folders/...）

# 3) 列表（可按仓库分类 slug 过滤）/ 单仓 / 切换分类 / 同步 / 移除
curl -sS -H "$AUTH" "$BASE/docs/repos"
curl -sS -H "$AUTH" "$BASE/docs/repos?category=research"
curl -sS -H "$AUTH" "$BASE/docs/repos/<name>"
curl -sS -X PATCH "$BASE/docs/repos/<name>" \
  -H "$AUTH" -H 'content-type: application/json' -d '{"categoryId":"repo-cat-software"}'
curl -sS -X POST -H "$AUTH" -H 'content-type: application/json' -d '{}' "$BASE/docs/repos/<name>/sync"
curl -sS -X DELETE -H "$AUTH" "$BASE/docs/repos/<name>"
```

### 方式 C：MCP 工具（v0.10.x）

`http://<host>/mcp`（Streamable HTTP；`Authorization: Bearer <token>` 或 `x-api-token`）：`list_doc_repos {category?}`、`discover_doc_repo {url,ref?}`、`add_doc_repo {url,folder?,ref?,title?,description?,categoryId?,autoRegisterTags?}`、`sync_doc_repo {name}`、`remove_doc_repo {name}`；另有 14 个仓库分类/标签/历史工具（`list_repo_categories`、`create_repo_category`、`update_repo_category`、`delete_repo_category`、`restore_repo_category`、`set_repo_category`、`list_repo_tags`、`create_repo_tag`、`update_repo_tag`、`delete_repo_tag`、`restore_repo_tag`、`discover_repo_tags`、`import_repo_tags`、`list_taxonomy_history`，MCP 共 31 工具）；与 HTTP API **共用同一组 service**、相同校验/SSRF/保留前缀规则。MCP 连接与 curl/Python 示例见 [README MCP 服务](../../README.md#mcp-服务)。

## 2. 支持的仓库 URL 与候选发现

- **GitHub**：`https://github.com/<owner>/<repo>`、`.../tree/<ref>/<path>`（路径作 folder hint/ref）；**Gitea**：`https://<host>/<owner>/<repo>`、`.../src/branch/<ref>/<path>`（或 `/src/tag/...`、`/src/commit/...`）；本地 Gitea 带 `/gitea` 前缀的链接也可解析（provider/host 按实际）。
- `discover` 只读探测仓库（必要时 `git ls-remote`/API/克隆），返回候选 docs 文件夹（`path`/`title`/`markdownCount`/`recommended`）；推荐项通常为 `docs`/`documentation`/`doc` 等常见目录；无候选时仍可手动指定 folder。
- `add` 省略 `folder`：自动选择唯一/推荐的 docs 文件夹；有多个候选时建议先 discover 并显式传 `folder`（避免选错）；`folder` 是**相对于仓库根**的目录路径（如 `docs`、`docs/sample`、`documentation/guides`）。
- `ref` 可选（分支/标签/commit）；不传用默认分支；`title` 可选（默认由 folder/repo 推导，≤120 字符）；`description` 可选（≤500）；`name` 由服务端生成（仓库/文件夹，唯一化，`[A-Za-z0-9][A-Za-z0-9._-]*`，≤40）。
- `categoryId` 可选（string 或 null，默认 null/未分类）；非 null 须为未删除的仓库分类（默认种子 `repo-cat-research`/`repo-cat-software`/`repo-cat-course`，也可通过 `GET /docs/repo-categories` 或新建分类获取 id）；不存在/已删返回 404 `CATEGORY_NOT_FOUND`。分类可在添加后通过 `PATCH /docs/repos/:name {categoryId}`（`null` 清空）调整。
- `autoRegisterTags` 可选，默认 `true`；**仅导入时选择，之后不可修改**。开启时首次导入索引与后续 sync/索引会自动登记文档 frontmatter 中尚未定义的合法标签（受每仓库 500 个活跃标签上限约束）；关闭时未定义标签在索引时忽略，只保留已定义标签，可后续创建/导入标签（会刷新文档标签快照）。
- 文档标签只来自 Markdown frontmatter `tags`（数组或字符串）；删除标签为软删墓碑，sync/reindex 不自动复活，需显式 `POST /docs/repos/:name/tags/:id/restore` 恢复；**不提供修改文档标签归属的 API**。仓库分类/标签端点、审计历史与限制详见 [search.md §4–§6](./search.md#4-仓库分类字典全局)。
- 服务端检出到 `<dataDir>/repos/<name>/<folder>`（稀疏检出，只含所选文件夹 + `.git`）；`doc_repos` 记录 provider/host/owner/repo/folder/ref/sourceUrl/lastCommit/lastSyncedAt/syncError 等。
- 本地路径/危险 URL 被拒绝；URL 仅允许 http/https（拒绝凭据/查询/片段等）；不要传本地目录（不支持）。

## 3. HTTP API 与 MCP 对照

| 动作     | HTTP 方法与路径                      | MCP 工具                   | 主要入参                                                                           |
| -------- | ------------------------------------ | -------------------------- | ---------------------------------------------------------------------------------- |
| 列表     | `GET /api/v1/docs/repos`             | `list_doc_repos`           | `category?`（仓库分类 slug）→ `{items: DocRepoView[]}`                             |
| 发现候选 | `POST /api/v1/docs/repos/discover`   | `discover_doc_repo`        | `{url, ref?}`                                                                      |
| 添加     | `POST /api/v1/docs/repos`            | `add_doc_repo`             | `{url, folder?, ref?, title?, description?, categoryId?, autoRegisterTags?}` → 201 |
| 单仓     | `GET /api/v1/docs/repos/:name`       | （用 `list_doc_repos` 取） | `name`                                                                             |
| 设置分类 | `PATCH /api/v1/docs/repos/:name`     | `set_repo_category`        | `{categoryId: string \| null}` → `DocRepoView`                                     |
| 同步     | `POST /api/v1/docs/repos/:name/sync` | `sync_doc_repo`            | `{name}`；body `{}` → `{repo, reindex}`                                            |
| 移除     | `DELETE /api/v1/docs/repos/:name`    | `remove_doc_repo`          | `{name}` → `{name, deleted:true, removedDocs}`（`repo_tags`/历史保留）             |

- 仓库分类字典（`/api/v1/docs/repo-categories`）、仓库标签（`/docs/repos/:name/tags`、`discover`、`import`、`restore`）与审计历史（`/docs/taxonomy/history`）的完整端点、错误码与行为见 [search.md §4–§6](./search.md#4-仓库分类字典全局)；MCP 精确工具表见 [README 31 个工具](../../README.md#31-个工具精确名称)。

- 所有管理 API（除 `/api/v1/health`）需 `x-api-token`/`Bearer`；未配置 token 时控制端仅回环、网关工作台 API 403（见 [security.md](./security.md)）。
- 错误统一 `{error:{code,message,details?,requestId}}`；常见：`400` 参数/URL/folder/分类或标签参数不合法（含 `VALIDATION_ERROR`、`CATEGORY_LIMIT_EXCEEDED`/`TAG_LIMIT_EXCEEDED`）、`404` 仓库/分类/标签不存在（`REPO_NOT_FOUND`/`CATEGORY_NOT_FOUND`/`TAG_NOT_FOUND`）、`409` 名称冲突（`REPO_ALREADY_EXISTS`/`CATEGORY_ALREADY_EXISTS`/`TAG_ALREADY_EXISTS`）、`422`（或 400）发现无可选 docs 候选/无法解析、`500` 克隆/同步/索引失败（`syncError`/`index_errors` 记录）。
- 同步/克隆失败不会写坏已有文档：`sync` 失败保留旧索引并记录 `syncError`（详见响应/列表）；修复网络/凭据后重试 `sync`；`remove` 会清理文档、索引错误、`doc_repos` 与本地检出（不可恢复本机副本，但上游仓库不受影响），**该仓库的 `repo_tags`（含墓碑）与 `taxonomy_events` 历史保留**。

## 4. 私有仓库与凭据

- 服务端 git 使用**运行用户**的 credential helper、`.netrc`、`GIT_ASKPASS` 或 SSH key/agent；根 Dockerfile 镜像内已装 `git`/`openssh-client`（`ca-certificates`），容器内以 root 运行；SSH key/凭据需自行挂载/配置并注意权限。
- **不要把 token/密码写进仓库 URL、配置、日志或 MCP 参数**；用凭据助手/SSH。私有仓库导入/同步由服务端发起出站访问，**不受网关 SSRF 白名单限制**（这是显式用户操作；不要对不可信用户开放导入 API/MCP 工具）。
- 若 Gitea 走 `/gitea` 子路径：文档仓库 URL 可写外部地址（如 `https://example.com/gitea/owner/repo`）；服务端解析 provider/host/owner/repo 后按 git 可达地址克隆（自签证书/内网地址按运行环境配置；必要时在 URL 用 SSH 形式）。
- `docs` 仓库导入需要 git（建议 ≥2.25）；缺失时服务启动/Web 仍可用，但 discover/add/sync 会失败并提示安装 git。

## 5. 索引、同步与可见性

- 添加成功后服务端登记 `doc_repos` 并索引所选 folder；启动时对全部 `doc_repos` 初始重扫；上游更新后需 `sync`（fetch+reset+重索引）；`POST /api/v1/docs/reindex`（Web `/index`）只重扫 DB 中已有 `doc_repos`，**不会重新克隆/更新上游**。
- 搜索/文档/统计/资产会反映最新索引；Web 不自动轮询（`/` 刷新仓库、`/index` 刷新统计）；详情见 [search.md](./search.md)。
- 卡片/详情/资源路径：`/repos/<name>`、`/docs/<name>/<相对路径>`、`/api/v1/assets/<name>/<rel>`；经网关工作台时由 base 自动处理（文档 HTML 中 `/docs/`、`/api/v1/assets/` 加 `/sciwork` 前缀；不写回 DB）。
- 移除仓库：`DELETE`/MCP `remove_doc_repo`；本地 `repos/<name>` 删除、DB 文档/索引错误/登记清理；`repo_tags` 与 `taxonomy_events` 保留用于审计（包含移除事件与标签快照）；上游仓库与本地数据目录之外的内容不受影响。
- 标签解析：索引/sync 时按各仓库的活跃 `repo_tags` 解析 frontmatter `tags`；`autoRegisterTags=true` 会自动登记未知标签，`false` 时忽略未定义标签；手动删除标签为软删墓碑，sync/reindex 不自动复活，需显式恢复；标签改名/删除/恢复/导入会刷新文档标签快照，`docs.raw_tags` 始终保留原文标签。
- 旧 v0.3 本地 roots/sidecar/`source.json` 不会自动迁移；旧 v0.4–v0.8 导入的 `doc_repos`/`repos/` 在 v0.10.0 标识迁移（该迁移本身 schema 不变，路径/DB 名按迁移步骤更新）后可继续使用，无需重新导入；随后首次启动含仓库分类/标签改造的 0.10.0 构建会自动执行 **schema v3** 迁移（旧 `docs.tags` 全部转为各仓库 active `repo_tags`，旧分类分布写入 `taxonomy_events` 的 `legacy_doc_categories` 事件；迁移不可回滚，升级前备份 DB）。详情见 [README 仓库分类/标签迁移](../../README.md#从-v0100仓库分类标签改造前升级)。

## 6. 故障排查（详见 troubleshooting）

- **无可选 docs 候选**：仓库可能无 `docs`/`documentation` 等目录，或默认分支结构特殊；用 URL 里带 `/tree/<ref>/<folder>` 路径提示或手动传 `folder`；确认 `ref` 存在。
- **clone/同步失败**：检查服务端运行用户能否访问 GitHub/Gitea、git 是否安装、私有凭据/SSH 是否配置、Gitea 地址/证书/`/gitea` 前缀；看 Web `/index` 的 `index_errors`/`syncError`、`journalctl -u sciwork`；`curl` 错误 envelope 的 `code/message/requestId`。
- **添加成功但无文档**：folder 选错/文档扩展名/`docs.ignore`/`maxFileBytes`；看 `docs/stats` repo 计数、`index_errors`；重新 discover 或移除后以正确 folder 添加（同仓库不同 folder 可多卡）。
- **标签不显示/搜不到**：确认 frontmatter 使用 `tags`（不是 `category`）；文档标签只来自 frontmatter 并按所属仓库 `repo_tags` 字典解析。导入时 `autoRegisterTags=false` 或标签未定义/已软删时会被忽略；可在仓库详情「管理标签」创建标签、发现未知标签并导入、或恢复墓碑（会刷新文档标签）。`tags` 查询为多选 AND，检查是否过窄；旧 `category` 查询参数已移除并返回 400。
- **仓库分类异常**：默认种子为 `research`/`software`/`course`；`GET /docs/repo-categories?includeDeleted=true` 查看是否被软删；删除分类会清空引用仓库的 `categoryId`，恢复分类不会自动回填；`GET /docs/repos?category=<slug>` 对未知/已删分类返回空列表；旧文档分类不会自动映射为仓库分类，需手动设置。
- **401/403**：配置 token 后需带 `x-api-token`/`Bearer`（Web 右上角填 token）；未配置 token 时控制端仅回环、经网关 `/sciwork/api/*` 403 `WORKBENCH_TOKEN_REQUIRED`；不要从远程直接访问 3001。
- **Docker 可选部署（根 Dockerfile 单应用）**：镜像内 `git` 用于文档仓库克隆/同步；配置 `/config/sciwork.yaml`、数据 `/data`（挂载宿主目录）；Gitea 等外部服务自行运行，不在本镜像中；见 [README Docker 部署](../../README.md#docker-部署可选v091)。
- 旧 CLI 报错/找不到命令：v0.10.x 旧 CLI 已删除，不再提供；请用 Web/curl/MCP；旧 v0.8 文档仅历史。

## 7. 相关阅读

- [文档库、索引与搜索](./search.md)（仓库分类/标签 API、历史、查询与限制）
- [README：MCP 服务](../../README.md#mcp-服务)（31 个工具清单与示例）
- [README：仓库分类/标签迁移](../../README.md#从-v0100仓库分类标签改造前升级)（schema v3、破坏性 API 变化）
- [配置参考](./configuration.md)（`docs.ignore`/`maxFileBytes`、token）
- [安全边界](./security.md)（仓库导入出站、token、Docker 可选）
- [故障排查](./troubleshooting.md#文档导入搜索与索引)
- [README：Docker 部署（可选，根 Dockerfile 单应用）](../../README.md#docker-部署可选v091)（挂载 `/config/sciwork.yaml`、`/data`；外部 Gitea 自行运行）
- 回到 [README](../../README.md)
