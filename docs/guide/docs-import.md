# GitHub / Gitea 文档仓库导入（Web / curl / MCP）

> 适用于 sciwork **0.10.x**。相关：[文档库、索引与搜索](./search.md)、[配置参考](./configuration.md)、[反向代理与路由](./proxy.md)、[故障排查](./troubleshooting.md)、[README](../../README.md)；Docker 可选部署见 [README Docker 章节](../../README.md#docker-部署可选v091) 与根 [`Dockerfile`](../../Dockerfile)。

v0.4.0 起，sciwork 的文档来源**只有 GitHub / Gitea 仓库**：在 Web 工作台「添加仓库」、HTTP API（curl）或 MCP 工具中选择仓库里的 docs 文件夹，由**服务端**稀疏克隆到 `<dataDir>/repos/<name>/<folder>`，登记 `doc_repos` 并索引。**不再索引本地 Markdown 目录**（无 `docs.roots`/`docs.watch`）；**v0.9.x 无 CLI**——旧 CLI 已删除，文档命令不再可用。

> Gitea 是自行部署/托管的外部服务（sciwork 不部署 Gitea；根 Dockerfile 镜像只运行 sciwork，Gitea 自行运行后作为外部来源/upstream）。
>
> **一张卡片 = 一个导入的「仓库 + 所选文件夹」**（`doc_repos` 一行）。同一仓库可多次添加不同 folder → 多张卡片。卡片保留 docs 根内**任意深度**文件夹树：`DocRepoView.folders` 树含 `name/parent/docCount/directDocs`，`rootDocs` 为顶层直接文档数；文档 ID 为 `<name>/<docs 根内相对路径>`。
>
> `docs/sample/` 只是示例文件，**不会自动被索引**；需把包含它们的仓库托管到 GitHub / Gitea，再导入。

## 1. 快速开始（无 CLI）

### 方式 A：Web 工作台（推荐）

1. 按 [installation.md](./installation.md) 方式一启动（`node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js` 或 systemd）；
2. 打开 `http://localhost/sciwork/`（或服务器 `http://<域名>/sciwork/`；根 `/` 为导航门户）；首次在右上角「**API 令牌**」填入配置中的 `server.apiToken`；
3. 首页点「添加仓库」→ 输入 GitHub/Gitea 仓库 URL（可带 ref）→ 点发现/等待候选 docs 文件夹（推荐项）→ 选择/手动输入 folder → 添加；
4. 成功后首页出现仓库卡片；点卡片进入 `/repos/<name>` 浏览文件夹树/文档；`/` 搜索；`/index` 查看索引/错误/重建；卡片有同步/移除。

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

# 2) 添加（folder 可省略：自动选唯一/推荐 docs；可带 ref/title/description）
curl -sS -X POST "$BASE/docs/repos" \
  -H "$AUTH" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo","folder":"docs","title":"团队手册"}'
# 成功 201 → DocRepoView（name/title/provider/host/owner/repo/folder/counts/folders/...）

# 3) 列表 / 单仓 / 同步 / 移除
curl -sS -H "$AUTH" "$BASE/docs/repos"
curl -sS -H "$AUTH" "$BASE/docs/repos/<name>"
curl -sS -X POST -H "$AUTH" -H 'content-type: application/json' -d '{}' "$BASE/docs/repos/<name>/sync"
curl -sS -X DELETE -H "$AUTH" "$BASE/docs/repos/<name>"
```

### 方式 C：MCP 工具（v0.10.x）

`http://<host>/mcp`（Streamable HTTP；`Authorization: Bearer <token>` 或 `x-api-token`）：`list_doc_repos`（无参）、`discover_doc_repo {url,ref?}`、`add_doc_repo {url,folder?,ref?,title?,description?}`、`sync_doc_repo {name}`、`remove_doc_repo {name}`；与 HTTP API **共用同一组 service**、相同校验/SSRF/保留前缀规则。MCP 连接与 curl/Python 示例见 [README MCP 服务](../../README.md#mcp-服务)。

## 2. 支持的仓库 URL 与候选发现

- **GitHub**：`https://github.com/<owner>/<repo>`、`.../tree/<ref>/<path>`（路径作 folder hint/ref）；**Gitea**：`https://<host>/<owner>/<repo>`、`.../src/branch/<ref>/<path>`（或 `/src/tag/...`、`/src/commit/...`）；本地 Gitea 带 `/gitea` 前缀的链接也可解析（provider/host 按实际）。
- `discover` 只读探测仓库（必要时 `git ls-remote`/API/克隆），返回候选 docs 文件夹（`path`/`title`/`markdownCount`/`recommended`）；推荐项通常为 `docs`/`documentation`/`doc` 等常见目录；无候选时仍可手动指定 folder。
- `add` 省略 `folder`：自动选择唯一/推荐的 docs 文件夹；有多个候选时建议先 discover 并显式传 `folder`（避免选错）；`folder` 是**相对于仓库根**的目录路径（如 `docs`、`docs/sample`、`documentation/guides`）。
- `ref` 可选（分支/标签/commit）；不传用默认分支；`title` 可选（默认由 folder/repo 推导，≤120 字符）；`description` 可选（≤500）；`name` 由服务端生成（仓库/文件夹，唯一化，`[A-Za-z0-9][A-Za-z0-9._-]*`，≤40）。
- 服务端检出到 `<dataDir>/repos/<name>/<folder>`（稀疏检出，只含所选文件夹 + `.git`）；`doc_repos` 记录 provider/host/owner/repo/folder/ref/sourceUrl/lastCommit/lastSyncedAt/syncError 等。
- 本地路径/危险 URL 被拒绝；URL 仅允许 http/https（拒绝凭据/查询/片段等）；不要传本地目录（不支持）。

## 3. HTTP API 与 MCP 对照

| 动作     | HTTP 方法与路径                      | MCP 工具                   | 主要入参                                           |
| -------- | ------------------------------------ | -------------------------- | -------------------------------------------------- |
| 列表     | `GET /api/v1/docs/repos`             | `list_doc_repos`           | 无 → `{items: DocRepoView[]}`                      |
| 发现候选 | `POST /api/v1/docs/repos/discover`   | `discover_doc_repo`        | `{url, ref?}`                                      |
| 添加     | `POST /api/v1/docs/repos`            | `add_doc_repo`             | `{url, folder?, ref?, title?, description?}` → 201 |
| 单仓     | `GET /api/v1/docs/repos/:name`       | （用 `list_doc_repos` 取） | `name`                                             |
| 同步     | `POST /api/v1/docs/repos/:name/sync` | `sync_doc_repo`            | `{name}`；body `{}` → `{repo, reindex}`            |
| 移除     | `DELETE /api/v1/docs/repos/:name`    | `remove_doc_repo`          | `{name}` → `{name, deleted:true, removedDocs}`     |

- 所有管理 API（除 `/api/v1/health`）需 `x-api-token`/`Bearer`；未配置 token 时控制端仅回环、网关工作台 API 403（见 [security.md](./security.md)）。
- 错误统一 `{error:{code,message,details?,requestId}}`；常见：`400` 参数/URL/folder 不合法、`404` 仓库不存在、`409` 名称冲突、`422`（或 400）发现无可选 docs 候选/无法解析、`500` 克隆/同步/索引失败（`syncError`/`index_errors` 记录）。
- 同步/克隆失败不会写坏已有文档：`sync` 失败保留旧索引并记录 `syncError`（详见响应/列表）；修复网络/凭据后重试 `sync`；`remove` 会清理文档、索引错误、`doc_repos` 与本地检出（不可恢复本机副本，但上游仓库不受影响）。

## 4. 私有仓库与凭据

- 服务端 git 使用**运行用户**的 credential helper、`.netrc`、`GIT_ASKPASS` 或 SSH key/agent；根 Dockerfile 镜像内已装 `git`/`openssh-client`（`ca-certificates`），容器内以 root 运行；SSH key/凭据需自行挂载/配置并注意权限。
- **不要把 token/密码写进仓库 URL、配置、日志或 MCP 参数**；用凭据助手/SSH。私有仓库导入/同步由服务端发起出站访问，**不受网关 SSRF 白名单限制**（这是显式用户操作；不要对不可信用户开放导入 API/MCP 工具）。
- 若 Gitea 走 `/gitea` 子路径：文档仓库 URL 可写外部地址（如 `https://example.com/gitea/owner/repo`）；服务端解析 provider/host/owner/repo 后按 git 可达地址克隆（自签证书/内网地址按运行环境配置；必要时在 URL 用 SSH 形式）。
- `docs` 仓库导入需要 git（建议 ≥2.25）；缺失时服务启动/Web 仍可用，但 discover/add/sync 会失败并提示安装 git。

## 5. 索引、同步与可见性

- 添加成功后服务端登记 `doc_repos` 并索引所选 folder；启动时对全部 `doc_repos` 初始重扫；上游更新后需 `sync`（fetch+reset+重索引）；`POST /api/v1/docs/reindex`（Web `/index`）只重扫 DB 中已有 `doc_repos`，**不会重新克隆/更新上游**。
- 搜索/文档/统计/资产会反映最新索引；Web 不自动轮询（`/` 刷新仓库、`/index` 刷新统计）；详情见 [search.md](./search.md)。
- 卡片/详情/资源路径：`/repos/<name>`、`/docs/<name>/<相对路径>`、`/api/v1/assets/<name>/<rel>`；经网关工作台时由 base 自动处理（文档 HTML 中 `/docs/`、`/api/v1/assets/` 加 `/sciwork` 前缀；不写回 DB）。
- 移除仓库：`DELETE`/MCP `remove_doc_repo`；本地 `repos/<name>` 删除、DB 文档/索引错误/登记清理；上游仓库与本地数据目录之外的内容不受影响。
- 旧 v0.3 本地 roots/sidecar/`source.json` 不会自动迁移；旧 v0.4–v0.8 导入的 `doc_repos`/`repos/` 在 v0.10.0 迁移（数据 schema 不变、路径/DB 名按迁移步骤更新）后可继续使用，无需重新导入。

## 6. 故障排查（详见 troubleshooting）

- **无可选 docs 候选**：仓库可能无 `docs`/`documentation` 等目录，或默认分支结构特殊；用 URL 里带 `/tree/<ref>/<folder>` 路径提示或手动传 `folder`；确认 `ref` 存在。
- **clone/同步失败**：检查服务端运行用户能否访问 GitHub/Gitea、git 是否安装、私有凭据/SSH 是否配置、Gitea 地址/证书/`/gitea` 前缀；看 Web `/index` 的 `index_errors`/`syncError`、`journalctl -u sciwork`；`curl` 错误 envelope 的 `code/message/requestId`。
- **添加成功但无文档**：folder 选错/文档扩展名/`docs.ignore`/`maxFileBytes`；看 `docs/stats` repo 计数、`index_errors`；重新 discover 或移除后以正确 folder 添加（同仓库不同 folder 可多卡）。
- **401/403**：配置 token 后需带 `x-api-token`/`Bearer`（Web 右上角填 token）；未配置 token 时控制端仅回环、经网关 `/sciwork/api/*` 403 `WORKBENCH_TOKEN_REQUIRED`；不要从远程直接访问 3001。
- **Docker 可选部署（根 Dockerfile 单应用）**：镜像内 `git` 用于文档仓库克隆/同步；配置 `/config/sciwork.yaml`、数据 `/data`（挂载宿主目录）；Gitea 等外部服务自行运行，不在本镜像中；见 [README Docker 部署](../../README.md#docker-部署可选v091)。
- 旧 CLI 报错/找不到命令：v0.10.x 旧 CLI 已删除，不再提供；请用 Web/curl/MCP；旧 v0.8 文档仅历史。

## 7. 相关阅读

- [文档库、索引与搜索](./search.md)
- [README：MCP 服务](../../README.md#mcp-服务)（仓库/搜索工具与示例）
- [配置参考](./configuration.md)（`docs.ignore`/`maxFileBytes`、token）
- [安全边界](./security.md)（仓库导入出站、token、Docker 可选）
- [故障排查](./troubleshooting.md#文档导入搜索与索引)
- [README：Docker 部署（可选，根 Dockerfile 单应用）](../../README.md#docker-部署可选v091)（挂载 `/config/sciwork.yaml`、`/data`；外部 Gitea 自行运行）
- 回到 [README](../../README.md)
