# GitHub / Gitea 文档仓库导入（`docs discover / add / list / sync / remove`）

> 适用于 sciwork 0.8.x（原 devdock）。相关文档：[文档库、索引与搜索](./search.md)、[配置参考](./configuration.md)、[反向代理与路由](./proxy.md)、[故障排查](./troubleshooting.md)、[README](../../README.md)；Docker 部署见 [`dockers/README.md`](../../dockers/README.md)。

v0.4.0 起，sciwork 的文档来源**只有 GitHub / Gitea 仓库**：用 `sciwork docs` 命令族（或 Web 管理台）发现仓库中的 docs 文件夹，由**本机 server** 克隆并稀疏检出所选文件夹到 `<dataDir>/repos/<name>/<folder>`，登记到 SQLite 的 `doc_repos` 表并索引。**不再索引本地 Markdown 目录**（没有 `docs.roots`/`docs.watch`），**CLI 不再本地 git clone、不写配置、不读写 DB**——`docs` 子命令是纯控制 API 客户端，必须先启动控制服务。

> Gitea 是你自行部署/托管的外部服务（sciwork v0.3.0 起不部署 Gitea）；sciwork 只把仓库里的文档文件夹作为来源。
>
> **一张卡片 = 一个导入的「仓库 + 所选文件夹」**（`doc_repos` 一行）。同一仓库可以多次 `docs add` 选不同 folder → 多张卡片（如根 `docs` 与 `CR-2026-001/docs`）。卡片保留 docs 根内**任意深度**的文件夹层级：`DocRepoView.folders` 树含 `name/parent/docCount/directDocs`，`rootDocs` 为顶层直接文档数；文档 ID 为 `<name>/<docs 根内相对路径>`。
>
> `docs/sample/` 只是示例文件，**不会自动被索引**；需将包含它们的仓库托管到 GitHub / Gitea，再通过 `docs add` 或 Web「添加仓库」导入。Web 入口（v0.7.0）：网关工作台 `http://localhost/devdock/`（根 `/` 导航门户）或本机直连 `http://127.0.0.1:3001/`；配置 token 后需在右上角「API 令牌」填入；CLI 自动读配置 token。

## 1. 快速开始

```bash
# 0) 先启动控制服务（init 默认已启动；否则）
pnpm sciwork serve --daemon

# 1) 发现仓库中可作为文档来源的候选文件夹（只读，不写库）
pnpm sciwork docs discover https://github.com/owner/handbook

# 2) 添加（省略 --path：只有唯一候选或根 docs 优先时自动选择；多候选需 --path）
pnpm sciwork docs add https://github.com/owner/handbook
pnpm sciwork docs add https://github.com/owner/handbook --path docs --title "团队手册"
pnpm sciwork docs add https://gitea.example.com/owner/repo/src/branch/main/docs --json

# 3) 查看已添加仓库
pnpm sciwork docs list
pnpm sciwork docs list --json

# 4) 同步：单个 / 全部（逐个串行；部分失败返回非 0）
pnpm sciwork docs sync handbook
pnpm sciwork docs sync
pnpm sciwork docs sync --json

# 5) 移除（直接删除，无交互确认）
pnpm sciwork docs remove handbook
```

> **必须先启动 serve**：服务未运行时，CLI 约 0.9 秒预检后会输出清晰中文提示（请先 `serve --daemon`）并返回 **rc=1**；不会写配置、不会碰 DB。`docs discover/add/list/sync/remove` 都通过 `/api/v1/docs/repos*`。

## 2. 支持哪些链接

| 平台   | 链接形式                                                               | 说明                                                     |
| ------ | ---------------------------------------------------------------------- | -------------------------------------------------------- |
| GitHub | `https://github.com/<owner>/<repo>`（可带 `.git`）                     | 默认分支，默认 folder=`docs`（由服务端发现/选择）        |
| GitHub | `https://github.com/<owner>/<repo>/tree/<ref>[/<subdir>]`              | 链接中的 ref / 子目录作为提示；`--ref` / `--path` 可覆盖 |
| Gitea  | `http(s)://<host>[/<部署前缀>]/<owner>/<repo>`（可带 `.git`）          | 自建/托管 Gitea；部署前缀保留在 clone URL 中             |
| Gitea  | `http(s)://<host>[/<前缀>]/<owner>/<repo>/src/branch/<ref>[/<subdir>]` | 分支链接                                                 |
| Gitea  | `http(s)://<host>[/<前缀>]/<owner>/<repo>/src/tag/<ref>[/<subdir>]`    | tag 链接                                                 |

