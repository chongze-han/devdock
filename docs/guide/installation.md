# 安装与快速开始

> 适用于 devdock 0.2.x。下一步可读 [配置参考](./configuration.md)；遇到问题看 [故障排查](./troubleshooting.md)。

devdock 是一个**本地优先**的开发坞：一条命令拉起控制台（文档库 + 搜索 + 管理界面）、动态反向代理网关，以及可选的 Gitea + act_runner。它不需要云服务，也不会把文档或凭据上传到任何地方。

## 1. 前置条件

| 依赖                  | 版本要求                           | 说明                                                                                                                                                   |
| --------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Node.js               | **≥ 20，推荐 22 LTS**              | 仓库 `engines.node` 为 `>=20`；根配置使用 TypeScript 5.9 / Vite 6 等与 Node 20 兼容的版本。请使用 WSL/Linux/macOS 的 Node，不要用 Windows 侧 Node 混跑 |
| pnpm                  | **≥ 9**（仓库锁定 `pnpm@12.30.1`） | 根 `package.json` 的 `packageManager` 为 `pnpm@12.30.1`；建议启用 corepack 或安装同版本，避免 lockfile 格式差异                                        |
| Docker Engine（可选） | 含 **Compose v2**                  | 只有部署 Gitea/Runner 时才需要；`docker info`、`docker compose version` 可用。Docker Desktop（Windows/macOS）或 WSL2 内的 Docker Engine 均可           |
| Docker 权限（可选）   | —                                  | Linux/WSL 下当前用户需在 `docker` 组（或 root）；Docker Desktop 需在设置中启用 WSL Integration                                                         |
| 浏览器                | 现代浏览器                         | 访问 `http://localhost:3001`；`*.localhost` 子域路由在多数浏览器自动解析                                                                               |

支持平台：

