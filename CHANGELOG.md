# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的记录方式，版本号使用
[Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.2.0] - 2026-12-22

### Added

- **Web 外观主题**：新增浅色 / 深色 / 跟随系统三态切换（默认跟随系统）。右上角分段控件在桌面与移动端
  均可用，支持键盘操作、`aria-pressed`、`title` 与中文无障碍标签。
- 主题偏好持久化到 `localStorage['devdock.theme']`；`prefers-color-scheme` 变化仅在「跟随系统」下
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

首个可用版本：本地开发坞 **devdock**（pnpm monorepo）。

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
- **GitHub/Gitea 文档导入**：`devdock docs add/sync/list`，git sparse-checkout 仅检出仓库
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
