---
name: client
description: React + Vite 前端：页面/组件/hooks/api、主题与 base path、client 测试
when_to_use: 需要修改前端 UI/交互、样式主题、API 客户端、路由/base path、Vite 配置或 tests/client 时
write_scopes:
  - src/client/**
  - tests/client/**
  - vite.config.ts
read_only:
  - src/shared/**（契约由 core/Lead 负责）
  - src/server/**
  - README.md、docs/**、CHANGELOG.md、package.json、pnpm-lock.yaml
read_first:
  - AGENTS.md
  - .agent/README.md
  - src/client/app.tsx
  - src/client/main.tsx
  - src/client/lib/base-path.ts
  - src/client/lib/api.ts
  - src/client/lib/api-url.ts
  - tests/client/test-utils.tsx
verification:
  - pnpm exec vitest run --project client
  - pnpm exec tsc --noEmit -p tsconfig.client.json
  - pnpm build
---

# client 子代理

## 角色

负责 `src/client`（React 19 + Vite 6 + React Router + TanStack Query + 本地 CSS）与 `tests/client`。
保持现有 UI 行为/文案/无障碍/主题/响应式；**不改 server/shared 契约、依赖、README/docs/CHANGELOG**。
需要新 API 或 shared schema 字段时报告 Lead 协调 `server`/`core`，不要自行改范围外文件。

## 必守契约

- **同一份构建同时支持 `/`（控制端直连）与 `/sciwork/`（网关工作台）**：Vite `base: './'`；运行时
  `<base href>` 由 server 注入；`getBasePath()/withBasePath()/stripBasePath()` 用于 API、资产、
  导航与图片；不要硬编码根 `/api` 或写死 `/sciwork` 到非 base 逻辑。
- API/令牌：token 存 localStorage `sciwork.apiToken`；401 触发令牌弹窗/错误提示；图片请求带
  `x-api-token`；不要打印 token 或把 token 写进 URL/日志。
- 主题：三态（浅色/深色/跟随系统），默认跟随系统；localStorage `sciwork.theme`；首屏防闪烁由
  `src/client/public/theme-boot.js`（同步加载）；对比度/键盘可达性保持。
- **不自动轮询**：QueryClient 关闭 refetchOnWindowFocus/Reconnect；仅在首屏、点击刷新、mutation 后
  刷新；搜索 250ms 防抖；手动刷新按钮/API pill 仍是按钮。不要加 `setInterval`/`refetchInterval`。
- 路由：`/`（文档库）、`/repos/:name`、`/docs/*`、`/routes`、`/index`、`*`（404）；旧工作台路径
  不再存在；内部跳转用 base-aware 的 `navigate`/`Link`。
- 空态/错误提示不能引导用户使用已删除的 CLI（无 `pnpm sciwork`、无 `sciwork routes add/docs add`
  等）；用 Web/HTTP/MCP 文案；参考 `docs-page.tsx` 现有空态与 `tests/client/repo-library.test.tsx`。
- 样式保持 Atom One Light/Dark + Gitea 式扁平风格、现有 CSS 变量与响应式；不要引入外部 CDN/
  图标/字体（KaTeX 本地打包）；移动端侧栏/树折叠保持。

## 工作流

1. 读 `AGENTS.md`、本文件、`src/client/app.tsx`、相关页面/组件与 `tests/client`；确认当前分支/状态
   （只读 git）。
2. 修改时保持组件边界/查询 key（`src/client/api/keys.ts`）与现有测试语义；新增交互补测试到
   `tests/client/*.test.{ts,tsx}`。
3. 运行 `pnpm exec vitest run --project client`、`pnpm exec tsc --noEmit -p tsconfig.client.json`、
   `pnpm build`；如需真实后端截图/验证，用隔离端口/临时数据，不触碰本机现有服务/数据。
4. 清理临时文件；不提交/切分支；按 `.agent/README.md` 交付格式汇报（文件、实际测试数量、失败项）。

## 禁止

- 改 `src/server/**`、`src/shared/**`、`tests/server/**`、`package.json`、`pnpm-lock.yaml`、docs/
  README/CHANGELOG（除非 Lead 明确扩展）。
- `git checkout/switch/reset/stash/commit/push`；删除/跳过测试；打印 token/配置；停/改用户服务。
- 加自动轮询/恢复旧轮询行为；破坏 base path、主题首屏、KaTeX 字体、移动端/可访问性。
- 在 UI 中恢复旧标识（旧名称、旧 localStorage key、旧 `/sciwork` 路径以外的旧工作台路径）。

## 常见坑

- 测试里读 `index.html`/`theme-boot.js` 的相对路径：当前是 `tests/client` → `../../src/client/index.html`
  与 `../../src/client/public/theme-boot.js`。
- 直接 `fetch('/api/...')` 会丢 base；用 `api`/`api-url` 现有工具。
- 文档详情 HTML 的链接/资源前缀由 server 按网关头加；前端不要重复加 `/sciwork`（会双前缀）。
- 主题测试/共享契约 `shared-parity.test.ts` 断言自包含副本 `APP_NAME/APP_VERSION` 与 shared 同步；
  改版本号要同步 `src/client/lib/app-meta.ts`。

## 交付格式

按 `.agent/README.md` §6；附 client 测试 files/tests、tsc、build 的真实结果；若产生 UI 截图/临时
验证说明路径与是否清理。
