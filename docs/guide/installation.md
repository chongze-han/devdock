# 安装与快速部署

> 适用于 sciwork **0.10.x**。主部署方式是 **方式一 Node**；下一步读 [配置参考](./configuration.md)，遇到问题看 [故障排查](./troubleshooting.md)。

sciwork 是一个**单应用、单 package** 的本地开发坞：GitHub / Gitea 仓库文档库、中文全文搜索、MCP 工具服务、通用动态反向代理与 Web 网关工作台。**v0.10.0 当前**（v0.9.0 起单应用、无 CLI）：

- **没有 CLI**：旧 CLI（v0.8 及更早的命令）已删除，不再提供；`apps/cli` 不存在。
- **主推方式一 Node**：`pnpm install --frozen-lockfile` → `node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js`；配置/令牌用 `init-config`，进程守护用 systemd/supervisor，日常管理用 **Web / HTTP API / MCP**。
- **Docker 可选（v0.9.1：根 Dockerfile 单应用）**：`docker build -t sciwork:local .`；只运行 sciwork（不含其它服务容器/部署脚本）；挂载 `/config/sciwork.yaml` 与 `/data`；Gitea 等外部服务自行运行并手动加 `/gitea` 路由。详见 §7。
- **v0.10.0 标识统一（破坏性）**：`SCIWORK_*`、`~/.config/sciwork/config.yaml`、`~/.sciwork`、`/sciwork`、`sciwork.db`、`x-sciwork-workbench-path`、`sciwork.apiToken`/`sciwork.theme`、日志 service `sciwork-server` 等为当前值。**旧前缀/旧默认路径/旧文件名不再读取，不自动迁移**；旧配置显式 `workbenchPath` 旧值需改 `/sciwork`；请按 [配置参考 §7.1](./configuration.md#71-从-v09x-升级到-v0100破坏性标识统一) 与 [README 迁移步骤](../../README.md#从-v09x-升级到-v0100破坏性标识统一) 停服务→备份→移动/重命名→更新 env/systemd/Docker→重启→Web 重新填 token/主题；该标识迁移本身 schema 不变。
- **仓库分类/标签改造（0.10.0 同版本内，schema v3）**：旧文档分类已移除；新增全局仓库分类字典（默认种子 科研仓库/软件仓库/课程笔记仓库；仓库单选可空）与按仓库标签定义；MCP 31 工具；首次启动含该改造的 0.10.0 构建会自动执行 schema v3 迁移（**不可回滚，升级前备份 DB/dataDir**）；详见 [配置参考 §7.1.1](./configuration.md#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移) 与 [README 迁移](../../README.md#从-v0100仓库分类标签改造前升级)。

## 1. 前置条件

| 依赖            | 要求                                                                                                         | 说明                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Node.js         | **≥ 20，推荐 22 LTS**                                                                                        | `engines.node >=20`、tsup `node20`；请用 WSL/Linux/macOS 的 Node；服务器 systemd 中 `/usr/bin/node` 按 `command -v node` 调整        |
| pnpm            | **10.18.0**（`packageManager`；`engines.pnpm >=9`）                                                          | 单 package、**无 workspace**；`corepack enable && corepack prepare pnpm@10.18.0 --activate`；安装用 `pnpm install --frozen-lockfile` |
| git（可选）     | 建议 ≥ 2.25                                                                                                  | 仅服务端文档仓库导入/同步（`docs/repos`、MCP 仓库工具）需要；缺失不影响启动                                                          |
| 浏览器          | 现代浏览器                                                                                                   | 工作台 `http://localhost/sciwork/`；导航门户 `http://localhost/`；本机直连 `http://127.0.0.1:3001/`                                  |
| systemd（可选） | Linux systemd                                                                                                | 服务器常驻推荐；见 §5；也可用其它 supervisor/前台运行                                                                                |
| Docker（可选）  | Docker Engine（`docker build`/`docker run`；无需其它容器编排工具）+ 宿主机 Node ≥20/pnpm（运行 init-config） | 仅根 `Dockerfile` 单应用 `sciwork` 镜像；不含其它服务容器/部署脚本；主方式一不需要 Docker                                            |

- **`pnpm.onlyBuiltDependencies`**：pnpm 10 默认不执行依赖的安装脚本；根 `package.json` 显式允许 `better-sqlite3` 与 `esbuild` 运行原生下载/编译。不要用 `--ignore-scripts` 跳过原生模块；Alpine/WSL 无预编译时需 `python3 make g++`（Docker 镜像的 builder 已安装）。若安装时提示 ignored build scripts，检查 pnpm 是否 10.18.0/lockfile 是否一致。
- **端口默认**（新配置；已有配置显式值保留）：控制 API/Web `127.0.0.1:3001`（仅本机、不直接对外）；网关 `0.0.0.0:80`（服务器可直接部署、本机 `localhost` 80 省略端口），并提供门户 `/`、工作台 `/sciwork/`、**MCP `/mcp`（仅网关）**；用户路由示例 `/gitea`（手动添加）。
- **80 端口**：Linux 绑定 80 需 root 或 `CAP_NET_BIND_SERVICE`（systemd 示例用 `AmbientCapabilities`）；被占用/无权限或只想本机使用：`node scripts/init-config.mjs --gateway-host 127.0.0.1 --gateway-port 18480`（新配置；已有配置编辑后重启）；之后 URL 带端口，如 `http://localhost:18480/sciwork/`。
- **开发环境**：Node 22 LTS + pnpm 10.18.0；WSL2 推荐；Windows 原生可运行但脚本/文档按 POSIX 编写，推荐 WSL。旧的多包 workspace 命令（`pnpm -r ...`、`pnpm --filter ...`）属于 v0.8 历史；v0.9 起改为根脚本 `pnpm build/typecheck/lint/test`。

## 2. 方式一：Node 直接部署（主推）

在仓库根目录执行：

```bash
# ① 安装依赖（单 package；允许 better-sqlite3/esbuild 原生构建）
pnpm install --frozen-lockfile

# ② 生成/更新 config.yaml 与 API 令牌（默认 ~/.config/sciwork/config.yaml、~/.sciwork）
node scripts/init-config.mjs

# ③ 构建后端与前端 → dist/server/index.js + dist/public/
pnpm build

# ④ 启动单进程（控制 API 127.0.0.1:3001 + 网关 0.0.0.0:80）；Ctrl+C 优雅退出
node dist/server/index.js
```

首次输出会包含**一行只打印一次的 API 令牌**（写入 0600 配置的 `server.apiToken`）；立即保存。启动后：

- 打开 **网关工作台** `http://localhost/sciwork/`（或先开门户 `http://localhost/`；本机直连 `http://127.0.0.1:3001/` 也可）；
- 右上角「**API 令牌**」填入该 token（本机直连与网关工作台都需要；CLI 已删除，无自动读配置的客户端）；
- `curl -s http://127.0.0.1:3001/api/v1/health` → `{"status":"ok","name":"sciwork","version":"0.10.0",...}`（免 token）；经网关 `/sciwork/api/v1/health` 同样免 token；
- 根 `/` 是导航门户；**不会自动创建任何用户路由**（除内置工作台/门户与 MCP `/mcp`）；Gitea 等用 Web `/routes` 或 curl 手动添加（见 [proxy.md](./proxy.md) / 下文 §4）；
- 文档库初始为空：用 Web「添加仓库」或 HTTP API/MCP 添加 GitHub/Gitea 仓库；`docs/sample` 只是示例文件，不自动索引。

### 2.1 配置与令牌（`init-config` 摘要）

```bash
node scripts/init-config.mjs --help
node scripts/init-config.mjs \
  --config ~/.config/sciwork/config.yaml --data-dir ~/.sciwork \
  --host 127.0.0.1 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80 \
  --workbench-path /sciwork
node scripts/init-config.mjs --force        # 重新生成 token 并重写配置（保留其它字段）
```

- 首次/无 token：生成 24 随机字节 base64url（**32 字符**）token，写入 0600 配置；**只在本次 stdout 打印一次**；不写日志/其它文件。
- 已有配置且有 token（未加 `--force`）：**不覆盖、不重印 token**，直接提示并退出；此时传入的其他参数不会应用。已有配置但无 token：补写 token 并保存。`--force`：重新生成 token、重写配置（保留 `tls` 等其它字段；显式参数覆盖对应字段）。
- 只初始化配置，**不启动服务/不构建**；非法参数/端口冲突/非法 `workbenchPath`/坏 YAML → stderr 中文错误、退出码 1、不写半成品。全部参数/行为见 [配置参考 §2](./configuration.md#2-配置初始化scriptsinit-configmjs)。
- 配置路径：`--config` > `SCIWORK_CONFIG` > `~/.config/sciwork/config.yaml`；`--data-dir` 相对当前 cwd 并写成绝对路径。`SCIWORK_API_TOKEN`（16–256、无换行）可在新建/补写/`--force` 时指定新 token（不回显）；已有合法 token 且未 `--force` 不覆盖/不重印（此时即使设置也不生效）；要轮换用 `--force` 或编辑配置。
- 修改端口/主机/工作台路径/轮换 token 后需重启 `node dist/server/index.js`（systemd：`systemctl restart sciwork`）；旧 CLI-only 环境变量（`SCIWORK_DATA_DIR`、`SCIWORK_SERVE_TIMEOUT_MS`、`SCIWORK_NO_OPEN` 等）不再读取。

### 2.2 添加第一个文档仓库（Web 或 curl；无 CLI）

**Web**：`http://localhost/sciwork/` → 右上角填 token → 首页「添加仓库」→ 输入 GitHub/Gitea 仓库 URL → 选择候选 docs 文件夹 → 可选仓库分类与「自动登记新标签」开关 → 添加。添加成功后首页显示仓库卡片与文档；仓库详情 `/repos/<name>` 有目录与文件树（含 Markdown 文件）、分类切换、标签管理与多选标签筛选；`/index` 查看/重建索引；`/routes` 管理代理。

**curl（服务端本机；token 来自配置）**：

```bash
TOKEN='<server.apiToken>'
# 发现候选 docs 文件夹（可带 ref）
curl -sS -X POST http://127.0.0.1:3001/api/v1/docs/repos/discover \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo"}'
# 添加（folder 可省略；自动选推荐/唯一 docs；title/ref/description/categoryId/autoRegisterTags 可选）
curl -sS -X POST http://127.0.0.1:3001/api/v1/docs/repos \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo","folder":"docs","categoryId":"repo-cat-research","autoRegisterTags":true}'
# 列表（可按仓库分类 slug 过滤）/ 同步 / 移除
curl -sS -H "x-api-token: $TOKEN" "http://127.0.0.1:3001/api/v1/docs/repos?category=research"
curl -sS -X POST -H "x-api-token: $TOKEN" -H 'content-type: application/json' -d '{}' \
  http://127.0.0.1:3001/api/v1/docs/repos/<name>/sync
curl -sS -X DELETE -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/repos/<name>
```

> 旧 CLI 的文档命令已随 CLI 删除；MCP 的 `list_doc_repos`/`discover_doc_repo`/`add_doc_repo`/`sync_doc_repo`/`remove_doc_repo` 以及 14 个仓库分类/标签/历史工具（共 31 个）也可用。Git 私有仓库用服务端运行用户的 credential helper/SSH；文档仓库导入是显式出站访问，不受网关 SSRF 白名单限制。

### 2.3 验证首次启动

```bash
TOKEN='<server.apiToken>'
curl -s http://127.0.0.1:3001/api/v1/health          # 免 token；version 0.10.0
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/stats
curl -s -o /dev/null -w 'portal=%{http_code}\n' http://localhost/
curl -s -o /dev/null -w 'workbench=%{http_code}\n' http://localhost/sciwork/
curl -s -o /dev/null -w 'workbench-health=%{http_code}\n' http://localhost/sciwork/api/v1/health
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/proxy/routes
```

### 2.4 手动添加 `/gitea` 路由（无 CLI；不自动）

Gitea 自行部署（常见 `127.0.0.1:3000`；`ROOT_URL` 与外部地址一致）。在 Web `/routes` 新增，或 curl：

```bash
TOKEN='<server.apiToken>'
curl -sS -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://127.0.0.1:3000"],"healthCheck":{"path":"/api/healthz"}}'
```

- Gitea `ROOT_URL=https://<域名>/gitea/`（带子路径时需 `stripPrefix: true`；Gitea 1.26 HTTP 路由仍在自身根路径）；健康路径是 upstream 自身 `/api/healthz`。
- 添加后门户出现 `gitea` 卡片；`/gitea/` 200；`/` 根路由可覆盖门户；`/sciwork` 与 `/mcp` 保留前缀不能占用。
- Docker 可选部署（根 Dockerfile 单应用）时，upstream 用**容器内可达的 Gitea 地址**（如 `http://host.docker.internal:3000` 或宿主机内网 IP；不要写宿主 `127.0.0.1`）；见 §7。

### 2.5 停止、重启、升级

- 前台运行：`Ctrl+C`（SIGINT 优雅退出）；后台请用 systemd（§5）或 supervisor。**没有** `serve --stop`/pid 命令。
- 升级：`git pull`/更新代码 → `pnpm install --frozen-lockfile` → `pnpm build` → 重启进程/systemd；同版本小版本通常无需重跑 `init-config`（要轮换 token 或改端口才需要）。**从 v0.9.x 升级到 v0.10.0 是破坏性标识统一**：旧前缀/旧默认路径/旧 DB 文件名不再读取，必须按 [配置参考 §7.1](./configuration.md#71-从-v09x-升级到-v0100破坏性标识统一) 手工迁移配置/数据/env/systemd/Docker 并重新填 Web token/主题。**升级到含仓库分类/标签改造的 0.10.0** 时，停服务并备份 `sciwork.db`（含 WAL/SHM）与 dataDir 后启动，会自动执行 schema v3 迁移（不可回滚；旧文档分类仅以 `taxonomy_events` 历史事件保留，不自动映射为仓库分类）；详见 [配置参考 §7.1.1](./configuration.md#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移)。
- 日志：默认 stdout（systemd → journald）；可设 `SCIWORK_LOG_FILE=/var/log/sciwork/server.log`（写文件、不再 stdout；目录需可写）。`SCIWORK_LOG_LEVEL` 调级别。

## 3. 开发模式

```bash
# 终端 A：后端热重载（tsx watch src/server/index.ts；需已有配置）
pnpm dev

# 终端 B：Vite 前端开发服务器 http://localhost:5173（/api → 127.0.0.1:3001）
pnpm dev:web
```

- `pnpm dev:web` 只做前端；需要 3001 上的后端在运行；默认 CORS 允许 `http://localhost:5173`/`http://127.0.0.1:5173`；Vite 开发服务器不经过 `/sciwork` 工作台 base（生产构建才由 server 按入口注入 `<base href>`）。
- 类型检查/测试：`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm check`；构建 `pnpm build`，运行 `pnpm start`（= `node dist/server/index.js`）；`pnpm dev` 与 `pnpm start` 不要同时占用 3001/80（可先停后台服务）。
- 详细开发/测试说明见 [README 的开发与测试](../../README.md#开发与测试)。

## 4. 首次 API/MCP 调用（可选）

```bash
TOKEN='<server.apiToken>'
# curl MCP initialize（完整示例见 README MCP 章节 / troubleshooting）
curl -sS http://localhost/mcp \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl-demo","version":"0.1.0"}}}'
```

MCP 端点 `http://<host>/mcp`（**仅网关**，本机 `http://localhost/mcp`；控制端 3001 无 `/mcp`）；无状态 JSON 响应（无 session）；**31 个工具**（10 文档/搜索 + 14 仓库分类/标签 + 6 代理 + 1 系统）；Bearer/`x-api-token`；配置 token 时缺失/错误 401，未配置 token 仅回环（远程 403）。详见 [README 的 MCP 服务](../../README.md#mcp-服务)、[troubleshooting MCP 段](./troubleshooting.md#mcp-服务问题)。

## 5. systemd 服务（Linux 服务器）

推荐使用专用用户 `sciwork`、配置 `/etc/sciwork/config.yaml`、数据 `/var/lib/sciwork`、代码/构建 `/opt/sciwork`（可按实际路径调整）。

```bash
# 1) 用户与目录
sudo useradd --system --home /var/lib/sciwork --shell /usr/sbin/nologin sciwork || true
sudo mkdir -p /opt/sciwork /etc/sciwork /var/lib/sciwork
sudo chown -R sciwork:sciwork /opt/sciwork /etc/sciwork /var/lib/sciwork

# 2) 在 /opt/sciwork 安装、初始化、构建（以 sciwork 用户；首次 token 只打印一次）
sudo -u sciwork -H bash -lc 'cd /opt/sciwork && pnpm install --frozen-lockfile'
sudo -u sciwork -H bash -lc 'cd /opt/sciwork && node scripts/init-config.mjs \
  --config /etc/sciwork/config.yaml --data-dir /var/lib/sciwork \
  --host 127.0.0.1 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80'
sudo -u sciwork -H bash -lc 'cd /opt/sciwork && pnpm build'
```

`/etc/systemd/system/sciwork.service`：

```ini
[Unit]
Description=sciwork document dock (control API + gateway + MCP)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=sciwork
Group=sciwork
WorkingDirectory=/opt/sciwork
Environment=NODE_ENV=production
Environment=SCIWORK_CONFIG=/etc/sciwork/config.yaml
# 可选：EnvironmentFile=-/etc/sciwork/sciwork.env（0600，属主 sciwork）
ExecStart=/usr/bin/node /opt/sciwork/dist/server/index.js
Restart=on-failure
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=20

# 非 root 绑定 80；若不需要非 root 80/系统不支持可调整
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE

NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=/var/lib/sciwork

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sciwork
sudo systemctl status sciwork --no-pager
journalctl -u sciwork -f
curl -s http://127.0.0.1:3001/api/v1/health
sudo systemctl restart sciwork
```

- `ExecStart` 的 node 路径按 `command -v node` 替换；`WorkingDirectory` 需含 `dist/server/index.js` 与 `dist/public`（或设 `SCIWORK_WEB_DIST_DIR`）。若 Node 装在 nvm/volta 下，systemd 默认 PATH 可能找不到，请用绝对路径。
- 权限：`/etc/sciwork/config.yaml` 0600、属主 `sciwork`（在 ext4 上 `chmod 600` 应保留；WSL `/mnt/c` 可能不保留）；`/var/lib/sciwork` 可写（SQLite/WAL、`repos/`）。`ProtectSystem=strict` 下只有 `ReadWritePaths` 可写；如 dataDir 改到 `/home/...` 需调整 `ProtectHome`；如日志写文件，将日志目录加入 `ReadWritePaths`。
- 80：`AmbientCapabilities=CAP_NET_BIND_SERVICE`（systemd 支持时）；或 root 运行（不推荐）/前置代理转发到非 80 网关端口（改 `gatewayPort`/`SCIWORK_GATEWAY_PORT`）。
- 升级：以 sciwork 用户执行 `pnpm install --frozen-lockfile && pnpm build` → `sudo systemctl restart sciwork`；同结构升级配置/DB 保留。**v0.9.x → v0.10.0** 需先按 [配置参考 §7.1](./configuration.md#71-从-v09x-升级到-v0100破坏性标识统一) 迁移默认路径/DB 文件名/env/systemd；**升级到含仓库分类/标签改造的 0.10.0** 前先停服务备份 `sciwork.db`（含 WAL/SHM）与 dataDir，首次启动自动迁移 schema v3（不可回滚）；回滚切回旧代码重建/重启并恢复备份与旧 DB。日志默认 journald（`journalctl -u sciwork`）；`SCIWORK_LOG_FILE` 设置后写文件、不再 stdout。停止：`sudo systemctl stop sciwork`（SIGTERM 优雅退出）。旧 v0.8 的 `serve --stop`/pid 已随 CLI 删除。

## 6. 反向代理 / 域名 / HTTPS（摘要）

- 域名 DNS A/AAAA → 服务器；防火墙通常只放行 80/443（SSH 按需）；**控制 API 3001 不直接对外**；网关默认 `0.0.0.0:80` 对网络可见；用户路由（Gitea 等）无 sciwork 认证，由服务自身认证负责。
- HTTPS：Caddy/Nginx 在 443 终止 TLS → `127.0.0.1:80`（网关），或配置 `server.tls`（手工证书；控制与网关同时 HTTPS；无 ACME/续期）。MCP `/mcp` 也经网关，反代不要剥离 `/mcp`，保留 `Authorization`/`x-api-token` 头。
- 根 `/` 门户、`/sciwork/` 工作台、`/mcp`；`/sciwork` 与 `/mcp` 为保留前缀；手动 `/gitea` 见 §2.4；Caddy 示例与更多见 [README 反向代理章节](../../README.md#反向代理域名与-https) / [proxy.md](./proxy.md)。

## 7. Docker 部署（可选，v0.9.1）

> 仅作**可选**；主推方式一（Node/systemd）。Docker 仅构建**根目录 `Dockerfile`** 的单应用 `sciwork` 镜像：只运行 sciwork（文档库/搜索、工作台、网关/门户、MCP、通用代理），不含其它服务容器、不提供多容器部署或部署脚本。Gitea 等外部服务由你自行运行——可作为文档仓库来源或 upstream，通过手动 `/gitea` 路由接入。

```bash
# ① 仓库根构建（多阶段：node:22-alpine、pnpm 10.18.0、pnpm install --frozen-lockfile → pnpm build → 生产依赖；
#    runtime 含 git/ssh；入口 node dist/server/index.js）
docker build -t sciwork:local .

# ② 在宿主机生成配置/令牌（scripts/ 不在镜像内；需 Node ≥20 与仓库依赖已安装）
mkdir -p ./sciwork-config ./sciwork-data
node scripts/init-config.mjs \
  --config ./sciwork-config/sciwork.yaml \
  --data-dir /data \
  --host 0.0.0.0 --port 3001 \
  --gateway-host 0.0.0.0 --gateway-port 80
# 首次打印 32 字符 token（仅本次，立即保存）；配置 0600。
# --data-dir /data 是容器内路径；宿主数据目录由 -v 挂载。

# ③ 启动（网关 80；控制口仅映射到宿主回环）
docker run -d --name sciwork \
  -p 80:80 -p 127.0.0.1:3001:3001 \
  -v "$PWD/sciwork-config:/config" \
  -v "$PWD/sciwork-data:/data" \
  sciwork:local

# ④ 验证
curl -s http://127.0.0.1:3001/api/v1/health     # {"status":"ok","name":"sciwork","version":"0.10.0",...}
curl -s http://localhost/sciwork/api/v1/health   # 经网关；health 免 token
docker logs -f sciwork
```

- **路径**：镜像 `ENV SCIWORK_CONFIG=/config/sciwork.yaml`；宿主 `<config-dir>` → `/config`，即宿主机 `./sciwork-config/sciwork.yaml` 对应容器 **`/config/sciwork.yaml`**；数据目录 **`/data`**（配置 `dataDir: /data`；宿主 `<data-dir>` → `/data`，含 `sciwork.db`、`repos/`）。如改配置文件名需自行 `-e SCIWORK_CONFIG=/config/<name>`；推荐保持 `sciwork.yaml`。
- **`init-config` 必须在宿主机执行**：`scripts/` 被 `.dockerignore` 排除，镜像内没有 init-config；它只写配置/令牌、不启动服务；`--config` 用宿主机路径，`--data-dir /data` 是容器内路径。已有 token 默认不覆盖/不重印；`--force` 轮换后 `docker restart sciwork` 并更新 Web/MCP 客户端。token 查看 `<config-dir>/sciwork.yaml` 的 `server.apiToken`（0600，勿外传）。
- **访问入口**（与方式一相同）：`http://localhost/` 门户、`http://localhost/sciwork/` 工作台（右上角填 token）、`http://localhost/mcp` MCP（无状态 JSON Streamable HTTP、31 工具；仅网关）、`http://127.0.0.1:3001/` 控制端直连（仅宿主回环）。`/mcp` 与 `/sciwork` 保留前缀。80 被占用可 `-p 18080:80`，访问 `http://localhost:18080/sciwork/` 与 `http://localhost:18080/mcp`（容器内仍 80）。
- **手动 `/gitea` 路由（无 CLI；不自动）**：Gitea 自行运行；Web `/routes` 或宿主机 curl：

  ```bash
  TOKEN='<sciwork-config/sciwork.yaml 的 server.apiToken>'
  curl -sS -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
    -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
    -d '{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://host.docker.internal:3000"],"healthCheck":{"path":"/api/healthz"}}'
  ```

  upstream 必须是**容器内可达的 Gitea 地址**（Gitea 在宿主机可用 `http://host.docker.internal:3000`，Linux 可在 `docker run` 加 `--add-host=host.docker.internal:host-gateway`；或宿主机内网 IP/其他地址；不要写宿主 `127.0.0.1`）。Gitea `ROOT_URL` 与外部地址一致；带子路径（如 `https://example.com/gitea/`）时路由用 `stripPrefix: true`；健康路径 `/api/healthz`。`/gitea` 200 后门户出现卡片；`/sciwork`、`/mcp` 保留前缀拒。

- **备份/升级/清理**：备份宿主 `<config-dir>` 与 `<data-dir>`；`docker rm -f sciwork` 不会删除 bind mount 数据；重建镜像后重新 `docker run`；修改配置后 `docker restart sciwork`。旧 v0.9.0 及更早的多容器 Docker 部署已在 v0.9.1 移除，仅 CHANGELOG 历史；如仍在使用，备份后改用根 Dockerfile 或方式一；旧 Gitea 数据不由本项目接管。**v0.10.0** Docker 结构不变，但宿主机 config/data/DB 文件名与 env/SCIWORK 标识需按 [配置参考 §7.1](./configuration.md#71-从-v09x-升级到-v0100破坏性标识统一) 迁移（DB 改名 `sciwork.db`、env `SCIWORK_*`）。**仓库分类/标签改造的 schema v3 迁移**在容器首次启动新镜像时自动执行（不可回滚）；升级前备份宿主 `<data-dir>` 中的 `sciwork.db`（含 WAL/SHM），详见 [配置参考 §7.1.1](./configuration.md#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移)。
- **安全**：容器内以 root 运行；只暴露网关 80 所需网络，控制端 `127.0.0.1:3001` 仅宿主回环，**不要**映射到 `0.0.0.0`；挂载的 config/data 权限/备份加密；`docker inspect` 可能暴露 token；用户路由（Gitea 等）无 sciwork 认证，由外部服务自身认证 + TLS/防火墙保护；工作台 API 与 `/mcp` 由 token 保护；镜像/基础镜像更新由部署者负责。HTTPS 见上一节（反代到宿主 80，透传 `/mcp`、`/sciwork`、`/gitea` 与鉴权头）。
- 镜像真实构建/短测数字见 [README 验证表](../../README.md#验证方法与结果)：v0.9.1 根 Dockerfile 实测约 405 MB、token 401/200、MCP 等保留为历史；**v0.10.0 未重跑 Docker 镜像构建（仅 env/路径标识同步；方式一 smoke 20/20 为改造前历史基线；仓库分类/标签改造后的 Docker/smoke 待 Lead 复跑）**。

## 8. 卸载 / 重置 / WSL 注意

```bash
# 停服务（systemd）后，确认路径再清理（不可恢复）
sudo systemctl stop sciwork
rm -rf /var/lib/sciwork          # 或 ~/.sciwork；会丢 DB/索引/检出副本
rm -f /etc/sciwork/config.yaml   # 或 ~/.config/sciwork/config.yaml
# 可选：删除 /opt/sciwork（代码/构建）
```

- 上游 GitHub/Gitea 仓库不在本机；删除 `dataDir` 不会删上游，但本机导入登记/路由/索引会丢，需要重新添加。
- **WSL/Windows**：推荐在 WSL 完成安装/构建/运行；Windows 只开浏览器 `http://localhost/sciwork/`。`/mnt/c` 上 git 克隆/大量小文件较慢且可能不保留 0600/chown；生产或长期运行请放 WSL 原生文件系统/Linux ext4。配置中的路径用 WSL 视角（`/mnt/c/...` 或 `~/...`）；不要 Windows Node 与 WSL Node 混跑（better-sqlite3 原生模块不匹配）。`~` 是 WSL 用户家目录，不是 `C:\Users\...`。`*.localhost` 不解析时在 Windows hosts 加 `127.0.0.1 app.localhost` 或改用 `/prefix` 路由。
- 旧 v0.2 Docker 容器/卷与旧多容器 Docker 部署不属于当前单应用；不要误删不属于你的旧容器；根 Dockerfile 单应用的数据在宿主 `<data-dir>`（挂载 `/data`），配置在 `<config-dir>/sciwork.yaml`。
- **从旧版本升级**见 [配置参考 §7](./configuration.md#7-从旧版升级到-v0100) 与 [README 已知限制/升级](../../README.md#已知限制与历史升级)；**v0.10.0 标识统一迁移见 [配置参考 §7.1](./configuration.md#71-从-v09x-升级到-v0100破坏性标识统一)**；**仓库分类/标签改造（schema v3）迁移见 [配置参考 §7.1.1](./configuration.md#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移)**。

## 9. 下一步

- [配置参考](./configuration.md)（`init-config` 全参数、字段/环境变量、TLS、升级）
- [反向代理与网关](./proxy.md)（手动 `/gitea`、保留前缀、SSRF）
- [文档库、索引与搜索](./search.md)
- [GitHub / Gitea 文档仓库导入](./docs-import.md)
- [故障排查](./troubleshooting.md)（方式一/systemd/MCP/工作台）
- [安全边界](./security.md)
- [Docker 部署（可选）](#7-docker-部署可选v091) 与 [README Docker 章节](../../README.md#docker-部署可选v091)
- 回到 [README](../../README.md)
