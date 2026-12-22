# 安装与快速部署

> 适用于 sciwork **0.9.x**。主部署方式是 **方式一 Node**；下一步读 [配置参考](./configuration.md)，遇到问题看 [故障排查](./troubleshooting.md)。

sciwork 是一个**单应用、单 package** 的本地开发坞：GitHub / Gitea 仓库文档库、中文全文搜索、MCP 工具服务、通用动态反向代理与 Web 网关工作台。v0.9.0 起：

- **没有 CLI**：旧 CLI（v0.8 及更早的命令）已删除，不再提供；`apps/cli`、`@devdock/cli` 不存在。
- **主推方式一 Node**：`pnpm install --frozen-lockfile` → `node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js`；配置/令牌用 `init-config`，进程守护用 systemd/supervisor，日常管理用 **Web / HTTP API / MCP**。
- **Docker 可选**：`dockers/` + `pnpm run deploy-docker.mjs`（sciwork + Gitea 自包含）；不是主流程，详见 [Docker 部署（可选）](#7-docker-部署可选v090) 与 [`dockers/README.md`](../../dockers/README.md)。
- 兼容旧标识：`DEVDOCK_*`、`~/.config/devdock/config.yaml`、`~/.devdock`、`/devdock`、`devdock.db`、`x-devdock-workbench-path` 等；旧配置/数据无需迁移。

## 1. 前置条件

| 依赖            | 要求                                                | 说明                                                                                                                                 |
| --------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Node.js         | **≥ 20，推荐 22 LTS**                               | `engines.node >=20`、tsup `node20`；请用 WSL/Linux/macOS 的 Node；服务器 systemd 中 `/usr/bin/node` 按 `command -v node` 调整        |
| pnpm            | **10.18.0**（`packageManager`；`engines.pnpm >=9`） | 单 package、**无 workspace**；`corepack enable && corepack prepare pnpm@10.18.0 --activate`；安装用 `pnpm install --frozen-lockfile` |
| git（可选）     | 建议 ≥ 2.25                                         | 仅服务端文档仓库导入/同步（`docs/repos`、MCP 仓库工具）需要；缺失不影响启动                                                          |
| 浏览器          | 现代浏览器                                          | 工作台 `http://localhost/devdock/`；导航门户 `http://localhost/`；本机直连 `http://127.0.0.1:3001/`                                  |
| systemd（可选） | Linux systemd                                       | 服务器常驻推荐；见 §5；也可用其它 supervisor/前台运行                                                                                |
| Docker（可选）  | Docker Engine + Compose v2 + Node ≥20/pnpm          | 仅 `dockers/` 可选部署（sciwork + Gitea）；主方式一不需要 Docker                                                                     |

- **`pnpm.onlyBuiltDependencies`**：pnpm 10 默认不执行依赖的安装脚本；根 `package.json` 显式允许 `better-sqlite3` 与 `esbuild` 运行原生下载/编译。不要用 `--ignore-scripts` 跳过原生模块；Alpine/WSL 无预编译时需 `python3 make g++`（Docker 镜像的 builder 已安装）。若安装时提示 ignored build scripts，检查 pnpm 是否 10.18.0/lockfile 是否一致。
- **端口默认**（新配置；已有配置显式值保留）：控制 API/Web `127.0.0.1:3001`（仅本机、不直接对外）；网关 `0.0.0.0:80`（服务器可直接部署、本机 `localhost` 80 省略端口），并提供门户 `/`、工作台 `/devdock/`、**MCP `/mcp`（仅网关）**；用户路由示例 `/gitea`（手动添加）。
- **80 端口**：Linux 绑定 80 需 root 或 `CAP_NET_BIND_SERVICE`（systemd 示例用 `AmbientCapabilities`）；被占用/无权限或只想本机使用：`node scripts/init-config.mjs --gateway-host 127.0.0.1 --gateway-port 18480`（新配置；已有配置编辑后重启）；之后 URL 带端口，如 `http://localhost:18480/devdock/`。
- **开发环境**：Node 22 LTS + pnpm 10.18.0；WSL2 推荐；Windows 原生可运行但脚本/文档按 POSIX 编写，推荐 WSL。旧的 `pnpm -r ...`、`pnpm --filter @devdock/web` 属于 v0.8 workspace 历史，v0.9 已改为根脚本 `pnpm build/typecheck/lint/test`。

## 2. 方式一：Node 直接部署（主推）

在仓库根目录执行：

```bash
# ① 安装依赖（单 package；允许 better-sqlite3/esbuild 原生构建）
pnpm install --frozen-lockfile

# ② 生成/更新 config.yaml 与 API 令牌（默认 ~/.config/devdock/config.yaml、~/.devdock）
node scripts/init-config.mjs

# ③ 构建后端与前端 → dist/server/index.js + dist/public/
pnpm build

# ④ 启动单进程（控制 API 127.0.0.1:3001 + 网关 0.0.0.0:80）；Ctrl+C 优雅退出
node dist/server/index.js
```

首次输出会包含**一行只打印一次的 API 令牌**（写入 0600 配置的 `server.apiToken`）；立即保存。启动后：

- 打开 **网关工作台** `http://localhost/devdock/`（或先开门户 `http://localhost/`；本机直连 `http://127.0.0.1:3001/` 也可）；
- 右上角「**API 令牌**」填入该 token（本机直连与网关工作台都需要；CLI 已删除，无自动读配置的客户端）；
- `curl -s http://127.0.0.1:3001/api/v1/health` → `{"status":"ok","name":"sciwork","version":"0.9.0",...}`（免 token）；经网关 `/devdock/api/v1/health` 同样免 token；
- 根 `/` 是导航门户；**不会自动创建任何用户路由**（除内置工作台/门户与 MCP `/mcp`）；Gitea 等用 Web `/routes` 或 curl 手动添加（见 [proxy.md](./proxy.md) / 下文 §4）；
- 文档库初始为空：用 Web「添加仓库」或 HTTP API/MCP 添加 GitHub/Gitea 仓库；`docs/sample` 只是示例文件，不自动索引。

### 2.1 配置与令牌（`init-config` 摘要）

```bash
node scripts/init-config.mjs --help
node scripts/init-config.mjs \
  --config ~/.config/devdock/config.yaml --data-dir ~/.devdock \
  --host 127.0.0.1 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80 \
  --workbench-path /devdock
node scripts/init-config.mjs --force        # 重新生成 token 并重写配置（保留其它字段）
```

- 首次/无 token：生成 24 随机字节 base64url（**32 字符**）token，写入 0600 配置；**只在本次 stdout 打印一次**；不写日志/其它文件。
- 已有配置且有 token（未加 `--force`）：**不覆盖、不重印 token**，直接提示并退出；此时传入的其他参数不会应用。已有配置但无 token：补写 token 并保存。`--force`：重新生成 token、重写配置（保留 `tls` 等其它字段；显式参数覆盖对应字段）。
- 只初始化配置，**不启动服务/不构建**；非法参数/端口冲突/非法 `workbenchPath`/坏 YAML → stderr 中文错误、退出码 1、不写半成品。全部参数/行为见 [配置参考 §2](./configuration.md#2-配置初始化scriptsinit-configmjs)。
- 配置路径：`--config` > `DEVDOCK_CONFIG` > `~/.config/devdock/config.yaml`；`--data-dir` 相对当前 cwd 并写成绝对路径。`DEVDOCK_API_TOKEN`（16–256、无换行）可在新建/补写/`--force` 时指定新 token（不回显）；已有合法 token 且未 `--force` 不覆盖/不重印（此时即使设置也不生效）；要轮换用 `--force` 或编辑配置。
- 修改端口/主机/工作台路径/轮换 token 后需重启 `node dist/server/index.js`（systemd：`systemctl restart sciwork`）；旧 CLI-only 环境变量（`DEVDOCK_DATA_DIR`、`DEVDOCK_SERVE_TIMEOUT_MS`、`DEVDOCK_NO_OPEN` 等）不再读取。

### 2.2 添加第一个文档仓库（Web 或 curl；无 CLI）

**Web**：`http://localhost/devdock/` → 右上角填 token → 首页「添加仓库」→ 输入 GitHub/Gitea 仓库 URL → 选择候选 docs 文件夹 → 添加。添加成功后首页显示仓库卡片与文档；仓库详情 `/repos/<name>` 有文件夹树；`/index` 查看/重建索引；`/routes` 管理代理。

**curl（服务端本机；token 来自配置）**：

```bash
TOKEN='<server.apiToken>'
# 发现候选 docs 文件夹（可带 ref）
curl -sS -X POST http://127.0.0.1:3001/api/v1/docs/repos/discover \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo"}'
# 添加（folder 可省略；自动选推荐/唯一 docs；title/ref/description 可选）
curl -sS -X POST http://127.0.0.1:3001/api/v1/docs/repos \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://github.com/owner/repo","folder":"docs"}'
# 列表 / 同步 / 移除
curl -sS -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/repos
curl -sS -X POST -H "x-api-token: $TOKEN" -H 'content-type: application/json' -d '{}' \
  http://127.0.0.1:3001/api/v1/docs/repos/<name>/sync
curl -sS -X DELETE -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/repos/<name>
```

> 旧 CLI 的文档命令已随 CLI 删除；MCP 的 `list_doc_repos`/`discover_doc_repo`/`add_doc_repo`/`sync_doc_repo`/`remove_doc_repo` 也可用。Git 私有仓库用服务端运行用户的 credential helper/SSH；文档仓库导入是显式出站访问，不受网关 SSRF 白名单限制。

### 2.3 验证首次启动

```bash
TOKEN='<server.apiToken>'
curl -s http://127.0.0.1:3001/api/v1/health          # 免 token；version 0.9.0
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/stats
curl -s -o /dev/null -w 'portal=%{http_code}\n' http://localhost/
curl -s -o /dev/null -w 'workbench=%{http_code}\n' http://localhost/devdock/
curl -s -o /dev/null -w 'workbench-health=%{http_code}\n' http://localhost/devdock/api/v1/health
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
- 添加后门户出现 `gitea` 卡片；`/gitea/` 200；`/` 根路由可覆盖门户；`/devdock` 与 `/mcp` 保留前缀不能占用。
- Docker 可选部署时 upstream 用 compose 服务名 `http://gitea:3000`（不是宿主 `127.0.0.1:3000`）；见 §7。

### 2.5 停止、重启、升级

- 前台运行：`Ctrl+C`（SIGINT 优雅退出）；后台请用 systemd（§5）或 supervisor。**没有** `serve --stop`/pid 命令。
- 升级：`git pull`/更新代码 → `pnpm install --frozen-lockfile` → `pnpm build` → 重启进程/systemd；配置/数据无需重跑 `init-config`（要轮换 token 或改端口才需要）。
- 日志：默认 stdout（systemd → journald）；可设 `DEVDOCK_LOG_FILE=/var/log/sciwork/server.log`（写文件、不再 stdout；目录需可写）。`DEVDOCK_LOG_LEVEL` 调级别。

## 3. 开发模式

```bash
# 终端 A：后端热重载（tsx watch src/server/index.ts；需已有配置）
pnpm dev

# 终端 B：Vite 前端开发服务器 http://localhost:5173（/api → 127.0.0.1:3001）
pnpm dev:web
```

- `pnpm dev:web` 只做前端；需要 3001 上的后端在运行；默认 CORS 允许 `http://localhost:5173`/`http://127.0.0.1:5173`；Vite 开发服务器不经过 `/devdock` 工作台 base（生产构建才由 server 按入口注入 `<base href>`）。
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

MCP 端点 `http://<host>/mcp`（**仅网关**，本机 `http://localhost/mcp`；控制端 3001 无 `/mcp`）；无状态 JSON 响应（无 session）；17 个工具；Bearer/`x-api-token`；配置 token 时缺失/错误 401，未配置 token 仅回环（远程 403）。详见 [README 的 MCP 服务](../../README.md#mcp-服务)、[troubleshooting MCP 段](./troubleshooting.md#mcp-服务问题)。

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
Environment=DEVDOCK_CONFIG=/etc/sciwork/config.yaml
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

- `ExecStart` 的 node 路径按 `command -v node` 替换；`WorkingDirectory` 需含 `dist/server/index.js` 与 `dist/public`（或设 `DEVDOCK_WEB_DIST_DIR`）。若 Node 装在 nvm/volta 下，systemd 默认 PATH 可能找不到，请用绝对路径。
- 权限：`/etc/sciwork/config.yaml` 0600、属主 `sciwork`（在 ext4 上 `chmod 600` 应保留；WSL `/mnt/c` 可能不保留）；`/var/lib/sciwork` 可写（SQLite/WAL、`repos/`）。`ProtectSystem=strict` 下只有 `ReadWritePaths` 可写；如 dataDir 改到 `/home/...` 需调整 `ProtectHome`；如日志写文件，将日志目录加入 `ReadWritePaths`。
- 80：`AmbientCapabilities=CAP_NET_BIND_SERVICE`（systemd 支持时）；或 root 运行（不推荐）/前置代理转发到非 80 网关端口（改 `gatewayPort`/`DEVDOCK_GATEWAY_PORT`）。
- 升级：以 sciwork 用户执行 `pnpm install --frozen-lockfile && pnpm build` → `sudo systemctl restart sciwork`；配置/DB 保留。回滚切回旧代码重建/重启并恢复备份。日志默认 journald（`journalctl -u sciwork`）；`DEVDOCK_LOG_FILE` 设置后写文件、不再 stdout。停止：`sudo systemctl stop sciwork`（SIGTERM 优雅退出）。旧 v0.8 的 `serve --stop`/pid 已随 CLI 删除。

## 6. 反向代理 / 域名 / HTTPS（摘要）

- 域名 DNS A/AAAA → 服务器；防火墙通常只放行 80/443（SSH 按需）；**控制 API 3001 不直接对外**；网关默认 `0.0.0.0:80` 对网络可见；用户路由（Gitea 等）无 sciwork 认证，由服务自身认证负责。
- HTTPS：Caddy/Nginx 在 443 终止 TLS → `127.0.0.1:80`（网关），或配置 `server.tls`（手工证书；控制与网关同时 HTTPS；无 ACME/续期）。MCP `/mcp` 也经网关，反代不要剥离 `/mcp`，保留 `Authorization`/`x-api-token` 头。
- 根 `/` 门户、`/devdock/` 工作台、`/mcp`；`/devdock` 与 `/mcp` 为保留前缀；手动 `/gitea` 见 §2.4；Caddy 示例与更多见 [README 反向代理章节](../../README.md#反向代理域名与-https) / [proxy.md](./proxy.md)。

## 7. Docker 部署（可选，v0.9.0）

> 仅作**可选**；主推方式一。Docker 文件与 `dockers/README.md` 已按 v0.9 单应用更新（pnpm 10.18.0、`pnpm build` → `dist/server/index.js` + `dist/public`、无 CLI；§0 也给出方式一流程）；**完整说明以 [`dockers/README.md`](../../dockers/README.md) 为准**。Docker 部署不自动创建路由、不含 act_runner、不改变业务逻辑；无 CLI，手动 `/gitea` 用 Web/curl。

- `dockers/`：`Dockerfile`、`compose.yaml`（`sciwork` + `gitea/gitea:1.26`）、`.env.example`、`config/sciwork.yaml`、`data/{sciwork,gitea}`、`README.md`；`scripts/deploy-docker.mjs`（`pnpm run deploy-docker.mjs`：`init`/`up`/`down`/`restart`/`logs [service]`/`ps`/`help`）。
- 典型：`pnpm run deploy-docker.mjs init` → 编辑 `dockers/.env`（`SCIWORK_PUBLIC_URL`/`HOST` 与实际访问一致）→ `pnpm run deploy-docker.mjs up` → `http://<Public>/devdock/` 填 token → Web `/routes` 或 curl 添加 `/gitea`（upstream `http://gitea:3000`，`stripPrefix: true`，健康 `/api/healthz`）；首次 Gitea 安装 `http://<Public>/gitea/`；Gitea `ROOT_URL` 带 `/gitea/`。
- 旧 `docker run` Gitea 迁移（停旧容器/备份/复制 `/data` → `dockers/data/gitea`/`chown -R 1000:1000`/勿覆盖）、DNS/ICP 现实（`henize.icu` 根无 A/AAAA、`www` 被阿里云 ICP 403；Compose 不解决 DNS/备案）、端口/变量/备份见 `dockers/README.md`。
- 宿主机运行部署脚本需 Node ≥20 + pnpm（或 `node scripts/deploy-docker.mjs`）与 Docker Engine/Compose v2；镜像内 Node 22/pnpm 构建。Docker 验证数字见 [README 验证表](../../README.md#验证方法与结果)（v0.9 已补全）。

## 8. 卸载 / 重置 / WSL 注意

```bash
# 停服务（systemd）后，确认路径再清理（不可恢复）
sudo systemctl stop sciwork
rm -rf /var/lib/sciwork          # 或 ~/.devdock；会丢 DB/索引/检出副本
rm -f /etc/sciwork/config.yaml   # 或 ~/.config/devdock/config.yaml
# 可选：删除 /opt/sciwork（代码/构建）
```

- 上游 GitHub/Gitea 仓库不在本机；删除 `dataDir` 不会删上游，但本机导入登记/路由/索引会丢，需要重新添加。
- **WSL/Windows**：推荐在 WSL 完成安装/构建/运行；Windows 只开浏览器 `http://localhost/devdock/`。`/mnt/c` 上 git 克隆/大量小文件较慢且可能不保留 0600/chown；生产或长期运行请放 WSL 原生文件系统/Linux ext4。配置中的路径用 WSL 视角（`/mnt/c/...` 或 `~/...`）；不要 Windows Node 与 WSL Node 混跑（better-sqlite3 原生模块不匹配）。`~` 是 WSL 用户家目录，不是 `C:\Users\...`。`*.localhost` 不解析时在 Windows hosts 加 `127.0.0.1 app.localhost` 或改用 `/prefix` 路由。
- 旧 v0.2 Docker 容器/卷、旧 `devdock-gitea-1`/`devdock-runner-1` 参考容器不属于当前单应用；不要误删；Docker 可选部署数据在 `dockers/data`。
- **从旧版本升级**见 [配置参考 §7](./configuration.md#7-从旧版升级到-v090) 与 [README 已知限制/升级](../../README.md#已知限制与历史升级)。

## 9. 下一步

- [配置参考](./configuration.md)（`init-config` 全参数、字段/环境变量、TLS、升级）
- [反向代理与网关](./proxy.md)（手动 `/gitea`、保留前缀、SSRF）
- [文档库、索引与搜索](./search.md)
- [GitHub / Gitea 文档仓库导入](./docs-import.md)
- [故障排查](./troubleshooting.md)（方式一/systemd/MCP/工作台）
- [安全边界](./security.md)
- [Docker 部署（可选）](../../dockers/README.md)
- 回到 [README](../../README.md)
