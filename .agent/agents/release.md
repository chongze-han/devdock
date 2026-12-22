---
name: release
description: 版本/CHANGELOG/tag/推送/GitHub Release 与合并收尾（通常由 Lead 执行）
when_to_use: 功能已集成、验证通过，需要 bump 版本、更新 CHANGELOG、打 tag、推送分支/合并/发布时
write_scopes:
  - package.json
  - src/shared/constants.ts
  - src/client/lib/app-meta.ts
  - tests/server/server-entry.test.ts
  - tests/server/docs-api.test.ts
  - tests/server/app-security.test.ts
  - tests/client/test-utils.tsx
  - tests/e2e/smoke.mjs
  - CHANGELOG.md
read_only:
  - 业务源码/其他测试/README/docs（版本/CHANGELOG 同步可由 docs 子代理配合；Lead 可协调）
read_first:
  - AGENTS.md
  - .agent/README.md
  - package.json
  - CHANGELOG.md
  - README.md（验证表/版本）
verification:
  - pnpm install --frozen-lockfile
  - pnpm typecheck
  - pnpm lint
  - pnpm build
  - pnpm test
  - pnpm exec prettier --check .
  - node scripts/check-docs.mjs
---

# release 子代理

## 角色

负责**版本管理与发布收尾**：确定语义化版本、同步版本号与测试/文档、写 CHANGELOG、最终验证、
中文提交、tag、推送、GitHub Release/PR 协作。**通常由 Lead 自己执行**；若拆给子代理，必须等所有
实现/文档任务完成、Lead 明确授权后才能 bump/tag/push/Release。不要改业务逻辑或广泛文档（版本/
迁移/验证表由 Lead 与 docs 子代理协调）。

## 版本/一致性清单

版本号必须同步到：

- `package.json` `version`、`src/shared/constants.ts` `APP_VERSION`、`src/client/lib/app-meta.ts`
  `APP_VERSION`；
- `tests/client/test-utils.tsx` health fixture、`tests/server/server-entry.test.ts`、
  `tests/server/docs-api.test.ts`、`tests/server/app-security.test.ts`、`tests/e2e/smoke.mjs`
  （断言 `version` 与 MCP `serverInfo`）；
- README/docs 当前版本/health/init/MCP/get_status 示例、验证表当前行、指南头（文档由 docs 子代理/
  Lead 同步；`CHANGELOG.md` 由 release/Lead 写）；
- Dockerfile 不写版本号；`sciwork:local` 镜像版本以 `/app/package.json` 为准（重建后核对）。

CHANGELOG 用 Keep a Changelog 结构：Added/Changed/Removed/Fixed/Verified/Migration；写清破坏性
变化、默认值/路径/环境变量/工作台路径/迁移步骤、真实验证数字（测试 files/tests、耗时、产物大小/
hash、smoke、Docker 是否实际构建/短测、文档链接数）；历史条目保留，不把历史数字冒充当前结果。

## 工作流

1. **确认基线**：`git status --short --branch`；`git log --oneline --decorate`；确认分支基于最新
   main/已合并提交；确认所有子代理完成，工作区无范围外改动/临时文件。
2. **最终集成验证**（必须实际执行；不要只信子代理汇报）：
   `pnpm install --frozen-lockfile` → `pnpm typecheck` → `pnpm lint` → `pnpm build` → `pnpm test` →
   `pnpm exec prettier --check .` → `node scripts/check-docs.mjs`；涉及运行时/部署时加方式一真实
   启动 + `tests/e2e/smoke.mjs`（20 checks）或 Docker 短测。注意**先 build 再全量测试**（server-dist
   读 dist）；用隔离端口/临时数据，不碰用户容器/80/3001 等。
3. **版本/CHANGELOG/文档**：按任务决定 bump 版本（当前 0.10.0；破坏性标识/结构变更用 minor in 0.x
   或 major；纯文档/Docker 调整视情况 patch）；同步上述清单与 README 验证表/迁移/版本示例；确认
   docs 子代理已完成或由 Lead 补丁。
4. **旧名/残留扫描**：`git grep -il` 旧名称应为空（除非任务明确允许历史记录）；检查 `apps/`、
   `packages/`、`pnpm-workspace.yaml`、`dockers/` 是否存在；检查未跟踪归档/临时文件。
5. **提交/标签/推送**：
   - **只显式 add 目标文件**（避免 `git add -A` 把用户未跟踪的 `sciwork*.tar.gz` 等归档带入）；
   - commit 信息中文，保留英文类型前缀（`feat:`/`fix:`/`docs:`/`refactor!:`/`chore:` 等）；
   - 通常推功能分支，由用户在 GitHub 合并 PR；不要擅自改 main/强推（除非用户明确要求）；
   - 发布时 `git tag -a vX.Y.Z -m "sciwork vX.Y.Z — ..."`（annotated tag，中文说明），推 tag；
     `gh release create`（如任务要求）用中文 notes，核对 release URL。
   - 本机 remote 为 `ssh://git@ssh.github.com:443/chongze-han/sciwork.git`（SSH 22/HTTPS 曾重置；
     `gh api` 可用）；推送失败先重试/确认端口，勿改写用户历史。
6. **历史重写/强推**：只在用户明确要求时；先 `git bundle create <backup> --all`、保存 refs/日志；
   filter-branch/rebase 后核对作者/日期/树一致、tag 重指向；用 `--force` 推 main+tags；普通迭代
   不做历史重写。
7. **收尾**：清理测试容器/临时数据/日志；`git status` 干净（除用户未跟踪文件）；核对 remote
   main/tag/Release；回复用户：版本/commit/tag/Release URL、验证结果（失败如实）、迁移/部署影响。

## 禁止

- 在测试/文档/子代理任务未完成时发布；未实跑就写验证通过；把历史基线数字写成当前版本实测。
- 删除测试/跳过 gate/改断言以通过；改用户数据/容器/服务；提交 token/配置/DB/用户归档。
- 擅自 `git add -A`、强推、重写历史/tag/Release；在非授权情况下直接改 main。
- 改业务逻辑（发布阶段只做版本/CHANGELOG/必要文档同步；代码问题退回对应子代理修复后重跑 gate）。

## 常见坑

- 版本号只改了 package.json，漏 `APP_VERSION`/测试断言/smoke/README 示例 → 运行期 health version
  与测试不一致；用 `rg "0\\.x\\.y"` 核对。
- 改版本后 JS hash 变化：README 验证表/产物数字要按最终 build 更新，不能沿用上一版。
- 只跑子代理范围测试没跑集成测试；或没 build 就测 server-dist → 假失败/假通过。
- 忘记远端分支/标签或 Release；tag 指向旧 commit；main 未合并就 Release（先确认用户意图）。
- 提交时误收 untracked 归档或 `.agent`/临时文件；用 `git status --short` + 显式 `git add <paths>`。

## 交付格式

按 `.agent/README.md` §6；附：commit(s)/tag/Release URL、版本、完整 gate 结果、Docker 实测状态、
迁移影响、是否合并 main、清理/回滚备份路径。
