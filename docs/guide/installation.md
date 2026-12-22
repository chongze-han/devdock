# 安装与快速开始

> 适用于 sciwork 0.8.x（原 devdock）。下一步可读 [配置参考](./configuration.md)；遇到问题看 [故障排查](./troubleshooting.md)。

sciwork 是一个**本地优先、也可直接服务器部署**的文档坞：GitHub / Gitea 仓库文档库、中文全文搜索、文档仓库管理与通用动态反向代理。它在本机以单个 Node.js 进程运行，**Node/CLI 部署不需要 Docker**（v0.3.0 起移除 CLI 运行时 Docker 编排）；**v0.8.0 另提供可选的 Docker Compose 部署**（`dockers/` + `scripts/deploy-docker.mjs`，同时运行 sciwork + Gitea，见 §2.4）。v0.4.0 起文档来源仅支持 GitHub / Gitea 仓库；v0.7.0 起网关默认 `0.0.0.0:80`、根路径 `/` 为导航门户、`/devdock/` 为内置工作台。

## 1. 前置条件

| 依赖        | 要求                               | 说明                                                                                                                             |
| ----------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Node.js     | **≥ 20，推荐 22 LTS**              | 仓库 `engines.node` 为 `>=20`；tsup 目标 `node20`。请使用 WSL/Linux/macOS 的 Node，不要与 Windows 侧 Node 混跑                   |
| pnpm        | **≥ 9**（仓库锁定 `pnpm@12.30.1`） | 根 `package.json` 的 `packageManager` 为 `pnpm@12.30.1`；建议 corepack 或安装同版本                                              |
| git（可选） | 建议 ≥ 2.25                        | 仅 `docs add` / `docs sync` 由**服务端**克隆/同步 GitHub/Gitea 仓库时需要；缺失只会在 `doctor` 中警告                            |
| 浏览器      | 现代浏览器                         | 网关工作台 `http://localhost/devdock/`、导航门户 `http://localhost/`；本机直连 `http://127.0.0.1:3001/`（默认端口 80，省略端口） |

- **Node/CLI 方式不需要 Docker**，运行时也不编排容器；**也可选 Docker Compose 部署**（`pnpm run deploy-docker.mjs init` / `up`，含 sciwork + Gitea，见 §2.4 与 [`dockers/README.md`](../../dockers/README.md)）。不用 Docker 时，Gitea 等请自行部署/托管，用通用 `routes add` 或 `docs add` 接入。
- **默认监听**：控制 API/Web `127.0.0.1:3001`（**仅本机**）；网关 `0.0.0.0:80`（服务器可直接部署；本机用 `localhost`）；工作台路径 `/devdock`。**这些默认值仅用于新配置**；已有配置显式值保留（旧 `gatewayPort: 8080` 等不会被强制改）。
- 端口 80 在 Linux 上可能需要 root/CAP_NET_BIND_SERVICE；若被占用、无权限或只想本机使用：`init` 交互换端口，或 `DEVDOCK_GATEWAY_HOST=127.0.0.1 DEVDOCK_GATEWAY_PORT=18480`（之后 URL 用 `http://localhost:18480/devdock/`）。
- **WSL2（Windows 推荐）**：在 WSL 里装 Node/pnpm（git 按需），命令都在 WSL shell 中执行；Windows 只用浏览器访问。
- **Linux**：原生支持；后台服务用 `pnpm sciwork serve --daemon`（不提供 systemd 单元/开机自启）。
- **macOS**：Homebrew Node 22 即可。
- **Windows 原生**：Node/pnpm 可在 PowerShell 运行，但仓库脚本/文档按 POSIX 编写，推荐统一用 WSL。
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
pnpm sciwork init

