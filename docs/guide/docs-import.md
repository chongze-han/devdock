# 从 GitHub / Gitea 导入 docs（`docs add / sync / list`）

> 适用于 devdock 0.1.x。相关文档：[文档库、索引与搜索](./search.md)、[配置参考](./configuration.md)、[反向代理与路由](./proxy.md)、[故障排查](./troubleshooting.md)、[README](../../README.md)。

devdock 除了索引本地目录，还可以用 `devdock docs` 命令族直接把 **GitHub 或 Gitea 仓库里的 `./docs` 文件夹**导入为文档根：只检出该子目录、自动写入配置并索引，之后可以按来源元数据同步上游更新。文档仍然是本机文件，搜索索引仍然只保存在本机 SQLite 中。

```bash
# 1) 导入 GitHub 仓库默认分支的 ./docs（默认 ref=默认分支，subdir=docs）
pnpm devdock docs add https://github.com/owner/repo

# 2) 从 Gitea 浏览器链接导入（可带 devdock 网关的 /gitea 部署前缀）
pnpm devdock docs add http://localhost:8080/gitea/owner/repo/src/branch/main/docs

# 3) 查看已配置的根与来源
pnpm devdock docs list

# 4) 上游更新后手动同步并重索引
pnpm devdock docs sync
```

> 该能力需要系统 `git`（建议 ≥ 2.25，支持 `sparse-checkout`）。当前 **Web 管理台没有导入/同步按钮**，请通过 CLI 使用；也**不会自动定期同步**，需要最新内容时手动执行 `docs sync`。

## 1. 导入原理：浅克隆 + sparse-checkout

`devdock docs add <url>` 的执行步骤：

