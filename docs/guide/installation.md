# 安装与快速开始

> 适用于 devdock 0.6.x。下一步可读 [配置参考](./configuration.md)；遇到问题看 [故障排查](./troubleshooting.md)。

devdock 是一个**本地优先**的文档坞：GitHub / Gitea 仓库文档库、中文全文搜索、文档仓库管理与通用动态反向代理。它在本机以单个 Node.js 进程运行，**不需要 Docker**（v0.3.0 起已移除 Docker/Gitea/runner 编排）；v0.4.0 起文档来源仅支持 GitHub / Gitea 仓库（不再索引本地 Markdown 目录，也没有 `docs.roots`/`docs.watch`）。

## 1. 前置条件

| 依赖        | 要求                               | 说明                                                                                                                            |
| ----------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Node.js     | **≥ 20，推荐 22 LTS**              | 仓库 `engines.node` 为 `>=20`；tsup 目标 `node20`。请使用 WSL/Linux/macOS 的 Node，不要与 Windows 侧 Node 混跑                  |
| pnpm        | **≥ 9**（仓库锁定 `pnpm@12.30.1`） | 根 `package.json` 的 `packageManager` 为 `pnpm@12.30.1`；建议 corepack 或安装同版本                                             |
| git（可选） | 建议 ≥ 2.25                        | 仅 `docs add` / `docs sync` 由**服务端**克隆/同步 GitHub/Gitea 仓库时需要；缺失只会在 `doctor` 中警告，不影响文档浏览/搜索/代理 |
| 浏览器      | 现代浏览器                         | 访问 `http://localhost:3001`                                                                                                    |

- **不需要 Docker**。devdock 不部署/管理 Gitea、act_runner、Postgres 或任何容器；Gitea 等请自行部署/托管，用通用 `routes add` 或 `docs add` 接入。
- **WSL2（Windows 推荐）**：在 WSL 里装 Node/pnpm（git 按需），命令都在 WSL shell 中执行；Windows 只用浏览器访问。
- **Linux**：原生支持；后台服务用 `pnpm devdock serve --daemon`（不提供 systemd 单元/开机自启）。
- **macOS**：Homebrew Node 22 即可。
- **Windows 原生**：Node/pnpm 可在 PowerShell 运行，但仓库脚本/文档按 POSIX 编写，推荐统一用 WSL；不要用 Windows Node 跑 WSL 里的项目。
- 若 `better-sqlite3` 没有匹配的预编译二进制，`pnpm install` 会走源码编译，需要 `python3`、`make`、`g++`（Linux/WSL 可用 `sudo apt-get install -y python3 make g++`）。
- 参考开发环境（仅参考）：WSL2 + Node 26.15.1、pnpm 12.30.1；以 `node -v`、`pnpm -v` 为准。推荐基线仍是 Node 22 LTS + pnpm 12。

### 1.1 检查环境

```bash
node -v          # >= v20；推荐 v22.x
pnpm -v          # >= 9；仓库使用 12.30.1
git --version    # 可选；仅 docs add/sync（服务端克隆）需要
```

## 2. 三步快速开始

在仓库根目录执行（Linux/WSL/macOS shell）：

```bash
# ① 安装依赖（安装 better-sqlite3 等原生模块；首次可能需编译）
pnpm install

# ② 初始化：写配置 → 初始化 DB → 可选构建 Web → 启动控制台/网关
#    交互向导（推荐先看一遍提示）；脚本/CI 可用 --yes
pnpm devdock init

# ③ 打开控制台
#    http://localhost:3001
```

`pnpm devdock init` 做什么（v0.6.1，无 Docker）：