# ③ 打开网关工作台（根路径 / 是导航门户）
#    http://localhost/devdock/    （门户：http://localhost/；本机直连：http://127.0.0.1:3001/）
```

`pnpm sciwork init` 做什么（v0.8.0；Node/CLI 方式无需 Docker）：

1. 检查 Node.js ≥ 20；git 可用性只做提示（服务端 `docs add/sync` 需要，缺失不阻塞）；
2. 交互向导：数据目录（默认 `~/.devdock`）→ 控制台/网关端口（默认控制 `3001`、网关 `0.0.0.0:80`；冲突时建议空闲端口，已运行的本项目服务沿用）→ **是否为工作台生成 API 令牌**（clack confirm，默认是）→ 是否启动服务（默认是）；不询问 `gatewayHost`/`workbenchPath`（默认 `0.0.0.0` / `/devdock`，提示中说明）；**不再询问/创建本地文档目录**；
3. `--yes` 使用默认答案：`dataDir=$DEVDOCK_DATA_DIR` 或 `~/.devdock`、控制端口 3001、网关 `0.0.0.0:80`、工作台 `/devdock`、`start=true`；**API 令牌**：`DEVDOCK_API_TOKEN` 有值则用 env；否则已有配置 `apiToken` 保留；否则**自动生成 32 字符**（24 random bytes base64url，192-bit）写入 `server.apiToken`，**只向 stdout 打印一次**（“仅显示这一次，请立即保存”+ Web 右上角「API 令牌」提示）；env/已有 token 不打印完整值；config 0600；
4. 以 0600 写入 `~/.config/devdock/config.yaml`（`version` / `dataDir` / `docs{ignore,maxFileBytes}` / `server`（含 `workbenchPath`、`apiToken` 如生成/已有） / `gateway` / `security`；不写 `docs.roots`/`docs.watch`/`gitea`/`runner`/管理员/自动路由）；
5. 初始化 SQLite；若 `apps/web/dist/index.html` 缺失，自动尝试 `pnpm --filter @devdock/web build`（失败只警告；`DEVDOCK_SKIP_WEB_BUILD=1` 可跳过）；
6. 后台启动 server（`serve --daemon`，默认最多等待健康检查 120 秒；`DEVDOCK_SERVE_TIMEOUT_MS` 可调），等待 `/api/v1/health` 就绪；
7. 打印三组地址：**本机控制台直连** `http://127.0.0.1:<controlPort>/`、**导航门户** `http://localhost/`（自定义端口 `http://localhost:<gatewayPort>/`）、**网关工作台** `http://localhost/devdock/`（自定义 `workbenchPath`/端口相应变化；服务器部署把 `localhost` 换成域名）；说明「根路径 `/` 为导航门户；**除内置工作台/门户（不在路由表）外不会自动创建任何用户路由**，Gitea 等服务请手动 `sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 或 Web `/routes` 添加」；同时提示用 Web「添加仓库」或 `docs add`；
8. 若检测到旧配置中的 `gitea` / `runner` / `docs.roots` / `docs.watch`：提示并忽略，保存后移除；坏配置 warning 并按全新初始化处理。

常用环境变量：`DEVDOCK_DATA_DIR`、`DEVDOCK_HOST`/`DEVDOCK_PORT`、`DEVDOCK_GATEWAY_HOST`/`DEVDOCK_GATEWAY_PORT`、`DEVDOCK_WORKBENCH_PATH`（如 `/console`；必须非根、以 `/` 开头、无尾斜杠、无 `..`/`?`/`#`，非法中文报错 rc=1）、`DEVDOCK_API_TOKEN`、`DEVDOCK_CONFIG`、`DEVDOCK_SERVE_TIMEOUT_MS`、`DEVDOCK_SERVER_MODE`、`DEVDOCK_SKIP_WEB_BUILD`、`DEVDOCK_DEBUG`、`DEVDOCK_NO_OPEN`。`DEVDOCK_GITEA_*`、`DEVDOCK_COMPOSE_PROJECT` 仍忽略。

> **API 令牌**：配置后**本机直连 Web 与网关工作台都需要**在右上角「API 令牌」填入（或 `DEVDOCK_API_TOKEN`）；CLI 自动读取配置中的 token；`/api/v1/health`（含 `/devdock/api/v1/health`）免 token。交互向导选“否”时不写 `apiToken` 并警告：经网关 `/devdock/` 的工作台 API 会被拒绝（仅静态资源/health 可用），本机控制台直连在未配置令牌时可用。已有 token 默认保留避免会话失效；更换可删除配置值后重新 `init`/编辑配置/改 env。`init --yes` 只在 stdout 打印一次新 token，stderr/server.log/`status` 不输出。