- 仅接受 **http/https** 仓库链接；拒绝 URL 中的用户名/密码、查询串与片段；不把凭据写入日志或数据库；
- 非 `github.com` 的主机按 Gitea 链接规则解析；`/src/branch/`、`/src/tag/` 后缺少 ref 的链接会被拒绝；`/blob/...` 单文件页面不支持；
- 默认 **ref = 远端默认分支**（`docs sync` 时跟随远端 HEAD）；可用 `--ref <ref>` 固定分支/tag；服务端 `git fetch + reset` 会覆盖检出目录里的本地修改；
- `folder`（`--path`）是**仓库内的文件夹**，不是旧的 URL 子目录语义；默认/自动从候选选择。示例：`--path docs`、`--path docs/sample`、`--path CR-2026-001/docs`（cr-research 风格的多项目仓库）；`--path` 可手动指定任意含 Markdown 的文件夹。

## 3. 命令详解

### 3.1 `docs discover <url> [--ref <ref>] [--json]`

`POST /api/v1/docs/repos/discover`，请求体 `{url, ref?}`；**只读探测**（不克隆到 `repos/`、不写 `doc_repos`、不改配置），由服务端发现候选 docs 文件夹并返回：

- 候选表列：文件夹 `path`、`title`、Markdown 数 `markdownCount`、是否推荐 ★；
- 推荐项与可直接复制的 `sciwork docs add <url> --path <path>`；候选发现规则：所有 basename 为 `docs`（不区分大小写）且含 Markdown 的目录 + URL path hint；推荐顺序：有效 hint > 根 `docs` > 唯一候选 > 无；
- 无候选时 warning（可尝试 `--ref` 或 `--path` 手动指定），**rc=0**；
- `--json` 输出裸 `DocRepoDiscoverResponse`：

```json
{
  "provider": "gitea",
  "host": "127.0.0.1",
  "owner": "team",
  "repo": "handbook",
  "sourceUrl": "https://gitea.example.com/team/handbook",
  "ref": "main",
  "candidates": [
    { "path": "docs", "title": "handbook docs", "markdownCount": 2, "recommended": true }
  ]
}
```

> 只探测不改动仓库；私有仓库凭据需服务端 git 已配置（见 §6）。

### 3.2 `docs add <url> [--path <folder>] [--ref <ref>] [--title <title>] [--json]`

`POST /api/v1/docs/repos`，body `{url, folder?, ref?, title?}`（`--path` 映射 `folder`；`--title` ≤80 字符，默认由服务端生成）：

- **省略 `--path`**：服务端自动发现并选择（唯一候选、或根 `docs` 优先）；**多候选或 0 候选** → HTTP 400 `REPO_FOLDER_REQUIRED`（`details.candidates`），CLI 打印候选表（path/title/markdownCount/推荐）+ `sciwork docs add <url> --path <folder>` 示例，rc=1；`--path` 可手动指定 `docs`、`docs/sample`、`CR-2026-001/docs` 等任意含 Markdown 的文件夹；
- **成功**：服务端克隆/稀疏检出 `folder` 到 `<dataDir>/repos/<name>/<folder>`（checkout 在 `<dataDir>/repos/<name>`，所选 docs 根是其中 `<folder>`），登记 `doc_repos` 并索引；卡片显示 name / title / 来源（provider · owner/repo）/ sourceUrl / folder / ref / 最新提交 / 文档数 / 文件夹数 / 标签数 / 最近同步；`--json` **仅裸 `DocRepoView`**（含 `folders` 树 / `rootDocs` / `counts` 等）；**同一仓库换 folder 可再 `docs add` 成另一张卡**；
- `name` 由服务端生成唯一 slug（冲突加后缀；以 `docs list` 为准）；`--title` ≤80 覆盖自动 title。自动 title 规则：根 `docs` → 仓库名；`<parent>/docs` → parent basename（如 `CR-2026-001`）；其它 → 文件夹 basename；CLI 不再有 `--name`；
- **同一 `(cloneUrl, folder, ref)` 已存在** → HTTP 409 `REPO_ALREADY_EXISTS`（message + `details.hint` + 现有 name）；可用 `docs sync <name>` 或 `docs remove <name>` 后重加；
- 其他错误：400 `REPO_FOLDER_NOT_FOUND` / `REPO_INVALID_URL` / `REPO_INVALID_FOLDER` / `REPO_INVALID_REF`；502 `REPO_CLONE_FAILED`；504 `GIT_TIMEOUT`；500 `GIT_NOT_FOUND` / `REPO_INDEX_FAILED` 等（中文消息 + hint）；
- 克隆/检出/索引由**服务端**执行，可能较慢；CLI 等待至多约 5 分钟（超时后可用 `docs list` 查看是否已登记）；服务端 git 命令默认约 120 秒超时；
- 需要服务端环境有 git（建议 ≥2.25）；`--json` 时 stdout 仅 JSON。

