# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的记录方式，版本号使用
[Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

> 版本号仍为 **0.10.0**（未 bump、未打 tag）；本次是 0.10.0 同版本内的仓库分类/标签改造（SQLite
> schema **v3**，含破坏性 API/数据迁移）。

### Added

- **全局仓库分类字典**：新增 `repo_categories` 表与默认种子三类：`research`（科研仓库，`#0969da`）、
  `software`（软件仓库，`#8250df`）、`course`（课程笔记仓库，`#1a7f37`）；每个仓库单选、可为空。
  支持列表（`includeDeleted=true` 含软删墓碑，每项带 `repoCount`）、创建/改名/改色/排序、软删
  （清空引用该分类的仓库 `categoryId` 并返回 `clearedRepos`）、显式恢复（不会自动恢复已清空的
  仓库引用）；活跃分类上限 100 个。
- **按仓库隔离的标签字典**：新增 `repo_tags` 表；每个仓库独立维护标签定义（`name`/`slug`/颜色/
  软删墓碑），支持列表（`includeDeleted` 含墓碑，每项带 `docCount`）、创建/改名/改色、软删、
  显式恢复、只读发现未知原始标签（`discover`）与批量导入（`import`；非法/重复/已存在/墓碑/超限
  项进入 `skipped`）；每个仓库活跃标签上限 500 个。
- **`autoRegisterTags`（默认 `true`，仅导入时选择，之后不可修改）**：首次导入索引及后续 `sync`/
  重建索引时，开启则自动登记文档 frontmatter `tags` 中尚未定义的合法标签并写入
  `repo_tag_auto_registered` 事件；关闭时未定义标签在索引时忽略，只保留已定义标签；手动删除的
  标签为软删墓碑，`sync`/reindex/refresh 不自动复活，需显式 `restore` 恢复。
- **文档标签解析与刷新**：文档标签仍只来自 Markdown frontmatter `tags`（数组或字符串，逗号/空白
  分隔、大小写不敏感去重），按所属仓库标签字典解析并保留 `raw_tags` 原文；标签创建/改名/删除/
  恢复/导入会刷新该仓库文档标签快照（`docs.tags` 与 `frontmatter.tags`），未定义/已软删标签被忽略；
  **不提供修改文档标签归属的 API**，要调整请改 frontmatter 后同步/重建或管理仓库标签定义。
- **审计历史 `taxonomy_events`**：记录仓库增删、分类赋值/清空与分类/标签 CRUD/恢复/自动登记/导入
  等事件（含迁移的 `legacy_doc_categories`）；`GET /api/v1/docs/taxonomy/history?repo=&limit=` 按
  时间倒序返回（`limit` 1–200，默认 50）；移除仓库时写入 `repo_removed`（含标签快照），并**保留**
  该仓库的 `repo_tags`（含墓碑）与历史事件用于审计。
- **HTTP 端点（均 `/api/v1`）**：`/docs/repo-categories`（GET/POST）、`/docs/repo-categories/:id`
  （PATCH/DELETE）、`/docs/repo-categories/:id/restore`（POST）、`/docs/taxonomy/history`（GET）、
  `/docs/repos/:name/tags`（GET/POST）、`/docs/repos/:name/tags/:id`（PATCH/DELETE）、
  `/docs/repos/:name/tags/:id/restore`（POST）、`/docs/repos/:name/tags/discover`（POST）、
  `/docs/repos/:name/tags/import`（POST）。`POST /docs/repos` 支持 `categoryId`/`autoRegisterTags`，
  `PATCH /docs/repos/:name` 接受 `{ categoryId: string | null }`，`GET /docs/repos?category=<slug>`
  按仓库分类 slug 过滤（未知/已删分类返回空列表）；`GET /docs` 与 `/search` 支持 `tag`（单值）与
  `tags`（多选 AND，逗号分隔或重复参数，大小写不敏感）。
- **MCP 工具从 17 增至 31**：新增 14 个仓库分类/标签/历史工具：`list_repo_categories`、
  `create_repo_category`、`update_repo_category`、`delete_repo_category`、`restore_repo_category`、
  `set_repo_category`、`list_repo_tags`、`create_repo_tag`、`update_repo_tag`、`delete_repo_tag`、
  `restore_repo_tag`、`discover_repo_tags`、`import_repo_tags`、`list_taxonomy_history`；与 HTTP API
  共用同一组 feature service 实例。
- **仓库详情文件树**：`DocRepoView.files`（详情响应）提供已索引 Markdown 文件清单 `{ id, path, title }`；右侧目录树在文件夹（含根目录）下展示可点击的 `.md` 文件链接，顶层/当前目录默认展开，可逐级折叠/展开。
- **Web 界面**：仓库卡片分类徽标与分类筛选、「分类管理」Modal、添加仓库时的分类下拉与自动登记
  标签开关、仓库详情分类切换/「管理标签」Modal（CRUD/软删恢复/发现导入/历史）与多选标签筛选
  （AND，URL `?tags=a,b`）；首页改为标签分布，文档详情展示已解析标签。
- **SQLite schema v3 自动迁移**：新增 `repo_categories`/`repo_tags`/`taxonomy_events` 表；`doc_repos`
  新增 `category_id`（默认空）与 `auto_register_tags`（默认 `1`）；`docs` 移除 `category` 并新增
  `raw_tags`（旧 `tags` 复制到 `raw_tags`），frontmatter JSON 移除 `$.category` 并重建 FTS 与触发器；
  旧 `docs.tags` 按仓库转为 active `repo_tags` 定义（同仓库 slug 去重）；旧文档分类分布写入
  `taxonomy_events` 的 `legacy_doc_categories` 事件（`details.categories`/`details.total`），**不会
  自动映射为仓库分类**。

### Changed

- **文档列表/搜索过滤**：移除 `category` 查询参数（`docListQuerySchema`/`searchQuerySchema` 严格
  校验，传入返回 `400 VALIDATION_ERROR`）；改用 `tag`（单值）或 `tags`（多选 AND，`?tags=a,b` 或
  重复参数，大小写不敏感）；文档列表/详情/frontmatter 不再包含 `category`；搜索与列表只返回按仓库
  标签字典解析后的标签。
- **`DocStats`**：移除 `byCategory`（旧文档分类统计）；当前字段为 `totalDocs`、`totalTags`、
  `byDirectory[]`、`tags[]`、`lastIndexedAt`、`indexing`、`errors[]`、`repos[{ name, title, docCount }]`、
  `dbSizeBytes`、`fts`；`tags` 为已解析文档标签聚合（`{ value, count }`）。
- **MCP 文档/仓库工具**：`search_docs`/`list_docs` 改用 `tags`（AND）并移除 `category`；
  `list_doc_repos` 支持 `category`（仓库分类 slug）；`add_doc_repo` 支持 `categoryId`/
  `autoRegisterTags`；`get_doc_stats` 返回新统计形状。
- **`GET /api/v1/docs/repos?category=`** 语义改为仓库分类 slug（默认种子 `research`/`software`/
  `course`）；文档仓库视图新增 `category`、`autoRegisterTags` 与 `counts.tags`（活跃仓库标签定义数）。
- 前端移除旧文档分类徽标、首页旧分类分布/过滤与旧分类归一化逻辑，仓库卡片/详情改用仓库分类与
  仓库标签。

### Removed

- **旧文档分类全部移除**：`DOC_CATEGORIES`/`DOC_CATEGORY_LABELS`/`DOC_CATEGORY_ALIASES`、
  `docCategorySchema`/`normalizeCategory`/`categoryFromPath` 等枚举/归一化/路径推断逻辑；文档对象、
  详情与 frontmatter 中的 `category` 字段（frontmatter 中的旧 `category` 被索引器忽略）；
  `GET /docs` 与 `/search` 的 `category` 查询参数及 MCP `search_docs`/`list_docs` 的 `category`；
  `DocStats.byCategory`/旧分类统计；Web 旧文档分类徽标、分类分布与旧分类管理/筛选。
- **不再提供修改文档标签归属的 API**；旧标签不再直接作为文档数据写入（仅由 frontmatter `tags`
  经所属仓库标签字典解析）。

### Migration

> 版本号仍为 **0.10.0**（未 bump），但数据 schema 升至 **v3**，且 HTTP/MCP/Web 行为有破坏性变化。
> 升级前请**停止服务并完整备份** `sciwork.db`（含 `-wal`/`-shm`）、`repos/` 与 `config.yaml`；迁移
> 在启动时自动执行并提交，**不可回滚**（回滚需恢复旧 DB 并切回旧代码）。配置字段
> （`config.yaml` 的 `docs`/`server`/`gateway`/`security`）无需修改。

1. **停服务并备份**：`sciwork.db` + WAL/SHM、`repos/`、`config.yaml`（或整个 `dataDir`）；不要在
   迁移后只回滚代码而不恢复旧 DB。
2. **启动新代码**（`node dist/server/index.js` 或 `pnpm dev`）自动执行 schema v3 迁移；核对启动
   日志 / DB `user_version`。
3. **查看旧分类历史**：`GET /api/v1/docs/taxonomy/history` 的 `legacy_doc_categories` 事件保存旧
   `category → 篇数` 分布；旧分类**不会**自动映射为新的仓库分类，需在 Web/API/MCP 手动为仓库
   设置 `categoryId`（默认种子 `research`/`software`/`course`）。
4. **标签与自动登记**：旧 `docs.tags` 已按仓库转为 active `repo_tags` 定义，旧文档标签仍可搜索/
   筛选；迁移后的仓库 `auto_register_tags=1`（默认开启）；新导入仓库默认 `autoRegisterTags=true`，
   且仅导入时可选择，之后不可修改；必要时用标签 CRUD/discover/import 管理定义并刷新文档标签。
5. **更新客户端**：移除 `category` 查询参数/字段依赖，改用 `tag`/`tags`（AND）、`categoryId`、
   仓库分类与标签端点；依赖旧 17 工具清单的 MCP 客户端更新为 31 工具。
6. **回滚**：恢复迁移前备份的旧 DB 与旧代码（schema v3 不可逆）。

### Verified

- **Lead 全量 gates（当前工作区）**：`pnpm typecheck`、`pnpm lint`、`pnpm build`、`pnpm test` 通过；
  `pnpm test` **56 files / 682 tests**（server 35 files / 481 tests，含 core 310；shared 1 / 17；
  client 20 files / 184 tests）；`pnpm exec prettier --check .` 与 `node scripts/check-docs.mjs`
  （0 errors / 0 warnings）通过。
- **release 子代理改动检查**：`node --check tests/e2e/smoke.mjs` 通过；
  `pnpm exec prettier --check tests/e2e/smoke.mjs CHANGELOG.md` 通过（仅这两个文件在本次
  release 写入范围内修改；未改业务源码/文档/版本）。
- **黑盒 smoke（隔离实例实际运行）**：临时数据目录 + 隔离端口（127.0.0.1:13421 / 18421）+ 本地 git
  fixture（`docs/sample` 作为 `docs/` 文件夹，URL 重写为 `https://github.com/acme/handbook`）启动
  `dist/server/index.js` 并运行 `tests/e2e/smoke.mjs`：**All 21 smoke checks passed**
  （`health=ok v0.10.0 | repo=handbook docs=13 | docs=13 tags=39 | toc=9 links=4 | fts=5 like=6`），
  含 MCP `tools/list` 31 工具、仓库分类/赋值/筛选、标签软删/恢复 refresh、历史端点与 MCP
  `list_repo_categories`；临时目录/端口/进程已清理，未触碰既有服务或用户数据。
- **未运行项**：未重新构建/短测 Docker 镜像（仓库分类/标签改造未涉及 Dockerfile）；本子代理未跑
  `node scripts/check-docs.mjs`（仅改 smoke 与 CHANGELOG，文档由 docs 子代理负责）；真实外部
  GitHub/Gitea 仓库与无 token 模式下的 smoke 未单独执行（脚本保持沿用
  `E2E_API_TOKEN`/`E2E_REPO_URL` 接口，无 token 分支由单元测试覆盖）。

## [0.10.0] - 2026-12-22

### Changed

- **全面统一为 `sciwork` 标识（破坏性改名）**：项目代码、配置、脚本、测试、文档、Docker 与部署
  示例中残留的历史名称已全部替换为 `sciwork`（大小写变体一并处理；跟踪文件内旧名 0 命中）。
  具体变更：
  - **环境变量**：全部改为 `SCIWORK_*` 前缀（`SCIWORK_CONFIG`、`SCIWORK_HOST`、`SCIWORK_PORT`、
    `SCIWORK_GATEWAY_HOST`、`SCIWORK_GATEWAY_PORT`、`SCIWORK_WORKBENCH_PATH`、`SCIWORK_LOG_LEVEL`、
    `SCIWORK_API_TOKEN`、`SCIWORK_WEB_DIST_DIR`、`SCIWORK_LOG_FILE`）；旧前缀不再读取。
  - **默认路径**：配置文件 `~/.config/sciwork/config.yaml`（`SCIWORK_CONFIG` 可覆盖）；默认数据目录
    `~/.sciwork`；SQLite 文件 `sciwork.db`；日志服务/logger name `sciwork-server`。
  - **默认工作台路径**：`server.workbenchPath` 默认 `/sciwork`（`/sciwork` → 308 `/sciwork/`；
    保留前缀为 `/sciwork` 子树；`/sciwork-extra` 允许；`/mcp` 仍保留）。门户、前端 base path、
    文档链接前缀、Docker/文档示例同步为 `/sciwork`。
  - **Web/网关内部标识**：网关头 `x-sciwork-workbench-path`；主题存储 key `sciwork.theme`；
    API 令牌 localStorage key `sciwork.apiToken`；鉴权事件 `sciwork:auth-required`；测试 fixture/
    tmpdir/日志消息/默认 upstream 标识等全部改为 sciwork。浏览器旧 localStorage 键不再读取，
    升级后需重新填 API 令牌与主题偏好。
  - **代码标识**：`SciworkConfig`、`SciworkDb`、`sciworkConfigSchema`、`SciworkWebConfig` 等
    PascalCase/camelCase 类型与函数同步更名；`APP_NAME`/包名/仓库名保持 `sciwork`。
  - **脚本/部署/Docker**：`scripts/init-config.mjs` 默认路径/参数/环境变量按新名称；根
    `Dockerfile` 的 `SCIWORK_CONFIG=/config/sciwork.yaml`、`.env.example`、`.dockerignore`、
    README/docs/CHANGELOG 全部使用新标识；`dockers/`、多容器 Gitea/runner 配置仍不存在。
- 版本号升至 **0.10.0**（`package.json`、`APP_VERSION`、Web 元数据、健康检查 `version`、MCP
  `serverInfo`、测试断言、smoke、文档当前示例）。

### Removed

- 旧名称相关的兼容别名：不再同时读取旧环境变量前缀、不再回退读取旧默认配置/数据路径/数据库文件名、
  不再使用旧 HTTP 头或旧 localStorage key；没有为旧工作台路径保留内置别名（旧配置若显式写有旧
  `server.workbenchPath`，需更新为 `/sciwork`）。
- 未保留任何旧名代码包/依赖/脚本/测试引用（历史 Git 提交、旧 tag 与旧 Release 属历史记录，不在
  本次工作树替换范围）。

### Migration

> 数据 schema 未变，无需重建数据库；破坏性变化仅在标识/路径/环境变量。升级前请备份旧配置与数据。

1. **停止服务**（systemd/`node dist/server/index.js`；Docker 则停容器）。
2. **迁移配置与数据**（把旧标识名替换为 `sciwork`）：
   - 配置：从旧默认配置目录移动到 `~/.config/sciwork/config.yaml`（或任意路径并设置
     `SCIWORK_CONFIG`）。配置字段名不变；把 `dataDir` 指向新数据目录（默认 `~/.sciwork` 的绝对
     路径）；若配置中显式写了 `server.workbenchPath` 的旧值，改为 `/sciwork`（或删除该行使用默认）。
   - 数据：把旧数据目录（含 `repos/`）移动到 `~/.sciwork`；数据目录内的数据库文件重命名为
     `sciwork.db`（连同 `-wal`/`-shm` 文件一起重命名；停服务后操作以保持一致）。
   - 无需修改 DB 内容或重新导入仓库；`doc_repos`/`docs` 等表结构不变。
3. **更新环境与进程配置**：systemd `Environment=`、`.env`、Docker `-e`/`Environment` 中所有变量
   前缀改为 `SCIWORK_`；Docker 镜像内环境变量为 `SCIWORK_CONFIG=/config/sciwork.yaml`；重新构建
   镜像/重启容器。旧的默认环境变量不再生效；若你依赖默认路径，无需显式设置 `SCIWORK_CONFIG`。
4. **更新访问地址**：工作台 `http://<host>/sciwork/`（旧 `/…` 路径不再由内置工作台处理）；门户
   链接自动更新；若你把 `/sciwork` 配置给了自定义路径，按实际 `server.workbenchPath` 访问。
5. **重新登录 Web**：localStorage 使用新 key，旧令牌/主题偏好不自动迁移；首次打开重新填入
   `server.apiToken`（Web 右上角「API 令牌」）并选择主题；MCP/API 客户端继续用同一 token，但
   经网关的 MCP 路径仍是 `/mcp`，无路径变化。
6. **Docker 用户**：镜像/文档已更新为 `SCIWORK_CONFIG` 与 `/sciwork`；升级需重新构建
   `docker build -t sciwork:local .` 并用新环境变量/挂载运行；旧数据目录内容迁移同上。
7. 路由：手动 `/gitea` 路由的 upstream/前缀不变；`/sciwork`、`/mcp` 仍为保留前缀；以前手动创建的
   `/sciwork-extra` 等仍可用；若曾使用旧工作台路径作为自定义 route prefix，需注意默认保留路径已变。

### Verified

- WSL（Node 26.15.1 / pnpm 10.18.0）：`pnpm install --frozen-lockfile` 通过（1.9s）；
  `pnpm typecheck` **30s**；`pnpm lint` **82s，0 error / 0 warning**；`pnpm test` **228s，54 files /
  643 tests**（server 侧 34/467：server 16/158 含 MCP 14 + init-config 8，core 17/297，shared
  1/12；client 20/176）；`pnpm build` **12s**；Prettier 全仓通过；`check-docs` 0 error/0 warning
  （7 篇指南、13 篇示例、README/指南本地链接见文档最终输出）。
- 产物：`dist/server/index.js` **341,240 B**；`dist/public` 1.8M（`index.html` 1,180 B、
  `theme-boot.js` 2,007 B、JS `index-BmOzWGuC.js` 444,128 B、CSS `index-f_USZmj5.css` 198,007 B）。
- **方式一真实链路 + 黑盒 smoke**：`node scripts/init-config.mjs`（新默认 `~/.config/sciwork` /
  `~/.sciwork`、`/sciwork`、32 字符 token）→ `SCIWORK_CONFIG=... node dist/server/index.js`；
  `/api/v1/health` → `{status:"ok",name:"sciwork",version:"0.10.0"}`；`/` 门户 200、`/sciwork/`
  200（`<base href="/sciwork/">`）、`/mcp` 无 token 401 / Bearer 200；**All 20 smoke checks passed**
  （`health=ok v0.10.0 | repo=handbook docs=13`）；临时目录/端口清理。
- `init-config` **8/8** 与 MCP **14/14** 测试含在 54 files / 643 tests 中通过；`tests/server/server-dist.test.ts`
  在重新构建后通过。
- 旧名称扫描：`git grep -i` 旧名（含大小写变体）在全部跟踪文件中 **0 命中**；`git ls-files` 无旧名
  文件；`package.json` 版本 0.10.0。
- Docker：v0.9.1 的根 Dockerfile 真实构建/短测（镜像约 405 MB）作为历史保留；v0.10.0 仅同步
  Dockerfile/.env 的标识（`SCIWORK_CONFIG` 等）与文档，**未重新构建/短测 v0.10.0 Docker 镜像**。
- 说明：Git 历史提交、既有 tag 与 GitHub Release 内容不在工作树替换范围，仍保留历史名称；
  v0.10.0 的新 commit/tag 使用 sciwork 标识。

## [0.9.1] - 2026-12-22

### Changed

- **Docker 部署简化为根目录单应用镜像**：删除 `dockers/` 整个目录与 `scripts/deploy-docker.mjs`，
  改为仓库根 `Dockerfile` + `.dockerignore`，只构建/运行 **sciwork 单应用**（`sciwork:local`）：
  `node:22-alpine`、pnpm 10.18.0、`pnpm install --frozen-lockfile` → `pnpm build` → 仅保留生产
  `node_modules`；runtime 拷贝 `dist/`（含 `dist/public`）、生产依赖与 `package.json`，安装
  `git`/`ca-certificates`/`openssh-client`/`libstdc++`；`SCIWORK_CONFIG=/config/sciwork.yaml`、
  `VOLUME ["/config","/data"]`、`EXPOSE 80 3001`、`CMD ["node","dist/server/index.js"]`。
  **不再提供 Docker Compose、Gitea 容器、act_runner 或任何 runner 的 Docker 配置/脚本/文档**；
  Gitea 等外部服务由用户自行运行，仍可通过 Web/curl/API/MCP 手动添加 `/gitea` 路由。
- 根 `package.json` 移除 `deploy-docker.mjs` 脚本；版本号升至 **0.9.1**（`APP_VERSION`、Web 元数据、
  健康检查/MCP `serverInfo`、测试断言）；`.gitignore` 改为忽略本地 `sciwork-config/`、
  `sciwork-data/`、`sciwork-docker/` 运行目录，
  `.prettierignore` 移除旧 dockers 路径。
- README、`docs/README.md`、7 篇指南与示例 README 重写 Docker 章节：根 `Dockerfile` 单应用使用
  说明（`docker build -t sciwork:local .`；宿主机 `node scripts/init-config.mjs --config
<config-dir>/sciwork.yaml --data-dir /data --host 0.0.0.0 --port 3001 --gateway-host 0.0.0.0
--gateway-port 80` → `docker run -d --name sciwork -p 80:80 -p 127.0.0.1:3001:3001 -v
<config-dir>:/config -v <data-dir>:/data sciwork:local`）；容器内 `/config/sciwork.yaml` 与
  `/data`、token、MCP/工作台、外部 Gitea 可达地址（`host.docker.internal`/内网 IP）、备份/升级/安全；
  删除所有 `dockers/`、`dockers/README.md`、`pnpm run deploy-docker.mjs`、Compose/Gitea 容器/
  runner 的当前使用说明与链接；保留旧版本历史说明。方式一 Node/systemd 仍是主部署流程。

### Removed

- `dockers/`（Dockerfile、Dockerfile.dockerignore、compose.yaml、README.md、.env.example、
  config/data 占位）与 `scripts/deploy-docker.mjs`；根的 `"deploy-docker.mjs"` npm script；
  Docker Compose / Gitea 容器 / act_runner 的配置与文档入口。
- 源码/构建配置未改动；`apps/`、`packages/`、`pnpm-workspace.yaml`、CLI 继续不存在。

### Verified

- WSL（Node 26.15.1 / pnpm 10.18.0）：`pnpm install --frozen-lockfile` 通过（2s）；
  `pnpm typecheck` **33s**；`pnpm lint` **88s，0 error / 0 warning**；`pnpm test` **233s，54 files /
  643 tests**（server 侧 34/467：server 16/158 含 MCP 14 + init-config 8，core 17/297，shared
  1/12；client 20/176）；`pnpm build` **12s**；Prettier 全仓通过；`check-docs` 0 error/0 warning
  （7 篇指南、13 篇示例、163 条 README/指南本地链接）。
- 构建产物：`dist/server/index.js` **341,239 B**；`dist/public/` 1.8M（`index.html` 1,180 B、
  `theme-boot.js` 2,007 B、JS `index-C6Gd1TxU.js` 444,127 B、CSS `index-f_USZmj5.css` 198,007 B）。
- **方式一真实链路 + 黑盒 smoke**：`init-config`（/tmp 配置/数据、32 字符 token、0600）→
  `SCIWORK_CONFIG=... node dist/server/index.js`；`/api/v1/health` → `name=sciwork,
version=0.9.1`；`/sciwork/` 200、`/mcp` 无 token 401 / Bearer 200；**All 20 smoke checks passed**
  （`health=ok v0.9.1 | repo=handbook docs=13`）；临时目录/端口清理。
- **根 Dockerfile 真实构建/短测**：`docker build -t sciwork:local .` 成功；镜像
  **404,807,326 B（约 405 MB）**；容器 `/app/package.json` version 0.9.1；生产 `node_modules`
  无 vite/tsup/typescript/vitest/react；`better-sqlite3` 原生可用；以独立临时配置/数据、端口
  18080/13001 启动后：`/api/v1/health` 200 v0.9.1、`/` 200、`/sciwork/` 200（`<base
href="/sciwork/">`）、`/sciwork/api/v1/docs/stats` 无 token 401 / 带 token 200、`/mcp` POST
  ping 无 token/错 token 401 / Bearer 或 `x-api-token` 200、initialize 200（serverInfo
  sciwork/0.9.1）、GET `/mcp` 405；控制端 13001 直连 401/200；`docker rm -f` 清理、临时
  config/data 删除、端口释放；现有 `sciwork-gitea-1`/`sciwork-runner-1` 与端口
  80/3001/3000/2223 未被触碰。仓库根 Docker 相关文件仅 `Dockerfile`、`.dockerignore`；
  `Dockerfile`/`.dockerignore`/`scripts/` 中无 gitea/runner/dockers/deploy-docker/compose 引用。
- 环境限制：默认 `node:22-alpine`（本机 bookworm-slim 拉取超时）；WSL `/mnt/c` 不保留 0600/属主，
  `/tmp` 与真实 Linux ext4 上 0600 生效。

### Migration

- **Node/systemd 用户**：无需改动；配置/数据/环境变量/API/MCP 行为与 v0.9.0 相同，仅版本号变化。
- **Docker 用户**：旧 `dockers/` Compose 部署（v0.8–v0.9.0）已移除。备份旧 config/data 后，改用根
  `Dockerfile` 单应用：`docker build -t sciwork:local .`；宿主机
  `node scripts/init-config.mjs --config <config-dir>/sciwork.yaml --data-dir /data --host
0.0.0.0 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80`；`docker run -d --name sciwork
-p 80:80 -p 127.0.0.1:3001:3001 -v <config-dir>:/config -v <data-dir>:/data sciwork:local`。
  旧 `dataDir: /data` 的 `sciwork.db`/`repos` 可复制到新 `<data-dir>`；Gitea 等需自行运行（不再由
  本项目提供容器/runner），通过容器内可达地址（`host.docker.internal` 或内网 IP）添加 `/gitea` 路由。
  `docker run --rm --entrypoint node sciwork:local` 可查看容器内版本；重建镜像后数据和配置保留。

## [0.9.0] - 2026-12-22

### Added

- **单应用结构（`src/server` + `src/client` + `src/shared`）**：根目录唯一的 `package.json`；
  `src/server/` 合并原 `apps/server`、`packages/core`（`src/server/core`）与 `packages/shared` 的
  服务端部分（`src/shared`）；`src/client/` 为 React/Vite 前端（原 `apps/web`）；`tests/server/`、
  `tests/client/`、`tests/e2e/`；构建产物 `dist/server/index.js` + `dist/public/`（不提交）。
  私有别名 `@server/*`、`@shared/*`、`@client/*` 在 tsx、tsc、tsup、Vite、Vitest 中一致解析。
- **网关 MCP 服务（`/mcp`）**：官方 `@modelcontextprotocol/sdk` 1.32.3（低层 `Server` +
  `StreamableHTTPServerTransport`，stateless、`enableJsonResponse`、无 session/GET SSE），挂载于
  网关 `:80/mcp` 与 `/mcp/`，在所有动态代理/根路由之前；控制端 3001 不挂载。支持 `initialize`、
  `notifications/initialized`、`tools/list`、`tools/call`、`ping`；独立读取 raw JSON body
  （1 MiB 上限，不修改网关全局 wildcard parser）；直接调用与 HTTP API **同一组** feature service
  实例（`createFeatureServices`），不经过内部 HTTP。
  - **17 个工具**：`search_docs`、`list_docs`、`get_doc`、`get_doc_stats`、`reindex_docs`、
    `list_doc_repos`、`discover_doc_repo`、`add_doc_repo`、`sync_doc_repo`、`remove_doc_repo`、
    `list_proxy_routes`、`get_proxy_route`、`create_proxy_route`、`update_proxy_route`
    （入参 `{id, route}`）、`delete_proxy_route`、`get_proxy_whitelist`、`get_status`；工具入参由
    `src/shared` 的 zod schema 校验并转换为 JSON Schema；成功返回 `content[0].text`（JSON）+
    `structuredContent`；未知工具/参数校验失败/业务错误返回 `isError:true`，不暴露堆栈、token、
    内部路径；`get_status` 返回 health 身份/uptime、完整 DocStats、proxy gateway 与 routeCount。
  - **鉴权**：复用 `server.apiToken`，支持 `Authorization: Bearer` 与 `x-api-token`；配置 token 时
    缺失/错误 → 401 JSON-RPC（-32001，`WWW-Authenticate: Bearer`）；未配置 token 时仅本机回环允许，
    远程 → 403（-32003）；SHA-256 digest + `timingSafeEqual` 常量时间比较（不泄漏 token 长度/值）。
  - **保留前缀**：`/mcp` 与 `/mcp/*` 禁止用户代理路由（`ROUTE_PREFIX_RESERVED`，与 `/sciwork`
    一致）；`/mcp-extra`、`/mcp2` 等允许；旧 `/mcp` 路由在门户中隐藏；root/`/` 用户路由不截获
    `/mcp`；WebSocket upgrade 到 `/mcp` 返回 405。
- **`scripts/init-config.mjs`（方式一配置初始化）**：纯 Node 脚本（无 commander/clack/picocolors），
  `node scripts/init-config.mjs` 生成完整 config；支持 `--config`、`--data-dir`、`--host`、`--port`、
  `--gateway-host`、`--gateway-port`、`--workbench-path`、`--force`、`--help` 与 `SCIWORK_CONFIG`；
  默认数据目录 `~/.sciwork`、控制 127.0.0.1:3001、网关 0.0.0.0:80、工作台 `/sciwork`；生成 32 字符
  随机 `server.apiToken`（或新建/补写/force 时使用 `SCIWORK_API_TOKEN`），写入 0600（WSL DrvFs
  实际权限会明确警告），token 仅首次生成时打印；已有 token 默认不覆盖/不重印（合法参数先校验，
  非法参数仍报错），`--force` 只轮换 token 并保留其它字段；已有配置无 token 时补写；临时文件 +
  rename 原子写入；不启动服务、不构建。
- **单应用构建/运行配置**：根脚本 `dev`（`tsx watch src/server/index.ts`）、`dev:web`（`vite`）、
  `build`（`pnpm build:server && pnpm build:client`）、`build:server`（`tsup`）、`build:client`
  （`vite build`）、`start`（`node dist/server/index.js`）、`typecheck`（server/client 两个独立
  tsconfig）、`lint`、`test`、`format`、`check`、`deploy-docker.mjs`；`tsup` 入口
  `src/server/index.ts` → `dist/server/`（ESM、node20、sourcemap、仅清 dist/server，保留
  dist/public；第三方运行时依赖 external）；Vite root `src/client` → `dist/public`（相对 base、
  `@shared`/`@client` 别名、`server.fs.allow`、KaTeX/theme-boot/public 保留）；根 `vitest.config.ts`
  含 server/shared/client 三个 project（不同环境/setup）。
- **MCP / 单应用部署文档**：README/7 篇指南重写为 v0.9.0：方式一主流程（`pnpm install
--frozen-lockfile` → `node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js`）、
  开发流程、systemd 示例、`SCIWORK_CONFIG`、健康检查、MCP 连接与 curl/Python 示例、17 工具表、
  手动 `/gitea`（Web/curl，无 CLI）、`/mcp` 保留前缀、Docker 可选更新；`dockers/README.md` 增加
  方式一说明并同步单应用路径/无 CLI/curl 路由。

### Changed

- **pnpm workspace → 单 package**：删除 `pnpm-workspace.yaml`、`apps/`、`packages/` 及所有子
  `package.json`；根 `package.json` 合并服务端运行时依赖（Fastify 生态、better-sqlite3、Drizzle、
  markdown/KaTeX/highlight/sanitize、zod、MCP SDK 等）到 `dependencies`，前端/构建/测试工具
  （React、React DOM、React Router、React Query、Vite 插件、Vitest、Testing Library、jsdom、
  TypeScript、tsup、tsx、ESLint、Prettier 等）到 `devDependencies`；移除 `@sciwork/*` workspace
  依赖、`@clack/prompts`、`commander`、`picocolors` 等 CLI 专用依赖；`pnpm-lock.yaml` 重新生成。
  **pnpm 固定 `10.18.0`**：pnpm 12 不再读取 `package.json` 的 `pnpm.onlyBuiltDependencies` 且
  在无 `pnpm-workspace.yaml` 时拒绝被忽略的构建脚本；pnpm 10.18.0 可在无 workspace 文件的前提下
  通过 `pnpm.onlyBuiltDependencies` 允许 `better-sqlite3`/`esbuild` 构建（`pnpm install` 自动切换）。
- **服务端模块合并**：`src/server/features/{docs,repos,search}` →
  `src/server/modules/docs/{docs.service,docs.repository,docs.search,docs.repos,docs.controller,docs.routes,docs.schema}.ts`
  （仓库搜索/仓库来源/文档库合并；控制器/路由/ schema 统一；`/docs/repos*` 仍严格先于 `/docs/*`
  通配；所有 HTTP 路径/返回结构不变）；`features/proxy` →
  `src/server/modules/proxy/{proxy.service,proxy.repository,proxy.controller,proxy.routes,proxy.schema}.ts`；
  删除 `src/server/features/`。新增 `src/server/feature-services.ts` 统一装配；`buildApp` /
  `buildGateway` / `registerApiRoutes` 支持共享服务，`src/server/index.ts` 只创建一次并注入两端。
- **测试与配置迁移**：server tests → `tests/server/`、core tests → `tests/server/core/`、shared
  tests → `tests/server/shared/`、client tests → `tests/client/`；导入改私有别名；`tests/e2e/smoke.mjs`
  保留并更新启动参数/默认网关地址，新增 MCP `initialize`/`tools/list`/`tools/call`/`get_status`
  检查（19 → **20 checks**）。`tsconfig.base.json` 加 paths；`tsconfig.server.json`（node + server/
  tests）与 `tsconfig.client.json`（DOM/JSX + client/shared/tests）分离；根 `tsconfig.json` 仅给
  tsx 读取别名；ESLint 改用双 project 并关闭 JS 文件的 type-checked 规则（docs 检查脚本保留
  control-regex 例外）；`.gitignore`/`.prettierignore` 更新为 `dist/`、`src/server/core/drizzle`
  与 Docker 运行时路径。
- **Web 静态目录定位**：`defaultWebDistDir()` 支持生产 `dist/server/index.js` → `dist/public/`、
  开发 `src/server/index.ts` → 根 `dist/public/`、cwd `dist/public` 回退；保留
  `SCIWORK_WEB_DIST_DIR`；缺失 Web 的提示改为 `pnpm build`/`dist/public`。`dist/public` 的
  `<base href>`/主题/KaTeX/相对 base 行为保持不变。
- **Docker 可选部署同步单应用**：`dockers/Dockerfile` 使用 pnpm 10.18.0、`pnpm install
--frozen-lockfile` → `pnpm build` → 生产依赖安装，运行 `node dist/server/index.js`；镜像仅含
  `dist/`（含 `dist/public`）、生产 node_modules、package.json 与 git/ssh 运行时；`compose.yaml`
  去掉旧 web 目录 env，保留 sciwork+Gitea、卷/端口、`Gitea ROOT_URL` 与
  `PUBLIC_URL_DETECTION=never`；`scripts/deploy-docker.mjs` 不再引用 CLI，`/gitea` 路由改为
  Web 或带 token 的 curl；`dockers/README.md`/`.env.example` 同步方式一与无 CLI。
- 版本号升至 **0.9.0**（单 package、`APP_VERSION`、Web 元数据、文档/health 示例）；`.env.example`
  重写为服务端变量（移除 CLI-only 变量，保留 `SCIWORK_*`、`SCIWORK_WORKBENCH_PATH`、默认
  0.0.0.0:80、`dist/public` 等）。

### Removed

- 删除整个 `apps/cli/`（命令、向导、服务控制、API 客户端、UI、9 个测试文件）与根 `sciwork` 脚本、
  `@sciwork/cli`、CLI 专用依赖；旧 `sciwork init/serve/status/routes/docs/index/open/doctor/help/
version` 命令、`serve --daemon/--stop`、自动打开浏览器、`SCIWORK_NO_OPEN`、`SCIWORK_DEBUG`、
  `SCIWORK_SERVER_MODE`、`SCIWORK_SKIP_WEB_BUILD`、`SCIWORK_SERVE_TIMEOUT_MS`、`SCIWORK_DATA_DIR`
  （仅 init 使用）等 CLI 行为不再存在。配置/数据/DB、`SCIWORK_CONFIG` 及服务端主要 env 保留。
- 删除 `apps/`、`packages/`、`pnpm-workspace.yaml`、各子包 `package.json`、旧路径的
  tsup/vite/vitest/tsconfig；代码/配置/脚本/部署文件中不再有 `@sciwork/cli`、`@sciwork/*` 包依赖或
  对旧 `apps/`、`packages/` 的引用（仅历史文档/CHANGELOG 保留说明）。

### Fixed

- 修复迁移后 `tests/server/core/indexing.test.ts` 的 package 路径/依赖断言与单 package 匹配；
  修复 `tests/client/theme-boot.test.ts` 的 index/boot 路径与入口断言；修复静态资源缺失提示与
  portal/Web 空态中残留的旧 CLI 提示（改为 Web/HTTP API/MCP 与 `scripts/init-config.mjs`）；
  修复 server 测试断言（版本 0.9.0、`dist/server/index.js`、`dist/public`）与 MCP 测试覆盖的
  token 常量时间比较、非 POST 405（含 x-request-id 校验）、无 Accept/Content-Type 的轻量客户端
  兼容、错误消息保留 `/mcp` 前缀等。
- MCP 错误脱敏会替换 dataDir/cwd/home 与绝对文件系统路径，但保留 `/mcp`、`/gitea` 等路由前缀与
  URL；超限/坏 JSON/未知工具/参数错误/内部错误均不泄漏堆栈/token/内部路径。
- `init-config` 先对合并结果 dry-validate 再决定是否覆盖（已有 token + 非法 `--port` 现在正确
  exit 1 且不改文件）；权限提示按实际 `chmod` 结果输出（WSL DrvFs 777 时警告而非声称 0600）。
- Gitea 经网关子路径的 `appUrl` 继续使用 `PUBLIC_URL_DETECTION=never` 强制 `ROOT_URL`；Docker
  短测确认 `/gitea/` 200、`/gitea/api/healthz` 200。

### Verified

- **最终代码/构建（WSL，Node 26.15.1 / pnpm 10.18.0，2026-12-22）**：
  `pnpm install --frozen-lockfile` 通过（2s）；`pnpm typecheck` **31s**；`pnpm lint` **81s**
  （0 error/0 warning）；`pnpm test` **215s，54 files / 643 tests**：server 侧 34 files / 467
  tests（server 16/158：原 134 + MCP 14 + init-config 8；core 17/297；shared 1/12），client
  20 files / 176 tests；`pnpm build` **12s**；Prettier 全仓通过；`check-docs` 0 error/0 warning
  （7 篇指南、13 篇示例、161 条 README/指南本地链接）。
- **构建产物**：`dist/server/index.js` **341,239 B**（gzip 86,129 B）；`dist/public/` **1.8M**
  （`index.html` 1,180 B、`theme-boot.js` 2,007 B、JS `index-CuG1EVPB.js` 444,127 B、CSS
  `index-f_USZmj5.css` 198,007 B、KaTeX 字体 19 woff2/20 woff/20 ttf）；`dist/` 已 gitignore。
- **方式一真实链路**：`node scripts/init-config.mjs --config /tmp/... --data-dir /tmp/... --host
127.0.0.1 --port 13401 --gateway-host 127.0.0.1 --gateway-port 18080` 生成 32 字符 token（仅一次，
  /tmp 下 0600）→ `SCIWORK_CONFIG=... node dist/server/index.js` 启动；`/api/v1/health` 返回
  `{status:"ok",name:"sciwork",version:"0.9.0"}`；`/` 门户 200、`/sciwork/` 200（`<base
href="/sciwork/">`）；`/mcp` 无 token 401、Bearer token 200；**黑盒 smoke All 20 checks passed**
  （`health=ok v0.9.0 | repo=handbook docs=13`；新增 MCP 检查；原 19 项保留）；端口/临时目录清理。
- **init-config 测试**：`tests/server/init-config.test.ts` **8/8 passed**；覆盖默认/全参数/相对
  dataDir/`SCIWORK_CONFIG`/`SCIWORK_API_TOKEN`、token 打印一次、幂等、force 轮换、已有无 token
  补写、非法参数不写文件、坏 YAML/非映射对象；/tmp 下 0600，WSL DrvFs 警告。
- **MCP 测试/实测**：`tests/server/mcp.test.ts` **14/14 passed**；真实 dist 隔离实例验证
  initialize/tools-list（17 工具）/tools-call（search_docs、list_doc_repos、get_doc、proxy CRUD、
  get_status 等）、ping、notifications/initialized 202、非 POST 405、坏 JSON 400、>1MiB 413、
  缺失/错误 token 401、无 token 回环允许、远程 403（auth 单测）、`/mcp` 优先于 root 用户路由、
  `/mcp`、`/mcp/`、`/mcp/x` 路由创建 400 `ROUTE_PREFIX_RESERVED`、`/mcp-extra` 201、HTTP↔MCP
  共享服务可见性；无 token/堆栈/路径泄漏。
- **Docker 可选部署真实短测**：`docker compose config` 通过；`docker build`（node:22-alpine、
  pnpm 10.18.0、单 package；builder 编译 better-sqlite3）成功；镜像 `sciwork:local`
  **404,806,107 B（约 405 MB）**；`up` 后 sciwork/gitea 均 healthy，health v0.9.0；`/`、`/sciwork/`、
  `/sciwork/api/v1/health` 200；无 token stats 401/带 token 200；Docker 下 `/mcp` GET 405；
  手动 curl 创建 `/gitea` 路由（`http://gitea:3000`、stripPrefix、`/api/healthz`）→ `/gitea/` 200、
  `/gitea/api/healthz` 200、路由 healthy、门户出现 gitea；`down` 后容器/网络无残留、运行时
  `.env`/config/data 清理；旧 `sciwork-gitea-1`/`sciwork-runner-1` 与端口 80/3001/3000/2223 未动。
- 环境限制：本机 `node:22-bookworm-slim` 拉取超时，Docker 默认 `node:22-alpine`；WSL DrvFs 不
  保留 0600/1000:1000（/tmp 与真实 Linux 应生效）；未验证其它架构/容器运行时；MCP 使用官方
  low-level `Server`（1.32.3 标记 deprecated 但可用），未来 SDK 大版本升级需复查 API；stateless
  MCP 不提供 GET SSE/session；未配置 token 的远程 403 由 auth 单测覆盖（真实 gateway 只能绑
  回环测试）。

### Migration

- **方式一（推荐）**：`pnpm install --frozen-lockfile` →（如尚未配置）`node scripts/init-config.mjs`
  → `pnpm build` → `node dist/server/index.js`；开发用 `pnpm dev` / `pnpm dev:web`。旧 CLI
  命令全部移除；系统服务请改用 systemd/进程管理器；路由管理用 Web、HTTP API 或 MCP。
- **配置/数据/环境变量**：`~/.config/sciwork/config.yaml`、`~/.sciwork`、`sciwork.db`、`/sciwork`
  工作台路径、`server.*`/`gateway.*`/`security.*` 字段、`SCIWORK_CONFIG`、`SCIWORK_HOST/PORT/
GATEWAY_HOST/GATEWAY_PORT/WORKBENCH_PATH/API_TOKEN/LOG_LEVEL/WEB_DIST_DIR/LOG_FILE` 全部沿用；
  旧配置/数据库无需迁移。旧 CLI-only env 不再读取。若旧配置没有 apiToken，可运行
  `node scripts/init-config.mjs` 补写；要轮换 token 用 `--force`（保留其它字段），再重启。
- **MCP**：客户端 URL 为 `http://<host>/mcp`（或域名 HTTPS 下的 `/mcp`）；配置了 `server.apiToken`
  时发送 `Authorization: Bearer <token>` 或 `x-api-token`，未配置 token 仅本机回环可访问；工具调用
  直接操作同一实例数据/代理，无需额外端口。
- **Docker（可选）**：`dockers/` 已按单应用重建；旧 v0.8 Docker 用户需 `pnpm run
deploy-docker.mjs up` 重新构建镜像（pnpm 10.18.0、`pnpm build`、`dist/server/index.js`）；旧
  `dockers/data` 数据卷/配置可保留；`/gitea` 改为 Web/curl 手动添加（无 CLI）；Docker README
  §5 的旧 docker run 数据迁移步骤仍适用；域名/HTTPS 仍需 DNS/ICP/反代。
- **测试/贡献**：`pnpm test` 覆盖 server/shared/client；不要恢复 `apps/`、`packages/`、
  `pnpm-workspace.yaml` 或 CLI；新增测试放 `tests/server`/`tests/client`；`dist` 不提交。

## [0.8.0] - 2026-12-22

### Added

- **可选的自包含 Docker Compose 部署（`dockers/`）**：提供多阶段 `dockers/Dockerfile`（默认
  `node:22-alpine`，builder 安装 `python3 make g++ git ca-certificates`，`pnpm install
--frozen-lockfile` → `pnpm -r build` → `pnpm --filter @sciwork/server deploy --prod /app`；
  runtime 安装 `git ca-certificates openssh-client`，拷贝 `apps/web/dist` 到 `/app/web`）、
  `dockers/compose.yaml`（`sciwork` 本地镜像 + `gitea/gitea:1.26` 两服务）、`dockers/.env.example`、
  `dockers/config/`、`dockers/data/`、`dockers/Dockerfile.dockerignore` 与 `dockers/README.md`。
  **所有配置与数据均在 `dockers/` 内**（bind mount）：`dockers/config/sciwork.yaml` →
  `/config`、`dockers/data/sciwork` → `/data`、`dockers/data/gitea` → `/data`；运行时 `.env`、
  `config/sciwork.yaml` 与 `data/*` 已加入 `.gitignore`。
- **`scripts/deploy-docker.mjs`（Node ESM 部署脚本）**：用 `pnpm run deploy-docker.mjs [命令]`
  （或 `node scripts/deploy-docker.mjs`）运行，支持 `init`（幂等初始化：复制 `.env`、创建目录、
  生成 0600 config 与 32 字符 `apiToken` 且首次打印一次、root 下 `chown` Gitea 数据目录）、
  `up`（默认；`docker compose up -d --build` + 等待健康，打印门户/工作台/手动 `/gitea` 路由命令，
  **不自动创建任何路由**）、`down`（不加 `-v`，保留数据）、`restart`、`logs [service]`、`ps`、`help`；
  根 `package.json` 增加 `"deploy-docker.mjs": "node scripts/deploy-docker.mjs"`。脚本无 bash 依赖，
  支持任意 cwd、端口/URL 校验、`.env` 与 shell 环境变量优先级；**旧 bash 版脚本已移除**。
- **Docker 内 Gitea 子路径正确配置**：`GITEA__server__ROOT_URL=${SCIWORK_PUBLIC_URL}/gitea/`、
  `DOMAIN`/`SSH_DOMAIN=${SCIWORK_PUBLIC_HOST}`、`SSH_PORT=${GITEA_SSH_PORT}`、
  `GITEA__server__PUBLIC_URL_DETECTION=never`。后者修复 Gitea 1.26 默认按上游 `Host` 探测公共 URL、
  导致经网关访问时 `appUrl` 变成 `http://gitea:3000/gitea/` 的问题；compose 中 Gitea 默认只绑
  `127.0.0.1:3000`/`127.0.0.1:2223`，sciwork 网关 80 对公网，控制口 `127.0.0.1:${SCIWORK_CONTROL_PORT}`。
  不包含 `act_runner`，不改变 Node/CLI 原部署方式。
- **Docker 部署文档**：`dockers/README.md`（结构、快速开始、令牌位置、手动 `/gitea` 路由、Gitea 首次
  安装、旧 `docker run` 数据迁移、端口冲突、域名/HTTPS/ICP、备份/升级/安全、脚本参考、故障排查、
  本地验证记录）；README 新增「Docker 部署（推荐 / 可选，v0.8.0）」章节；installation/configuration/
  proxy/security/troubleshooting/search/docs-import 增加 Docker 入口与 `/gitea`、`ROOT_URL` 说明。

### Changed

- **CLI 命令名统一为仓库名 `sciwork`（纯重命名，不新增业务逻辑/别名）**：
  `apps/cli/package.json` `bin` → `sciwork`；根 `package.json` script → `sciwork`；
  `.name('sciwork')`；help/示例/提示/输出、门户/Web 内的 CLI 调用示例（如 `sciwork routes add`、
  `sciwork docs add`）、测试期望与 OpenAPI 描述同步更新；`pnpm sciwork --version` → `0.8.0`。
  **旧命令名不再提供**。为不改变业务逻辑，当时保留的技术标识（后在 v0.10.0 统一为 sciwork）：`SCIWORK_*` 环境变量、
  `~/.config/sciwork/config.yaml`、`~/.sciwork`、`/sciwork` 工作台路径与 `server.workbenchPath`、
  `@sciwork/*` 包名与 pnpm filter、`sciwork.db`、`sciwork.pid`、`sciwork.theme`、`sciwork-server`
  日志 service、`x-sciwork-workbench-path` 等；旧配置/数据无需迁移。README/7 篇指南同步全部 CLI 调用。
- **项目/仓库统一为 sciwork（前序提交）**：GitHub 仓库为 `chongze-han/sciwork`；根包名、`APP_NAME`（健康检查 `name=sciwork`）、Web/门户品牌与标题、
  `README`/指南标题、示例 GitHub 链接更新；Git history 消息中文化（保留 `feat:`/`fix:`/`docs:`/
  `refactor!:` 等标记）并重写/强推，旧历史备份于仓库外。CLI 命令与内部技术标识见上。
- 版本号升至 **0.8.0**（根包、各 workspace 包、`APP_VERSION`、Web 元数据）。
- `.env.example` 刷新：产品名 sciwork、默认 `SCIWORK_GATEWAY_HOST=0.0.0.0`/`SCIWORK_GATEWAY_PORT=80`、
  新增 `SCIWORK_WORKBENCH_PATH`、API token init 行为、`sciwork open` 等说明。

### Fixed

- 统一名称后测试/fixture 仍使用旧应用名：CLI 健康探测 mock/fake server 与 server OpenAPI 标题
  断言同步为 `sciwork`（此前导致 CLI 控制 API 预检误判离线与 server 安全测试 1 项失败）。
- 通过 Docker Compose 部署时 Gitea 页面 `appUrl` 被网关上游 Host 带偏：增加
  `PUBLIC_URL_DETECTION=never` 强制使用带 `/gitea/` 的 `ROOT_URL`，修复 `appSubUrl`/资源/登录/克隆
  地址错位。

### Verified

- **最终代码与构建（WSL，Node 26.15.1 / pnpm 12.30.1，2026-12-22）**：
  `pnpm install --frozen-lockfile` 通过；`pnpm -r typecheck` **37s**；`pnpm -r lint` **111s**
  （0 error/0 warning）；`pnpm -r test` **216s，61 files / 783 tests**（shared 1/10、core 17/297、
  server 14/134、cli 9/166、web 20/176）；`pnpm -r build` **9s**；`pnpm exec prettier --check .` 通过；
  `node scripts/check-docs.mjs` **0 error / 0 warning**（7 篇指南、162 条本地链接）。
- **CLI**：`node apps/cli/dist/index.js --version` → `0.8.0`；`--help` → `Usage: sciwork <command> [options]`；
  CLI 单测 9 files / 166 tests 通过；`pnpm sciwork --version` 通过；旧 CLI script/命令已移除。
- **黑盒 smoke（最终 dist，独立实例：控制 13401 / 网关 18080 / 本地 git smart-HTTP 仓库 + token）**：
  **All 19 smoke checks passed**；`health=ok v0.8.0 | repo=handbook docs=13 | docs=13 tags=39 |
toc=9 links=4 | fts=5 like=6`；门户 `/`、`/sciwork` 308、`/sciwork/` base、theme-boot、health 免 token、
  API 无 token 401 / 带 token 200、门户列出手动 `e2e-echo` 路由、仓库清理 `[]` 全部通过；
  测试端口释放并清理。
- **Docker 实际构建/短测（独立项目 `sciwork-e2e`；端口 18080/13001/13000/12223）**：
  `docker compose config` 通过；真实 `docker build` 成功（本环境 `node:22-bookworm-slim` 拉取超时，
  默认使用本地可用的 `node:22-alpine`；`better-sqlite3` 在 musl 下源码编译约 80s）；最终镜像
  `sciwork:local` **396,263,482 B（约 396 MB）**；`pnpm run deploy-docker.mjs up` 启动 `sciwork` +
  `gitea` 且均 healthy；`/sciwork/api/v1/health` 返回 `name=sciwork, version=0.8.0`；`init` 令牌仅打印
  一次且二次 init 幂等、config hash 不变；非法 URL/端口/token 报错不写半成品；`ps`/`restart`/
  `logs`/`down` 通过。`/` 门户 200、`/sciwork/` 200 且 base `/sciwork/`、无 token stats 401/带 token
  200；手动 `sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream
http://gitea:3000 --health-path /api/healthz`（`source=api`）后 `/gitea/` 200、Gitea
  `appSubUrl=/gitea`、`appUrl=http://127.0.0.1:18080/gitea/`、CSS `/gitea/assets/...` 200、
  `/gitea/api/healthz` 200、路由约 15s 后 healthy、门户出现 gitea 卡片；`down` 后测试容器/网络移除，
  `.env`/config/data 运行时文件清理，现有 `sciwork-gitea-1`/`sciwork-runner-1` 与端口
  80/3001/3000/2223 未被触碰。
- **构建产物**：`apps/server/dist/server.js` **317,720 B**（gzip 80,243 B）；`apps/cli/dist/index.js`
  **43,296 B** + 48 个 dist 文件（2.5M）；`apps/web/dist` 1.8M：`index.html` 1,180 B、`theme-boot.js`
  2,007 B、JS `index-R1ySyX05.js` 444,095 B、CSS `index-f_USZmj5.css` 198,007 B、KaTeX 字体
  19 woff2 / 20 woff / 20 ttf。
- 环境限制：WSL `/mnt/c`（DrvFs）不保留 `chmod 0600`/`chown 1000:1000`（脚本按 Linux 语义调用并在
  检测到异常时警告；真实 Linux ext4 上应生效，README 要求部署后 `stat` 核对）；未验证其它架构/容器
  运行时；`henize.icu` 的 DNS/ICP 问题与本版本无关，仍按前文说明处理。

### Migration

- **CLI 命令名统一为 `sciwork`**：旧命令名不再提供/安装；当时 `SCIWORK_*`、配置路径、数据目录、`/sciwork` 路径与包名不变（v0.10.0 起这些标识也已统一为 sciwork）。
- **Docker 为可选部署方式**：继续 Node/CLI 部署无需任何操作；采用 `dockers/` 时：
  `cp dockers/.env.example dockers/.env` 并按实际访问方式改 `SCIWORK_PUBLIC_URL`/`SCIWORK_PUBLIC_HOST`
  （IP 访问用 `http://47.95.1.184`；域名+HTTPS 用 `https://henize.icu`/`henize.icu`）；`pnpm run
deploy-docker.mjs init` 记录仅显示一次的 token，再 `up`。若宿主机有旧 `docker run` Gitea：先备份，
  停旧容器释放 3000/2223，把旧 `/data` 复制到 `dockers/data/gitea` 并 `chown -R 1000:1000
dockers/data/gitea`，再用 compose 启动（`ROOT_URL` 已正确设为 `/gitea/`）；不要覆盖正在运行的
  数据。默认端口 80/3001/3000/2223 被占用时按 `dockers/README.md` 第 6 节改 `.env` 后重新 `init`/`up`。
  Docker 部署不自动创建任何代理路由，`/gitea` 仍需手动 `routes add` 或 Web 添加；不包含 act_runner。
  域名/HTTPS 仍受 DNS A/AAAA 记录、ICP 备案与证书约束（`henize.icu` 根域名当前无解析、`www` 被
  ICP 403；先用 IP 或修复 DNS/备案/反代后再切域名）。

## [0.7.0] - 2026-12-22

### Added

- **网关即服务器入口（默认 `0.0.0.0:80`）**：新配置默认 `server.gatewayHost='0.0.0.0'`、
  `server.gatewayPort=80`；控制 API/Web 内部仍 `127.0.0.1:3001`。已有配置显式 `gatewayHost`/
  `gatewayPort`（如 `127.0.0.1:8080`）保留；env `SCIWORK_GATEWAY_HOST`/`SCIWORK_GATEWAY_PORT` 覆盖。
- **工作台内置到网关 `/sciwork`**：新配置 `server.workbenchPath='/sciwork'`（可改如 `/console`，
  非根、无尾斜杠、URL 安全字符；`/` 保留给门户；env `SCIWORK_WORKBENCH_PATH`）。
  `/sciwork` → 308 `/sciwork/`；`/sciwork/*` 去前缀转发到控制服务（不写 DB、不占用户路由/上游轮询）。
  同一份 Web 构建同时支持控制端 `/` 与网关 `/sciwork/`：Vite 相对 base、动态 `<base href="/sciwork/">`、
  Runtime base path、BrowserRouter basename、全部 API/静态资产/字体/链接带 base；SPA 深链正常。
  文档详情 HTML 由服务端按网关头把 `href="/docs/`→`/sciwork/docs/`、`src="/api/v1/assets/`→
  `/sciwork/api/v1/assets/`（直连保持根路径，不写回 DB）；Web 的点击路由/图片令牌 hook 兼容两种形式。
  路由 `prefix` 不能占用 workbenchPath 或其子树（`ROUTE_PREFIX_RESERVED`；`/`、`/sciwork-extra` 允许）。
- **根路径 `/` 导航门户**：无根路由时由网关返回服务端渲染的静态风格导航页（无 JS/无外部字体图标图片/
  无 CDN；`prefers-color-scheme` 自动 Atom One Light/Dark、Gitea 式平面卡片、响应式；严格 CSP/
  `nosniff`/`no-store`）。展示内置工作台 `/sciwork/` 与**所有启用的手动添加路由**（名称、prefix/host、
  上游健康摘要；不暴露 upstream URL；隐藏 disabled；空态引导 `sciwork routes add`/Web `/routes`）。
  每次请求读取 registry 实时路由；动态字段全部 HTML 转义；若存在匹配 `/` 的根/host 路由则仍代理
  （保持 host/root 路由兼容）。
- **手动路由（无自动创建）**：除内置工作台/门户（不占路由表）外不自动创建任何用户路由；Gitea 等全部
  手动添加（文档示例：`routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000`，
  Gitea `ROOT_URL=http://<domain>/gitea/`）；门户/工作台添加后可见。
- **`init` 生成 API 令牌**：交互式新增确认“为工作台生成 API 令牌？”默认是；`--yes` 按
  `SCIWORK_API_TOKEN` > 现有 `server.apiToken` > 自动生成（24 random bytes base64url，32 字符）并写入
  0600 配置；新 token 仅 stdout 打印一次（提示保存并填到 Web 右上角「API 令牌」）；env/已有 token 不打印
  完整值；选否/未配 token 给出警告。token 不写 stderr/server.log/status/doctor；CLI 自动读取。
  配置 `apiToken` 后现有管理 API guard 对 `/api/v1/*`（`health` 豁免）要求 `x-api-token`/Bearer，本机
  3001 直连也需；网关 `/sciwork/api/*` 透传由控制端校验。**未配置 token 时**网关阻断
  `/sciwork/api/*`（仅 `/sciwork/api/v1/health` 豁免）返回 403 `WORKBENCH_TOKEN_REQUIRED`；`/sciwork`
  静态壳/health 仍可加载，本机 3001 直连无 token 时仅回环可用。网关上的用户路由仍由服务自身认证。
- **CLI/输出适配**：`init` 打印本机控制台直连、门户 `http://localhost/`、网关工作台
  `http://localhost/sciwork/`（80 省略，0.0.0.0→localhost；自定义/id 配置生效），并说明不自动创建路由
  与 `/gitea` 手动示例；`open` 默认打开网关工作台 URL；`status --json` 新增
  `gateway:{url,portalUrl,workbenchUrl}` 与 `apiTokenConfigured`（不输出 token）；`doctor` 新增 API 令牌
  检查（未配置仅 warn，不改 ok/退出码）；`routes add` 预检/本地回退/API 错误映射均拒绝保留前缀；
  `routes list` 非 JSON 显示内置工作台提示（`--json` items 仍仅用户路由）；`serve` 输出三地址。
- **控制端 HTML/base 与文档链接响应重写**：`lib/web.ts`/SPA fallback 按 `x-sciwork-workbench-path`
  注入 `<base>`（仅接受配置值，否则 `/`）；`index.html` 资产/theme-boot 相对（Vite `base:'./'`）；
  docs detail HTML 按网关头加前缀；静态资源、API JSON 404、CSP、主题三态/首屏防闪烁、手动刷新策略保留。

### Changed

- **服务端依赖外置**：为网关工作台/工具链需要，`apps/server/package.json` 显式声明 markdown-it、KaTeX、
  highlight.js、sanitize-html、gray-matter、yaml、zod、ipaddr.js 等第三方依赖并交由 Node 解析（不再打进
  `server.js`）；`pnpm-lock.yaml` 更新，`pnpm install --frozen-lockfile` 通过、无需用户操作；
  server dist 由约 776 KB 降至 **317,720 B**；CLI 仍内联 workspace core（约 2.5M）；Web dist 约 1.8M。
- 版本号升至 `0.7.0`（根包、各 workspace 包、`APP_VERSION`、Web 元数据、CLI `--version`）。

### Verified

- WSL（Node 26.15.1 / pnpm 12.30.1）：`pnpm install --frozen-lockfile` 通过；`pnpm -r typecheck` 38s；
  `pnpm -r lint` 109s（0 error / 0 warning）；`pnpm -r test` **211s，61 test files / 783 tests**
  （shared 1/10、core 17/297、server 14/134、cli 9/166、web 20/176）；`pnpm -r build` 10s；
  `pnpm exec prettier --check .`、`node scripts/check-docs.mjs`（7 篇指南、146 本地链接、0 error/0 warning）全部通过。
- 构建产物：`apps/server/dist/server.js` **317,720 B**（gzip 80,243 B）；`apps/cli/dist/index.js` 43,296 B +
  48 dist 文件（CLI dist 2.5M）；`apps/web/dist` 1.8M：`index.html` 1,180 B、`theme-boot.js` 2,007 B、
  JS `index-BeFI9HJE.js` 444,095 B（gzip 134,266 B）、CSS `index-f_USZmj5.css` 198,007 B（gzip 35,500 B）、
  KaTeX 字体 19 woff2/20 woff/20 ttf；`--version` → `0.7.0`。
- 新增测试：web `base-path` 9 + `base-path-integration` 2（20 files/176）；server 新增
  gateway-workbench/portal/web-base/portal 等（14 files/134）；cli 新增 `init-wizard` 6（9 files/166）。
- **真实 e2e**：`init --yes`（独立 HOME/data，控制 13401、网关默认 80）24.8s；配置 0600 含
  `gatewayHost: 0.0.0.0`、`gatewayPort: 80`、`workbenchPath: /sciwork`、32 字符 `apiToken`；
  `proxy_routes=0`（无自动路由）；token 仅 stdout 1 次，stderr/server.log/status 0 次；无 token 时
  `/sciwork/api/v1/docs/stats` 401、带 token 200；`/sciwork/api/v1/health` 免 token 200；
  `routes add --prefix /sciwork`/`/sciwork/x` rc=1 且不写 DB；手动 `gitea` 路由后门户列出、`/gitea/hello`
  200；`serve --stop` 后 80/13401 释放并清理。
- **最终黑盒 smoke（网关 80，13401 + 本地 git smart-HTTP 仓库 + token）**：**All 19 smoke checks passed**；
  新增 gateway portal & `/sciwork` 检查（门户 200/含 `/sciwork/`、308 重定向、`<base href="/sciwork/">`、
  theme-boot 200、health 200、无 token 401/带 token 200、门户列出手动路由）；`health=ok v0.7.0 |
repo=handbook docs=13 | docs=13 tags=39 | toc=9 links=4 | fts=5 like=6`；仓库清理 `[]`；
  `/api/v1/docker/status` 404。
- **门户/工作台视觉 QA**：真实后端下 headless Chromium 截门户 light/dark（1440×1100，`prefers-color-scheme`）
  人工查看：One Light/Dark、Gitea 式卡片、工作台 + `/gitea/` 路由卡片、健康摘要、空态/页脚正常；
  `/sciwork/` 无 token 壳页正确显示需令牌横幅/错误态（base `/sciwork/`、资源/API 全走 `/sciwork/*`）；
  真实 dist + mock API 验证 `/sciwork/` 首页/文档/深链无根路径泄漏/双前缀、KaTeX 字体从
  `/sciwork/assets/` 200，直连 `/` 对称；v0.6.0 的 36 张工作台配色/右树截图仍代表当前视觉。

### Migration

- **v0.6.x → v0.7.0**：`pnpm install --frozen-lockfile && pnpm -r build` 后重启；无 DB 迁移、无配置强制改写。
  旧配置显式 `gatewayHost`/`gatewayPort` 保留（如 `127.0.0.1:8080`）；缺失 `workbenchPath` 时默认
  `/sciwork`；旧配置没有 `apiToken` 时经网关 `/sciwork/api/*` 会被 403 `WORKBENCH_TOKEN_REQUIRED`
  （工作台壳/health/本机直连仍可用）——运行 `sciwork init` 生成 token，或手动设置 `server.apiToken`/
  `SCIWORK_API_TOKEN`。旧路由全部保留；不会自动新增 Gitea 等路由（全部手动）。新配置才默认
  `0.0.0.0:80`；已有 `gatewayPort: 8080` 想迁到 80 请自行修改配置/重跑 init。80 端口需 root 或
  `CAP_NET_BIND_SERVICE`；建议服务器使用防火墙/HTTPS 前置，工作台 API 由 apiToken 保护、用户路由
  由各服务自身认证。

## [0.6.1] - 2026-12-22

### Changed

- **Web 端取消所有自动刷新/轮询，仅保留手动刷新**：
  - 移除 `useHealth` 的 30 秒轮询、`useProxyRoutes` 的 5 秒轮询（`/routes` 健康状态/延迟/检查时间）、
    `/index` 的 5 秒统计轮询、Docs 页的 30 秒统计轮询；`useDocStats`/`useDocRepos` 不再接受
    `refetchInterval`；`apps/web/src` 不再有 `setInterval` / `refetchInterval`。
  - `QueryClient` 保留 `refetchOnWindowFocus:false` 并改为 `refetchOnReconnect:false`；停留页面期间
    不会因时间推移、窗口聚焦或网络重连自动更新。
  - 手动刷新入口：`/` 的「刷新仓库」现在同时重取仓库列表与统计（`/docs/repos` + `/docs/stats`）；
    `/index` 的「刷新统计」重取 `/docs/stats`；`/routes` 的「刷新」重取 `/api/v1/proxy/routes`；
    顶栏 **API 状态 pill 改为可点击按钮**，点击重取 `/api/v1/health`（不再每 30 秒刷新）。
  - 页面/提示文案更新：`/index` 标注「不自动轮询：仅在页面加载或点击『刷新统计』时更新」；
    `/routes` 标注「健康状态在点击『刷新』后更新」「不会自动轮询」；API 状态 tooltip 改点击刷新说明；
    不再保留“每 5 秒自动刷新/每 30 秒刷新”文案。
  - 保留正常的数据加载：首次打开/路由挂载加载、搜索输入 250ms 防抖、路由/仓库/文档增删改与
    索引重建等用户操作后的查询失效刷新（这些不是定时轮询）。
- **服务端健康探测不受影响**：网关 `ProxyRegistry` 仍按每条路由 `healthCheck.intervalMs` 周期探测
  upstream 并更新最新快照；Web UI 不再轮询，仅在点击刷新/首次加载时读取快照。
- 版本号升至 `0.6.1`（根包、各 workspace 包、`APP_VERSION`、Web 元数据、CLI `--version`）。
  Web 新增 `tests/manual-refresh.test.tsx` 5 用例（fake timers 120s 无轮询、各刷新按钮、API pill 点击）。

### Verified

- WSL：`pnpm install --frozen-lockfile` 通过；`pnpm -r typecheck` 40s；`pnpm -r lint` 103s（0/0）；
  `pnpm -r test` **203s，54 test files / 718 tests**（shared 1/9、core 17/297、server 10/105、
  cli 8/142、**web 18/165**；主题 40 测试保留）；`pnpm -r build` 9s；`pnpm exec prettier --check .`、
  `node scripts/check-docs.mjs`（7 篇指南、0 error/0 warning）全部通过。
- 构建产物：`apps/server/dist/server.js` 775,654 B；`apps/cli/dist/index.js` 37,004 B + 48 dist 文件
  （CLI dist 2.5M）；`apps/web/dist` 1.8M：`index.html` 1,177 B、`theme-boot.js` 2,007 B、
  JS `index-Bxld_23E.js` 442,127 B、CSS `index-kXyhRRfv.css` 198,361 B（含 KaTeX）；
  KaTeX 字体 19 woff2/20 woff/20 ttf；`--version` → `0.6.1`。
- 新增 `manual-refresh` 5 用例全过：fake timers 前进 120 秒后 health/routes/repos/stats 请求数
  保持 4（不轮询）、显式 refetch 后 8；`/` 刷新仓库后 repos+stats 1→2；`/index` 刷新统计 1→2；
  `/routes` 刷新 1→2；点击 API 状态按钮 health 1→2。
- 真实无 Docker e2e（最终构建，本地 git http-backend，13601/18680）：smoke **18/18 通过**；
  `health=ok v0.6.1 | repo=handbook docs=13 | docs=13 tags=39 | toc=9 links=4 | fts=5 like=6`；
  仓库清理 `[]`；`/api/v1/docker/status` 404。
- 真实 Chromium + 真实后端：家/路由/索引页 DOM 中 API 状态为 `<button type="button" class="api-pill …">`；
  页面无“每 5 秒”/“30 秒”旧自动刷新文案；`/index` 有「不自动轮询」说明；`/routes` 有「不会自动轮询」
  说明。无后端 API/DB 变更，原有 36 张 v0.6.0 配色/布局 QA 仍适用。

### Migration

- v0.6.0 → v0.6.1：仅前端刷新行为与文案变更；**无 API、DB、配置或数据迁移**；重新构建 Web 并重启/
  刷新即可。服务端 `healthCheck.intervalMs` 配置与后台探测不变；若需要最新健康快照，点击 `/routes`
  的「刷新」或顶栏 API 状态按钮。`sciwork.theme` 与数据不受影响。

## [0.6.0] - 2026-12-22

### Changed

- **全站配色改为 Atom One Light / One Dark**：`theme.css` 重写为 159 个主题 tokens，`styles.css` 基础层
  系统性替换旧 teal/navy 硬编码色（旧 teal/navy 在 CSS/构建产物中 0 命中）。关键值：
  - Light：`bg #fafafa`、`surface #ffffff`、`text #383a42`、`text-strong #202124`、`accent #4078f2`、
    `border #e5e5e6`；语义色 `#50a14f/#c18401/#e45649/#a626a4/#0184bc/#986801`；代码底 `#f6f6f7`；
    selection `#d7d4f0`。
  - Dark：`bg #21252b`、`surface #282c34`、`text #abb2bf`、`text-strong #d7dae0`、`accent #61afef`、
    `border #3e4451`；语义色 `#98c379/#e5c07b/#e06c75/#c678dd/#56b6c2/#d19a66`；代码底 `#21252b`；
    selection `#3e4451`。主按钮 light `#4078f2`+白字 / dark `#61afef`+深字；hljs 使用 One Light/Dark
    对应语法色（keyword/string/number/title/comment 等）；KaTeX 继承 `currentColor`。
- **Gitea 式简洁平面美术**：移除装饰性 hero 渐变/光晕、`sidebar-glow`、深色侧栏渐变、玻璃模糊与大阴影；
  **light 侧栏改为白色表面、dark `#21252b` + 1px 边框**（不再固定深色侧栏）；顶栏 56px、无 blur/大阴影、
  1px 底边；导航 36px/6px 圆角 + 蓝色 tint/2px 左条；卡片/按钮/输入 6px、badge 4px、轻 tint；路由网关卡
  与索引统计/FTS/错误卡、Modal/backdrop/确认框/Token/路由表单统一为平面 One 风格；favicon 换 One 蓝。
- **主题切换器去掉可见“主题”两字**：顶栏现在只显示 `浅色 / 深色 / 系统`（带图标；≤1120px 仅图标），
  不再有可见的“主题”标签/分隔文案。无障碍 `role="group" aria-label="主题模式"`、按钮
  `aria-label="浅色模式/深色模式/跟随系统"`、`aria-pressed`、键盘 ←/→/Home/End/Enter/Space、持久化、
  跨标签同步与首屏防闪烁全部保留。
- **仓库详情页文件夹树移到右侧**：桌面布局为「全局左侧栏 | 主内容（子文件夹 tiles + 文档）| 右侧文件夹树
  `.repo-sidebar`（sticky、236px）」，hero 横跨整行，与左侧全局栏视觉平衡；DOM 顺序
  `toggle → repo-content → repo-sidebar`；子文件夹 tiles 自适应（1440 4 列、1280/1024 3 列、320/390 1 列）；
  ≤1024px 单列，文件夹树折叠为内容上方 toggle、打开后在内容下方；无横向溢出。
- **theme meta 与首屏**：`THEME_META_COLORS` / `theme-boot.js` / `index.html` 改为 light `#fafafa`、
  dark `#282c34`；无 JS 回退浅色；首屏同步脚本仍无外部请求。
- 版本号升至 `0.6.0`（根包、各 workspace 包、`APP_VERSION`、Web 元数据、CLI `--version`）。
  新增/更新主题相关 40 个测试、Web 17 files / 160 tests（+1 visible-text 测试、repo-detail 7 含 DOM 顺序断言）。

### Verified

- WSL（Node 26.15.1 / pnpm 12.30.1）：`pnpm install --frozen-lockfile` 通过；`pnpm -r typecheck` 37s；
  `pnpm -r lint` 108s（0 error / 0 warning）；`pnpm -r test` **199s，53 test files / 713 tests**
  （shared 1/9、core 17/297、server 10/105、cli 8/142、**web 17/160**）；`pnpm -r build` 10s；
  `pnpm exec prettier --check .`、`node scripts/check-docs.mjs`（7 篇指南、141 本地链接、0 error/0 warning）全部通过。
- 构建产物：`apps/server/dist/server.js` 775,654 B；`apps/cli/dist/index.js` 37,004 B + 48 dist 文件
  （CLI dist 2.5M）；`apps/web/dist` **1.8M**：`index.html` 1,177 B、`theme-boot.js` 2,007 B、
  JS `index-DytltrHt.js` 442,166 B、CSS `index-Vz_Lwa_i.css` 198,241 B、KaTeX 字体 19 woff2/20 woff/20 ttf；
  `--version` → `0.6.0`。
- **真实 dist + mock API 的 headless Chromium QA：36 张截图**（`/tmp/sciwork-v06-shots/`，不提交）覆盖
  light/dark 的首页、文档详情（KaTeX 行内/块公式、hljs 代码、表格、TOC）、仓库详情（1440 新右树、
  1280、1024、390/320、打开文件夹树、长中文路径）、路由、索引、添加仓库 Modal（候选/推荐/radio）、
  确认框、Token 弹窗、路由表单、404；桌面 1440/1280/1024、移动 390/320 均无横向溢出；旧 teal/navy、
  渐变、backdrop-filter 计算样式审计为 0；light tokens `#fafafa/#ffffff/#383a42/#202124/#4078f2/#e5e5e6`、
  dark tokens `#21252b/#282c34/#abb2bf/#d7dae0/#61afef/#3e4451`、侧栏背景 light `#fff` / dark `#21252b`、
  主按钮 light `#4078f2`+白字 / dark `#61afef`+深字，实际计算值核对通过。QA 期间修复移动端内容挤右、
  隐藏 glow 仍计入、stat 轻阴影/health focus 环、Modal 过渡中间态等。
- **真实无 Docker e2e（最终构建，本地 git http-backend，13601/18680）**：smoke **18/18 通过**；
  输出 `health=ok v0.6.0 | repo=handbook docs=13 | docs=13 tags=39 | toc=9 links=4 | fts=5 like=6`；
  仓库清理 `[]`；`/api/v1/docker/status` 404；`/theme-boot.js` 200。
- **真实 Chromium + 真实后端**：`/` 渲染“添加仓库”/handbook、无 `theme-switch-label`；`/repos/handbook`
  DOM 中 `repo-content` 在 `repo-sidebar` 前（右侧文件夹树）并含“文件夹/根目录”；文档详情有
  katex/math-block、无占位；light 截图人工查看（首页、仓库详情右树、含公式文档）正常。
- 局限：QA 仅 headless Chromium（1440/1280/1024/390/320），未验证 Firefox/Safari；旧未使用的 CSS
  选择器（doc-card/filter/watcher 等死规则）保留但无引用、无旧色/无渐变；真实后端深色/Modal/移动端由
  mock API QA 覆盖，真实后端仅 light 截图/DOM 验证。

### Migration

- v0.5.x → v0.6.0：仅前端视觉/布局与主题 meta 颜色变更；**无 API、DB、配置或数据迁移**；
  重新构建 Web（`pnpm -r build`）并重启/刷新即可。`sciwork.theme` 存储键与三态偏好不变，
  用户已选浅色/深色/系统继续有效；变化的是主题色（One Light/Dark）与界面美术。

## [0.5.0] - 2026-12-22

### Added

- **数学公式渲染（KaTeX 0.16.47）**：Markdown 正文支持行内 `$...$` 与公式块 `$$...$$`：
  - 块级支持多行 `$$\n...\n$$`、单行 `$$x^2$$` 与带空格 `$$ x + y $$`；多行/单行/空白行均正确识别；
    段落中的 `$$...$$` 也以 display 模式渲染；行内 `\begin{aligned}...\end{aligned}` 等环境按 display 处理。
  - 行内规则遵循常见 Pandoc 约定：开 `$` 后必须非空白、闭 `$` 前必须非空白且其后不能紧跟数字；支持 `\$` 转义；
    货币金额（如 `价格 $5 和 $10`）、未闭合 `$` / `$$` 保持普通文本；code span 与围栏代码块中的 `$`/`$$` 不解析。
  - 输出 KaTeX HTML + MathML（`<math>`/`<annotation encoding="application/x-tex">`），内置本地 KaTeX CSS/字体
    （`katex/dist/katex.min.css`，Vite 打包到 Web dist；**无 CDN、无外链资源**）；块级 HTML 包裹
    `.math-block > .katex-display`，行内为 `.katex`。新增 `.markdown-body` 数学排版/横向滚动/错误样式与深色错误样式。
  - 不支持的 TeX 命令显示红色错误文本（`#cc0000`/`.math-error`），`throwOnError:false` 不抛出、不影响其它内容/索引。
  - `bodyText`/摘录与标题/TOC 文本保存 TeX 源串（例如 `E = mc^2`、`\int_0^1 x^2 dx = \frac{1}{3}`），
    MathML 不重复进入 `bodyText`；FTS/LIKE 可按公式文本与上下文搜索；标题/TOC 文本含 TeX。
- **自实现 markdown-it 数学 tokenizer/渲染器**：仅依赖 `katex`，未引入 `@vscode/markdown-it-katex` /
  `markdown-it-katex` 等 CJS 插件（避免 tsup/tsx 打包互操作问题，并可严格处理未闭合 `$$`）。
  `packages/core` 与 `apps/web` 新增 `katex ^0.16.47`。
- **安全边界**：原始用户 HTML 的 `<math>`/`<svg>`/`<script>` 等仍由 sanitize-html 清洗；KaTeX 输出在
  sanitize 之后通过随机占位符替换注入，只来自 KaTeX 本身。KaTeX 运行在 `trust:false`、`strict:'ignore'`、
  `maxExpand:1000`、`maxSize:20`；`\href`/`\url`/`\htmlStyle`/`\htmlId` 不生效；`\text{<script>...}`、
  `\text{<img onerror=...>}` 被转义；异常兜底为转义后的 `<code class="math-error">`。
- **示例**：`docs/sample/course/graduate/凸优化笔记.md` 增加一个公式演示段（2 个 `$$` 块 + 3 个行内
  `\eta`/`L` 公式）；文档仍为 13 篇，链接 88、TOC 9、tags 39、FTS 计数不变。

### Changed

- Web 文档详情由 KaTeX 官方 CSS + 本地字体渲染（`math-block`/`katex-display`/`katex-mathml`），浅色截图
  人工检查正常（行内 `η`/`L`、块级 `θ_{k+1}=...`、`f(θ_k)-f(θ^*) ≤ ...` 的分式/上下标/字体）；主题仍继承
  `currentColor`，三态主题 39 个测试保留（未单独做深色真实截图）。
- 构建产物因 KaTeX 增大：server.js 775,654 B（gzip 176,610 B）；CLI dist 约 2.5M（`index.js` 37,004 B + 48 文件）；
  Web dist 1.8M（JS 442,255 B、CSS 147,940 B、KaTeX 字体 19 woff2/20 woff/20 ttf）；无配置/DB/API 变更。
- 版本号升至 `0.5.0`（根包、各 workspace 包、`APP_VERSION`、Web 元数据、CLI `--version`）。

### Verified

- WSL（Node 26.15.1 / pnpm 12.30.1）：`pnpm install --frozen-lockfile`、`pnpm -r typecheck` 38s、
  `pnpm -r lint` 110s（0 error / 0 warning）、`pnpm -r test` **rc=0，209s，53 test files / 712 tests**
  （shared 1/9、core 17/297、server 10/105、cli 8/142、web 17/159）、`pnpm -r build` 9s、
  `pnpm exec prettier --check .`、`node scripts/check-docs.mjs`（7 篇指南、141 条本地链接、0 error/0 warning）全部通过。
- 新增 `packages/core/tests/markdown-math.test.ts` **13 用例**：行内/块级/单行/带空格/aligned、公式在标题/
  TOC/bodyText、多个公式与占位符不泄漏、货币/代码/转义/未闭合、XSS/trust/原始 HTML `<math>` 清洗、
  不支持命令错误渲染；`markdown-security` 11、`markdown` 27、`assets` 8 全过。Web 新增数学详情渲染用例 1 个。
- 真实无 Docker e2e（本地 `git http-backend` 模拟 Gitea，13601/18680）：smoke **18/18 通过**，新增
  `math renders as inline KaTeX and display math blocks`（detail html 含 katex/math-block/katex-display/
  MathML/annotation/`\theta_{k+1}`/`\eta`，无 `$$`、无 `sciworkmath` 占位）；输出
  `health=ok v0.5.0 | repo=handbook docs=13 | docs=13 tags=39 | toc=9 links=4 | fts=5 like=6`；
  smoke 结束自动删除仓库（`repos_after_cleanup=[]`）；`/api/v1/docker/status` 404。
- 真实 Chromium headless（最终构建 + 真实后端 + 本地 smart-HTTP `handbook/docs`）打开
  `/docs/handbook/course/graduate/凸优化笔记.md`：DOM 有 **5 个 `.katex`、2 个 `.math-block`**、MathML/
  annotation、无占位、无错误页；截图人工查看公式排版正常（临时截图未提交）。

### Migration

- v0.4.x → v0.5.0：无配置/数据库/API 破坏性变更；安装新依赖、重新构建并重启即可（server 启动会全量 reindex）。
  已包含 `$`/`$$` 公式的旧文档在重启/`sciwork index`/`docs sync` 后刷新渲染与 bodyText（旧索引里的公式此前按
  普通文本存储）；未包含公式的文档无需处理。

## [0.4.0] - 2026-12-22

### Added

- **仓库卡片式文档库**：文档来源改为 GitHub / Gitea 仓库；每个导入的「仓库 + 所选 docs 文件夹」是一张
  文档库卡片（通常一个仓库一张卡；含多个 `docs` 目录的科研仓库可为不同项目的 docs 各建一张卡）。
  DB 新增 `doc_repos` 表（migration v2），记录标题、provider、host/owner/repo、cloneUrl、ref、folder、
  sourceUrl、同步时间、commit 与 syncError；checkout 位于 `<dataDir>/repos/<name>/<folder>`。
- **保留 docs 内文件夹层级**：`DocRepoView.folders` 返回任意深度文件夹扁平树（`path/name/parent/docCount/directDocs`）
  与 `rootDocs`；文件夹计数按子树统计，根目录/子目录/深层目录（如 `CR-2026-001/docs/01-文献/02-理论与方法/Niu2022`）
  均可逐级浏览。
- **Web 添加仓库**：文档库顶部「添加仓库」Modal，输入 GitHub/Gitea URL、可选 ref 与标题；
  「自动发现目录」返回所有 `docs` 文件夹候选（推荐项高亮），也可由服务端自动选择或手动输入文件夹
  （如 `docs/sample`、`CR-2026-001/docs`）；`REPO_FOLDER_REQUIRED` 时候选可直接重试；重复导入 409。
- **仓库详情页 `/repos/:name`**：可折叠的任意深度文件夹树、面包屑、当前目录直接子文件夹 tiles 与直接文档行、
  分页、同步/移除/打开源仓库；文档详情新增「返回仓库」。文档库 `/` 默认仓库卡片；搜索时仍显示文档级结果
  （带仓库徽标与 `<mark>` snippet）；`/index` 改为仓库来源列表；主题三态、apiToken 保留。
- **仓库文档 API**：`GET/POST /api/v1/docs/repos`、`POST /api/v1/docs/repos/discover`、
  `GET/DELETE /api/v1/docs/repos/:name`、`POST /api/v1/docs/repos/:name/sync`；`GET /docs` 新增
  `repo`、`folder` 过滤（folder 必须配 repo；`folder=''` 为根目录直接文档，不递归）；`GET /search`
  新增 `repo` 过滤；`GET /docs/stats` 改为 `repos:[{name,title,docCount}]`、移除 `watching/roots`；
  自动发现候选为所有名为 `docs`（大小写不敏感）且含 Markdown 的目录 + URL path hint。
- **CLI 仓库命令**：`docs discover <url> [--ref]`、`docs add <url> [--path <folder>] [--ref] [--title]`、
  `docs list`、`docs sync [name]`、`docs remove <name>`（均支持 `--json`，纯控制 API 客户端）。
  `docs add` 省略 `--path` 时自动选择（根 docs 优先/唯一候选；多候选列出候选表并 rc=1）；`docs sync`
  支持单仓/全部，部分失败 rc=1 且保留 `syncError`。

### Changed

- **文档来源仅限 GitHub / Gitea 仓库**：移除本地 Markdown 目录作为文档来源；配置 `docs` 仅保留
  `{ignore, maxFileBytes}`（无 `roots`/`watch`）；不再有本地文件监听（chokidar 依赖移除）、`index --watch`、
  `docs add --no-index`、sidecar `.source.json`、`docs add --name`（改用 `--title`，slug 名自动分配）。
  旧 v0.3 配置的 `docs.roots`/`docs.watch` 加载时忽略、保存后移除；旧本地 roots 不再索引。
- `init` 不再询问/创建本地文档目录，只配置 dataDir、control/gateway 两端口与是否启动；提示通过
  Web「添加仓库」或 `sciwork docs add` 添加来源；`index` 保留 API 优先/本地 `DocIndexer` 回退
  （只读 DB `doc_repos`）；`status` 显示仓库列表/文档/索引/路由（无 roots/watching）。
- Web 导航为 文档库/代理路由/索引；`/services` 仍 404；服务端移除 chokidar 依赖；资产/detail 仅能访问
  已导入仓库的 docs 根（经 realpath/symlink 校验）。
- 版本号升至 `0.4.0`（根包、各 workspace 包、`APP_VERSION`、Web 元数据、CLI `--version`）。

### Removed

- 本地文档目录配置/扫描、`docs.roots`/`docs.watch`、chokidar watcher、`index --watch`；
  `apps/cli/src/lib/docs-import.ts` 本地 git 导入实现与旧 `tests/docs-import.test.ts`（105 用例）。
- `apps/cli` 不再声明 `chokidar`；`apps/server` 不再声明 `chokidar`；`packages/core` 不再声明 `chokidar`。
- 文档库逐 md 大卡片 UI（改为仓库卡片；搜索仍为文档级结果；仓库详情内为紧凑文档行）。

### Verified

- WSL：Node 26.15.1 / pnpm 12.30.1；`pnpm install --frozen-lockfile`、`pnpm -r typecheck` 34s、
  `pnpm -r lint` 104s（0 error / 0 warning）、`pnpm -r test` **186s，52 test files / 698 tests**
  （shared 1/9、core 16/284、server 10/105、cli 8/142、web 17/158）、`pnpm -r build` 8s、
  `pnpm exec prettier --check .`、`node scripts/check-docs.mjs`（7 篇指南、135 链接、0 error/0 warning）全部通过。
- 构建产物：`apps/server/dist/server.js` 278,603 B；`apps/cli/dist/index.js` 37,004 B + dist chunks；
  `apps/web/dist` 556K（`index.html` 1,178 B、`theme-boot.js` 1,996 B、JS `index-D-sqmM-g.js` 442,255 B、
  CSS `index-XDRy09RS.css` 118,140 B）；`node apps/cli/dist/index.js --version` → `0.4.0`。
- 真实无 Docker e2e（本地 `git http-backend` smart-HTTP 模拟 Gitea 仓库，独立 dataDir/端口 13601/18680）：
  `tests/e2e/smoke.mjs` **17/17 通过**（增强为：E2E_REPO_URL/FOLDER 必填；discover 候选 → add 导入仓库卡片 →
  docs 文件夹树/精确 folder 过滤/rootDocs → stats.repos → 文档/资产/中文 FTS+LIKE+repo 过滤 → 路由/HTTP/SSE/WS/SSRF）；
  输出 `health=ok v0.4.0 | repo=handbook docs=13 | docs=13 tags=39 | toc=9 links=4 | fts=5 like=6`；smoke 结束
  自动删除其创建的仓库（`repos_after_cleanup=[]`）；`/api/v1/docker/status` 仍 404；`/theme-boot.js` 200。
- CLI 真实 e2e（dist CLI→dist server，本地 smart-HTTP 3 仓库，端口 13501/18580）：`init --yes` 23.4s；
  `docs discover` 候选 `docs`(推荐)+`guides/docs`；`docs add` 省略 `--path` 自动选 docs；多候选 → rc=1 候选表；
  `--path handbook/docs --title 多候选手册` 成功；重复 409；`docs sync` 上游更新/部分失败/恢复；`docs remove`；
  `status --json` `totalDocs=5`、`repos=[handbook 3, notes 2]`、无 roots/watching；`serve --stop` 后端口释放、
  临时 git-http/HOME/data 清理；未触碰 `/root/sciwork` 或 `local-workbench-*`。
- Web：17 test files / 158 tests（新增仓库卡片/搜索、仓库详情文件夹树、添加仓库 Modal、repo utils；主题 39 测试保留）；
  15 张 headless Chromium mock 截图（light/dark、桌面/移动、深 folder 树、Modal 候选）。真实后端/浏览器联调见 README 验证表。

### Migration

- v0.3.x → v0.4.0：配置里的 `docs.roots`/`docs.watch` 自动忽略并在保存后移除，其它字段保留；
  DB 自动执行 migration v2（只新增 `doc_repos`，docs/搜索/代理路由数据保留）。
- 旧本地文档目录不再被索引；旧 v0.3 CLI 导入过的仓库 sidecar 不再使用，也不会自动注册，需在 Web 或 CLI 重新
  `docs add`（old `docs/*` 源仓库文件仍在原处，可重新导入；若旧配置含本地 Markdown，请将其放入 GitHub/Gitea
  仓库的 docs 文件夹后再导入）。
- 旧 `index --watch`、`docs add --no-index`、`docs add --name` 移除；分别改用同步刷新/自动索引/`--title`。

## [0.3.0] - 2026-12-22

### Removed

- **彻底移除 Gitea + act_runner 的 Docker 部署与编排**：删除 DockerService / Compose 生成、
  Gitea 管理员与 runner token 准备、Postgres 数据库选项、镜像检测/拉取、等待就绪、容器日志、
  端口绑定、Docker 相关配置段（`gitea` / `runner`）与 `DockerError`。
- 移除 CLI 命令 `up` / `down` / `restart` / `logs`，以及 Gitea 连通性验证、自动 Gitea 路由、
  `open gitea` 目标；`open` 仅接受 `web`。
- 移除 Web 服务页 `/services`、服务导航项、Docker API 类型/客户端/组件与专用 CSS。
- 移除 `/api/v1/docker/*` 管理 API（现统一返回 JSON 404）。
- 移除 `Dockerfile` / `.dockerignore`（sciwork 不再提供容器镜像构建；文档同步去除 Docker
  部署章节与 `docs/guide/docker.md`、内部 `docs/engineering-contract.md`）。
- 移除 npm 依赖 `dockerode`、`@types/dockerode`（以及 runner/compose/Postgres 相关依赖与文档）。

### Changed

- **新配置结构**（`version` 仍为 1）：
  `version,dataDir,docs{roots,watch,ignore,maxFileBytes},server{host,port,gatewayHost,gatewayPort,corsOrigins,apiToken?,tls?,logLevel},gateway{upstreamTimeoutMs,maxBodyBytes},security{allowedUpstreamHosts}`。
  v0.2.x 配置里的顶层 `gitea` / `runner` 段会被核心配置加载器安全忽略（其它未知键仍严格报错），
  `init` 会提示并在保存后移除旧段与旧密码/token；docs/proxy 数据无需迁移。
- `init` 重写为无 Docker 向导/`--yes`：数据目录、文档根、control/gateway 两端口冲突建议、
  可选启动 daemon；默认 `docs/sample`、端口 3001/8080；不再要求 Docker、git 仅用于可选
  `docs add/sync`（缺失只提示）。
- `status` 重新定义为无 Docker 概况（控制 API、文档索引统计、代理路由/健康、配置路径；
  API 离线 rc=1）；`doctor` 检查 Node/配置/数据目录/SQLite/git/Web 产物/服务端入口/控制 API；
  CLI 命令表现为 `init / serve / status / routes / docs / index / open / doctor`。
- Web 导航精简为 文档库、代理路由、索引；`/services` 显示 404 页面；主题三态、apiToken、
  带 token 图片、文档搜索/详情/路由/索引功能保留；移除服务页后构建产物缩小
  （Web dist 508K，CSS 99,713 B，JS 408,682 B，`theme-boot.js` 1,996 B）。
- 通用反向代理能力保持不变：SQLite 路由热更新、host/最长 prefix、多 upstream 轮询、健康剔除、
  SSRF 私网白名单、HTTP/SSE/WS、request-id、X-Forwarded-*、逐跳头剥离、body limit。
  用户自行运行的本地服务（包括自建 Gitea）都可作为普通 upstream 通过 `routes add` 或 Web 添加。
- 版本号升至 `0.3.0`（根包、各 workspace 包、`APP_VERSION`、Web 元数据、CLI `--version`）。

### Verified

- WSL（Node 26.15.1 / pnpm 12.30.1）：`pnpm install --frozen-lockfile`（lock 无 dockerode）、
  `pnpm -r typecheck` 37s、`pnpm -r lint` 104s（0 error / 0 warning）、`pnpm -r test`
  **185s，43 test files / 618 tests**（shared 1/9、core 12/189、server 9/82、cli 8/210、
  web 13/128）、`pnpm -r build` 6s、Prettier 与 docs 自检全部通过。
- 真实无 Docker e2e：`node apps/cli/dist/index.js init --yes`（独立 HOME/dataDir，端口
  13301/18380）**24s 成功**；配置 0600 且只有新结构；docs 13 篇索引成功；`status --json` 与
  `doctor --json` 通过；`GET /api/v1/docker/status` → **404**；`sciwork up` → unknown command rc=1；
  `GET /theme-boot.js` 200 1,996 B。
- 黑盒 smoke（更新为 14 项：去掉 Docker/Gitea 断言、新增 theme-boot 断言）**All 14 smoke
  checks passed**（`health=ok v0.3.0`、docs=13/tags=39、FTS=5/LIKE=6、SSE 153ms、WS 116ms、
  2MB 上传、502/404/SSRF、路由热更新）；临时 server/目录/端口已清理，未触碰旧 `/root/sciwork`
  或 `local-workbench-*` 容器。

### Migration

- v0.2.x → v0.3.0：`pnpm install` 后正常启动即可；旧配置的 `gitea`/`runner` 段自动忽略，
  重跑 `init --yes` 或保存配置后从 YAML 移除；文档库/索引/代理路由数据库不变。
- 旧版本创建的 Gitea/runner/Postgres 容器、网络与卷不再由 sciwork 管理，如需清理请用原
  Docker Compose 项目自行处理；`up/down/restart/logs` 与 `/services` 已不存在。
- 原先通过 `sciwork` 自动创建的 Gitea 路由保留在 SQLite 中，仍可作为普通代理路由使用/编辑/删除
  （只要 Gitea 仍由其它方式运行）；不再自动校验其连通性。

## [0.2.0] - 2026-12-22

### Added

- **Web 外观主题**：新增浅色 / 深色 / 跟随系统三态切换（默认跟随系统）。右上角分段控件在桌面与移动端
  均可用，支持键盘操作、`aria-pressed`、`title` 与中文无障碍标签。
- 主题偏好持久化到 `localStorage['sciwork.theme']`；`prefers-color-scheme` 变化仅在「跟随系统」下
  实时生效，并支持跨标签页 `storage` 同步；非法/不可用 storage 安全回退 `system`。
- 首屏防闪烁：新增外部静态脚本 `public/theme-boot.js`（无内联脚本、无外部请求），在 `<head>` 中
  样式与主脚本之前同步设置 `html[data-theme]`、`color-scheme` 与 `theme-color`；无 JS 时回退浅色。
- 完整暗色主题层 `src/theme.css`：为核心 tokens 与 146 个语义 tokens 提供 dark 值，并覆盖 306 条
  组件/Markdown/代码高亮（hljs）/表单/弹窗/状态/日志/移动导航等规则；浅色基础 `styles.css` 零改动。
- 新增 39 个 Web 主题测试（纯逻辑、boot 脚本 VM 执行、Provider/三态控件交互、首屏引用顺序与
  CSP 兼容性）；黑色与浅色界面经真实 Chromium headless 截图检查（桌面 1440、移动 390/320，
  共 20 张，含富 Markdown 代码块、路由 modal、服务、API 令牌、索引等页面）。

### Changed

- 版本号升至 `0.2.0`（根包、各 workspace 包、`APP_VERSION`、CLI `--version` 与文档指南同步）。
- 默认主题在首次访问时跟随系统；右上角可随时显式选择浅色/深色/跟随系统。
- Web 构建产物：`theme-boot.js` 1,996 B，JS 427,095 B（gzip 129.69 kB），CSS 110,289 B
  （gzip 21.27 kB）；Web 测试增至 14 个文件 / 137 个用例。

### Verified

- `pnpm -r typecheck`（43s）、`pnpm -r lint`（107s，0 error / 0 warning）、`pnpm -r test`
  （219s，**48 test files / 720 tests**）、`pnpm -r build`（7s）、Prettier、`check-docs` 全部通过。
- 真实 server 构建产物托管 `theme-boot.js`（`/theme-boot.js` 200、与 dist sha256 一致、既有 CSP
  下实际执行无 CSP 错误）；docs-only 黑盒 smoke **14/14 通过**（`health.version=0.2.0`）。
- 真实 Docker SQLite/Postgres e2e 与 681 个旧测试的验证结果保留在 README；本次主题改动未触及
  server/core/cli 逻辑，新增测试与冒烟覆盖回归。

## [0.1.0] - 2026-12-22

首个可用版本：本地开发坞 **sciwork**（pnpm monorepo）。

### Added

- **Docker 编排**：自动部署 Gitea 1.26 与可选 act_runner；独立 Compose 项目网络、命名卷、
  healthcheck、`restart: unless-stopped`；管理员与 runner token 自动准备；镜像检测/拉取；
  `up/down/restart/status/logs`；等待 Gitea 就绪；端口冲突检测与空闲端口建议；中文可操作错误。
- **Gitea 可选 Postgres**：`gitea.database: {type: postgres, ...}` 自动生成私有 postgres 服务
  （无宿主端口、`postgres_data` 卷、`pg_isready` 健康检查）；默认 SQLite 零配置。
- **反向代理网关**：SQLite 路由 CRUD 热更新、host 精确匹配 + 最长 prefix、多 upstream 轮询、
  健康检查/连续失败剔除、SSRF 私网白名单 + 可配置 host/CIDR 白名单、HTTP/SSE 流式转发、
  WebSocket 升级转发、request-id 与 X-Forwarded-*、逐跳头剥离、可配置 body limit、
  502/504/404/413 统一 JSON 错误。
- **文档库与 Markdown**：多根目录、chokidar 增量索引（mtime+size+ctime+sha256）、删除同步、
  解析错误隔离；frontmatter 解析、GFM、highlight.js、中文标题锚点/TOC、任务列表、
  相对 `.md` 链接/图片重写、严格 sanitize-html 清洗、realpath 资产越界校验。
- **中文全文搜索**：SQLite FTS5 `trigram` + bm25 加权、安全 snippet 高亮、过滤与分页；
  <3 字符查询 / 含短 token 查询回退受上限约束的 LIKE 扫描；特殊字符安全转义。
- **GitHub/Gitea 文档导入**：`sciwork docs add/sync/list`，git sparse-checkout 仅检出仓库
  docs 子目录到 `<dataDir>/repos/<root>`，登记为文档根并索引；支持 GitHub `/tree`、
  Gitea `/src/branch|tag` 与带 `/gitea` 前缀的链接；失败回滚。
- **CLI**：`init` 交互向导与 `--yes`、`serve`（前台 / `--daemon` / `--stop`）、`up`、`down`、
  `restart`、`status`、`logs`、`routes list|add|remove`、`docs add|sync|list`、`index [--watch]`、
  `open`、`doctor`；API 优先 + 本地回退；配置 0600、随机密码只显示一次。
- **Web 管理台**：文档库/搜索、文档详情/TOC、代理路由管理、服务状态/日志/启停、索引状态与重建；
  中文响应式界面；由 server 静态托管。
- **工程与安全**：Fastify 5、Zod 4 共享契约、OpenAPI Swagger UI、helmet/CORS、本机限制与可选
  apiToken、pino 结构化日志（4xx 不打堆栈 / 5xx 完整堆栈）、TLS cert/key 配置支持（不做 ACME）。
- **文档与测试**：README、8 篇用户指南、13 篇示例文档 + 2 张 SVG、黑盒 smoke、Dockerfile、
  `.env.example`；45 个测试文件 / 681 个测试。

### Verified

- WSL：Node 26.15.1 / pnpm 12.30.1 / Docker 29.10.2 / Compose 5.8.1。
- `pnpm install --frozen-lockfile`、`pnpm -r typecheck`、`pnpm -r lint`、`pnpm -r test`、
  `pnpm -r build`、`pnpm exec prettier --check .`、`node scripts/check-docs.mjs` 全部通过。
- 真实 Docker e2e：SQLite 与 Postgres 两种 Gitea 数据库路径均 `init --yes` 成功、
  网关 `/gitea/api/healthz` 200、黑盒 smoke 14/14 通过；runner 在 SQLite e2e 中注册 online。
- 详细结果见 [README.md](README.md#验证方法与结果)。

### Known limitations

- 交互式 TTY 向导与真实 Gitea Actions 作业未自动化实测；Web 未做浏览器级视觉 E2E。
- Node ≥20 为最低目标，实际验证环境为 Node 26；Postgres 数据迁移、自动证书管理（ACME）、
  多用户/多租户、语义检索等不在 v1 范围。
