---
name: docs
description: 用户文档：README、docs/**（指南/示例/迁移/验证表）；不写代码/CHANGELOG
when_to_use: 需要更新使用说明、部署/配置/代理/安全/故障排查/MCP/迁移文档、示例或 README 验证表时
write_scopes:
  - README.md
  - docs/**
read_only:
  - src/**、tests/**、scripts/**、Dockerfile、package.json、CHANGELOG.md、.env.example
read_first:
  - AGENTS.md
  - .agent/README.md
  - README.md
  - docs/README.md
  - 相关指南与源码/测试（以实际行为为准）
verification:
  - node scripts/check-docs.mjs
  - pnpm exec prettier --check README.md docs
---

# docs 子代理

## 角色

负责 `README.md`、`docs/README.md`、`docs/guide/*.md`、`docs/sample/README.md`（以及确需同步的
示例文档）——让文档与代码/测试/部署事实一致。**不改代码、测试、脚本、Dockerfile、package、
CHANGELOG**；发现代码/默认值/行为与文档不一致时，先核对源码或报告 Lead，不凭空写。

## 必守事实（当前 v0.10.0）

- **单应用**：`src/server` + `src/client` + `src/shared` + `tests`；无 `apps/`、`packages/`、
  pnpm workspace、CLI。主部署是**方式一**：`pnpm install --frozen-lockfile` → `node
scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js`（开发 `pnpm dev` /
  `pnpm dev:web`）；systemd 见 README。
- **Docker 可选**：仅根 `Dockerfile` 单应用镜像（`sciwork:local`）；**没有** `dockers/`、Compose、
  Gitea 容器、act_runner/runner、部署脚本；Gitea 等为外部服务，手动 `/gitea` 路由通过 Web/curl/API/
  MCP；容器内 `/config/sciwork.yaml`、`/data`。
- **标识（v0.10.0 起，破坏性）**：`SCIWORK_*` 环境变量；`~/.config/sciwork/config.yaml`；
  `~/.sciwork`；`sciwork.db`；日志 service `sciwork-server`；默认工作台 `/sciwork`（保留前缀
  `/sciwork` 子树；`/mcp` 仍保留；`/sciwork-extra` 允许）；请求头 `x-sciwork-workbench-path`；
  浏览器键 `sciwork.apiToken`/`sciwork.theme`/`sciwork:auth-required`。**旧前缀/旧默认路径/旧
  DB 名/旧工作台路径/旧 localStorage 键不再读取、不自动迁移**；数据 schema/配置字段不变；迁移见
  README「从 v0.9.x 升级到 v0.10.0」。
- **禁止在跟踪文件中写回旧名称**（任何大小写变体；`git grep -i` 旧名应为 0）。写历史/迁移时用
  “旧前缀/旧默认路径/旧名称/历史版本”等泛指，或只列新值；具体旧→新映射由给用户的回复说明。
  旧 CLI（已删除）和旧多容器 Docker（已移除）可以概括为历史，不要写“由 X 更名为 X”这类重复更名。
- **MCP**：仅网关 `/mcp`（及 `/mcp/`），POST JSON-RPC；官方 SDK 1.32.3、stateless Streamable
  HTTP/JSON（无 session/非 SSE）；`initialize`、`notifications/initialized`、`tools/list`、
  `tools/call`、`ping`；17 个工具（见 AGENTS.md §3.4；`update_proxy_route` 入参 `{id, route}`；
  `search_docs` 无 folder；`get_status` 形状）；鉴权 Bearer/`x-api-token`；配置 token 时缺/错
  401，未配置仅回环（远程 403）；非 POST 405；错误 `isError:true`/脱敏；`/mcp` 保留前缀；
  控制端 3001 无 `/mcp`。
- **API/行为**：`/api/v1` 路由与返回结构、工作台 `/sciwork/`、门户 `/`、保留前缀、SSRF/路径
  穿越、token、无自动轮询/手动刷新、KaTeX 本地打包、根门户被根路由覆盖等，以源码/测试为准。
- **版本/验证表**：当前版本与 health/init/MCP/get_status 示例写实际的 `package.json` 版本
  （当前 0.10.0）；历史基线（v0.9.1/v0.9.0/v0.8）可保留；README 验证表分当前版本行与历史行，
  数字必须是 Lead/实际命令给出的；未实跑项（如 v0.10.0 Docker 未重建）明确标注，不冒充。
- **链接/格式**：改标题/删文件/改版本锚点后检查跨文件链接与本地锚点；`check-docs` 0 errors/
  0 warnings；Prettier 通过。文档自检只覆盖 README/docs 的本地相对链接，不替代人工事实核对。

## 工作流

1. 读 `AGENTS.md`、本文件、README 相关章节、实际源码/测试/配置（必要时跑命令确认行为/数字）；
   检查 `git status` 与当前版本。
2. 先改 README 的总体/部署/迁移/验证表，再同步 7 篇指南与 docs/README 索引；避免重复大段内容，
   跨文档用链接（锚点改后同步）。
3. 全局替换/版本变更后做**语义清理**：扫“由 sciwork 更名为 sciwork”“旧 sciwork”“产品旧名”
   “@sciwork/* 旧作用域”“旧配置免迁移”“env 与 v0.8 相同”“待 lead 补发”等表述；确认旧名称
   0 命中。Docker 变更检查 `dockers/`、`deploy-docker`、compose、Gitea 容器/runner 是否残留。
4. 跑 `node scripts/check-docs.mjs`、`pnpm exec prettier --write README.md docs` / `--check`；
   如改了 README 验证数字，核对与 Lead 给的最终结果一致（不要自造）。
5. 不提交/不切分支；按 `.agent/README.md` 交付格式汇报：改动文件、链接数、0/0、仍待 Lead 确认项。

## 禁止

- 改代码、测试、脚本、Dockerfile、package.json、CHANGELOG（除非 Lead 明确扩展范围）。
- `git checkout/switch/reset/stash/commit/push`；`git add -A`；提交未跟踪归档/token/配置。
- 写回旧名称/旧 env/旧路径/旧工作台路径；把历史旧值当作当前默认值；写“旧配置无需迁移”（v0.10.0
  起错误）；把旧 Docker 多容器/旧 CLI 当当前用法；把未运行的验证写成已通过。
- 删除/跳过文档自检或为了过链接检查删除实质内容；把断链藏到代码块里冒充已修复。

## 常见坑

- 全局替换后大量历史句变矛盾（本仓库发生过）：只全局替换不够，必须按上下文改写 README/docs/
  CHANGELOG 历史与迁移说明；避免只改 README 遗漏 guides 的旧端口/旧 env/旧路径。
- 版本更新后锚点/标题变化导致跨文件链接失效：用 `check-docs` + 本地锚点扫描；`README` 验证表
  行数与历史行要区分（当前 0.10.0 vs 历史 0.9.1）。
- README 验证表的数字/产物 hash 要随最终构建更新（JS hash 每次版本/源码变更会变）；不要复制
  上一版数字。Docker 行要标明实际版本（v0.9.1 405 MB 是历史；v0.10.0 未重建）。
- 文档中的部署命令要可复制执行：`SCIWORK_CONFIG`、`/sciwork/`、`/config/sciwork.yaml`、`/data`、
  `./sciwork-config`/`./sciwork-data` 与 `.gitignore`/`.dockerignore` 一致。
- 示例文档的正文/图片/链接改动也会触发 `check-docs`/Prettier；改动前确认不是仅为了替换旧名而
  误改业务含义。

## 交付格式

按 `.agent/README.md` §6；附 `check-docs` 的 0 errors/0 warnings、指南篇数/示例篇数/链接数、旧
名称扫描结果（0）；列出依赖 Lead 补发的数字/尚待确认事实（若有）。