### 3.3 `docs list [--json]`

`GET /api/v1/docs/repos`（需控制 API 在线；不直接读 DB/配置）。

- 表格列：名称 / 标题 / 来源（`provider · owner/repo`）/ 文件夹 / Ref（默认分支）/ 文档数 / 文件夹数 / 最近同步 / 同步错误；
- `--json` 返回原始 `{ items: DocRepoView[] }`（含 `folders` 树、`counts`、`lastCommit`、`lastSyncedAt`、`syncError`、`sourceUrl`、`provider`、`owner`、`repo`、`folder`、`ref` 等完整字段），可直接供脚本使用。

### 3.4 `docs sync [name] [--json]`

- **指定 `name`**：`POST /api/v1/docs/repos/:name/sync` → 服务端 `fetch + reset` 并重索引；非 JSON 输出同步卡片 + 索引字段（indexed/unchanged/removed/errors/total/durationMs）；
- **省略 `name`**：先 `GET /api/v1/docs/repos` 取列表，再**逐个串行** `POST .../:name/sync`（没有 syncAll 接口）；打印汇总表（名称/结果/最新提交/已索引/未变化/已移除/错误）+ 成功/失败计数；
- **失败判定**：HTTP 非 2xx（统一错误 envelope 的 message/code/hint 计入 `failed[].error`）或响应 `repo.syncError` 非空；服务端失败时不会返回 200；**部分失败仍输出汇总但 rc=1**；
- 服务端失败时**保留旧 docs/索引**，并把脱敏 `syncError` 写入仓库（`docs list`/仓库详情可见）；修复后重试 `docs sync <name>` 可清除；
- `--json` 对单仓与全量统一输出：

```json
{
  "synced": [
    {
      "name": "handbook",
      "repo": { "...": "DocRepoView" },
      "reindex": { "indexed": 2, "unchanged": 1 }
    }
  ],
  "failed": [{ "name": "notes", "error": "…" }],
  "indexSource": "api"
}
```

- 仓库同步由服务端执行；**无自动定期同步**；`docs sync` 是更新仓库内容的唯一方式（`index` 只重建 DB 索引）。本地修改检出目录会被覆盖。

### 3.5 `docs remove <name> [--json]`

`DELETE /api/v1/docs/repos/:name`：

- 删除该仓库的文档、索引错误、检出目录（`<dataDir>/repos/<name>`）与 `doc_repos` 记录；**不修改配置文件**；输出确认卡（name / removedDocs / `<dataDir>/repos/<name>` / 配置未改动）或 JSON `{ name, deleted: true, removedDocs }`；
- **无交互确认**（与 `routes remove` 一致，直接删除）；脚本中请先 `docs list --json` 确认 name；
- 不存在 → 404 `REPO_NOT_FOUND`（中文 + 提示 `docs list`），rc=1；删除不可恢复，需要时重新 `docs add`。

## 4. 数据落地与 API