1. **解析并校验链接**：识别 GitHub / Gitea、owner、repo、可选的 ref/子目录；只接受 http/https，拒绝 URL 中的用户名/密码、查询串与片段、路径穿越与非法字符（见 [§2](#2-支持的链接与参数)）。
2. **预检查**：根名称不重复、`<dataDir>/repos/<rootName>` 与 `<rootName>.source.json` 均不存在、`docs.roots` 未超过 32 个。任何一步失败都**不修改**配置或磁盘。
3. **浅克隆到暂存目录**（`<dataDir>/repos/.staging-<rootName>-<随机>`）：

   ```bash
   git clone --depth 1 --filter=blob:none --sparse [--branch=<ref>] -- <cloneUrl> <repoDir>
   ```

   `--filter=blob:none` 尽量不下载无关文件的 blob；如果服务端不支持 partial clone，git 会给出警告并退回普通浅克隆（sparse-checkout 仍然生效）。

4. **只检出目标子目录**：

   ```bash
   git -C <repoDir> sparse-checkout set --no-cone /<subdir>/**
   ```

   使用非 cone 模式并按仓库根锚定，因此工作区只包含 `<subdir>`（例如 `docs/`），**仓库里的 `src/`、根目录 `README.md` 等不会出现在磁盘上**。嵌套目录（如 `--path docs/guide` → 模式 `/docs/guide/**`）同理。

5. **验收**：确认 `<repoDir>/<subdir>` 存在且是普通目录（不是文件/符号链接）；否则清理并报错（例如仓库没有 docs 目录）。
6. **落盘**：把暂存目录重命名为 `<dataDir>/repos/<rootName>`；写入 `<dataDir>/repos/<rootName>.source.json`（0600，仅非敏感来源信息）；把

   ```yaml
   - name: <rootName>
     path: <dataDir>/repos/<rootName>/<subdir>
   ```

   **追加**到配置文件 `docs.roots`（保留现有根和所有其他字段，仍以 0600 原子写入）。

7. **索引**：默认立即索引；`--no-index` 跳过本次索引（之后可运行 `devdock docs sync` 或 `devdock index`）。
   - 控制 API 可达**且**运行中的服务加载的 `docs.roots` 与当前配置一致时：调用 `POST /api/v1/docs/reindex`（来源显示为“控制 API”）。
   - 服务未运行，或服务是在本次/上次配置变更之前启动的（其内存里的 roots 过期）：使用本地 `DocIndexer` 直接写入 `<dataDir>/devdock.db`，并在 stderr 提示重启 `devdock serve`。这样可以避免过期服务在之后重建索引时把新根的文档清掉。

**失败与回滚**：克隆、sparse-checkout、目录验收、元数据写入、配置保存或索引任一步失败时，`docs add` 都会恢复原配置、删除元数据与已移动的仓库目录，并清理暂存目录（不会留下半成品 root）；退出码非 0，错误与提示为中文。已存在的目录/根名不会被覆盖。

## 2. 支持的链接与参数

### 2.1 GitHub

| 链接形式                                                | ref      | subdir     | clone URL                               |
| ------------------------------------------------------- | -------- | ---------- | --------------------------------------- |
| `https://github.com/<owner>/<repo>`（可带 `.git`）      | 默认分支 | `docs`     | `https://github.com/<owner>/<repo>.git` |
| `https://github.com/<owner>/<repo>/tree/<ref>`          | `<ref>`  | `docs`     | 同上                                    |
| `https://github.com/<owner>/<repo>/tree/<ref>/<subdir>` | `<ref>`  | `<subdir>` | 同上                                    |

- `www.github.com` 与显式 `:443` 视为 `github.com`；`owner`/`repo` 保留大小写（clone URL 中的大小写不影响访问）。
- `/tree/<ref>/...` 只把**第一段**当作 ref，其余路径段拼成子目录（Gitea 的 `/src/branch/<ref>/...` 同理）。含 `/` 的分支名可写成 URL 编码（如 `feature%2Fx`）或用 `--ref feature/x`。
- 不支持 `/blob/...`（单个文件）或 GitHub 其他子页面；请改用仓库根或 `/tree/...` 目录链接。

### 2.2 Gitea（含部署前缀）

| 链接形式                                                                 | ref      | subdir     | clone URL                                        |
| ------------------------------------------------------------------------ | -------- | ---------- | ------------------------------------------------ |
| `http(s)://<host>[/<prefix>]/<owner>/<repo>`（可带 `.git`）              | 默认分支 | `docs`     | `http(s)://<host>[/<prefix>]/<owner>/<repo>.git` |
| `http(s)://<host>[/<prefix>]/<owner>/<repo>/src/branch/<ref>[/<subdir>]` | `<ref>`  | `<subdir>` | 同上（保留路径前缀）                             |
| `http(s)://<host>[/<prefix>]/<owner>/<repo>/src/tag/<ref>[/<subdir>]`    | `<ref>`  | `<subdir>` | 同上（保留路径前缀）                             |

- **部署前缀识别规则**：`/src/branch/` 或 `/src/tag/` 之前的**最后两段**是 owner/repo，再前面的路径段都是部署前缀；普通仓库链接则把最后两段当作 owner/repo。因此 `http://localhost:8080/gitea/<owner>/<repo>` 的前缀是 `gitea`，解析出的 clone URL 为 `http://localhost:8080/gitea/<owner>/<repo>.git`（保留 `/gitea`）。
- 本地 devdock Gitea 的 `/gitea` 路径代理即为此形式；使用它时网关需要正在运行（`devdock serve` + 路由 `gitea`）。也可以直连 Gitea 端口（默认 `http://localhost:3000/<owner>/<repo>`，无前缀）。
- `/src/branch/`、`/src/tag/` 后缺少 ref 的链接会被拒绝；`/src/raw/...`、`/src/commit/...` 等不支持的页面会被当作普通仓库/前缀路径解析，若无法得到目录则报错，请改用树目录链接。
- 非 `github.com` 的主机一律按 Gitea 形式解析（自建 Gitea 与 GitHub Enterprise 风格域名均按此规则）。

### 2.3 默认值与覆盖优先级

- 默认 **ref = 远端默认分支**（不传 `--branch`，`docs sync` 时跟随远端 HEAD）。
- 默认 **subdir = `docs`**。
- 链接中的 `/tree/<ref>`、`/src/branch|tag/<ref>` 会给出 ref 与（若有）子目录；**`--ref` 覆盖 ref，`--path` 覆盖子目录**。
- 子目录统一按 **POSIX 相对路径**校验：拒绝绝对路径（`/...`、`C:/...`）、反斜杠、NUL/控制字符、`.`/`..` 路径段、包含 `..` 的段、`.git` 段以及 `* ? [ ]` 通配符；重复/末尾 `/` 会被规范化（如 `docs//guide/` → `docs/guide`）。
- ref 按 `git check-ref-format` 的主要规则校验：拒绝空值、`..`、空白、`~ ^ : ? * [ \`、控制字符、首尾 `/`、`//`、`@{`、以 `-` 开头、以 `.` 或 `.lock` 结尾、以 `.` 开头的路径段等；支持 `main`、`v1.0`、`feature/x`、`release/1.0.0` 等。
- 含 `..`、绝对路径、反斜杠、NUL 的 URL 路径（含 `%2e%2e`、`%5c`、`%00` 等编码形式）会在 URL 规范化之前被拒绝。

### 2.4 拒绝的 URL

- 非 http/https：`file://`、`ftp://`、`ssh://`、`git@host:owner/repo` 等（生产入口只接受 http/https，为的是不把任意协议交给 git；本地 `file://` 只用于测试底层函数）。
- URL 中带用户名/密码（包括形如 `https://<token>@github.com/...` 的链接）——错误信息不会回显凭据。认证方式见 [§6](#6-私有仓库与认证)。
- 带查询串 `?` 或片段 `#` 的链接（避免把 `?token=...` 写入元数据；来源 URL 只保留规范化路径）。
- 缺少或非法 owner/repo、未知的 GitHub 子路径、缺失 ref 的 `/tree/` 或 `/src/branch|tag/` 等。

### 2.5 根名称（root name）

- 默认由仓库名 **slug 化**：小写、`[a-z0-9._-]`、以字母/数字开头、最长 40；冲突或目录已被占用时自动追加 `-2`、`-3`……（仍保持 ≤40；`___`/非 ASCII 名称回退为 `docs`）。
- `--name <name>` 必须符合配置规则（`[A-Za-z0-9][A-Za-z0-9._-]*`，最长 40），且与现有 `docs.roots[].name` **不区分大小写**不能重复；冲突时以用法错误（退出码 2）拒绝，不会克隆。
- 自动命名还会避开 `<dataDir>/repos/` 下已存在的目录或 `*.source.json`（例如上次导入残留），不会覆盖已有数据。

### 2.6 其他限制

- `docs.roots` 上限 32 个（配置 schema 限制）；达到上限时 `docs add` 报错并提示先移除不再需要的根。
- 只接受单个子目录，不支持 glob、多子目录或整个仓库（`--path` 不能为空/`.`）；需要多个目录时可分别 `docs add --path ... --name ...`。
- 仓库里的 Markdown 是否被索引仍遵循 `docs.ignore`、`docs.maxFileBytes` 等全局规则（`.git` 永远跳过）。仓库根级的非 docs 文件不参与索引，docs 内的图片/附件作为资源随子目录一并检出。

## 3. 命令与示例

### 3.1 `docs add <url> [--name <name>] [--path <subdir>] [--ref <ref>] [--no-index] [--json]`

```bash
# GitHub 公开仓库：默认分支 + ./docs → 根名 handbook
pnpm devdock docs add https://github.com/owner/handbook

# GitHub /tree 链接：固定 ref=main，子目录 docs/guide；显式根名并跳过立即索引
pnpm devdock docs add https://github.com/owner/handbook/tree/main/docs/guide --name guide --no-index

# 覆盖链接中的 ref / 子目录
pnpm devdock docs add https://github.com/owner/handbook/tree/main/docs --ref v1.2 --path docs/guide --name handbook-v12

# Gitea 浏览器链接（经 devdock 网关 /gitea 前缀；部署前缀会保留在 clone URL 中）
pnpm devdock docs add http://localhost:8080/gitea/owner/handbook/src/branch/main/docs

# Gitea tag / 嵌套子目录
pnpm devdock docs add http://localhost:8080/gitea/owner/handbook/src/tag/v1.0/docs/notes

# 自定义配置与自动化/脚本（stdout 仅 JSON；提示走 stderr）
pnpm devdock --config /path/to/config.yaml docs add https://github.com/owner/handbook --json
```

成功（非 JSON）会打印：根名称、文档路径（`<dataDir>/repos/<rootName>/<subdir>`）、仓库目录、来源（GitHub/Gitea · owner/repo）、来源链接、clone URL、ref、子目录、来源元数据路径、配置文件路径，以及索引结果（`indexed/unchanged/removed/errors/total/durationMs`）。若控制服务正在运行且 roots 已过期，会有重启提示（见 §1）。

`--json` 输出形状（stdout 仅 JSON）：

```json
{
  "root": { "name": "handbook", "path": "/home/you/.devdock/repos/handbook/docs" },
  "metadata": {
    "version": 1,
    "name": "handbook",
    "provider": "github",
    "host": "github.com",
    "owner": "owner",
    "repo": "handbook",
    "prefix": "",
    "ref": null,
    "refKind": null,
    "subdir": "docs",
    "cloneUrl": "https://github.com/owner/handbook.git",
    "sourceUrl": "https://github.com/owner/handbook",
    "addedAt": "2026-12-22T00:00:00.000Z"
  },
  "configPath": "/home/you/.config/devdock/config.yaml",
  "dataDir": "/home/you/.devdock",
  "repoDir": "/home/you/.devdock/repos/handbook",
  "metadataPath": "/home/you/.devdock/repos/handbook.source.json",
  "index": {
    "indexed": 5,
    "unchanged": 0,
    "removed": 0,
    "errors": [],
    "total": 5,
    "durationMs": 12,
    "completedAt": 1790000000000
  },
  "indexSource": "local",
  "serverStale": false
}
```

`--no-index` 时 `index` 与 `indexSource` 为 `null`。

### 3.2 `docs sync [name] [--json]`

```bash
# 同步所有“导入根”，然后重新索引（手动配置的根跳过并提示）
pnpm devdock docs sync

# 只同步某一个导入根
pnpm devdock docs sync handbook

# 脚本使用
pnpm devdock docs sync --json
pnpm devdock docs sync handbook --json
```

同步流程（逐个根）：

1. 读取 `<dataDir>/repos/<rootName>.source.json` 并校验 name/ref/subdir/路径（配置中的根路径必须等于由元数据推导出的 `<dataDir>/repos/<rootName>/<subdir>`，否则报错拒绝同步）。
2. 确认仓库目录存在（被删除时报错，提示重新 `docs add` 或移除配置根）。
3. 更新仓库：
   - **固定 ref**（来自 `/tree/<ref>`、`/src/branch|tag/<ref>` 或 `--ref`）：
     `git -C <repoDir> fetch --depth 1 origin <ref>`，然后 `git -C <repoDir> reset --hard FETCH_HEAD`。
   - **默认分支**（`ref: null`）：
     `git -C <repoDir> fetch --depth 1 origin HEAD`，然后 `git -C <repoDir> reset --hard FETCH_HEAD`。
   - 说明：深度为 1 的浅克隆在 upstream 有新提交后，`git pull --ff-only` 常因找不到共同祖先而报 “Not possible to fast-forward”；因此统一使用 fetch + reset。固定 ref 的强制推送/移动 tag 也能更新；默认分支则始终跟随远端 HEAD。工作区仍保持 sparse-checkout（只含 `<subdir>`），上游删除的文件会从工作区移除。
4. 再次确认 `<repoDir>/<subdir>` 存在且是普通目录（例如上游删除了 docs 目录会报错）。
5. 成功后更新来源元数据的 `lastSyncedAt` / `lastCommit`，然后重索引（同样根据控制服务 roots 是否匹配选择 API 或本地 DocIndexer）。
6. 失败的根不会写入新元数据；命令以非 0 退出并给出中文错误/提示（已成功的其他根保持已同步，后续根不再继续，且本次不重索引）。

关于 `name`：

- 省略 `name`：同步**所有导入根**；没有来源元数据的手动根列入 `skipped` 并提示（不会报错）；没有任何导入根时返回 0，打印“没有可同步的导入根”。
- 指定 `name`：只同步该根。若它不存在 → 报错并提示 `docs list`；若是手动根（无元数据）→ 报错说明“不是通过 docs add 导入的，没有来源元数据，无法同步”，并建议手动改文件后 `devdock index`；若元数据损坏 → 报错并提示检查/删除该元数据文件或重新导入。
- `docs sync` 不接受 `--path`/`--ref`/`--name` 来改变来源：来源以首次导入时的元数据为准。要换 ref/子目录/名称，请用新名称重新 `docs add`（然后从配置中移除旧根），或手动编辑元数据（不推荐）。

`--json` 输出形状：

```json
{
  "synced": [
    {
      "name": "handbook",
      "path": "/home/you/.devdock/repos/handbook/docs",
      "metadata": { "...": "同 docs add 的 metadata，含 lastSyncedAt / lastCommit" },
      "previousCommit": "aaaaaaa...",
      "commit": "bbbbbbb...",
      "updated": true
    }
  ],
  "skipped": [{ "name": "sample", "reason": "手动配置的根，没有来源元数据（跳过）" }],
  "index": {
    "indexed": 2,
    "unchanged": 0,
    "removed": 0,
    "errors": [],
    "total": 2,
    "durationMs": 9,
    "completedAt": 1790000000000
  },
  "indexSource": "local",
  "serverStale": false
}
```

没有可同步根时 `synced: []`、`index: null`、`indexSource: null`。

### 3.3 `docs list [--json]`

```bash
pnpm devdock docs list
pnpm devdock docs list --json
```

- **只读**配置文件与 `<dataDir>/repos/*.source.json`，不连接控制服务、不打开 SQLite，因此服务未运行时也可用。
- 表格列：名称、类型（导入/手动）、来源（GitHub/Gitea · owner/repo 或 本地目录）、Ref（默认分支 / 分支或 tag）、子目录、状态（正常 / 仓库目录缺失 / 文档子目录缺失 / 目录不存在 / 来源元数据无效）；下面再列出每个根的本地路径、仓库目录、元数据路径、来源链接、cloneUrl、ref 与上次同步时间。
- 元数据文件存在但损坏时：stderr 警告，按手动根显示并在 JSON 中带 `metadataError`，退出码仍为 0。

`--json` 输出形状：

```json
{
  "configPath": "/home/you/.config/devdock/config.yaml",
  "dataDir": "/home/you/.devdock",
  "reposDir": "/home/you/.devdock/repos",
  "items": [
    {
      "name": "handbook",
      "path": "/home/you/.devdock/repos/handbook/docs",
      "kind": "imported",
      "metadata": { "...": "DocsSourceMetadata" },
      "repoDir": "/home/you/.devdock/repos/handbook",
      "repoExists": true,
      "pathExists": true
    },
    {
      "name": "sample",
      "path": "/home/you/devdock/docs/sample",
      "kind": "manual",
      "metadata": null,
      "repoDir": null,
      "repoExists": false,
      "pathExists": true
    }
  ]
}
```

## 4. 数据目录中的 `repos/` 与来源元数据

导入内容保存在 `<dataDir>/repos/`（默认 `~/.devdock/repos/`），**不在**仓库源码里，也不会写回上游：

```text
~/.devdock/
├─ devdock.db                     # SQLite 索引（文档 ID 为 <rootName>/<相对 subdir 的路径>）
├─ config.yaml（默认在 ~/.config/devdock/config.yaml，不在 dataDir）
└─ repos/
   ├─ handbook/                   # git clone（工作区只有 docs/，以及 .git/）
   │  ├─ .git/
   │  └─ docs/
   │     ├─ a.md
   │     └─ sub/b.md
   ├─ handbook.source.json        # 0600 来源元数据（非敏感）
   └─ guide/                      # 另一个导入根（--name guide）
      └─ docs/guide/...
```

导入根的配置形如：

```yaml
docs:
  roots:
    - name: handbook
      path: /home/you/.devdock/repos/handbook/docs
```

> 文档 ID 相对**根路径**计算：上面的 `handbook` 根中 `docs/a.md` 的 ID 是 `handbook/a.md`（不是 `handbook/docs/a.md`）。`docs list` 中的 `path` 与 `docs stats` 的 `roots[].path` 都是 `<repoDir>/<subdir>`。

`<dataDir>/repos/<rootName>.source.json` 字段（`DocsSourceMetadata`，version 1）：

| 字段              | 说明                                                                             |
| ----------------- | -------------------------------------------------------------------------------- |
| `version`         | 固定为 `1`                                                                       |
| `name`            | 根名称（与配置中的 `docs.roots[].name` 一致）                                    |
| `provider`        | `github` 或 `gitea`                                                              |
| `host`            | 主机（含非默认端口，如 `localhost:8080`）                                        |
| `owner` / `repo`  | 仓库 owner 与 repo（不含 `.git`）                                                |
| `prefix`          | Gitea 部署前缀（无前导/尾随 `/`；无前缀为 `""`）                                 |
| `ref` / `refKind` | 固定 ref（`null` 表示默认分支）；`refKind` 为 `branch` / `tag` / `tree` / `null` |
| `subdir`          | 仓库内的 POSIX 相对子目录（如 `docs`、`docs/guide`）                             |
| `cloneUrl`        | 克隆/同步使用的 URL（保留 Gitea 前缀；**不含凭据/查询串**）                      |
| `sourceUrl`       | 规范化后的浏览器来源 URL（`docs list` 展示；无查询串/片段/用户名密码）           |
| `addedAt`         | 首次导入时间（ISO 8601）                                                         |
| `lastSyncedAt`    | 最近一次 `docs sync` 成功时间（可选）                                            |
| `lastCommit`      | 最近一次已知 HEAD commit（可选；`docs add` 成功时也会尝试记录）                  |

- 元数据由 devdock 以原子写 + 0600 写入（POSIX）；**不保存**任何 token、密码、URL 查询串、cookie 或响应头。
- 该文件是 `docs sync` / `docs list` 判断“导入根”的依据：**有有效元数据 = 导入根；没有 = 手动根**。
- 可以备份/迁移整个 `repos/` 目录与配置；迁移后若 `dataDir` 路径变了，需同步修改配置根路径（元数据中的 cloneUrl 不受影响）。不要手工编辑 `repos/<rootName>/` 的工作区文件（`docs sync` 会 reset 覆盖它们）。
- 若设置文件权限为 0600 失败（非 POSIX 平台），写入仍会进行；元数据本身不含秘密，权限只是保守做法。

## 5. 删除、重命名与清理注意点

当前没有 `docs remove` 命令，也没有 Web UI 管理导入根；需要手工操作配置：

1. 先停止/重启控制服务（或至少知道服务只在启动时读取 `docs.roots`）。
2. 编辑配置文件，从 `docs.roots` 删除对应根（保留其他根）；不要只删 `repos/` 目录而保留配置。
3. 可选：删除 `<dataDir>/repos/<rootName>/` 与 `<dataDir>/repos/<rootName>.source.json`（确认路径与名称无误；不会影响上游仓库）。
4. 运行 `pnpm devdock index`（或重启 `serve`，启动时会重索引），让 SQLite 中该根的旧文档被清理（索引器会移除未知根的文档）。`docs list` 读取的是配置与元数据，删除后立即不再显示。

其他注意点：

- **改名**：无直接改名命令。可移除旧根后用 `--name <新名>` 重新 `docs add`（或手动改配置根的 `name`、`repos/` 目录名、`source.json` 文件名及其中 `name` 字段——必须彼此一致，否则 `docs sync` 会拒绝）。
- **删除仓库目录**（而配置仍保留）：`docs list` 会显示“仓库目录缺失”；`docs sync` 报错并提示重新导入/移除根；本地索引会记录根缺失错误。
- **手动根不要删除其文件来“取消导入”**：直接修改文件后 `devdock index` 即可；只有导入根才走 `docs sync`。
- `docs sync` 会执行 `git reset --hard`，**丢弃** `<repoDir>` 工作区里的手工修改（包括新增文件）；不要把导入目录当作个人笔记目录来编辑，个人笔记请放在独立的手动根或上游仓库。
- 不要把 `<dataDir>/repos` 放到网络文件系统并多机并发写同一 SQLite；不要同时运行两个 server 指向同一数据目录（见 README 的并发访问策略）。
- 卸载/重置：删除整个 `~/.devdock`（含 `repos/`）会删除所有导入的本地副本；上游仓库不受影响。操作前确认路径。

## 6. 私有仓库与认证

devdock **不接受**把用户名/密码/token 写进 URL，也不会保存到来源元数据或日志（查询串/片段一律拒绝；git 错误文本中的 URL 凭据与 token 查询参数也会被脱敏）。对私有仓库，git 子进程（`GIT_TERMINAL_PROMPT=0`，不交互）会使用你本机已有的 git 凭据配置：

### 6.1 git credential helper（HTTPS）

```bash
# 一次配置（凭据由 git 自己保存，devdock 不接触）
git config --global credential.helper store

# 让 git 交互式询问一次用户名/密码（GitHub 用 Personal Access Token 作为密码），保存到 ~/.git-credentials（0600）
git ls-remote https://github.com/owner/private-repo.git

# 之后 devdock 的 clone/fetch 会复用该凭据
pnpm devdock docs add https://github.com/owner/private-repo
```

Gitea 同理（host 为 Gitea 的访问地址；经网关 `/gitea` 前缀导入时，git 看到的 host 是网关地址）。也可以使用 `credential.helper manager`/`osxkeychain`/`libsecret` 等。不要把 token 放在 URL、`~/.netrc` 之外的可读位置或仓库内的脚本里。

### 6.2 SSH 远端（`insteadOf` 改写）

devdock 构造的 clone URL 始终是 http(s)。如果更习惯 SSH，可在 git 全局配置里让 https 地址改写为 SSH（需配置好 SSH key 与 `known_hosts`）：

```bash
# GitHub
git config --global url."git@github.com:".insteadOf "https://github.com/"

# Gitea：把网关的 /gitea 前缀地址改写为直连 SSH（示例端口按实际 gitea.sshPort 调整；devdock 默认 2222，冲突时可能变更）
git config --global url."ssh://git@gitea.example.com:2222/".insteadOf "http://localhost:8080/gitea/"
```

> 端到端解析仍使用 http(s) 链接（`docs add` 的 URL 校验不变）；只是 git 实际传输被改写为 SSH。Gitea 的 SSH 端口与地址要按你的部署填写；`GIT_TERMINAL_PROMPT=0` 不会阻止 ssh-agent/密钥认证，但需要非交互可用的密钥（例如已加入 agent、无口令或使用 ssh-agent 缓存）。

如果认证失败，典型错误是 `could not read Username ... terminal prompts disabled` 或 `Repository not found`；此时错误提示会引导你配置 credential helper / SSH，而不是卡在交互输入。可先在 WSL 里手动运行 `git ls-remote <cloneUrl>` 排查（该命令不带 `GIT_TERMINAL_PROMPT=0`，可交互输入凭据）。

## 7. 网络、git 依赖与超时

- **依赖**：系统 `git`（建议 ≥ 2.25；`--filter=blob:none` 需要服务端支持 partial clone，不支持时 git 自动警告并退回普通克隆，sparse-checkout 仍只检出目标子目录）。**不需要** GitHub/Gitea token 配置，不依赖网络服务端/额外 npm 包。
- **网络**：直接使用 git 自身的网络配置（`http.proxy`、`HTTPS_PROXY`/`HTTP_PROXY`、`NO_PROXY`、`GIT_SSL_*` 等）；devdock 不额外代理。GitHub/Gitea 不可达、DNS、TLS 证书、Gitea 网关路由错误等都会映射为中文提示并非 0 退出。
- **非交互**：每个 git 子进程都设置 `GIT_TERMINAL_PROMPT=0`，不会在终端等待输入；不会弹出密码提示。
- **超时**：每条 git 命令默认 120 秒超时（克隆/稀疏检出/拉取/重置共用）；超时后终止会映射为“git …超时（120 秒）”，不会留下半成品导入（`docs add` 回滚；`docs sync` 下次重试即可）。
- **不泄露环境**：错误文本只截取 git 自身的关键输出并脱敏（URL 凭据、`token/password/...` 查询参数、ANSI 控制序列），不打印环境变量；`DEVDOCK_DEBUG=1` 时才会附带堆栈。
- **网络与 git 失败退出码**：1（运行失败）；URL/参数/子目录/ref/名称冲突等用法错误为 2；帮助/成功为 0。`--json` 时 stdout 只输出 JSON，警告/错误走 stderr。
- **不自动同步**：没有任何定时器/后台轮询会更新导入仓库；`docs.watch` 只监听**本地**目录变动（例如你手工 `git pull` 了 `repos/<name>`，watcher 会重新索引变化文件），不会替你去远端 fetch。想要自动获取上游更新，可自行用 cron/systemd timer 调用 `devdock docs sync`（注意与运行中的 server 写入 DB 的并发；优先让 server 保持运行并走 API，或避免同时高频索引）。

## 8. 运行中的服务、索引与排错

### 8.1 控制服务正在运行

`docs.roots` 只在 server 启动时从配置加载。因此：

- `docs add` 修改配置后，如果 server 早已在运行，它内存里的 roots 不包含新根。devdock 会检测到“roots 不一致”，改用本地 `DocIndexer` 写入 `<dataDir>/devdock.db` 并在 stderr 提示。**请重启 `devdock serve`**（`pnpm devdock serve --stop` 后再 `serve --daemon`，或前台 Ctrl+C 后重启）以加载新根并监听它；在重启前，服务端之后的任何重建索引（例如 watcher 触发）可能按旧 roots 清理新根的文档。
- 重启后，`docs add` / `docs sync` 会走控制 API 重建索引（单一写入者，避免多进程争用）。
- 没有强制要求先停服务再执行 `docs add`；但为了最干净的体验，建议在添加/移除根后重启一次。
- 若服务已加载最新 roots，`docs sync` 通过 `POST /api/v1/docs/reindex` 重索引；服务未运行则本地索引。两种情况下结果都会写入同一个 `<dataDir>/devdock.db`，文档立即可搜索。

### 8.2 常见错误与排查

| 现象 / 错误                                                                    | 可能原因与处理                                                                                                                                                                                    |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `未找到系统 git 命令，无法导入或同步仓库`                                      | WSL 中未安装 git 或 PATH 不含 git；`sudo pacman -S git` / `sudo apt-get install git` 后 `git --version` 验证。                                                                                    |
| `仓库中不存在目录 docs，无法作为文档根导入`                                    | 仓库没有 `docs`，或链接指向的树路径不对；检查链接里的子目录，或用 `--path documentation` 指定实际目录；`docs add` 已清理残留且未改配置。                                                          |
| `仓库中的 X 不是普通目录（可能是文件或符号链接）`                              | 链接指向了文件而非目录；改用目录链接（去掉最后一段文件名）。                                                                                                                                      |
| `git 克隆仓库失败：… Authentication failed / terminal prompts disabled`        | 私有仓库未配置凭据；按 §6 配置 credential helper 或 SSH `insteadOf`。确认 owner/repo 与 Gitea 前缀正确（`http://localhost:8080/gitea/owner/repo` 需要网关与 `gitea` 路由运行）。                  |
| `git 克隆仓库失败：… Could not resolve host / Connection refused`              | WSL 网络/代理/Gitea 网关未启动或地址端口错误；在 WSL 中 `git ls-remote <cloneUrl>` 验证；检查 `docs list` 显示的 cloneUrl 是否带对了部署前缀。                                                    |
| `git 克隆仓库失败：… Remote branch X not found` / `… couldn't find remote ref` | 链接的 ref 或 `--ref` 不存在；检查分支/tag 名拼写；不指定 ref 用默认分支。                                                                                                                        |
| `目标目录已存在，拒绝覆盖：…`                                                  | `<dataDir>/repos/<name>` 已存在（旧导入残留/手工目录）；换 `--name`，或确认并手动清理后重试（自动命名会避开已有目录，显式 `--name` 会直接报错）。                                                 |
| `根名称已存在：…` / `--name 无效`                                              | 与现有根（不区分大小写）重复或格式非法；换 `--name`，或先移除旧根。退出码 2。                                                                                                                     |
| `文档根 X 不是通过 docs add 导入的，没有来源元数据，无法同步。`                | 对手动根执行了 `docs sync X`；手动根直接改文件后 `devdock index`；省略 name 时手动根会被跳过。                                                                                                    |
| `导入仓库目录不存在` / `docs list` 显示“仓库目录缺失”                          | `<dataDir>/repos/<rootName>` 被删除/移动；重新 `docs add`（换名），或从配置移除该根后重建。                                                                                                       |
| `文档根 X 的来源元数据无效`                                                    | `*.source.json` 损坏/字段缺失/name 不一致/含非法 subdir；检查该文件，删除后重新 `docs add`（换名），或修复 JSON。                                                                                 |
| `同步后的仓库中不存在目录 docs`                                                | 上游删除了该目录或 ref 指向的树不含 docs；检查上游/ref，重新 `docs add` 指定正确 `--path`/`--ref`，或移除该根。                                                                                   |
| `git … 超时（120 秒）`                                                         | 网络慢/代理或大仓库；稍后重试 `docs sync`；`docs add` 超时会自动回滚，不会留半成品。                                                                                                              |
| `存储/索引错误`、`SQLITE_BUSY`                                                 | 运行中的 server 与本地索引同时写入；稍后重试，或重启 server 让 `docs sync` 走 API；不要同时运行两个 server 指向同一数据目录。                                                                     |
| `docs add` 后文档搜不到 / 被清掉                                               | 服务是在 `docs add` 之前启动的、未重启；重启 `devdock serve` 后重新 `docs sync` 或 `devdock index`。`docs list` 可确认根已配置；`GET /api/v1/docs/stats` 的 roots/errors 可确认服务实际加载的根。 |

排错命令：

```bash
pnpm devdock docs list                       # 配置根 + 导入来源 + 目录状态（不需要服务）
pnpm devdock docs list --json                # 机器可读
pnpm devdock index --json                    # 走 API 或本地 DocIndexer 重建并查看错误
curl -s http://127.0.0.1:3001/api/v1/docs/stats   # 服务加载的 roots / lastIndexedAt / errors
git -C ~/.devdock/repos/<rootName> status --short --branch
git -C ~/.devdock/repos/<rootName> log -1 --oneline
```

## 9. 相关阅读

- [文档库、索引与搜索](./search.md)：文档根、扫描规则、frontmatter、增量索引与搜索
- [配置参考](./configuration.md)：`docs.*` 字段、配置文件位置与权限
- [反向代理与路由](./proxy.md)：Gitea 的 `/gitea` 路径代理与网关地址
- [Docker 部署：Gitea 与 Runner](./docker.md)：本地 Gitea 的端口、SSH 与迁移
- [故障排查](./troubleshooting.md)：索引/登录/端口/清理的通用排查
- [安全边界](./security.md)：凭据、配置权限与网络边界
- [README](../../README.md)：命令参考、数据目录、验证结果
