# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的记录方式，版本号使用
[Semantic Versioning](https://semver.org/lang/zh-CN/)。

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
