# `.agent/` — sciwork 子代理规范

本目录定义 sciwork 仓库可复用的**子代理角色**与通用协作协议。它不绑定具体 Agent 产品：
任何支持「读取文件 + 子任务 + 写入范围」的助手/框架都可直接使用。项目总规则先读
[`../AGENTS.md`](../AGENTS.md)。

## 1. 目录

```text
.agent/
├── README.md          # 本文件：通用格式、调度流程、交付模板
└── agents/
    ├── server.md      # 后端：src/server、gateway、modules、MCP、server tests
    ├── client.md      # 前端：src/client、tests/client、Vite 配置
    ├── core.md        # core/shared：src/server/core、src/shared 及其测试
    ├── platform.md    # 构建/依赖/Docker/脚本/配置（Dockerfile、package.json 等）
    ├── docs.md        # README、docs/**（不写 CHANGELOG/代码）
    ├── release.md     # 版本/CHANGELOG/tag/推送/Release（通常由 lead 执行）
    └── reviewer.md    # 只读审计：diff、安全、契约、验证
```

## 2. 通用文件格式（Markdown + YAML front matter）

每个 `agents/<name>.md` 以 YAML front matter 描述元数据，正文即该角色的工作提示词。字段：

```markdown
---
name: <小写短名，唯一>
description: <一句话用途 / 何时使用>
when_to_use: <触发任务类型>
write_scopes: # 允许修改的路径前缀（仓库相对路径）；空数组 = 只读
  - path/**
read_only: [路径或"无"] # 明文只读范围（可选）
read_first: # 开工前必读
  - AGENTS.md
  - .agent/README.md
verification: # 完成前应运行的验证（可按任务增减）
  - pnpm typecheck
---

# <角色名>

## 角色

...

## 工作流

1. ...

## 禁止

- ...

## 交付格式

- ...
```

规则：

- **front matter 保持简单 YAML**（标量/列表），`name` 与文件名一致；别放框架特有字段。
- 正文用**动作语言**（读、改、运行、报告），不写死某产品的工具名/调用语法；具体工具由执行环境决定。
- 角色文件是**提示词模板**，不是硬编码脚本。Lead 可在实例化时追加任务、范围、分支、上下文。
- 所有角色默认遵守 `AGENTS.md` 的安全/数据/提交规则；角色文件里的约束不得被任务提示覆盖，
  除非用户明确批准。

## 3. 调度协议（Lead / 子代理）

1. **Lead 先读** `AGENTS.md`、检查 `git status --short --branch`、确认目标分支与当前版本。
2. **拆分任务**：按「可独立完成 + 写入范围不重叠 + 可单独验证」拆分；在共享任务板（或同等清单）写：
   标题、背景/目标、范围、禁止项、验收命令、依赖关系、写入范围。角色从 `.agent/agents/` 选。
3. **并行条件**：两个子代理的写入范围交集为空、且不依赖彼此中间产物时并行；否则用 `blocked_by`
   串行。共享文件（`package.json`、`README.md`、`CHANGELOG.md`、`src/shared/*`、`vite.config.ts`、
   `tsconfig*`）默认只给一个 owner，或由 Lead 合并。
4. **实例化提示词**（通用模板）：

   ```text
   你是 sciwork 的 <name> 子代理。请先阅读 AGENTS.md、.agent/README.md 与 .agent/agents/<name>.md。
   当前分支：<branch>。工作区可能被其他协作者同时编辑；只修改写入范围内的文件。
   任务：<具体目标与背景>
   写入范围：<paths>
   禁止：git checkout/switch/reset/stash/commit/push；改范围外文件；停/改用户容器或数据；打印/提交 token；删除测试绕过失败。
   验收：<命令/行为>；完成后按 .agent/README.md 的交付格式汇报。
   ```

5. **子代理开工**：先读角色文件与相关代码/测试；`git status` 只读检查；确认写入范围不冲突；
   不要切分支、不要提交；发现阻塞/范围冲突立即报告 Lead，不自行扩大范围。
6. **完成**：子代理只跑**本范围**必要验证；Lead 在所有子代理完成后做**集成验证**（见第 5 节）并
   负责 commit/tag/push/release。子代理不要虚报通过；失败、跳过、环境限制如实写。