- **WSL2（推荐用于 Windows）**：在 WSL 的 Linux 发行版里安装 Node、pnpm 与 Docker（Docker Desktop 的 WSL Integration 或 WSL 内 Docker Engine）；
- **Linux**：直接用发行版或 NodeSource 的 Node 22 + 官方 Docker Engine；
- **macOS**：Homebrew 安装 Node 22 + Docker Desktop / OrbStack；
- **Windows 原生**：可在 PowerShell 中运行 Node/pnpm（Docker Desktop 必需），但脚本与文档默认按 POSIX/WSL 编写；混用 Windows Node 与 WSL Node、或在 `/mnt/c` 与 WSL 家目录之间混用路径容易踩坑，推荐统一在 WSL 里执行。详见 [Windows / WSL 路径注意事项](#windows--wsl-路径注意事项)。

> 参考：本仓库开发与验证环境为 WSL2，当前机器上 Node 26.15.1、pnpm 12.30.1、Docker 29.10.2、Compose 5.8.1 可用（版本会随环境变化，请以 `node -v`、`pnpm -v`、`docker version` 为准）。推荐的运行时基线仍是 Node 22 LTS。

### 1.1 检查环境

```bash
node -v          # >= v20；推荐 v22.x
pnpm -v          # >= 9；仓库使用 12.30.1
docker version   # 可选；确认 Client 与 Server 都有输出
docker compose version
```

如果 Docker 命令报 permission denied，见 [故障排查：Docker socket 权限](./troubleshooting.md#docker-socket-权限)。

## 2. 三步快速开始

在仓库根目录执行（Linux/WSL/macOS shell）：

```bash
# ① 安装依赖（安装 better-sqlite3 等原生模块；首次可能需编译）
pnpm install

# ② 初始化：交互向导（推荐先看一遍提示）；或加 --yes 使用默认答案
pnpm devdock init

# ③ 打开控制台
#    http://localhost:3001
```

> 需要浏览器时可执行 `pnpm devdock open`（`DEVDOCK_NO_OPEN=1` 只打印地址）。Gitea 的地址由 `pnpm devdock init` 结束时打印（默认 `http://localhost:8080/gitea/`）。

`init` 做了什么（成功路径，按实际执行顺序）：

1. 检查 Node、Docker/Compose 环境（Docker 不可用时的行为见 §3）；
2. 选择数据目录（默认 `~/.devdock`）、文档根（默认当前仓库的 `docs/sample`，登记为 `sample`）；
3. 检测端口冲突并建议空闲端口（默认 3001 / 8080 / 3000 / 2222；已在运行的本项目沿用原端口）；
4. 询问是否部署 Gitea / Runner（默认是）；若启用 Runner，询问是否允许 Docker 作业（**交互默认否**，见下）；
5. 生成管理员账号与密码（默认用户名 `devdock`、邮箱 `devdock@devdock.local`，24 位随机强密码——只显示一次）；
6. 选择 Runner 注册 token 方式（默认自动从 Gitea 获取）；
7. 以 0600 写入 `~/.config/devdock/config.yaml`、初始化 SQLite（并确保 `docs.roots` 目录存在）；
8. 按暴露模式（默认 `path`，`/gitea`）启动 Gitea/Runner 容器，确保管理员与 runner token；
9. 创建/校正 `gitea` 代理路由（`prefix=/gitea` + `stripPrefix=true`）；
10. 若 `apps/web/dist/index.html` 缺失则自动构建 Web；后台启动 server（`serve --daemon`）并等待 `/api/v1/health` 就绪；
11. 打印控制台/Gitea 地址与管理员信息，做一次网关连通性验证（失败则非 0 并给出排查提示）。

> **失败不是事务回滚**：Docker 不可用且 `--yes` 等预检失败不会写任何文件；但如果失败发生在写配置之后的 Docker `up`、路由或连通性验证阶段，配置/DB/可能已启动的容器或 daemon 会保留，CLI 会提示清理方式，并说明修复后重跑 `init --yes` 是幂等的。

`--yes` 使用默认答案（适合脚本/CI）：

```bash
pnpm devdock init --yes
```

- 默认：Gitea 部署开启、Runner 部署开启、`runner.dockerJobs = false`（host-only 标签 `ubuntu-latest:host`）、暴露模式 `path`（`/gitea`）、自动生成 runner token、管理员 `devdock` + 随机密码；
- 端口冲突时自动选空闲端口；已存在的本项目运行容器沿用当前端口；
- **Docker 不可用（未安装/daemon 未启动/无权限/缺 Compose）时 `init --yes` 直接中文报错并非 0 退出，不写任何文件**；
- 若已有配置，`init` 会以现有配置为默认答案（保留管理员密码、TLS、网关限制、忽略列表等高级字段），适合重新生成 compose/路由；
- 非 TTY 环境执行 `init` 且不带 `--yes` 会明确报错（退出码 2），不会卡在交互提示。

> 关于 `runner.dockerJobs`：配置 schema 的默认值是 `true`，但 `init` 向导默认关闭（`false`）并把标签改成 host-only，以免无意中把 `/var/run/docker.sock` 暴露给 runner。若你需要容器化的 CI 作业，在向导里明确启用，或手工把配置改成 `dockerJobs: true` 并把 `runner.labels` 恢复为 `ubuntu-latest:docker://docker.gitea.com/runner-images:ubuntu-latest`。风险见 [docker.md §5.3](./docker.md#53-runnerdockerjobs是否允许-runner-启动作业容器)。

### 2.1 验证首次启动

```bash
# 控制 API 健康检查（免 token）
curl -s http://127.0.0.1:3001/api/v1/health
# → {"status":"ok","name":"devdock","version":"0.2.0",...}

# 文档统计（默认无 apiToken 且本机访问）
curl -s http://127.0.0.1:3001/api/v1/docs/stats

# 搜索
curl -s 'http://127.0.0.1:3001/api/v1/search?q=语义检索'

# 查看路由与网关
curl -s http://127.0.0.1:3001/api/v1/proxy/routes
curl -s http://127.0.0.1:3001/api/v1/docker/status

# 如果部署了 Gitea（path 模式）
curl -i http://localhost:8080/gitea/api/healthz
```

浏览器打开 `http://localhost:3001`：

- `/` 文档库：应该看到 13 篇示例文档；搜索「语义检索」可命中项目 Alpha；搜索「复制」会走 LIKE 回退；
- `/docs/sample/research/project-alpha.md`：正文、TOC、图片与相对链接；
- `/routes`、`/services`、`/index`：代理路由、Docker 服务、索引状态；
- Web 顶栏右侧可切换主题「浅色 / 深色 / 跟随系统」（默认跟随系统，偏好保存在本机浏览器 `localStorage`；详见 [主题切换 / 深色模式不生效](./troubleshooting.md#主题切换--深色模式不生效)）。

如果 `/` 返回 404 JSON「Web 前端尚未构建」：说明 `apps/web/dist` 不存在——执行 `pnpm build`（或 `pnpm --filter @devdock/web build`）后重启/刷新；`init` 通常已自动构建，设置过 `DEVDOCK_SKIP_WEB_BUILD=1` 或构建失败时需手动补。详见 [故障排查](./troubleshooting.md#web-未构建--页面异常)。

### 2.2 停止、重启与查看日志

```bash
pnpm devdock status              # 控制台/网关/容器状态
pnpm devdock serve --stop        # 停止 init 启动的后台 server（读取 <dataDir>/devdock.pid）
pnpm devdock serve --daemon      # 再次后台启动；若已在运行则直接提示并成功返回
pnpm devdock logs gitea --tail 100
tail -n 100 ~/.devdock/logs/server.log   # 服务端日志（daemon 模式）
```

- 前台运行用 `pnpm devdock serve`，`Ctrl+C` 优雅退出；
- `pnpm devdock down` **只**停止/移除 Gitea/Runner 容器，不影响控制台；`down --volumes` 会删除数据卷（不可恢复）；
- `pnpm devdock serve --stop` **只**停止 server 进程，不影响容器；也可以 `kill $(cat ~/.devdock/devdock.pid)`；
- `pnpm devdock status` 在 Docker 不可用时不会抛栈，会显示清晰的状态与提示，但**退出码为 1**；Docker 环境就绪时返回 0（即使控制 API 未运行，会显示「未运行」）。

## 3. 没有 Docker 或暂时不部署 Gitea

两种方式：

### 方式 A：交互式 init 时跳过 Docker

当 Docker 不可用（或你不想部署容器）时，交互式 `pnpm devdock init` 会说明原因并询问：

> 「跳过 Docker 部署，仅启动文档服务」

选「是」：`gitea.deploy` 与 `runner.deploy` 都写为 `false`，仍会配置文档根、写配置、初始化索引并启动控制台 + 网关；选「否」则不写任何文件并非 0 退出。

### 方式 B：手工最小配置 + `serve`

```yaml
# ~/.config/devdock/config.yaml
version: 1
dataDir: ~/.devdock
docs:
  roots:
    - name: sample
      path: /绝对路径/devdock/docs/sample
```

```bash
mkdir -p ~/.config/devdock
# 写入上面的配置（确保 docs.roots[].path 是真实存在的绝对路径）
chmod 600 ~/.config/devdock/config.yaml
pnpm devdock serve --daemon      # 或前台 pnpm devdock serve
```

没有 Docker 时：

- 文档库、搜索、索引、代理路由全部可用；
- `/services` 与 `devdock status` 会显示 Docker 未安装；`up/down/restart/logs` 会给出中文错误提示，不会伪装成功；
- 想要 Gitea 时安装 Docker Engine + Compose v2 后重新 `pnpm devdock init` / `pnpm devdock up`。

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
pnpm devdock down --volumes       # 停止并删除 Gitea/Runner 容器与数据卷（不可恢复）
rm -rf ~/.devdock                 # 删除 DB、日志、pid、生成的 compose/runner 配置
rm -f ~/.config/devdock/config.yaml
```

> 删除前请确认路径。`down` 会保留数据卷，只有 `--volumes` 才删除；`~/.devdock` 与 `~/.config/devdock` 不是你的文档源目录（除非你手动把文档放在里面）。不需要删除仓库里的 `docs/sample`。

若使用自定义 `--config` 或 `DEVDOCK_CONFIG`，请按实际路径清理。

## 6. Windows / WSL 路径注意事项

- **推荐在 WSL 里完成全部操作**：安装 Node/pnpm 到 WSL 的 Linux 家目录，Docker 用 Docker Desktop 的 WSL Integration（或 WSL 内 Docker Engine）；Windows 侧只负责打开浏览器 `http://localhost:3001`；
- 仓库在 `/mnt/c/Users/<you>/Downloads/work` 这类 Windows 挂载路径时，WSL 可以正常读写；但 `/mnt/c` 的 inotify 行为与原生 Linux 文件系统不同，文件 watching 可能较慢或不可靠——若遇到「保存后不更新索引」，可把仓库放到 WSL 家目录（如 `~/devdock`），或手动 `pnpm devdock index`；
- 配置中的路径要用 **WSL 视角**：`/mnt/c/...`，而不是 `C:\...`；`~` 是 WSL 用户的家目录（如 `/home/you`），不是 `C:\Users\you`；
- `~/.config/devdock/config.yaml` 与 `~/.devdock` 也位于 WSL 家目录；在 Windows 资源管理器中可访问 `\\wsl$\<distro>\home\<user>\.config\devdock\`；
- 不要用 Windows 侧 Node 运行 devdock、再在 WSL 里运行 Docker/索引：路径与原生模块（better-sqlite3）会不匹配；统一用 WSL Node；
- 行尾建议 LF；`docs/sample` 中的 Markdown 是 UTF-8（含中文文件名与内容），不要在 Windows 编辑器里保存成 GBK；
- Docker bind mount 的宿主机路径要写 WSL/Linux 路径（`/mnt/c/...` 或 `/home/...`），不要写 `C:\...`；
- 若 Windows 浏览器访问 `http://gitea.localhost:8080` 不解析，在 Windows hosts 文件（`C:\Windows\System32\drivers\etc\hosts`）加 `127.0.0.1 gitea.localhost`，或改用 path 模式 `http://localhost:8080/gitea/`。

## 7. 下一步

- 了解所有配置项：[配置参考](./configuration.md)
- 管理 Gitea/Runner：[Docker 部署](./docker.md)
- 配置代理路由：[反向代理与路由](./proxy.md)
- 使用搜索与写文档：[文档库、索引与搜索](./search.md)
- 出现问题时：[故障排查](./troubleshooting.md)
- 回到 [README](../../README.md)
