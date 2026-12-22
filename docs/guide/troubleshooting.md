# 故障排查

> 适用于 devdock 0.2.x。先看 §1 的快速定位，再按主题查找。相关：[安装](./installation.md) · [配置](./configuration.md) · [代理](./proxy.md) · [Docker](./docker.md)。

## 1. 快速定位

```bash
# 环境与进程
node -v; pnpm -v; docker version; docker compose version
pnpm devdock doctor            # 环境/配置/数据目录/SQLite/Docker/控制 API/Web 资源/仓库入口自检（只读）
pnpm devdock status            # 环境是否就绪、容器状态、控制台/Gitea 地址

# 服务是否活着
curl -i http://127.0.0.1:3001/api/v1/health
curl -s http://127.0.0.1:3001/api/v1/docs/stats
curl -s http://127.0.0.1:3001/api/v1/docker/status
curl -s http://127.0.0.1:3001/api/v1/proxy/routes

# 端口与日志
ss -ltnp | grep -E ':(3001|8080|3000|2222)\b' || true
tail -n 100 ~/.devdock/logs/server.log
pnpm devdock logs gitea --tail 100
pnpm devdock logs runner --tail 100
```

| 现象                             | 优先看                                                 |
| -------------------------------- | ------------------------------------------------------ |
| `docker` 报 permission denied    | [Docker socket 权限](#docker-socket-权限)              |
| 端口被占用 / 容器起不来          | [端口冲突](#端口冲突)                                  |
| 网关 502 / 504 / 403 / 404 / 503 | [代理与网关](#代理与网关)                              |
| 打开 `/` 是 404 JSON 或页面空白  | [Web 未构建 / 页面异常](#web-未构建--页面异常)         |
| 主题切换 / 深色模式不生效        | [主题切换 / 深色模式不生效](#主题切换--深色模式不生效) |
| 搜索不到文档 / 文档缺失          | [索引与搜索](#索引与搜索)                              |
| runner 不在线 / 作业一直等待     | [Docker 与 Gitea / Runner](#docker-与-gitea--runner)   |
| 启动时报配置错误、401/403        | [配置与启动](#配置与启动)                              |
| 日志在哪、如何带 requestId 查    | [日志位置与采集](#日志位置与采集)                      |
| 想清空数据/重来                  | [重置与清理](#重置与清理)                              |

> 本页命令默认配置为 `~/.config/devdock/config.yaml`、数据目录 `~/.devdock`、端口 3001/8080/3000/2222；如改了配置请替换。

## Docker socket 权限

**症状**：`docker info` 报 `permission denied while trying to connect to the Docker daemon socket`；`devdock status` 显示 `permissionDenied: true` / 提示当前用户无权访问 Docker socket；`init --yes` / `up` 失败。

**Linux / WSL（Docker Engine）**：

```bash
id -nG                           # 看是否在 docker 组
sudo usermod -aG docker "$USER"  # 将当前用户加入 docker 组
# 重新登录（WSL 可 wsl --shutdown 后在 Windows 重开终端，或退出当前会话再进）
newgrp docker                    # 当前 shell 临时生效（不必重启时）
docker info                      # 能输出 Server 信息即成功
```

- 组变更对**已登录会话**不生效，必须重新登录；
- 不要用 `chmod 666 /var/run/docker.sock` 或把 socket 暴露给不可信用户——这等价于把宿主机 root 权限交出去；
- 使用 Docker Desktop（Windows/macOS）：确认 Docker Desktop 正在运行，并在 **Settings → Resources → WSL Integration** 中为你的发行版启用集成；
- 使用 `sudo` 运行 devdock 会以 root 身份写 `~/.devdock`/`~/.config`，导致后续普通用户无权读写；不推荐。把用户加入 `docker` 组，或使用 rootless Docker。

**验证**：

```bash
docker info --format '{{.ServerVersion}}'
docker compose version
pnpm devdock doctor
```

## 端口冲突

**症状**：`init` 提示端口被占用；`up` 报端口已分配；服务启动报 `EADDRINUSE`；`/api/v1/health` 连不上但进程似乎存在。

```bash
# 谁占用了端口（Linux/WSL）
ss -ltnp | grep -E ':(3001|8080|3000|2222)\b' || true
lsof -iTCP:3001 -sTCP:LISTEN
ps -fp "$(cat ~/.devdock/devdock.pid 2>/dev/null || true)" 2>/dev/null || true
```

- 本机已有 `local-workbench-*` 等容器占用 `2222` 等端口是预期情况——**不要停止/删除它们**；给 devdock 换端口：

  ```yaml
  server:
    port: 13001
    gatewayPort: 18080
  gitea:
    webPort: 13000
    sshPort: 12222
  ```

  改完重启 `serve`，并 `pnpm devdock up` 让 compose 使用新端口；

- `gitea.deploy: true` 时 3001/8080/3000/2222 四个端口必须互不相同，否则配置校验失败（会明确给出冲突字段）；
- `pnpm devdock init` 交互会建议空闲端口；`--yes` 自动选空闲端口；再次 `init` 会沿用正在运行的本项目容器端口；
- 被旧的 devdock 进程占用：`pnpm devdock serve --stop`（或 `kill $(cat ~/.devdock/devdock.pid)`）；pid 文件过期时先确认进程存在再处理；不要盲杀其它 node 进程；
- Docker 容器占用 Gitea 端口：`pnpm devdock status` 看是否本项目容器已在运行；`pnpm devdock down` 后再 `up`；如果是别的容器，请换端口而不是停掉不认识的服务；
- 修改 `server.port`/`gatewayPort` 后，`devdock status` 和 `open` 会按新配置显示；浏览器书签/`ROOT_URL` 里的旧端口也要相应更新（Gitea 的 `ROOT_URL` 由配置推导，改后需 `up`）。

## 代理与网关

先确认**请求是否到达网关、路由是否匹配、upstream 是否可达、健康状态如何**：

```bash
# 1) 路由与健康状态（含每个 upstream 的 lastError/lastLatencyMs）
curl -s http://127.0.0.1:3001/api/v1/proxy/routes | python3 -m json.tool

# 2) 请求带 x-request-id，便于在日志里对齐
curl -i -H 'x-request-id: debug-1' http://localhost:8080/<prefix>/...
grep 'debug-1' ~/.devdock/logs/server.log

# 3) 绕过网关直连 upstream，区分「网关问题」还是「上游问题」
curl -i http://127.0.0.1:<upstreamPort>/<path>

# 4) 路由主机名不匹配时，用 Host 头验证
curl -i -H 'Host: gitea.localhost' http://127.0.0.1:8080/api/healthz
```

### 404 `NO_ROUTE`（路由不匹配）

- **`host` 只写主机名，不带端口**；`Host: gitea.localhost:8080` 匹配 `gitea.localhost`；
- 用 `127.0.0.1` 访问不会命中 `host: gitea.localhost` 的路由（Host 不匹配）；改用 `http://gitea.localhost:8080/...` 或用 curl `-H 'Host: ...'`；
- `prefix` 按**路径段边界**匹配：`/api` 不匹配 `/apix`；`/gitea` 不匹配 `/gitea2`；
- 路由被 `enabled: false`；或者你创建后只写了 DB、服务未刷新——用 Web `/routes` 或 CLI 写入，或重启 `serve`；
- 路由有 `host` 且比无 host 的路由优先；检查是否有更具体/更早的路由先命中；
- 网关端口（默认 8080）与控制台端口（3001）不同：`http://localhost:3001/api/...` 是管理 API，不是网关。

### path 模式 Gitea 的 404（最常见）

**现象**：`http://localhost:8080/gitea/api/healthz` 返回 404，但 `http://127.0.0.1:3000/api/healthz` 是 200；或浏览器访问 `/gitea/` 后跳转/资源 404。

原因：Gitea 1.26 在 `ROOT_URL=http://localhost:8080/gitea/` 时，HTTP 路由仍在自身根路径。因此自动/手动的 `gitea` 路由必须：

```text
name: gitea
host: null
prefix: /gitea
stripPrefix: true      ← 关键
upstreams: ["http://127.0.0.1:3000"]
healthCheck.path: /api/healthz
```

- 若 `stripPrefix: false`：网关转发 `/gitea/api/healthz` 给 Gitea → 404；
- 检查 Web `/routes` 中 `gitea` 路由的 `stripPrefix`；或 CLI `pnpm devdock routes list`；
- 修复：在 Web 编辑该路由（开启「剥离前缀」），或删除后重新 `pnpm devdock init` / 在 `/routes` 重建；也可直接调用 API：

  ```bash
  curl -s http://127.0.0.1:3001/api/v1/proxy/routes | python3 -m json.tool
  # 找到 gitea 路由 id 后：
  curl -s -X PUT http://127.0.0.1:3001/api/v1/proxy/routes/<id> \
    -H 'content-type: application/json' \
    -d '{"name":"gitea","host":null,"prefix":"/gitea","stripPrefix":true,"upstreams":["http://127.0.0.1:3000"],"healthCheck":{"enabled":true,"path":"/api/healthz","intervalMs":15000,"timeoutMs":3000,"failThreshold":3,"recoverThreshold":2,"removeUnhealthy":true}}'
  ```

  （若启用了 `apiToken`，加 `-H 'x-api-token: ...'`；PUT 会整体替换路由，`headers` 等字段按现有值带上，建议优先用 Web 表单。）

- 修改 `gitea.exposure` 后也要 `pnpm devdock up`（更新 `ROOT_URL`）并确认路由；浏览器可能有旧缓存/重定向，用无痕窗口或清缓存再试；
- subdomain 模式下：确认访问的是 `http://gitea.localhost:8080/`，路由 `host=gitea.localhost`、`stripPrefix: false`；不解析时加 hosts 记录。

### 403 `UPSTREAM_NOT_ALLOWED`（SSRF 拒绝）

查看响应/表单里的 `details.reason`：

| `reason`                                                           | 含义                                                     | 处理                                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `address-not-allowed`                                              | 字面 IP（公网/链路本地/特殊地址）不在默认允许范围        | 若确实需要，加入 `security.allowedUpstreamHosts` 后重启服务                     |
| `resolved-address-not-allowed`                                     | 主机名解析出的某个地址不允许（**所有** A/AAAA 都需允许） | 换用内网主机名/IP，或显式白名单该主机名（注意 DNS 重绑定风险）                  |
| `dns-resolution-failed`                                            | 解析失败                                                 | 检查拼写、DNS、网络；容器内注意 DNS 与可达性                                    |
| `invalid-url` / `unsupported-protocol` / `credentials-not-allowed` | upgrade 不是合法 URL、不是 http/https、带账号密码等      | 修正 upstream（只写 `http(s)://host:port[/base]`，不带 `?`、`#`、`user:pass@`） |

常见误配：

- 把 `http://169.254.169.254` 或公网 API 当 upstream，被默认策略拒绝；公网目标必须显式加入 `allowedUpstreamHosts`（精确 host/`*.suffix`/IP/CIDR）；
- 在地址里带端口写进了白名单（白名单条目**不带端口**）；端口不参与策略；
- 用 `host.docker.internal` 从容器访问宿主机服务：解析结果通常是私有地址，默认允许；若解析到不允许地址，加入白名单并自行承担信任；
- 创建/更新时 403：同样是策略校验；`details.reason` 相同；
- 改 `allowedUpstreamHosts` 后忘记重启 `serve`。

### 401 / 403 来自控制 API（不是网关）

- `401 UNAUTHORIZED`：配置了 `server.apiToken` 但请求**没带** token；`curl` 加 `-H 'x-api-token: <token>'`，或 `-H 'Authorization: Bearer <token>'`；Web 端在设置/令牌对话框输入 token（存 `localStorage` 的 `devdock.apiToken`）；
- `403 FORBIDDEN`：
  - 有 token 但值错误；
  - 没配 token，但从非回环地址访问管理 API（只允许 `127.0.0.1`/`::1`）；需配置 `apiToken`（并重启）；
  - 浏览器跨源被 CORS 拦截：把 Web 的 Origin 加入 `server.corsOrigins`；CORS 错误不是 401/403 JSON，而是浏览器控制台报错；
- `/api/v1/health` 永远免 token；`/api/docs` 页面本身可打开，但页面内发起的 API 请求仍需 token（在 Swagger UI 的 Authorize 里填）。

### 413 `PAYLOAD_TOO_LARGE`

- 请求体超过 `gateway.maxBodyBytes`（默认 10 MiB）；大文件上传/长 JSON 会触发；
- `Content-Length` 超限会在转发前直接拒绝；chunked 超限会在流式转发过程中被中止（客户端可能看到连接重置/413，取决于时机）；
- 调大 `gateway.maxBodyBytes`（≤1 GiB）并重启 `serve`；同时确认上游（如 Nginx/Fastify）自己的 body 限制也足够大；
- 注意 `maxBodyBytes` 与 `gateway.upstreamTimeoutMs` 是两件事：大文件还要考虑上游超时。

### 502 `BAD_GATEWAY`

网关匹配到了路由，但连接/转发上游失败：

1. **上游没在监听**：`curl -i http://127.0.0.1:<port>/...` 检查；确认 upstream 的 host/port 拼写；
2. **容器/端口视角错误**：upstream 的 `127.0.0.1` 在网关所在进程里解析；若你的服务在另一个容器/网络命名空间，`127.0.0.1` 不是它；改用可达的容器名/宿主地址（并确认 DNS 解析为允许的内网地址）；
3. **上游只监听 `::1` 或另一个地址**：检查上游绑定地址（如 `0.0.0.0`/`127.0.0.1`），用 `ss -ltnp` 确认；
4. **上游崩溃/重启中**：看上游日志；`docker compose ... logs`；
5. **TLS 证书问题**：upstream 是 `https://` 自签证书时，网关校验失败也会连接失败——改用受信任证书或先走 http；
6. **WebSocket 握手失败或握手超时**：也返回 502（JSON 后关闭）；确认上游支持 WS、路径/子协议正确、`upstreamTimeoutMs` 足够；
7. 看 `~/.devdock/logs/server.log` 中带 `x-request-id` 的错误行（debug 级别更详细）。

### 504 `GATEWAY_TIMEOUT`

- 上游在 `gateway.upstreamTimeoutMs`（默认 30s）内没响应；先直连上游测耗时：`curl -w '%{time_total}\n' -o /dev/null -s http://127.0.0.1:<port>/...`；
- 慢接口/大查询：在合理范围内调大 `upstreamTimeoutMs`（≤600000）并重启；同时优化上游或加缓存；
- 健康检查的 `timeoutMs` 是另一个独立值（默认 3s），别混淆；
- **SSE**：收到上游响应头后网关会取消空闲超时；如果你看到 504 或事件一次性到达：
  - 确认响应是 `text/event-stream` 且上游确实在分块 flush；用 `curl -N` 直连上游验证；
  - 中间反向代理/Nginx 的缓冲可能让事件「看起来一次性到达」，需关闭其代理缓冲；
  - 客户端断开后上游是否继续运行取决于上游自己的处理；
- WebSocket 握手超时同样用 `upstreamTimeoutMs`，但超时归为 **502 BAD_GATEWAY**（不是 504）；握手慢的 upstream 调大该值；
- 注意：`server.tls` 启用后网关是 HTTPS，直连测试要改用 `https://`（自签证书加 `-k` 仅用于本地诊断）。

### 503 `NO_HEALTHY_UPSTREAM`

- 路由匹配成功，但所有 upstream 被健康检查判为 `unhealthy` 且 `removeUnhealthy: true`；
- 查看 `/routes` 或 `GET /api/v1/proxy/routes` 中的 `lastError`/`lastLatencyMs`；
- 常见原因：`healthCheck.path` 写成了带路由前缀的路径（应是 upstream 自身路径，如 `/api/healthz`）、健康路径返回 404/401/5xx（探针把 4xx/5xx 当失败）、上游未启动、超时过短；
- 修复：
  - 改正 `healthCheck.path` 与 `timeoutMs`（必须小于 `intervalMs`）；等待恢复（连续成功 `recoverThreshold` 次）或点重建/重载；
  - 临时关闭健康检查（`healthCheck.enabled: false`）或 `removeUnhealthy: false`——此时所有/更多 upstream 仍可用，但故障 upstream 也会被轮询到；
- 初始 `unknown` 仍会参与轮询，所以「刚启动就 503」通常意味着探测已经失败并达到阈值；
- `checkNow` 不存在于 HTTP API；可等待周期探测，或更新路由触发刷新，或重启 `serve`（`start()` 后到期的探测立即执行）。

## Web 未构建 / 页面异常

**症状**：打开 `http://localhost:3001/` 返回 JSON：

```json
{"error":{"code":"NOT_FOUND","message":"Web 前端尚未构建，请先构建 apps/web（pnpm --filter @devdock/web build）或使用 Vite 开发服务器", ...}}
```

原因：`apps/web/dist`（或 `DEVDOCK_WEB_DIST_DIR`）下没有 `index.html`；API 仍正常。

处理：

```bash
pnpm --filter @devdock/web build     # 或 pnpm build（构建全部包）
# 确认产物
ls apps/web/dist/index.html apps/web/dist/assets
pnpm devdock serve --stop && pnpm devdock serve --daemon   # 重启（若通过 init 启动）
```

- `pnpm devdock init` 在 `start` 时会自动构建缺失的 Web（`DEVDOCK_SKIP_WEB_BUILD=1` 可跳过）；若自动构建失败，init 只警告不失败，请手动构建并看上方输出；
- 开发时也可以：`pnpm dev:server`（3001）+ `pnpm dev:web`（Vite 5173，代理 `/api` 到 3001），浏览器打开 `http://localhost:5173`；不要在 3001 已经 `serve --daemon` 时再启动 `dev:server`；
- `DEVDOCK_WEB_DIST_DIR` 必须是包含 `index.html` 的目录；容器部署时路径要用容器内路径；
- 页面白屏/资源 404：看浏览器 Network 与 console；确认 `index.html` 引用的 `/assets/*` 存在；刷新清缓存；检查是否被前面的反向代理改写了路径；
- 打开 `/api/...` 返回 HTML：说明请求被某个 SPA fallback 错配；devdock 自己的 `/api/*` 永远不返回 HTML；检查是否访问了错误端口或前面还有别的代理；
- 搜索/文档页接口 401/403：见上文「401/403 来自控制 API」；若配置了 `apiToken`，在页面提示/设置里填 token；
- `/api/docs` 页面打不开：看 `/api/docs/json` 是否返回 OpenAPI JSON；CSP 已在服务端为文档页放宽；若前面有代理/浏览器插件拦截，请临时禁用后重试。

### 主题切换 / 深色模式不生效

- **入口**：顶栏右侧分段控件「主题：浅色 / 深色 / 跟随系统」（窄屏/移动端仅显示图标，带 `aria-label` 浅色模式/深色模式/跟随系统 与 `aria-pressed`；键盘 `←`/`→`、Home/End、Enter/Space）；所有页面可用。
- **默认跟随系统**：首次访问（无 `devdock.theme`）跟随 `prefers-color-scheme`；OS 切换时仅「跟随系统」的页面实时变化。选择「浅色」或「深色」后固定，不再受 OS 切换影响；切回「系统」恢复跟随。
- **偏好存储**：`localStorage['devdock.theme']`（`'light' | 'dark' | 'system'`）；跨标签页通过 `storage` 事件同步；值非法或 localStorage 不可用时按 `system` 处理；清除站点数据（DevTools → Application → Local Storage 删除该键）即恢复跟随系统。不同源（不同端口/协议）不共享偏好。
- **首屏防闪烁**：`/theme-boot.js`（`apps/web/public/theme-boot.js`，外部静态脚本，无内联脚本/无外部请求）在 `<head>` 中、样式与主脚本之前同步设置 `html[data-theme]`、`html[data-theme-preference]`、`color-scheme`、`<meta name="theme-color">`（浅色 `#f3f5f8` / 深色 `#0a1019`）。没有 JS 时回退浅色。
- **深色样式来源**：`apps/web/src/theme.css`（独立 dark tokens；浅色 `styles.css` 零改动）覆盖侧栏/顶栏/卡片/表单/弹窗/路由/服务日志/索引图/文档 Markdown（表格、引用、行内代码、代码块、hljs tokens、`mark`、任务列表、图片）/移动导航/滚动条。
- **仍不对/仍是旧样式**：确认服务托管的是最新 `apps/web/dist`（`pnpm --filter @devdock/web build` 后重启 `serve`；`ls apps/web/dist/theme-boot.js` 应存在）；浏览器强刷/清缓存；看 DevTools Console 是否有 CSP 或 404；在页面检查 `html` 上的 `data-theme` 与 `data-theme-preference`。`/theme-boot.js` 404 通常是 Web 产物未重建或 `DEVDOCK_WEB_DIST_DIR` 指向了旧目录。
- **不是故障的情况**：选了深色后 OS 切到浅色页面不变（固定偏好，属预期）；主题偏好只保存在本机浏览器，不跨设备同步；主题仅影响 Web 控制台样式，不影响 API/CLI 行为。

## 索引与搜索

### 文档没出现 / 搜索不到

1. 看索引状态与错误：

   ```bash
   curl -s http://127.0.0.1:3001/api/v1/docs/stats | python3 -m json.tool
   ```

   - `errors` 中是否有该文件？常见：YAML 语法错误（如标题里冒号未加引号、Tab 缩进）、`category` 非法、`tags` 不是字符串数组/标签重复、文件超过 `maxFileBytes`、符号链接越界、根目录不存在；
   - `roots` 里的 `path` 是否正确（相对路径相对**配置文件所在目录**，不是仓库根！）；`init` 默认用当前 cwd 的 `docs/sample` 绝对路径；
   - 文件扩展名是否为 `.md`/`.markdown`；是否位于被忽略的目录（`.git`、`node_modules`、`dist`、任意以 `.` 开头的路径段等）；

2. 手动重建：

   ```bash
   pnpm devdock index
   ```

   服务运行时优先走 API；若服务未运行则直接写 DB。URL 链接/图片不存在的目标不会在索引阶段报错（它们是运行时 404）；但相对 `.md` **链接**目标缺失不影响源文档索引；

3. 文件已修改但索引未更新：watcher 可能未生效（`docs.watch: false`、`/mnt/c` 的 inotify 限制、事件风暴去抖）；等待 1–2 秒或手动 `pnpm devdock index`；看 `docs.stats` 的 `watching` 是否为 true；
4. 搜索命中规则：
   - 中文查询词需 **≥3 字** 才走 FTS；两字词走 LIKE，且最多扫描 5000 行（按 `indexed_at DESC, id ASC`）；文档很多时旧文档可能漏召回；
   - 查询按空白分词，每个 token 作为整词子串匹配（不做中文分词）；长句可能因要求连续整词而不命中，建议拆成 2–4 个字的关键词用空格组合；
   - FTS5 运算符（`OR`/`NEAR`/`*`/引号等）不会作为运算符生效，特殊字符被安全处理，通常不会带来额外命中；
   - 检查是否带了 `category`/`directory`/`tag` 过滤；看响应的 `mode` 是 `fts` 还是 `like`；检查 `total`；
   - 标题/标签/路径命中会计分但 snippet 只展示正文片段，可能看不到高亮——这是预期；
   - 用 `curl -s 'http://127.0.0.1:3001/api/v1/search?q=...' | python3 -m json.tool` 看原始结果；
5. 不要把示例文档的 `<`、`$` 等字符写成 XSS/公式：数学公式不渲染（按普通文本显示），这是已知边界；
6. 从 GitHub / Gitea 导入的根（`docs add`）：先 `pnpm devdock docs list` 确认来源、子目录与目录状态；若控制服务是在 `docs add` 之前启动的，重启 `devdock serve` 后执行 `pnpm devdock docs sync`（服务 roots 过期时命令会改用本地索引并提示）；git/认证/网络/目录缺失等错误见 [从 GitHub / Gitea 导入 docs](./docs-import.md) 的排错表。

### 索引报错示例

```yaml
# ❌ 未加引号：YAML 把冒号后内容解析成嵌套映射，title 不是字符串
title: 项目 Alpha: 阶段报告

# ✅ 加引号
title: "项目 Alpha：阶段报告"
```

```yaml
# ❌ tags 写成未加引号的 [科研, 语义检索] 时，YAML 1.1 可能把某些词当布尔/null；推荐加引号
tags: [科研, 语义检索]

# ✅
tags: ['科研', '语义检索']
```

其他常见原因：用了 Tab 缩进（YAML 只允许空格）；`category` 写了无法识别的英文/中文别名；`date` 不是字符串而是非法日期；文件过大（>2 MiB）；frontmatter 没有以 `---` 开始/结束；`---js` 等非 YAML/JSON 块（会明确报错）。修正后再 `pnpm devdock index`。

### 图片不显示

- 图片需放在**文档根内**（如 `docs/sample/assets/`），用相对路径引用；绝对路径 `/...` 不会被重写；
- 扩展名必须在资源白名单内（`.svg`、`.png` 等）；`realpath` 后必须仍在根内（符号链接越界会被拒绝）；越界时 `src` 被移除；
- 直接访问 `http://127.0.0.1:3001/api/v1/assets/sample/assets/research-loop.svg` 看响应（中文文件名按段 URL 编码，如 `%E6%96%87...`）；若配置了 `server.apiToken`，直接访问需加 `-H 'x-api-token: <token>'`；
- **若配置了 `server.apiToken`**：Web 控制台会自动带 token 获取文档图片（fetch → blob URL 渲染），因此正常浏览时图片应能显示；若图片仍 401，检查 Web 端是否已输入正确 token、刷新页面，或看 Network 中 `/api/v1/assets/...` 的请求头。外部客户端（curl/脚本/其它站点直接嵌入）访问 assets 需要带 `x-api-token` 或 `Authorization: Bearer`；
- 文档内的**非图片资源链接**（如 PDF、音视频）在启用 apiToken 时直接点击可能因浏览器导航无法带自定义头而返回 401，属于当前已知限制（`<img>` 有专门处理，其它资源链接没有）；可临时关闭 `apiToken`、通过 Web 的 API/已授权会话访问，或等待后续版本支持；详见 [已知限制](../../README.md#已知限制与下一步)；
- SVG 若自行添加了脚本/外部资源，会被 `sandbox` CSP 拦截（这是安全设计）；示例 SVG 不含脚本。

### 数据库锁 / SQLITE_BUSY

- 多个进程同时写（server watcher + 手工 `index --watch` + 多个 CLI）会增加竞争。WAL + `busy_timeout=5000` 下一般会自动重试；仍报错时：

  ```bash
  pnpm devdock serve --stop        # 或停掉多余的 index --watch
  pnpm devdock index               # 单进程重建
  pnpm devdock serve --daemon
  ```

- 不要手工删除运行中的 `devdock.db-wal`/`-shm`；要重置请先停进程（见 [重置与清理](#重置与清理)）；
- `indexed`/`unchanged`/`errors` 数字与 `GET /api/v1/docs/stats` 可核对索引结果。

## Docker 与 Gitea / Runner

### `docker` 相关操作报「Docker 未安装 / daemon 未启动 / 无权限」

- `pnpm devdock status` 会显示 `environment`（`dockerInstalled`、`daemonRunning`、`composeAvailable`、`permissionDenied`、`message`）；据此修复：
  - 未安装：安装 Docker Engine / Docker Desktop（WSL 需开启集成）；
  - daemon 未启动：启动 Docker 服务/Desktop；
  - 无权限：见 [Docker socket 权限](#docker-socket-权限)；
  - Compose 缺失：安装 Compose v2 插件（`docker compose version` 应可用）；
- 修复后 `pnpm devdock up`（`init` 已写过配置时无需重跑完整向导）；
- **在 Docker 容器里运行 server**：镜像不含 Docker CLI，`status` 必然显示未安装，`up/down/...` 必然失败——这是设计边界，请在宿主机管理容器（见 [docker.md §9](./docker.md#9-在-docker-容器里运行-devdock-server)）。

### Gitea 容器起不来 / 不健康

```bash
pnpm devdock status
pnpm devdock logs gitea --tail 200
docker ps -a --filter label=com.docker.compose.project=devdock
docker compose -f ~/.devdock/compose/compose.yaml -p devdock ps
```

- 端口占用：换 `gitea.webPort` / `gitea.sshPort` 后 `pnpm devdock up`；或 `down` 后重试；
- `docker compose` 项目名冲突：默认项目名 `devdock`；如已有同名项目在运行，`status`/`ps` 会显示；e2e 请用 `DEVDOCK_COMPOSE_PROJECT=devdock-e2e` + 独立端口；
- 镜像拉取失败：检查网络/代理/镜像名；本地已有 `gitea/gitea:1.26` 可跳过拉取；
- 容器反复重启：看 `logs gitea`；常见为数据卷权限（`USER_UID/GID=1000` 与卷属主）、磁盘空间、内存不足；
- Gitea 健康检查失败：直接 `curl -i http://127.0.0.1:3000/api/healthz`；容器刚启动可能需要几十秒；`up` 会等待就绪，超时后报错；
- 修改配置后：`pnpm devdock up` 重新生成 compose；只 `restart` 不会应用新配置；
- 使用 Postgres 时 Gitea 迟迟不 healthy：先看 [Gitea 使用 Postgres 时起不来 / 健康检查失败](#gitea-使用-postgres-时起不来--健康检查失败)（检查私有 `postgres` 服务、密码与卷）；
- 不想动已有的 `local-workbench-*` 容器：只操作本项目名的容器/卷；不要用 `docker system prune -a --volumes` 这类全局命令。

### Gitea 使用 Postgres 时起不来 / 健康检查失败

`gitea.database.type: postgres` 时，compose 会额外创建私有 `postgres` 服务；`status` / `logs` 只显示 gitea/runner，**看不到 postgres 容器**，需用 compose 命令排查：

```bash
docker compose -f ~/.devdock/compose/compose.yaml -p devdock ps
docker compose -f ~/.devdock/compose/compose.yaml -p devdock logs --tail 200 postgres
docker compose -f ~/.devdock/compose/compose.yaml -p devdock logs --tail 200 gitea
pnpm devdock logs gitea --tail 100
```

> 默认数据目录为 `~/.devdock`、项目名为 `devdock`；如用了自定义 `dataDir` / `DEVDOCK_COMPOSE_PROJECT`，请替换上例中的路径与 `-p` 参数。

排查顺序：

1. **配置校验**：`database` / `username` 需匹配 `[A-Za-z_][A-Za-z0-9_]{0,62}`、`password` 8–128 字符、`image` 非空；类型/字段非法会在启动或保存时报 `CONFIG_INVALID`。改完 `config.yaml`（0600）后执行 `pnpm devdock up` 重新生成 compose（不是 `restart`）。
2. **postgres 是否 healthy**：`docker compose ... ps` 中 postgres 应为 `healthy`；看 `logs postgres` 的初始化、权限、磁盘/内存信息；首次拉取 `postgres:16-alpine` 可能较慢或需要网络。
3. **Gitea 是否在等 postgres**：Gitea 有 `depends_on: postgres: service_healthy`；postgres 不健康时 Gitea 不会启动/会等待，`up` 轮询 Gitea `/api/healthz` 可能超时。先修 postgres，再看 Gitea。
4. **密码不一致（最常见）**：官方 postgres 镜像只在**首次初始化数据卷**时应用 `POSTGRES_PASSWORD`。若先启动后改 `gitea.database.password` 再 `up`，已有角色密码不会变，Gitea 会认证失败：
   - 备份后在库内同步密码，例如 `docker compose -f ~/.devdock/compose/compose.yaml -p devdock exec -T postgres psql -U <username> -d <database> -c "ALTER ROLE <username> WITH PASSWORD '<new-password>';"`（注意 shell 引号与命令历史，勿把密码写进公开日志）；或
   - 重建数据卷：`pnpm devdock down --volumes` 会同时删除 `postgres_data`、`gitea_data`、`runner_data`（**数据丢失，先备份**），之后 `pnpm devdock up` 会重新初始化；或
   - 其它精确重建 Postgres 卷的方式风险较高，需在了解卷名/依赖的前提下手工操作。
5. **端口/连通性**：postgres 不发布宿主端口，无需也不能用 `localhost:5432` 访问；它在 `<project>_devdock` 网络内以 `postgres:5432` 被 Gitea 访问（compose 固定 `GITEA__database__HOST=postgres:5432`）。不要试图为它加宿主端口。
6. **切换数据库**：SQLite ↔ Postgres 不会自动迁移已有数据（SQLite 在 `gitea_data`、Postgres 在 `postgres_data`）；Gitea 可能面对空库重新初始化，原数据仍在旧卷。请先备份并用 Gitea 自带 dump/restore 等工具迁移。
7. **磁盘/权限**：`postgres_data` 卷写满、权限异常或数据损坏会让 postgres 重启/退出；`logs postgres` 会有提示。停服备份后可重建卷（数据丢失，谨慎）。
8. **`status` 看不到 postgres**：这是预期行为（`status`/`logs` 只覆盖 gitea/runner）；用 `docker compose ... ps` 确认 postgres 状态，不要因此误判未启动，也不要重复执行 `up` 期待 `status` 出现它。

> 验证范围：SQLite 与 Postgres 两条路径均已在 2026-12-22 通过真实 Docker 验证；Postgres e2e 未启用 runner（runner 由 SQLite e2e 与单测覆盖）。真实环境问题请附 `docker compose ... logs postgres` 与配置（**先脱敏密码**）。

### 管理员无法登录 / 忘记密码

- 账号来自 `gitea.admin`（`username`/`email`/`password`）；`init` 的随机密码**只显示一次**，但也保存在 `config.yaml`（0600）中，可在本机查看；
- 想重置：编辑 `config.yaml` 的 `gitea.admin.password`（8–128 字符），然后 `pnpm devdock up`——`ensureAdmin` 会把已有用户的密码同步为配置值（`change-password`，`--must-change-password=false`）；
- 用户名/邮箱改后若与已有用户不匹配，`ensureAdmin` 可能新建用户；建议保持 `username` 稳定；
- 不要在 Gitea 管理后台改管理员密码后不更新配置：下次 `up` 会被配置覆盖；
- 登录后按 Gitea 自身文档配置 SSH key、关闭不需要的注册/联邦。

### Runner 未上线 / 作业一直 waiting

```bash
pnpm devdock status
pnpm devdock logs runner --tail 200
pnpm devdock logs gitea --tail 100
docker ps -a --filter label=com.docker.compose.project=devdock
```

排查顺序：

1. **容器是否存在/运行**：`status` 中 `runner.state` 应为 `running`；`exited` 看日志；
2. **token**：自动获取的 token 不会写回配置；若 token 过期/被撤销，`up` 会重新获取并重新生成 compose；手工 token 需在 Gitea「管理后台 → Actions → Runners」确认仍有效，并把新 token 写入 `runner.registrationToken` 后 `up`；
3. **Gitea Actions 已启用**：compose 里 `GITEA__actions__ENABLED=true`；若你在 Gitea 界面/配置里关过，恢复后重启；
4. **labels 与 dockerJobs 不匹配**：这是最常见原因：
   - `init` 默认 `dockerJobs: false` + `labels: ["ubuntu-latest:host"]`；
   - 若 workflow 使用 `runs-on: ubuntu-latest` 并要求 Docker（`docker://...` 标签的作业），而 runner 只有 host 标签，作业不会匹配、一直排队；
   - 解决：要么让 `runner.labels` 与 workflow 的 `runs-on` 匹配（如 `ubuntu-latest:host` 配 `runs-on: ubuntu-latest` 的 host 作业），要么明确启用 `dockerJobs: true` 并恢复默认 Docker 标签（**高风险**，仅可信仓库）；
   - 改完 `pnpm devdock up` 重新生成 runner 配置；仅 `restart runner` 不会重写配置；
5. **runner 未注册成功**：日志中应出现注册成功/开始轮询的信息；若报注册失败，重置 runner 数据卷或重新 `up`（`down --volumes` 会同时删除 Gitea 数据，**不要**为了重注册 runner 而删全部卷；可只删除 `runner_data` 卷后 `up`，但要确认卷名与影响）；或手工在 Gitea 后台创建 runner 获取新 token；
6. **网络**：runner 容器通过 `http://gitea:3000` 访问 Gitea（同一 compose 网络 `<project>_devdock`）；不要把它改成宿主机 `127.0.0.1:3000`（那是 runner 容器自身的回环）；同项目网络名由项目名决定，改 `DEVDOCK_COMPOSE_PROJECT` 后要 `up` 重新生成；
7. **Gitea 管理后台**：Actions → Runners 页面确认 runner 是否在线、标签是否如预期；
8. 查看 `pnpm devdock status --json` 的容器 `state`/`health`/`exitCode` 与 `dockerJobs` 字段。

> 重新生成 token 后，生成的 `compose.yaml` 会更新；若 runner 仍用旧配置，`up` 会重新创建它。`down` 默认保留 `runner_data` 卷，已注册信息可能在卷中；如 token 变化导致注册失败，按日志提示重置 runner 数据或重新注册。

### 通过网关访问 Gitea 异常

- 先按上面「path 模式 Gitea 的 404」检查 `stripPrefix`；`curl -i http://localhost:8080/gitea/api/healthz` 应为 200；
- `502`：Gitea 容器未起/未 healthy/`upstream` 端口不对；`curl http://127.0.0.1:3000/api/healthz` 验证；
- `503 NO_HEALTHY_UPSTREAM`：路由的健康检查路径写错（应为 `/api/healthz`，不是 `/gitea/api/healthz`）或 Gitea 尚未就绪；
- subdomain 模式打不开：hosts/DNS 是否解析 `gitea.localhost` → 回环；访问地址必须是 `http://gitea.localhost:8080/`；用 `-H 'Host: gitea.localhost'` 验证网关；
- 页面能打开但静态资源/登录跳转错：`ROOT_URL` 与访问地址不一致（改了 `exposure`、端口或 domain 后没有 `up`）；用无痕窗口清缓存重试；
- 登录后跳回登录页/CSRF：通常是 Cookie 域与 `ROOT_URL`/domain 不匹配；确认 `domain` 与浏览器地址一致，或先用 direct 模式直连 3000 排除网关问题。

## 配置与启动

### 启动报配置错误（`CONFIG_INVALID` / `CONFIG_NOT_FOUND`）

- 配置文件不存在：`~/.config/devdock/config.yaml` 或 `--config`/`DEVDOCK_CONFIG` 指向的路径错误；先 `pnpm devdock init`；
- YAML 语法错误：错误信息会给行/列，检查缩进（只用空格）、冒号后空格、引号；标题里含 `: ` 要加引号；
- 字段校验失败：错误 `details.issues` 会列出字段路径，如 `server.port`、`gitea.exposure.mode`、`runner.registrationToken`；对照 [配置参考](./configuration.md)；
- **未知字段**：schema 是 strict 的，拼错的键（如 `gateway.upstreamTimeout`、`server.portNumber`）会被拒绝；删掉或改正；
- 常见规则：端口冲突；`gitea.deploy: true` 缺 `admin`；`runner.deploy: true` 但 `gitea.deploy: false`；`autoGenerateToken: false` 没给 token；`tls` + 非回环 host 未配 `apiToken`；`docs.roots` 为空/根名重复；
- 环境变量覆盖后无效：`DEVDOCK_HOST`/`DEVDOCK_PORT` 等覆盖后也会重新校验，错误会提示是覆盖后的规则；检查是否残留了环境变量；
- 修好后：前台 `pnpm devdock serve` 可看到清晰的启动错误；`DEVDOCK_DEBUG=1` 可看堆栈；`pnpm devdock doctor` 可做自检；`init` 失败时不会写入半成品配置（Docker 不可用选「否」时不做任何更改）。

### `serve` 启动失败 / `--stop` 无效

- 端口被占用（见 [端口冲突](#端口冲突)）；
- `serve --daemon` 已在运行：会提示并成功返回；重复启动不会起第二个进程；
- **首次启动很慢 / `serve --daemon` 报「等待 server 健康检查超时」**：daemon/`init` 的健康等待默认 **120 秒**（可用 `DEVDOCK_SERVE_TIMEOUT_MS` 调整，1000–600000 毫秒，如 `180000`）。在 WSL 的 `/mnt/c`（9p 文件系统）上、尤其同时构建/测试时，`tsx` 源码入口实测冷启动约 **30–45 秒**（`dist` 入口快很多；首次索引另计）；重命令冷启动也可能 5–13 秒（`routes` 本地回退约 5 秒、`index` 本地约 12 秒，含 tsx/依赖加载）——这是加载慢不是 hang，`--help`/`--version` 在 dist 下约 0.2–0.3 秒。120 秒一般足够；仍超时时先看 `~/.devdock/logs/server.log` 与进程是否仍在启动，稍候重试；可先 `pnpm --filter @devdock/server build` 再以 `DEVDOCK_SERVER_MODE=dist pnpm devdock serve --daemon` 启动（减少 tsx 源码加载），或把仓库移到 WSL 原生文件系统（如 `~/devdock`）。超时后 CLI 会终止启动中的进程并打印脱敏的日志尾部；这不影响数据正确性；
- pid 文件过期：`cat ~/.devdock/devdock.pid` 查看进程；确认是 devdock 的 server 进程后再 `kill <pid>`；不要盲杀 PID 被复用的进程；
- 若 server 进程没有正常退出：`ps -fp "$(cat <dataDir>/devdock.pid)"` 确认；`kill <pid>`（SIGTERM 触发优雅关闭）；仍不退出再 `kill -9` 并删除 pid 文件；
- `serve --stop` 只停由 pid 文件管理的 server（前台 `serve` 也会写 pid，因此同样可被 stop），不停 Docker 容器；`down` 只停容器，不停 server；
- 日志文件不存在：前台运行不会写文件；`DEVDOCK_LOG_FILE` 会写到指定文件；daemon 模式写 `<dataDir>/logs/server.log`。

### 端口/地址相关

- `server.host` / `gatewayHost` 默认都是 `127.0.0.1`；`0.0.0.0` 会监听所有网卡，注意安全；IPv6 字面量在 URL 里要写成 `[::1]`；
- 控制台 URL 与 Gitea URL 由配置推导；启用 TLS 后请手动把 `http://` 改为 `https://`（`status`/日志里的 URL 可能仍显示 http，属于已知限制）；
- `server.port` 改了但 `devdock status` 看不到服务：`devdock status` 默认检查配置中的 host/port；如果服务是用临时 env 覆盖端口启动的，`status` 未必知道该端口——用 `DEVDOCK_PORT=... pnpm devdock status` 或在配置里固定。

## 日志位置与采集

| 日志                                 | 位置 / 命令                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 服务端（控制 API + 网关）daemon 模式 | `<dataDir>/logs/server.log`（pino JSON 行）；`serve --daemon` 重定向 stdout/stderr 到此                                        |
| 服务端前台                           | 终端 stdout（pino JSON）；`DEVDOCK_LOG_FILE` 可写文件（设置后不再写 stdout）                                                   |
| 开发模式 `dev:server`                | 终端；`pnpm dev:server` 的 tsx watch 输出                                                                                      |
| Gitea 容器                           | `pnpm devdock logs gitea --tail 200`；或 `docker compose -f <dataDir>/compose/compose.yaml -p <project> logs --tail 200 gitea` |
| Postgres 容器（postgres 模式）       | `docker compose -f <dataDir>/compose/compose.yaml -p <project> logs --tail 200 postgres`（`devdock logs` 仅支持 gitea/runner） |
| Runner 容器                          | `pnpm devdock logs runner --tail 200`                                                                                          |
| CLI 错误                             | stderr；`DEVDOCK_DEBUG=1` 显示堆栈；`--json` 时 stdout 仅 JSON                                                                 |
| 浏览器                               | DevTools Console / Network（CORS、401/403、静态资源 404）                                                                      |

> 服务启动失败（env/config 非法、端口占用等）会以非 0 退出；`stderr` 输出 `[devdock] 启动失败: ...`。env 校验失败发生在 logger 创建之前，因此此时没有 pino 日志行，只有 stderr 文本；配置错误发生在 logger 之后时还会出现 pino `fatal` 行。`DEVDOCK_LOG_FILE` 设置后只写该文件、不再写 stdout；daemon 模式 stdout/stderr 重定向到 `<dataDir>/logs/server.log`。SIGINT/SIGTERM 会优雅关闭并退出 0。

按请求追踪：

```bash
grep 'debug-1' ~/.devdock/logs/server.log | tail -20
# pino JSON 每条日志含 requestId/method/path/status/durationMs；
# 响应头 x-request-id 与 error.requestId 可用于对齐客户端与网关/上游日志
```

调高日志级别：

```bash
# 临时
DEVDOCK_LOG_LEVEL=debug pnpm devdock serve
# 或改配置 server.logLevel: debug 后重启
```

日志可能包含路径、主机名、状态码与错误信息，不包含管理员密码/token；仍建议不要把完整日志直接贴到公开 Issue（可能含内网地址/路径），必要时脱敏。日志文件不会自动轮转，长期运行请自行 logrotate/清理。

## 重置与清理

```bash
# 1) 停止服务（只停 server）
pnpm devdock serve --stop

# 2) 停止并移除本项目容器；如不再需要 Gitea 数据再删卷（不可恢复！）
pnpm devdock down
pnpm devdock down --volumes     # 会删除 <project>_gitea_data 与 <project>_runner_data（postgres 模式还删 <project>_postgres_data）

# 3) 清理数据目录（DB、日志、pid、生成的 compose/runner 配置）
rm -rf ~/.devdock

# 4) 清理配置（含管理员密码、token）
rm -f ~/.config/devdock/config.yaml
```

其他重置场景：

- **只重建索引**：停服务后删除 `~/.devdock/devdock.db*` 再启动/`pnpm devdock index`（保留源 Markdown；路由表也会被清空，需要重建路由）；
- **只清路由**：Web `/routes` 逐条删除，或 `curl -X DELETE http://127.0.0.1:3001/api/v1/proxy/routes/<id>`（有 token 时加头）；直接删 DB 需停服务；
- **清理 Docker**：只删除本项目资源，例如 `docker ps -a --filter label=com.docker.compose.project=devdock` 确认后 `pnpm devdock down --volumes`（postgres 模式会连同 `postgres_data` 一起删除）；不要运行 `docker system prune -a --volumes` 或操作 `local-workbench-*`；
- **e2e / 临时环境**：使用独立 `--config`、独立 `dataDir`、独立 `DEVDOCK_COMPOSE_PROJECT` 和不同端口；清理时只针对该配置/项目名/端口；
- 删除前务必确认路径与卷名，`rm -rf` 与 `--volumes` 都不可恢复。

## 仍无法解决？

收集以下信息（**先脱敏**：去掉 token、密码、内网主机名、真实路径与文档内容）：

1. `pnpm devdock doctor` / `pnpm devdock status --json` 输出（注意 `status --json` 可能含地址）；
2. `node -v`、`pnpm -v`、`docker version`、`docker compose version`、OS/WSL 版本；
3. 相关配置片段（去掉 `apiToken`、`admin.password`、`registrationToken`）；
4. 失败请求的 `curl -i` 输出（含 `x-request-id` 与响应体）及 `~/.devdock/logs/server.log` 中相同 requestId 的日志；
5. 复现步骤与期望/实际行为。

提交 Issue 前请检查模板/仓库说明（如可用）；不要把 `config.yaml` 整份上传，也不要上传未脱敏的日志。

## 相关阅读

- [安装与快速开始](./installation.md)
- [配置参考](./configuration.md)
- [反向代理与路由](./proxy.md)
- [文档库、索引与搜索](./search.md)
- [Docker 部署：Gitea 与 Runner](./docker.md)
- [安全边界](./security.md)
- [README](../../README.md)
