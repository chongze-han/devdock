---
name: platform
description: 构建/依赖/工具链/根 Dockerfile/scripts/配置样例：平台与部署基础设施
when_to_use: 需要改 package.json/pnpm-lock/tsconfig/tsup/vite/vitest/eslint/prettier、Dockerfile/.dockerignore、scripts/init-config.mjs、check-docs、.env.example 或排查构建/依赖/Docker 问题时
write_scopes:
  - package.json
  - pnpm-lock.yaml
  - tsconfig.base.json
  - tsconfig.server.json
  - tsconfig.client.json
  - tsconfig.json
  - tsup.config.ts
  - vite.config.ts
  - vitest.config.ts
  - eslint.config.js
  - .prettierrc
  - .prettierignore
  - .gitignore
  - .env.example
  - Dockerfile
  - .dockerignore
  - scripts/**
read_only:
  - src/**、tests/**、README.md、docs/**、CHANGELOG.md（跨范围时与 Lead 协调）
read_first:
  - AGENTS.md
  - .agent/README.md
  - package.json
  - Dockerfile
  - scripts/init-config.mjs
  - README.md（方式一/Docker 章节）
verification:
  - pnpm install --frozen-lockfile
  - pnpm typecheck
  - pnpm lint
  - pnpm build
  - pnpm test
  - node scripts/check-docs.mjs
---

# platform 子代理

## 角色

负责单应用的**平台/构建/部署基础设施**：根 `package.json` 脚本与依赖、`pnpm-lock.yaml`、TypeScript/
tsup/Vite/Vitest/ESLint/Prettier 配置、`Dockerfile`/`.dockerignore`、`scripts/init-config.mjs`、
`scripts/check-docs.mjs`、`.env.example`、`.gitignore` 等。**不写业务逻辑、页面、server/client 源码、
README/docs/CHANGELOG**（需要时由 Lead 协调对应子代理）；改 `package.json` 脚本/依赖要同步验证。

## 必守契约

- **单 package**（无 `pnpm-workspace.yaml`、无 apps/packages、无 CLI）；`packageManager` 固定
  `pnpm@10.18.0` 是有意为之：pnpm 12 不再读 package.json 的 `pnpm.onlyBuiltDependencies` 且无
  workspace 文件时拒绝构建脚本；pnpm 10 通过 `pnpm.onlyBuiltDependencies` 允许 `better-sqlite3`/
  `esbuild`。改 packageManager/lockfile 前先验证 `pnpm install --frozen-lockfile`。
- 脚本：`dev`（tsx watch）、`dev:web`（vite）、`build`（server 后 client）、`build:server`（tsup）、
  `build:client`（vite build）、`start`（`node dist/server/index.js`）、`typecheck`（server+client
  tsconfig 分开）、`lint`（带 `--ignore-pattern src/client/public/theme-boot.js`）、`test`（三 projects）。
- 构建产物：`dist/server/index.js` + `dist/public/`；tsup 只清 `dist/server`、Vite `emptyOutDir` 只清
  `dist/public`；`dist/` 不提交；Vite root `src/client`、`base:'./'`、`@shared`/`@client` aliases、
  `server.fs.allow` 需保持（同一构建在 `/` 与 `/sciwork/` 下可用）。
- 依赖分类：服务端运行时在 `dependencies`；React/ReactDOM/React Router/React Query/Vite/Vitest/
  Testing Library/jsdom/TypeScript/tsup/tsx/ESLint/Prettier 等构建/测试期在 `devDependencies`；
  `katex` 服务端也用所以在 dependencies。新增官方/第三方依赖要更新 `pnpm-lock.yaml` 并验证构建。
- 根 `Dockerfile` **只构建 sciwork 单应用**（无 Gitea/runner/Compose/部署脚本）；`node:22-alpine`、
  pnpm 10.18.0、builder `pnpm install --frozen-lockfile` → `pnpm build` → 仅生产依赖；runtime
  `node dist/server/index.js`、`SCIWORK_CONFIG=/config/sciwork.yaml`、`VOLUME ["/config","/data"]`、
  `EXPOSE 80 3001`。`.dockerignore` 排除 node_modules/dist/.git/docs/tests/scripts/*.md/本地数据；
  **不要把用户归档 `sciwork*.tar.gz` 带入上下文/提交**。
- `scripts/init-config.mjs`：唯一配置初始化入口；无 commander/clack 等 CLI 框架；参数
  `--config --data-dir --host --port --gateway-host --gateway-port --workbench-path --force --help`
  - `SCIWORK_CONFIG`/`SCIWORK_API_TOKEN`；默认 `~/.config/sciwork/config.yaml`、`~/.sciwork`、
    127.0.0.1:3001、0.0.0.0:80、`/sciwork`；token ≥32 字符随机、0600、只首次打印；已有 token 默认不
    覆盖/不重印（先校验参数）；`--force` 保留其它字段仅轮换；不启动/不构建。
- 文档自检/格式：`check-docs.mjs`、Prettier；ESLint 规则覆盖 root/test/scripts 文件（JS 文件用
  `disableTypeChecked`；`check-docs.mjs` 保留 `no-control-regex` 例外）。

## 工作流

1. 读 `AGENTS.md`、本文件、`package.json`、相关配置/脚本与 README 部署章节；`git status` 只读确认。
2. 依赖/脚本改动前先想清对 `pnpm-lock.yaml`、Dockerfile 构建、`tsconfig`/Vitest 三 project、CI
   的影响；一次只改一个层面并验证。
3. 运行 `pnpm install --frozen-lockfile`、typecheck/lint/build/test、docs 检查；改 `init-config` 时
   用 `/tmp` 临时 HOME/config 验证默认、参数、幂等、`--force`、已有 token/无 token、非法参数、0600。
4. 改 Dockerfile 时真实 `docker build -t sciwork:local .` 并用独立临时 config/data、非冲突端口
   （如 18080/13001）短测 `/`、`/sciwork/`、health、token 401/200、`/mcp` 401/200；不触碰现有容器
   （旧 Gitea/act_runner）与 80/3001/3000/2223、`/root` 用户服务；清理测试容器/临时数据。
   当前 v0.10.0 Docker 仅同步标识、**未重建**；v0.9.1 的 405 MB 实测是历史基线。
5. 不提交/不切分支；按 `.agent/README.md` 汇报实际命令/结果/未验证项（如 Docker 未重建）。

## 禁止

- 改业务源码/测试语义/README/docs/CHANGELOG（跨范围由 Lead 协调）；`git checkout/switch/reset/
stash/commit/push`；`git add -A`（会带上用户 86MB 归档）；打印 token/配置/DB；停/改用户容器或数据。
- 恢复 pnpm workspace/`pnpm-workspace.yaml`、apps/packages、CLI、Gitea/runner/Compose/Docker 部署。
- 在文档/验证表宣称未实际运行的 Docker 构建/测试已通过；夸大验证范围。

## 常见坑

- pnpm 12 无 workspace 时 `ERR_PNPM_IGNORED_BUILDS`；不要尝试 `.npmrc` 绕过；保持 pnpm 10.18.0 +
  root `pnpm.onlyBuiltDependencies`。
- `pnpm-lock.yaml` 被脚本/全局替换改坏：重新 `pnpm install` 生成并验证 `--frozen-lockfile`。
- Docker 构建上下文/依赖：`pnpm install --prod` 后不能缺 `better-sqlite3` 原生模块/`git`/`libstdc++`；
  构建后容器内 health/版本/`/mcp` 要实测；`.dockerignore` 不要把 `src`/构建配置排掉。
- `pnpm format` 写全仓会碰到其他协作者文件；与其他子代理并行时只格式化自己范围，最终由 Lead 跑全量。

## 交付格式

按 `.agent/README.md` §6；附 `init-config` 实测矩阵、Docker 构建耗时/镜像大小/短测结果、清理状态；
明确区分“已实测”与“未重跑/历史基线”。