1. 检查 Node.js ≥ 20；git 可用性只做提示（缺失不阻塞，服务端 `docs add/sync` 才需要）；
2. 交互向导：数据目录（默认 `~/.devdock`）→ 控制台/网关端口（默认 3001/8080；冲突时建议空闲端口，已运行的本项目服务沿用）→ 是否启动服务（默认是）；**不再询问/创建本地文档目录**；
3. `--yes` 使用默认答案（`dataDir=$DEVDOCK_DATA_DIR` 或 `~/.devdock`、端口 3001/8080、`start=true`），非交互执行；非 TTY 环境不带 `--yes` 会报错（退出码 2）；
4. 以 0600 写入 `~/.config/devdock/config.yaml`（`version` / `dataDir` / `docs{ignore,maxFileBytes}` / `server` / `gateway` / `security`；**不写 docs.roots / docs.watch / gitea / runner / 管理员 / token**）；
5. 初始化 SQLite；若 `apps/web/dist/index.html` 缺失，自动尝试 `pnpm --filter @devdock/web build`（失败只警告；`DEVDOCK_SKIP_WEB_BUILD=1` 可跳过）；
6. 后台启动 server（`serve --daemon`，默认最多等待健康检查 120 秒；`DEVDOCK_SERVE_TIMEOUT_MS` 可调），等待 `/api/v1/health` 就绪；
7. 打印控制台/网关地址、日志与后续命令，并提示用 Web「添加仓库」或 `devdock docs add <url>` 添加 GitHub / Gitea 文档仓库；
8. 若检测到旧配置中的 `gitea` / `runner` / `docs.roots` / `docs.watch`：提示并忽略，保存后移除；坏配置会 warning 并按全新初始化处理。

常用环境变量：`DEVDOCK_DATA_DIR`、`DEVDOCK_HOST`/`DEVDOCK_PORT`、`DEVDOCK_GATEWAY_HOST`/`DEVDOCK_GATEWAY_PORT`、`DEVDOCK_API_TOKEN`、`DEVDOCK_CONFIG`、`DEVDOCK_SERVE_TIMEOUT_MS`、`DEVDOCK_SERVER_MODE`、`DEVDOCK_SKIP_WEB_BUILD`、`DEVDOCK_DEBUG`、`DEVDOCK_NO_OPEN`。`DEVDOCK_GITEA_*`、`DEVDOCK_COMPOSE_PROJECT` 仍忽略。

> 失败时：预检（非法端口、非 TTY 无 `--yes` 等）不会写文件；若在写配置之后的 Web 构建或 daemon 启动阶段失败，`config.yaml`、DB 与可能已启动的 daemon 会保留，CLI 会打印清理提示；修复后重跑 `init --yes` 是幂等的。

### 2.1 添加第一个文档仓库

v0.4.0 初始文档库是**空的**（不再索引本地目录）；`docs/sample` 只是示例文件。需启动服务后通过 Web「添加仓库」或 CLI 添加 GitHub / Gitea 仓库：

```bash
# 确保后台服务已运行（init 默认已启动；否则 pnpm devdock serve --daemon）
# 发现候选 docs 文件夹（只读）
pnpm devdock docs discover https://github.com/owner/repo

# 添加（省略 --path 自动选唯一/推荐 docs；多候选会列候选并要 --path）
pnpm devdock docs add https://github.com/owner/repo --path docs

# cr-research 风格：一个仓库多个子项目 docs 可分别成卡
pnpm devdock docs add https://github.com/owner/cr-research --path CR-2026-001/docs

# 示例库：本仓库的 docs/sample 作为一个仓库文件夹导入（url 换成你的仓库地址）
pnpm devdock docs add https://github.com/chongze-han/devdock --path docs/sample

# 查看仓库与状态
pnpm devdock docs list
pnpm devdock status
```

> **一卡 = 一个「仓库 + 所选文件夹」**：同一仓库换 folder 再 `docs add` 会生成另一张卡；卡片保留 docs 根内任意深度文件夹树（`folders`/`rootDocs`）；Web 首页默认卡片，仓库详情左侧为文件夹树。

> 所有 `docs` 命令都是控制 API 客户端：服务未运行时约 0.9s 预检后提示先 `serve --daemon`，rc=1，不写配置/不碰 DB。

### 2.2 验证首次启动