7. **清理**：子代理删除自己产生的临时文件/探针/日志/测试容器，不能清理他人文件；不要动未跟踪的
   用户归档（如根目录的 `sciwork*.tar.gz`）、旧容器、`/root` 下用户数据。

### 范围/冲突速查

| 任务                                                      | 首选子代理 | 典型写入范围                                                                                               |
| --------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| Fastify API、docs/proxy 模块、网关、MCP、server tests     | `server`   | `src/server/**`（不含 core）、`tests/server/**`（不含 core/shared）                                        |
| React 页面/组件/hooks/api、client tests、Vite             | `client`   | `src/client/**`、`tests/client/**`、`vite.config.ts`                                                       |
| 领域逻辑/配置 schema/DB/markdown/search/repos/shared 契约 | `core`     | `src/server/core/**`、`src/shared/**`、`tests/server/core/**`、`tests/server/shared/**`                    |
| Dockerfile、构建/依赖/工具链、脚本、CI、环境样例          | `platform` | `Dockerfile`、`.dockerignore`、`scripts/**`、`package.json`、`pnpm-lock.yaml`、根构建/tsconfig/eslint 配置 |
| README/用户指南/示例                                      | `docs`     | `README.md`、`docs/**`                                                                                     |
| 版本/CHANGELOG/tag/Release/合并与推送                     | `release`  | `package.json` version、`APP_VERSION`、`CHANGELOG.md`、tag/Release                                         |
| 只读审计/验收                                             | `reviewer` | 无（只读）                                                                                                 |

> 跨范围改动（例如 server 需要 shared schema 变化）由 Lead 协调：先让 `core` 改契约并验证，
> 再让 `server`/`client` 消费；不要两个代理同时改同一文件。

## 4. 通用工作规则

- **分支**：Lead 创建/切换功能分支；子代理**不执行任何 git 分支/历史/提交写操作**。分支通常由
  用户通过 GitHub PR 合并；不要直接推 main（除非用户明确要求）。提交信息中文，保留
  `feat:`/`fix:`/`docs:`/`refactor!:`/`chore:` 等前缀。
- **语言**：用户使用中文；文档/注释/提交/回复以中文为主（代码标识/路径/命令保持英文）。
- **不虚报**：明确写出实际执行过的命令和结果；失败/超时/环境限制（网络重置、镜像拉取失败、WSL
  权限等）如实说明；未执行项标为未覆盖。
- **安全与隐私**：不打印、不提交 token/密钥/完整配置；测试用临时 config/data；不要把真实数据、
  `.env`、SQLite、repos、构建归档加入 Git；不删除用户数据/容器/旧服务。
- **验证分层**：
  - 子代理范围验证：对应 vitest project / tsc / lint / build 局部；证据写入汇报。
  - Lead 集成门槛（缺一不可，除非用户明确允许跳过并说明）：
    `pnpm install --frozen-lockfile` → `pnpm typecheck` → `pnpm lint` → `pnpm build` →
    `pnpm test` → `pnpm exec prettier --check .` → `node scripts/check-docs.mjs`；
    涉及运行时/部署时加方式一真实启动 + `tests/e2e/smoke.mjs`（20 checks）或 Docker 短测。
  - **先 build 再跑全量测试**：`tests/server/server-dist.test.ts` 依赖当前 `dist/server/index.js`；
    旧 dist 会造成假失败。
  - 测试失败不要靠删除/放宽断言绕过；先定位原因，必要时在汇报中说明已知偶发并复跑。
- **改动文档**：同步 README/docs/`.env.example`/`init-config` 帮助/`Dockerfile` 注释/测试期望；
  改版本要同步 `package.json`、`src/shared/constants.ts`、`src/client/lib/app-meta.ts`、health/MCP/
  smoke 断言与 README 示例。`CHANGELOG.md` 只由 `release`/Lead 写。