- **API**：`GET /api/v1/docs/repos`、`POST /api/v1/docs/repos/discover`、`POST /api/v1/docs/repos`、`GET /api/v1/docs/repos/:name`、`POST /api/v1/docs/repos/:name/sync`、`DELETE /api/v1/docs/repos/:name`；全部受 `apiToken`/本机守卫保护（`/health` 除外）；错误为统一 JSON envelope。
- **数据目录**：

  ```text
  <dataDir>/repos/<name>/          # git sparse checkout（只含所选 folder 与 .git/）
    <folder>/                      # 被索引的文档（Markdown/图片/附件）
  ```

- **`doc_repos` 表**（SQLite）保存仓库登记：name / title / provider / host / owner / repo / sourceUrl / folder / ref / addedAt / updatedAt / 最近提交 / 最近同步 / syncError 等；**没有 `source.json` 或 sidecar**，也没有 `docs.roots` 配置；`folders` 树（任意深度，含 `docCount`/`directDocs`/`parent`/`name`）与 `rootDocs` 由 docs 相对路径生成；
- **API 过滤**：`GET /api/v1/docs?repo=<name>&folder=<相对目录>`（`folder` 必须配 `repo`；`folder=` 空串 = 所选 docs 根，只列该目录直接文档、不递归）；`GET /api/v1/search?...&repo=<name>` 可按仓库限定；`/docs/stats` 的 `repos:[{name,title,docCount}]`；
- `docs` 的文档 ID 为 `<name>/<相对检出 folder 路径>`；`docs stats` 的 `repos` 为 `[{name,title,docCount}]`；`docs remove` 会清理该仓库相关 docs/errors/检出；
- `docs add` 失败（多候选、重复、克隆/检出/索引失败等）由服务端保证不留半成品登记/目录；旧配置兼容与升级见 §5。

## 5. 从旧版本升级（v0.3 → v0.4）