```bash
# 控制 API 健康检查（免 token）
curl -s http://127.0.0.1:3001/api/v1/health
# → {"status":"ok","name":"devdock","version":"0.6.1",...}

# 文档/仓库统计（初始 totalDocs=0；添加仓库后 >0）
curl -s http://127.0.0.1:3001/api/v1/docs/stats
curl -s http://127.0.0.1:3001/api/v1/docs/repos

# 代理路由
curl -s http://127.0.0.1:3001/api/v1/proxy/routes
pnpm devdock status
```

浏览器打开 `http://localhost:3001`：

- `/` 文档库：首次为空；通过「添加仓库」输入 GitHub / Gitea 仓库 URL 并选择候选文件夹（或手动输入 folder、或让服务端自动选择），或使用上面的 `docs add`；成功后会显示仓库卡片（一仓库+文件夹一卡）与文档；搜索框非空才显示文档级结果；
- `/repos/:name`：仓库详情（文件夹树、计数、最近同步、同步错误、同步/移除）；
- `/docs/...`：文档正文、TOC、图片与相对链接；
- `/routes`：代理路由管理；`/index`：索引状态与重建；
- Web 顶栏右侧三段控件：**浅色 / 深色 / 系统**（**不显示“主题”文字**；无障碍组名仍为“主题模式”；默认跟随系统，偏好保存在本机浏览器 `localStorage`；详见 [主题切换 / 深色模式不生效](./troubleshooting.md#主题切换--深色模式不生效)）。v0.6.0 采用 Atom One Light / One Dark 配色与 Gitea 式简洁平面风格（无外部字体/图标）。
- 文档中的 `$...$` / `$$...$$` 由 KaTeX 渲染为 HTML + MathML（样式与字体随 Web 本地打包，无需外网/CDN）；示例见 [凸优化笔记.md](../sample/course/graduate/凸优化笔记.md)（导入 `docs/sample` 后）。
- **v0.6.1 起 Web 不自动轮询**：页面数据只在首次加载或点击刷新时更新——`/`「刷新仓库」、`/index`「刷新统计」、`/routes`「刷新」、顶栏 API 状态 pill 可点击；搜索 250ms 防抖与操作后刷新保留；服务端健康探测仍按 `intervalMs` 运行。

如果 `/` 返回 404 JSON「Web 前端尚未构建」：说明 `apps/web/dist` 不存在——执行 `pnpm build`（或 `pnpm --filter @devdock/web build`）后重启/刷新；`init` 通常已自动构建，设置过 `DEVDOCK_SKIP_WEB_BUILD=1` 或构建失败时需手动补。详见 [故障排查](./troubleshooting.md#web-未构建--页面异常)。

### 2.3 停止、重启与查看日志

```bash
pnpm devdock status              # 控制 API / 文档 / 仓库 / 路由 / 配置状态
pnpm devdock serve --stop        # 停止 init 启动的后台 server（前台 serve 也写 pid，可被 stop）
pnpm devdock serve --daemon      # 再次后台启动；若已在运行则直接提示并成功返回
tail -n 100 ~/.devdock/logs/server.log   # 服务端日志（daemon 模式）
```

- 前台运行用 `pnpm devdock serve`，`Ctrl+C` 优雅退出；
- `serve --stop` 只停由 pid 文件管理的 server，不影响数据与配置；也可以 `kill $(cat ~/.devdock/devdock.pid)`；
- 没有 `up/down/restart/logs`、`index --watch` 这些命令/选项；旧 Docker 容器请自行管理。

## 3. 手工最小配置（不使用 init）

```yaml
# ~/.config/devdock/config.yaml
version: 1
dataDir: ~/.devdock
docs:
  ignore: ['.git', '.obsidian', '.trash', 'node_modules', 'dist', 'coverage']
  maxFileBytes: 2097152
```

```bash
mkdir -p ~/.config/devdock
# 写入上面的配置（docs 下没有 roots/watch）
chmod 600 ~/.config/devdock/config.yaml
pnpm devdock serve --daemon      # 或前台 pnpm devdock serve
pnpm devdock docs add https://github.com/owner/repo --path docs
```

完整字段见 [配置参考](./configuration.md)。`pnpm devdock doctor` 可只读检查 Node/配置/数据目录/SQLite/git/Web 资源/服务端入口/控制 API，git 缺失只警告。

## 4. 开发模式

```bash
# 终端 A：后端源码热重载（需要已有 config.yaml，或先 init/serve --stop 释放 3001）
pnpm dev:server

# 终端 B：Vite 开发服务器 http://localhost:5173（/api 代理到 127.0.0.1:3001）
pnpm dev:web
```

- `pnpm dev:web` 使用 5173 端口；默认 CORS 允许 `http://localhost:5173` 与 `http://127.0.0.1:5173`；
- `pnpm dev:server` 是 `tsx watch apps/server/src/server.ts`，不构建 Web；浏览器打开 5173 时需要 3001 上的 API 在运行；
- 如果 `serve --daemon` 已经占用了 3001，就不要同时跑 `dev:server`；可先 `pnpm devdock serve --stop`；
- 生产式构建与本地运行：`pnpm build` 后由 server 托管 `apps/web/dist`。

## 5. 卸载与重置

devdock 不需要全局安装，没有系统服务/注册表项。重置时：

```bash
pnpm devdock serve --stop         # 停止后台 server
rm -rf ~/.devdock                 # 删除 DB、日志、pid、repos/ 检出目录（确认不再需要；会丢索引/仓库副本）
rm -f ~/.config/devdock/config.yaml
```

> 删除前请确认路径；`~/.devdock` 与 `~/.config/devdock` 不是你的上游仓库（上游在 GitHub/Gitea；本地 `repos/` 只是检出副本）。不需要删除仓库里的 `docs/sample`。旧的 Docker 容器/卷（如 v0.2.x 的 Gitea 数据）不在 devdock 清理范围，请自行用 Docker 命令备份/处理。若使用自定义 `--config` 或 `DEVDOCK_CONFIG`，请按实际路径清理。

## 6. Windows / WSL 路径注意事项

- **推荐在 WSL 里完成全部操作**：安装 Node/pnpm 到 WSL 的 Linux 家目录；Windows 侧只负责打开浏览器 `http://localhost:3001`；
- 仓库在 `/mnt/c/Users/<you>/...` 这类 Windows 挂载路径时 WSL 可以读写；但 `/mnt/c` 上 git 克隆/大量小文件 IO 可能较慢；如果 `docs add/sync` 很慢，优先把 devdock 仓库与 dataDir 放到 WSL 原生文件系统（如 `~/devdock`、`~/.devdock`）；
- 配置中的路径要用 **WSL 视角**：`/mnt/c/...`，而不是 `C:\...`；`~` 是 WSL 用户的家目录；
- 不要用 Windows 侧 Node 运行 devdock、再在 WSL 里运行索引/服务：路径与原生模块（better-sqlite3）会不匹配；统一用 WSL Node；
- 行尾建议 LF；`docs/sample` 中的 Markdown 是 UTF-8（含中文文件名与内容），不要保存成 GBK；
- 浏览器访问 `http://localhost:3001` 即可；若自定义 `*.localhost` 路由不解析，在 Windows hosts 文件加 `127.0.0.1 app.localhost`，或改用无 host 的 `/prefix` 路由；
- v0.4.0 没有本地文档文件监听；更新文档请通过 Web/CLI `docs sync`（或重新 `docs add`），不存在 `/mnt/c` inotify 问题。

## 7. 下一步

- 了解所有配置项：[配置参考](./configuration.md)
- 导入 GitHub / Gitea 文档仓库：[GitHub / Gitea 文档导入](./docs-import.md)
- 配置通用代理路由：[反向代理与路由](./proxy.md)
- 使用搜索与写文档：[文档库、索引与搜索](./search.md)
- 从 v0.2/v0.3 升级：[配置参考 §7](./configuration.md#7-从旧版升级到-v040)
- 出现问题时：[故障排查](./troubleshooting.md)
- 回到 [README](../../README.md)