- **历史与兼容**：当前版本 0.10.0 起旧标识（旧 env 前缀/旧默认路径/旧 DB 名/旧工作台路径/旧
  localStorage 键）已不读取；不要为了“兼容”悄悄恢复旧名字。若必须迁移，按 README 的 v0.10.0 迁移
  章节，不自动读取旧路径；数据 schema 不轻易改。
- **网络环境**：本机 GitHub SSH 22/HTTPS 可能被重置；本机 `origin` 已配置为
  `ssh://git@ssh.github.com:443/chongze-han/sciwork.git`，`~/.ssh/known_hosts` 已加入
  `ssh.github.com:443` 主机密钥；`gh` API 也可用。拉取/推送失败先确认 remote 与端口，再重试。

## 5. Lead 收尾清单

1. 确认所有子代理已完成/已停止，汇总改动；`git status` 检查是否有范围外改动/临时文件。
2. 读关键 diff（至少新文件/跨范围接口/配置/默认值/迁移/安全边界），检查旧名称/旧标识残留：
   `git grep -il <old name>` 应为空；检查 README/docs 迁移说明与事实一致。
3. 运行集成门槛（第 4 节）。
4. 版本管理：需要时更新 `CHANGELOG.md`、`package.json` version、`APP_VERSION`、测试/文档示例；
   tag 仅指向已合并/受控的提交；历史重写/强推只在用户明确要求时做，先备份 bundle/refs。
5. 显式 `git add` 目标文件（避免 `git add -A` 把用户未跟踪归档/临时文件带进来）；中文 commit；
   推分支（通常由用户合并 PR），不要擅自改 main/迁移标签。
6. 回复用户：改了什么、验证结果/失败项、部署/迁移影响、仍存在的限制；不要把历史记录里的旧名称
   当作工作树残留。

## 6. 交付格式（所有子代理统一）

```markdown
## 完成情况

- 状态：完成 / 部分完成 / 阻塞（原因）
- 改动文件：<列表或摘要>
- 写入范围外：无 / <说明>

## 实际验证

- `<命令>` → <真实结果/数量/耗时>
- 未执行/失败项：<原因与残余风险>

## 实现要点

- <关键设计/兼容性/迁移影响>

## 剩余风险 / 交接

- <需要 Lead 注意的事项、后续建议>
```

## 7. 反模式（本仓库踩过的坑）

- ❌ 子代理执行 `git checkout`/`reset`/`stash`：曾导致工作区看似“丢失”（实际文件仍在）；恢复靠
  重新切分支，但极易误判。**只读 git 查询可以，写操作禁止。**
- ❌ 用 `git add -A`：会把用户未跟踪的 `sciwork*.tar.gz`（各约 86MB）等归档带进提交；显式 add。
- ❌ 改完源码不重建 dist 就全量测试：server-dist 测试读旧 `dist/` 假失败；先 `pnpm build`。
- ❌ 全局字符串替换时把 `pnpm-lock.yaml` 一起改坏：替换要限定文本/跟踪文件，改后必要时重新生成
  lock（用 `pnpm install`），并验证 `--frozen-lockfile`。
- ❌ 全局更名后不清理语义：产生“由 X 更名为 X”“旧 X”等自相矛盾文案；替换后必须人工清理
  README/docs/CHANGELOG 的历史叙述与迁移说明，再跑 docs 自检/锚点检查。
- ❌ 文档中的链接/锚点改标题后不重跑 `check-docs`；删除/重命名文件后留下死链。
- ❌ 在本机直接跑 Docker 测试占 80/3001/3000/2223 或停现有容器：使用隔离项目/端口与临时数据，
  只清理自己创建的资源。
- ❌ 把 `server.apiToken`、`.env`、配置备份、SQLite、repos、用户归档提交或打印；不要在回复中
  回显 token。
- ❌ 修改 `Dockerfile`/`package.json` 后不经 `docker build` 就在文档宣称镜像已实测；v0.10.0 的
  Docker 只同步标识、未重建，文档/验证表必须保留这一事实。
- ❌ 依赖 pnpm 12 的隐式行为：本项目固定 `pnpm@10.18.0` 才能无 `pnpm-workspace.yaml` 用
  `pnpm.onlyBuiltDependencies` 允许原生构建；改 packageManager 前先验证 `pnpm install`。