> **本地/端口说明**：默认网关 `0.0.0.0:80` 便于服务器直接部署；本机访问 `http://localhost/`（80 省略端口）。**已有配置保留显式值**（旧 `127.0.0.1:8080`、旧自定义 `<gatewayPort>` 不会被强制改）；`open`/`status` 会按实际配置生成 URL（如 `http://localhost:8080/devdock/`）。
>
> 失败时：预检（非法端口/非法 `DEVDOCK_WORKBENCH_PATH`、非 TTY 无 `--yes` 等）不会写文件；若在写配置之后的 Web 构建或 daemon 启动阶段失败，`config.yaml`、DB 与可能已启动的 daemon 会保留，CLI 会打印清理提示；修复后重跑 `init --yes` 是幂等的。

### 2.1 添加第一个文档仓库

初始文档库是**空的**（不再索引本地目录）；`docs/sample` 只是示例文件。用 Web「添加仓库」或 CLI 添加 GitHub / Gitea 仓库：

```bash
# 确保后台服务已运行（init 默认已启动；否则 pnpm sciwork serve --daemon）
pnpm sciwork docs discover https://github.com/owner/repo
pnpm sciwork docs add https://github.com/owner/repo --path docs
pnpm sciwork docs list
pnpm sciwork status
```

> 所有 `docs` 命令都是控制 API 客户端：服务未运行时约 0.9s 预检后提示先 `serve --daemon`，rc=1，不写配置/不碰 DB；CLI 自动读取配置里的 API token。

### 2.2 验证首次启动

```bash
TOKEN='<init 输出的 API 令牌>'                    # 或 export DEVDOCK_API_TOKEN=...
# 控制 API 直连（health 免 token）
curl -s http://127.0.0.1:3001/api/v1/health       # → {"status":"ok","name":"sciwork","version":"0.8.0",...}
# 管理 API 需 token（配置 token 后）
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/stats
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/repos
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/proxy/routes

# 网关：导航门户 / 工作台 / 经工作台 API
curl -s -o /dev/null -w 'portal=%{http_code}\n' http://localhost/
curl -s -o /dev/null -w 'workbench=%{http_code}\n' http://localhost/devdock/
curl -s -o /dev/null -w 'workbench-health=%{http_code}\n' http://localhost/devdock/api/v1/health
curl -s -H "x-api-token: $TOKEN" http://localhost/devdock/api/v1/docs/stats
pnpm sciwork status
```

浏览器打开 **网关工作台** `http://localhost/devdock/`（或先开导航门户 `http://localhost/`；本机直连 `http://127.0.0.1:3001/` 也可，同样需要 token）。首次需在右上角「**API 令牌**」填入 `init` 输出的令牌；然后：