- 旧 v0.3 的本地文档目录、`docs.roots`、`docs.watch`、`source.json`、`docs add --name/--no-index`、`docs sync` 本地 git 逻辑、`index --watch` 全部**已移除**；`docs.roots`/`docs.watch` 会被 core loader 忽略并在保存后移除（`init --yes` 会提示）；本地 Markdown 不再被索引；
- **旧 v0.3 sidecar 导入的仓库不会自动注册**：DB 迁移 v2 只新增 `doc_repos`，`docs`/`docs_fts`/`proxy_routes` 等旧表保留；旧 `repos/<rootName>.source.json` 不再使用，需通过 `docs add`/Web 重新添加为卡片；旧本地 roots 索引不迁移；
- 旧 `docs/sample` 等本地文件仍可作为内容参考，但需放到 GitHub/Gitea 仓库中再用 `docs discover/add` 导入；旧 `docs.roots` 下的文档不会自动出现在新文档库；
- 新流程：启动 `serve --daemon` → `docs discover` → `docs add --path <folder>`（或 Web「添加仓库」）；后续用 `docs list` / `docs sync` / `docs remove`；
- `docs remove` 是新的官方移除方式（旧版需手改配置）；`docs sync` 失败保留旧 docs 并显示 `syncError`，修复后重试可清除；
- 旧 Docker/Gitea 部署相关（v0.2 → v0.3）与 v0.6 → v0.7 默认变化见 [配置参考 §7](./configuration.md#7-从旧版升级到-v070) 与 README 升级说明；Gitea 仍可作为外部仓库/upstream，不由 sciwork 部署。

## 6. 私有仓库与 Git 凭据（服务端）

私有仓库认证由**运行 server 的环境**里的 git 配置处理（不是 CLI 侧）：

- 推荐 `git credential helper`（如 `git config --global credential.helper store`/`libsecret`/`manager`），先在服务器上 `git ls-remote <你的仓库URL>` 验证；
- 或使用 SSH：在服务端配好 SSH key/agent/`known_hosts`，再用 `url.<ssh>.insteadOf` 把 https 前缀改写成 SSH；
- sciwork 不保存 token/SSH key，不把凭据写入 `doc_repos`/日志/错误；不要把 token 放进 URL（`REPO_INVALID_URL` 拒绝）；
- 自建 Gitea 使用 HTTPS 自签证书时，服务端 git 需信任该证书（`http.sslCAInfo` 或系统 CA）；自定义端口/反向代理前缀要体现在 `docs add` 的 URL 中；
- **与网关 SSRF 的关系**：`docs add/sync` 访问的是用户显式给出的 GitHub/Gitea 仓库（服务端 git 出站），不受 `security.allowedUpstreamHosts`（那是网关 upstream 白名单）限制；仅 URL/文件夹校验与 git 凭据；不要把 `docs add` 暴露给不可信用户输入。

## 7. 错误与排错

| 错误码 / 现象                                                            | 含义与处理                                                                                                                                  |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `REPO_FOLDER_REQUIRED`（400）                                            | 仓库有多个候选 docs 文件夹，或 0 候选；`details.candidates` 给出候选；运行 `docs discover <url>` 后用 `docs add <url> --path <folder>` 指定 |
| `REPO_FOLDER_NOT_FOUND`（400）                                           | `--path` 指定的文件夹不存在或为空；核对 `discover` 的 `path` / 链接中的子目录；注意 `--path` 是仓库内文件夹                                 |
| `REPO_INVALID_URL` / `REPO_INVALID_FOLDER` / `REPO_INVALID_REF`          | URL 非 http(s)/带凭据/查询串/片段，或 folder/ref 非法；按提示修正                                                                           |
| `REPO_ALREADY_EXISTS`（409）                                             | 相同 `(cloneUrl, folder, ref)` 已登记；用 message/`details.hint` 中的 name 执行 `docs sync <name>`，或 `docs remove <name>` 后重加          |
| `REPO_CLONE_FAILED`（502）/ `GIT_TIMEOUT`（504）/ `GIT_NOT_FOUND`（500） | 服务端克隆失败/超时/未安装 git；检查网络、代理、URL、认证、git 版本（建议 ≥2.25）；`doctor` 的 git 检查仅提示                               |
| `REPO_SYNC_FAILED`                                                       | fetch/reset 失败（网络、凭据、ref 不存在等）；旧 docs 保留，`docs list` 查看 `syncError`，修复后重试 `docs sync <name>`                     |
| `REPO_INDEX_FAILED`                                                      | 克隆成功但索引失败；看 `docs stats` 的 errors / 服务端日志，修复文档或重试 `docs sync`                                                      |
| `REPO_NOT_FOUND`（404）                                                  | `docs sync/remove` 的 name 不存在；`docs list` 核对名称                                                                                     |
| `REPO_DIR_MISSING`                                                       | 检出目录缺失；用 `docs sync <name>` 重新拉取，或 `docs remove` 后重新 `docs add`                                                            |
| `VALIDATION_ERROR`（400）                                                | 请求参数不合法（title 过长等）；按错误字段修正                                                                                              |
| CLI「控制服务未运行…先 serve --daemon」                                  | `docs` 命令必须服务在线；启动 `pnpm sciwork serve --daemon` 后重试（不会写配置/DB）                                                         |
| `docs sync` 全量部分失败（rc=1）                                         | 汇总里 `synced`/`failed` 分别列出；失败仓库旧索引保留并显示 `syncError`；修复后单独 `docs sync <name>` 可清除                               |
| `docs add` 后文档搜不到                                                  | 确认 `docs list` 有该仓库、`docs stats` 的 repos/errors；等索引完成或 `pnpm sciwork index`；若刚自己更新上游，执行 `docs sync <name>`       |

排错命令：

```bash
pnpm sciwork doctor
pnpm sciwork docs list
pnpm sciwork docs list --json
pnpm sciwork docs discover <url> --json
pnpm sciwork status --json
curl -s http://127.0.0.1:3001/api/v1/docs/stats | python3 -m json.tool
git -C ~/.devdock/repos/<name> status --short --branch
git -C ~/.devdock/repos/<name> log -1 --oneline
```

## 8. 相关阅读

- [文档库、索引与搜索](./search.md)：仓库检出后的扫描、frontmatter、增量索引与搜索
- [配置参考](./configuration.md)：`docs.ignore` / `docs.maxFileBytes`、配置文件位置与权限、旧版升级
- [反向代理与路由](./proxy.md)：通用路由（可把你自建/托管的 Gitea 挂到网关）与网关地址
- [故障排查](./troubleshooting.md)：索引/登录/端口/清理的通用排查
- [安全边界](./security.md)：凭据、配置权限与网络边界
- [README](../../README.md)：命令参考、数据目录、验证结果