- `/` 文档库：首页默认仓库卡片；点「添加仓库」输入 GitHub / Gitea URL 并选择候选文件夹（或 CLI `docs add`）；成功后显示仓库卡片与文档；
- `/repos/:name`：仓库详情（桌面端右侧文件夹树、主内容面包屑/直接子文件夹/直接文档；≤1024px 折叠）；
- `/docs/...`：文档正文、TOC、图片、公式（KaTeX）；`/routes` 管理代理路由；`/index` 查看索引/重建；
- **根路径 `/` 是导航门户，除内置工作台/门户（不在路由表）外不会自动创建任何用户路由**：Gitea 请手动 `pnpm sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 或 Web `/routes` 添加；
- 顶栏右侧三段控件：**浅色 / 深色 / 系统**（不显示“主题”文字；默认跟随系统，偏好保存在本机浏览器；详见 [主题切换 / 深色模式不生效](./troubleshooting.md#主题切换--深色模式不生效)）；Atom One Light / One Dark + Gitea 式简洁平面风格；
- Web **不自动轮询**：`/` 点「刷新仓库」、`/index` 点「刷新统计」、`/routes` 点「刷新」、顶栏 API 状态 pill 可点击刷新；搜索 250ms 防抖/操作后刷新保留；详见 [刷新 FAQ](./troubleshooting.md#统计--健康状态不自动更新--点击刷新没变化)。

如果 `/` 返回 404 JSON「Web 前端尚未构建」：执行 `pnpm build`（或 `pnpm --filter @devdock/web build`）后重启/刷新；`init` 通常已自动构建。详见 [故障排查](./troubleshooting.md#web-未构建--页面异常)。

### 2.3 停止、重启与查看日志

```bash
pnpm sciwork status              # 控制 API / 门户 / 工作台 / API 令牌 / 文档 / 路由 / 配置状态
pnpm sciwork serve --stop        # 停止 init 启动的后台 server（前台 serve 也写 pid，可被 stop）
pnpm sciwork serve --daemon      # 再次后台启动；若已在运行则直接提示并成功返回
tail -n 100 ~/.devdock/logs/server.log   # 服务端日志（daemon 模式）
```

- 前台运行用 `pnpm sciwork serve`，`Ctrl+C` 优雅退出；
- `serve --stop` 只停由 pid 文件管理的 server，不影响数据与配置；也可以 `kill $(cat ~/.devdock/devdock.pid)`；
- 没有 `up/down/restart/logs`、`index --watch` 这些 **CLI** 命令/选项；可选 Docker 部署的容器用 `pnpm run deploy-docker.mjs down` / `restart` / `logs [service]` / `ps` 管理；旧 Docker 容器请自行管理。

### 2.4 可选：Docker Compose 部署（v0.8.0）

适合在服务器上一条命令同时运行 **sciwork + Gitea**（`gitea/gitea:1.26`）；Node/CLI 部署仍完整保留。Docker 部署只用 `dockers/` 与 `pnpm run deploy-docker.mjs`（脚本 `scripts/deploy-docker.mjs`），不新增业务逻辑、不自动创建路由、**不含 act_runner**。只用 Docker 部署时宿主机需 **Node.js ≥20 + pnpm**（运行 `pnpm run deploy-docker.mjs`）与 **Docker Engine + Compose v2**；镜像内自带 Node/pnpm 与构建产物。

```bash
pnpm run deploy-docker.mjs init   # 生成 dockers/.env、目录、0600 config 与 32 字符 API token（只打印一次）
pnpm run deploy-docker.mjs up     # 构建 sciwork:local + 启动 sciwork/gitea；等健康；不自动建路由
# 手动添加 /gitea 路由（不自动）：
DEVDOCK_CONFIG=dockers/config/sciwork.yaml pnpm sciwork routes add \
  --name gitea --prefix /gitea --strip-prefix --upstream http://gitea:3000 --health-path /api/healthz
# 然后访问 http://<Public>/gitea/ 完成 Gitea 首次安装（SQLite → dockers/data/gitea）
```

- 数据/配置：`dockers/config/sciwork.yaml`、`dockers/data/sciwork`、`dockers/data/gitea`（bind mount）；`.env` 控制端口与公开地址（默认 `http://47.95.1.184`；域名/HTTPS 改 `https://henize.icu`/`henize.icu`，必须与实际访问一致）。
- Gitea `ROOT_URL=${SCIWORK_PUBLIC_URL}/gitea/`（**带 `/gitea/` 避免裸页/资源 404**）、`DOMAIN`/`SSH_DOMAIN=${SCIWORK_PUBLIC_HOST}`；Gitea HTTP 默认 `127.0.0.1:3000`、SSH `127.0.0.1:2223`（外网 SSH 克隆需 `GITEA_SSH_BIND=0.0.0.0`）；sciwork 网关 80、控制 `127.0.0.1:3001`。
- 旧 `docker run` Gitea 迁移、域名/ICP 限制、旧数据备份与完整排错见 [`dockers/README.md`](../../dockers/README.md) 与 [README 的 Docker 部署章节](../../README.md#docker-部署推荐--可选v080)。

## 3. 手工最小配置（不使用 init）

```yaml
# ~/.config/devdock/config.yaml
version: 1
dataDir: ~/.devdock
server:
  host: 127.0.0.1
  port: 3001
  gatewayHost: 0.0.0.0 # 只想本机用可改 127.0.0.1 并自选 gatewayPort（如 18480）
  gatewayPort: 80
  workbenchPath: /devdock
  # apiToken: "<16–256 字符>"  # 配置后本机直连与网关工作台都需填入
docs:
  ignore: ['.git', '.obsidian', '.trash', 'node_modules', 'dist', 'coverage']
  maxFileBytes: 2097152
```

```bash
mkdir -p ~/.config/devdock
chmod 600 ~/.config/devdock/config.yaml
pnpm sciwork serve --daemon      # 或前台 pnpm sciwork serve
pnpm sciwork docs add https://github.com/owner/repo --path docs
```

完整字段见 [配置参考](./configuration.md)。`pnpm sciwork doctor` 可只读检查 Node/配置/数据目录/SQLite/git/Web 资源/服务端入口/控制 API/API 令牌（未配置只 warn，不改变退出码）。

## 4. 开发模式

```bash
# 终端 A：后端源码热重载（需要已有 config.yaml，或先 init/serve --stop 释放 3001）
pnpm dev:server

# 终端 B：Vite 开发服务器 http://localhost:5173（/api 代理到 127.0.0.1:3001）
pnpm dev:web
```

- `pnpm dev:web` 使用 5173 端口；默认 CORS 允许 `http://localhost:5173` 与 `http://127.0.0.1:5173`；
- `pnpm dev:server` 是 `tsx watch apps/server/src/server.ts`，不构建 Web；浏览器打开 5173 时需要 3001 上的 API 在运行；
- 如果 `serve --daemon` 已经占用了 3001，就不要同时跑 `dev:server`；可先 `pnpm sciwork serve --stop`；
- 生产式构建与本地运行：`pnpm build` 后由 server 托管 `apps/web/dist`（`<base href>` 由 server 按入口注入：直连 `/`、网关 `/devdock/`）。

## 5. 卸载与重置

sciwork 不需要全局安装，没有系统服务/注册表项。重置时：

```bash
pnpm sciwork serve --stop         # 停止后台 server
rm -rf ~/.devdock                 # 删除 DB、日志、pid、repos/ 检出目录（确认不再需要；会丢索引/仓库副本）
rm -f ~/.config/devdock/config.yaml
```

> 删除前请确认路径；`~/.devdock` 与 `~/.config/devdock` 不是你的上游仓库（上游在 GitHub/Gitea；本地 `repos/` 只是检出副本）。不需要删除仓库里的 `docs/sample`。旧的 Docker 容器/卷（如 v0.2.x 的 Gitea 数据）不在 sciwork 清理范围，请自行用 Docker 命令备份/处理。若使用自定义 `--config` 或 `DEVDOCK_CONFIG`，请按实际路径清理。

## 6. Windows / WSL 路径注意事项

- **推荐在 WSL 里完成全部操作**：安装 Node/pnpm 到 WSL 的 Linux 家目录；Windows 侧只负责打开浏览器 `http://localhost/devdock/`（或 `http://localhost/`）；
- 仓库在 `/mnt/c/Users/<you>/...` 这类 Windows 挂载路径时 WSL 可以读写；但 `/mnt/c` 上 git 克隆/大量小文件 IO 可能较慢；如果 `docs add/sync` 很慢，优先把 sciwork 仓库与 dataDir 放到 WSL 原生文件系统（如 `~/devdock`、`~/.devdock`）；
- 配置中的路径要用 **WSL 视角**：`/mnt/c/...`，而不是 `C:\...`；`~` 是 WSL 用户的家目录；
- 不要用 Windows 侧 Node 运行 sciwork、再在 WSL 里运行索引/服务：路径与原生模块（better-sqlite3）会不匹配；统一用 WSL Node；
- 行尾建议 LF；`docs/sample` 中的 Markdown 是 UTF-8（含中文文件名与内容），不要保存成 GBK；
- 浏览器访问 `http://localhost/devdock/`（或 `http://localhost/`）；若自定义 `*.localhost` 路由不解析，在 Windows hosts 文件加 `127.0.0.1 app.localhost`，或改用无 host 的 `/prefix` 路由；
- v0.4.0 起没有本地文档文件监听；更新文档请通过 Web/CLI `docs sync`（或重新 `docs add`），不存在 `/mnt/c` inotify 问题。

## 7. 下一步

- 了解所有配置项：[配置参考](./configuration.md)
- 导入 GitHub / Gitea 文档仓库：[GitHub / Gitea 文档导入](./docs-import.md)
- 配置通用代理路由：[反向代理与路由](./proxy.md)（含工作台/门户/保留前缀）
- 使用搜索与写文档：[文档库、索引与搜索](./search.md)
- 可选 Docker Compose 部署：[`dockers/README.md`](../../dockers/README.md)（sciwork + Gitea、手动 `/gitea` 路由、迁移旧 Gitea）
- 从 v0.6.x/v0.2/v0.3 升级：[配置参考 §7](./configuration.md#7-从旧版升级到-v070)
- 出现问题时：[故障排查](./troubleshooting.md)
- 回到 [README](../../README.md)
