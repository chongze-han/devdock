# 反向代理与路由

> 适用于 sciwork 0.8.x（原 devdock）。**新配置默认网关 `0.0.0.0:80`**（本机 `http://localhost/`；服务器 `http://<域名>/`），控制 API/Web 直连仍是 `127.0.0.1:3001`（内部/仅本机）；根 `/` 为导航门户、`/devdock/` 为内置工作台。已有配置显式值保留（旧 `127.0.0.1:8080` 不会强制改）。

sciwork 的网关是一个**动态、热更新**的本地反向代理：把 `Host` + 路径前缀匹配到一条路由，再从该路由的 upstream 列表中轮询选择健康目标并转发。它支持 HTTP、SSE、WebSocket，内置健康检查与 SSRF 策略。

## 1. 它是怎么工作的

```text
浏览器 / curl / WebSocket 客户端
        │  Host: app.localhost   path: /hello
        ▼
网关 0.0.0.0:80（本机 localhost；/ 门户；/devdock/ 工作台）
        │  registry.resolve({ host, path, search })
        │   ① 只看启用的路由 ② host 精确匹配优先 ③ 路径段边界 + 最长 prefix
        │   ④ 轮询健康 upstream ⑤ 每次连接前做 SSRF 校验
        ▼
上游 dev 服务（http://127.0.0.1:<port> 等；也可以是你自己的 Gitea）
```

几条容易踩坑的规则，先说在前面：

1. **`host` 是主机名，不含端口**：`Host: app.localhost` 匹配路由里写的 `app.localhost`。
2. **用 `localhost` 而不是 `127.0.0.1` 访问基于 host 的路由**：`app.localhost` 只有在 Host 头是它时才会命中；直接访问 `http://127.0.0.1` 的 Host 是 `127.0.0.1`。
3. **`prefix` 按路径段边界匹配**：`/api` 能匹配 `/api` 与 `/api/users`，但**不匹配** `/apix`。
4. **路由通过控制 API 修改后立即生效**（写入 DB 后 `registry.refresh()`）；直接改数据库不会触发热更新，需要重启服务或通过 API/CLI 写入。

## 2. 路由字段

`POST /api/v1/proxy/routes` 与 `PUT /api/v1/proxy/routes/:id` 使用同一套校验（`proxyRouteCreateSchema`）：

| 字段          | 必填 | 默认                  | 约束                                                                                                                  |
| ------------- | ---- | --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `name`        | 是   | —                     | 1–60 字符，`[A-Za-z0-9][A-Za-z0-9._-]*`，全局唯一（重名 409）                                                         |
| `host`        | 否   | `null`（不限制 Host） | 合法主机名（如 `app.localhost`、`api.dev.local`）；自动转小写；**不能带协议、端口、路径**；空字符串/null 等价于不限制 |
| `prefix`      | 否   | `/`                   | 以 `/` 开头，≤500 字符；不能含 `?`、`#`、`\`、连续斜杠或 `.`/`..` 段；末尾 `/` 会被去掉（根 `/` 除外）                |
| `upstreams`   | 是   | —                     | 1–8 个，不重复；`http://` 或 `https://` URL；**不能包含用户名/密码、query 或 fragment**；末尾 `/` 会被去掉            |
| `stripPrefix` | 否   | `false`               | 为 `true` 时，转发前从路径中去掉匹配到的 `prefix`（query 保留）                                                       |
| `headers`     | 否   | `{}`                  | 最多 30 个自定义请求头；名称转小写；不能覆盖保留头（见下）；值 ≤2000 字符且不能含 CR/LF/NUL                           |
| `healthCheck` | 否   | 见 §4                 | `{enabled, path, intervalMs, timeoutMs, failThreshold, recoverThreshold, removeUnhealthy}`                            |
| `enabled`     | 否   | `true`                | `false` 时不参与匹配与探测                                                                                            |

**保留请求头（不可自定义覆盖）**：`connection`、`keep-alive`、`proxy-authenticate`、`proxy-authorization`、`te`、`trailer`、`trailers`、`transfer-encoding`、`upgrade`、`host`、`content-length`、`expect`。

自定义头可以用来给上游注入认证信息，例如：

```json
{
  "name": "internal-api",
  "prefix": "/api",
  "upstreams": ["http://127.0.0.1:9000"],
  "headers": { "x-internal-key": "replace-me" }
}
```

> 自定义头会以明文存入 `proxy_routes` 表，并出现在 `GET /proxy/routes` 的响应里（供已授权的管理端读取）。不要把高价值长期密钥放在这里；本工具不是密钥保险箱。

## 3. 匹配、剥离前缀与轮询

### 3.1 匹配顺序

对每个请求解析 `Host`（去掉端口）与原始 path：

1. 只考虑 `enabled: true` 的路由；
2. **带精确 `host` 的路由优先于无 `host` 的路由**（无论前缀长短）；`host` 大小写不敏感；
3. 在候选集合中，选取路径段边界匹配的最长 `prefix`；
4. 仍有并列时：`updatedAt` 更新者优先，再按 `id` 升序，保证结果稳定。

示例：

| 路由                                                          | 请求                            | 结果                                                   |
| ------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------ |
| A: host=`app.localhost`, prefix=`/`；B: host=null, prefix=`/` | `Host: app.localhost`、`/hello` | A（host 精确优先）                                     |
| A: host=null, prefix=`/api`；B: host=null, prefix=`/`         | `/api/users`                    | A                                                      |
| A: prefix=`/api`                                              | `/apix`                         | 不匹配 A；若有 `/` 路由则命中 `/`，否则 404 `NO_ROUTE` |
| 路由 prefix=`/api`，`stripPrefix: true`                       | `/api/users?id=1`               | 转发到 `http://127.0.0.1:9000/users?id=1`              |
| 路由 prefix=`/api`，`stripPrefix: false`                      | `/api/users?id=1`               | 转发到 `http://127.0.0.1:9000/api/users?id=1`          |

> 不安全路径（`.`/`..` 段、反斜杠、NUL，包括百分号编码与多重编码形式）会在匹配前被拒绝：`400 INVALID_PATH`。

### 3.2 路径与查询串

- 原始 path 与 query 都保留（包括原始编码）；`stripPrefix` 只去掉路径前缀，不改写 query；
- 上游 URL 不能带 query；如需固定前缀，请放在 `upstreams` 的路径里（如 `http://127.0.0.1:9000/base`），它会被拼在转发路径之前；
- 上游 URL 末尾的 `/` 会被去掉，避免出现双斜杠。

### 3.3 多个 upstream 的轮询

- 每个路由可以配置多个 upstream（最多 8 个）；同一路由的请求在**当前可用的 upstream 之间轮询**（按 `upstreams` 顺序，从该路由持久的轮询游标开始循环）；
- 当 `healthCheck.enabled && healthCheck.removeUnhealthy` 时，状态为 `unhealthy` 的 upstream 会被跳过；
- 初始状态为 `unknown` 的 upstream 仍可被轮询（首次探测完成前不拒绝流量）；
- `healthCheck.enabled: false` 时不探测、全部 upstream 都可被轮询；`removeUnhealthy: false` 时即使 unhealthy 也仍可能被选中（状态只用于展示/观测）；
- 被选中的 upstream 还会再做一次 SSRF 校验；若被拒绝则尝试下一个候选；所有候选都被策略拒绝返回 `403 UPSTREAM_NOT_ALLOWED`；
- 所有 upstream 都被健康检查剔除时返回 `503 NO_HEALTHY_UPSTREAM`。

## 4. 健康检查

默认值（`defaultProxyHealthCheck`）：

```yaml
healthCheck:
  enabled: true
  path: /
  intervalMs: 15000 # 1_000 .. 300_000
  timeoutMs: 3000 # 100 .. 60_000，且必须小于 intervalMs
  failThreshold: 3 # 连续失败多少次判为 unhealthy（1..20）
  recoverThreshold: 2 # unhealthy 后连续成功多少次恢复 healthy（1..20）
  removeUnhealthy: true
```

状态机：

- 初始 `unknown`；首次成功 → `healthy`；`unknown` 或 `healthy` 状态下连续失败达到 `failThreshold` → `unhealthy`；
- `unhealthy` 后连续成功达到 `recoverThreshold` 才恢复 `healthy`（期间仍标记 `unhealthy`）；
- 成功清零连续失败计数，失败清零连续成功计数；成功时 `lastError = null`。

- 探针：对 `upstream`（去尾部 `/`）+ `healthCheck.path` 发起 `GET`，**不跟随重定向**，超时为 `timeoutMs`；例如 upstream `http://127.0.0.1:3000` + `/api/healthz` → `http://127.0.0.1:3000/api/healthz`；upstream 带路径前缀 `http://127.0.0.1:3000/base` 时 → `/base/api/healthz`；
- 判定：`2xx` / `3xx` 视为健康；`4xx` / `5xx`、网络错误、超时视为失败；
- 每次探测前同样经过 SSRF 校验；不允许的目标不会被实际请求，并记为一次失败；
- 记录每个 upstream 的 `status`、`consecutiveFailures`、`consecutiveSuccesses`、`lastCheckedAt`、`lastLatencyMs`、`lastError`；
- `GET /api/v1/proxy/routes` 与 Web `/routes` 页面展示这些状态；`registry.start()` 后到期的探测会立即执行，之后按 `intervalMs` 周期探测；未 `start()` 不会自动探测（可手动 `checkNow()`），`stop()` 清理定时器；
- **Web UI 不轮询（v0.6.1）**：`ProxyRegistry` 仍按 `intervalMs` 在服务端周期探测；Web `/routes` 只在页面加载或点击「刷新」时重取 `/api/v1/proxy/routes` 快照（含健康/延迟/`lastCheckedAt`）；顶栏 API 状态 pill 点击才刷新 `/api/v1/health`；`QueryClient` 关闭 `refetchOnWindowFocus`/`refetchOnReconnect`。**服务端探测没有停止**，只是 UI 不自动拉取——两次点击之间 `lastCheckedAt` 可能已更新，而页面保持上次快照。

> 健康检查路径是相对于 **upstream** 的路径，不包含路由的 `prefix`。例如 upstream `http://127.0.0.1:9000` + 路由 `prefix=/app` 时，`healthCheck.path` 应写 `/healthz`（转发到 `http://127.0.0.1:9000/healthz`），不是 `/app/healthz`。

## 5. 网关工作台、导航门户与保留前缀（v0.7.0）

**默认入口**：新配置网关监听 **`0.0.0.0:80`**（本机访问 `http://localhost/`，80 省略端口；服务器用 `http://<域名>/`）；控制 API/Web 直连仍是 `http://127.0.0.1:3001/`（仅本机，不是对外入口）。**已有配置显式值保留**（旧 `gatewayHost: 127.0.0.1`/`gatewayPort: 8080` 不会强制改；`open`/`status` 按实际配置生成 URL）。

- **根路径 `/` 导航门户**：当**没有匹配根路径的用户路由**时，网关返回服务端静态导航门户（无 JS/外链；`prefers-color-scheme` 自动 One Light/Dark；列出工作台 `/devdock/` 与所有启用用户路由的名称/prefix·host/健康摘要/链接；**不展示 upstream URL**；动态字段转义、CSP/HEAD/无缓存）。如果你手动加了 host 限定或 `prefix: /` 的根路由，**根路由优先**（门户让位）。门户/工作台不在 `proxy_routes` 中。
- **内置工作台 `/devdock/`**：`/devdock` → **308** `/devdock/`；`/devdock/` 是同一个 Web 构建（server 注入 `<base href="/devdock/">`；`/devdock/theme-boot.js`、`/devdock/assets/...` 等同源静态资源）；`/devdock/api/*` 去前缀代理到控制端 `127.0.0.1:3001`，不经过用户路由/不占 upstream 轮询。SPA 深链（`/devdock/repos/...`）可用；文档详情 HTML 中 `/docs/`→`/devdock/docs/`、`/api/v1/assets/`→`/devdock/api/v1/assets/`（server 按网关头加前缀；直连 `3001` 保持原路径，不写回 DB；无双重前缀）。
- **工作台鉴权**：`/devdock/api/v1/health` 免 token；其余 `/devdock/api/v1/*` 与直连 3001 一样受 `apiToken` 保护（配置后缺失 401、错误 403）。**未配置 `apiToken` 时**，网关对 `/devdock/api/*`（health 豁免）返回 **403 `WORKBENCH_TOKEN_REQUIRED`**，提示配置 `server.apiToken`/重新 `init`；`/devdock/` 静态页面仍可加载但数据 API 被拒，本机直连 3001 在未配置时仍可用。需在 Web 右上角「API 令牌」填入（本机直连与工作台一致）。
- **保留前缀**：`routes` 的 `prefix` **不能占用 `server.workbenchPath` 及其子树**（默认 `/devdock`、`/devdock/`、`/devdock/x` → 中文错误 rc=1，不写 DB/不发 API；API 返回 400 `ROUTE_PREFIX_RESERVED` 同样映射）；`/gitea`、`/devdock-extra`、`/`（根/host 路由）允许；自定义 `workbenchPath`（如 `/console`）后保留路径随之改变，`/devdock` 可作普通路由。`routes list` 的非 JSON 输出会提示内置工作台/门户不在路由表，`--json` items 仅用户路由。
- **自定义工作台路径**：`server.workbenchPath` 或 `DEVDOCK_WORKBENCH_PATH`（如 `/console`）；必须非根 `/`、以 `/` 开头、无尾斜杠、不含 `..`/`?`/`#`；非法值中文报错 rc=1。
- **手动接入 Gitea（不会自动创建用户路由；内置工作台/门户不在路由表）**：

```bash
# Gitea 由你自行部署（常见 127.0.0.1:3000）；ROOT_URL 指向外部访问地址，如 http://<域名>/gitea/ 或 https://<域名>/gitea/
pnpm sciwork routes add --name gitea --prefix /gitea --strip-prefix \
  --upstream http://127.0.0.1:3000 --health-path /api/healthz
# 添加后门户会出现 gitea；/gitea/... 转给 Gitea；Gitea 自身路由在根路径时（v0.1 实测 1.26）需 --strip-prefix
```

- **Docker 部署（v0.8.0）**：compose 的 Gitea 服务名为 `gitea`，手动添加路由时 upstream 用 `http://gitea:3000`（sciwork 容器内可解析），例如在宿主机执行 `DEVDOCK_CONFIG=dockers/config/sciwork.yaml pnpm sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://gitea:3000 --health-path /api/healthz`，或 Web `/devdock/routes` 填 upstream `http://gitea:3000`；Gitea 的 `ROOT_URL` 由 compose 设为 `${SCIWORK_PUBLIC_URL}/gitea/`；详见 [`dockers/README.md`](../../dockers/README.md)。
- Gitea 等外部服务的**用户路由仍无 sciwork 认证**（由服务自身登录/授权负责）；默认 `0.0.0.0:80` 对网络可见，请使用防火墙/TLS/前置认证；SSH/克隆地址由 Gitea 配置（Web 克隆 URL 会带 `/gitea` 前缀，SSH 端口在 Gitea 自己配置并在防火墙放行）；sciwork 只代理 HTTP/WS，不代理 git SSH。

## 6. 用 CLI 管理路由

```bash
# 列出路由（含健康状态；服务未运行时显示数据库中的配置）
pnpm sciwork routes list

# 添加路由：把 /api 前缀转发到本机 9000
pnpm sciwork routes add \
  --name internal-api \
  --prefix /api \
  --upstream http://127.0.0.1:9000

# 带 host 的路由；--strip-prefix 去掉 /docs 前缀
pnpm sciwork routes add \
  --name docs-app \
  --host docs.localhost \
  --prefix /docs \
  --strip-prefix \
  --upstream http://127.0.0.1:4000

# 按名称或 ID 删除
pnpm sciwork routes remove internal-api
```

具体 flag 以 `pnpm sciwork routes add --help` 为准（例如是否支持 `--no-health-check`、`--header`、`--json`）。CLI 的写入策略：

- **控制 API 可达**：优先走 `GET/POST/PUT/DELETE /api/v1/proxy/routes`，立即热更新；
- **API 不可达**：直接写 `<dataDir>/devdock.db` 的 `proxy_routes` 表，并提示「服务未运行，路由已保存，启动后生效」；本地回退同样会做 SSRF 校验；
- **保留前缀校验**：`routes add --prefix /devdock`、`/devdock/`、`/devdock/x`（或自定义 `workbenchPath` 及其子路径）在本地预校验即拒绝（中文错误 rc=1，不写 DB/不发 API）；API 400 `ROUTE_PREFIX_RESERVED` 也映射同一错误、不回退本地。`/` 与 `/devdock-extra` 等不保留。
- 更推荐在 Web `/routes` 页面维护：它可以编辑全部字段（多 upstream、stripPrefix、自定义头、健康检查阈值），并在保存后显示错误（如 SSRF 拒绝、重名冲突）。

## 7. 请求与响应头

### 7.1 `x-request-id`

- 入站 `x-request-id` 合法（1–128 字符，仅 `[A-Za-z0-9._:-]`）则沿用；否则生成 `randomUUID`；
- 响应头返回最终使用的 `x-request-id`；同一 ID 会转发给上游；
- 网关日志带 `requestId`、`method`、`path`、`status`、`durationMs`；错误响应体的 `error.requestId` 与之对应，便于排查。

### 7.2 转发到上游的头

- `Host`：改写为 upstream 的 host（含非默认端口）；
- `X-Forwarded-For`：若入站已有该头，以 `, ` 追加 `remoteAddress`；否则设置为 `remoteAddress`；
- `X-Forwarded-Proto`：按网关与客户端之间是否为 TLS 设为 `http` 或 `https`；
- `X-Forwarded-Host`：原始 `Host`；
- `x-request-id`：见上；
- `route.headers`：自定义头合并；
- `Connection` 中列出的逐跳头、以及 `connection`、`keep-alive`、`proxy-connection`、`transfer-encoding`、`te`、`upgrade` 等逐跳头**不会**转发给上游；
- 其余客户端头（`authorization`、`cookie`、`content-type`、`accept` 等）原样转发。

### 7.3 返回给客户端的头

- 上游响应头原样透传（除逐跳头与 `Connection` 列出的头）；
- 响应带 `x-request-id`；
- 3xx 重定向**原样透传，不跟随**；
- 网关不添加压缩、不缓存响应体。

## 8. 超时、请求体大小与错误码

### 8.1 超时

`gateway.upstreamTimeoutMs`（默认 `30000`，100–600000）用于：

- HTTP 转发的连接/空闲超时（Node `http1` 传输）；
- WebSocket 上游握手超时（`handshakeTimeout`）。

SSE 是一个例外：收到上游响应头后，网关会取消后续空闲超时，以支持长时间的事件流。若上游在超时前没有响应，HTTP 返回 `504 GATEWAY_TIMEOUT`；WebSocket 上游握手失败或握手超时统一返回 `502 BAD_GATEWAY`（JSON 后关闭）。

### 8.2 请求体限制

`gateway.maxBodyBytes`（默认 `10485760`，即 10 MiB；最小 1024 字节，最大 1 GiB）：

- `Content-Length` 超过限制：在转发前直接返回 `413 PAYLOAD_TOO_LARGE`（JSON）；
- `Transfer-Encoding: chunked` 或长度未知：用限长流包装请求体，累计超过限制时返回 413 并中止；
- 网关**不解析、不缓冲**请求体：原始字节流直接转发（因此上传大文件、表单、二进制请求都按原样到达上游，只受上限约束）；
- 需要更大上限时调整 `gateway.maxBodyBytes` 并重启服务。

### 8.3 错误码总表

所有网关错误都是统一信封：`{ "error": { "code", "message", "requestId", "details"? } }`。

| HTTP | `error.code`           | 触发场景                                                               |
| ---- | ---------------------- | ---------------------------------------------------------------------- |
| 400  | `INVALID_PATH`         | 路径含 `.`/`..` 段、反斜杠、NUL（含编码形式）                          |
| 403  | `UPSTREAM_NOT_ALLOWED` | SSRF 策略拒绝目标（创建/更新路由时校验失败也是 403，`details` 含原因） |
| 404  | `NO_ROUTE`             | 没有启用的路由匹配 host + path                                         |
| 413  | `PAYLOAD_TOO_LARGE`    | 请求体超过 `gateway.maxBodyBytes`                                      |
| 502  | `BAD_GATEWAY`          | 无法连接上游、上游握手失败、连接被重置等                               |
| 503  | `NO_HEALTHY_UPSTREAM`  | 路由匹配成功，但所有 upstream 都被健康检查剔除                         |
| 504  | `GATEWAY_TIMEOUT`      | 上游在 `upstreamTimeoutMs` 内未响应                                    |
| 500  | `INTERNAL_ERROR`       | 未预期的网关内部错误（不泄露堆栈）                                     |

排查步骤见 [故障排查：502 / 504 / 403 / 404](./troubleshooting.md#代理与网关)。

## 9. SSE 与 WebSocket

### 9.1 SSE（Server-Sent Events）

- 网关用 Node `http1` 传输并按块转发上游响应，收到响应头后取消空闲超时；
- 不缓冲、不压缩、不解析事件流，`text/event-stream` 的每个 chunk 随到随发；
- 测试时用 `curl -N http://localhost/<route>/events` 观察增量输出；浏览器端用 `EventSource`；若前面还有 Nginx/CDN 等中间层，请确认它们没有开启响应缓冲。

```bash
curl -N -H 'Accept: text/event-stream' http://localhost/sse/events
```

### 9.2 WebSocket

- WS 升级请求走 `gateway.server` 的 `upgrade` 事件，**不经过 HTTP 路由**，但使用同一套路由匹配、健康选择与 SSRF 校验；
- `http(s)` 上游对应 `ws(s)`；保留 path 与 query；
- 转发 `route.headers`、`X-Forwarded-*`、`x-request-id`，`Host` 为上游 host；
- 客户端提供的 `Sec-WebSocket-Protocol` 列表会全部发给上游，下游只回显**上游选中的**协议；不支持 `permessage-deflate` 协商；
- 上游握手超时为 `gateway.upstreamTimeoutMs`；握手超时与其它握手失败一样，在升级前返回 `502 BAD_GATEWAY`（不是 504）；
- 成功后双向转发消息、close 与 error，处理背压与关闭清理，不因单个连接异常导致进程崩溃；
- 失败时在升级前返回 HTTP 状态码与统一 JSON 信封：无路由 `404`、SSRF `403`、全部剔除 `503`、上游握手失败 `502`。

验证示例：

```bash
# 用 websocat / wscat 等客户端连接（假设有路由 prefix=/ws → ws://127.0.0.1:9000）
npx wscat -c ws://localhost/ws
```

> 说明：WebSocket 失败时返回的是 HTTP JSON（不是 WS 帧），多数 WS 客户端只会显示握手失败（如 502），可用 `curl -i` 带升级头或查看网关日志确认具体错误码。

## 10. SSRF 策略与白名单

网关的目标是「本地开发坞」，默认策略是：**只允许本机/内网目标，拒绝公网目标与云元数据地址**，避免被当作开放代理或访问云厂商元数据。策略在**创建/更新路由时**与**每次连接/探测前**都会检查。

### 10.1 默认允许与默认拒绝

默认**允许**：

- `localhost` 以及任意 `*.localhost`（大小写不敏感、忽略末尾点，不做 DNS 解析）；
- 字面 IP（或解析结果）属于：IPv4 回环 `127.0.0.0/8`、私有 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`；IPv6 回环 `::1`、唯一本地地址 `fc00::/7`；IPv4-mapped IPv6 会先归一化为 IPv4 再判断。

默认**拒绝**（除非白名单显式放行）：

- 公网地址/公网域名；
- 链路本地地址：`169.254.0.0/16`（包含云元数据 `169.254.169.254`）、`fe80::/10`；
- `0.0.0.0`、CGNAT（`100.64.0.0/10`）、组播等其它特殊用途地址。

其它主机名（非 `localhost`/`*.localhost`）每次校验都会用 `dns.lookup(hostname, { all: true })` 解析全部 A/AAAA 记录：**所有**解析结果都必须在上述默认允许范围内，任一结果不被允许或 DNS 解析失败都会被拒绝。端口不参与策略判断（upstream 端口任意，只看主机）。

### 10.2 扩展白名单

`security.allowedUpstreamHosts` 在默认规则之上**追加**放行，最多 100 条（不会收紧默认允许的本机/内网范围）：

| 形式       | 示例                     | 说明                                                                                                                  |
| ---------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| 精确主机名 | `api.example.com`        | 大小写不敏感、不带端口；命中后直接放行                                                                                |
| 通配子域   | `*.internal.example.com` | 只匹配子域（如 `api.internal.example.com`），不匹配 apex `internal.example.com`，也不匹配 `evil-internal.example.com` |
| 精确 IP    | `203.0.113.10`           | 归一化后比较（含 IPv4-mapped）                                                                                        |
| CIDR       | `203.0.113.0/24`         | 用 `ipaddr.js` 的 `parseCIDR` 匹配                                                                                    |

```yaml
security:
  allowedUpstreamHosts:
    - 'api.example.com'
    - '*.internal.example.com'
    - '203.0.113.10'
    - '10.20.0.0/16'
```

注意：

- 白名单是**显式信任**：hostname 或字面 IP 一旦命中白名单即直接放行，**跳过 DNS 解析结果校验**——DNS 重绑定风险由白名单条目自行承担，请只放行你控制的域名；
- 修改 `security.allowedUpstreamHosts` 后需要重启服务端；已存在的路由无需修改，但目标是否被允许以**连接时**的策略为准；
- 校验使用 `ipaddr.js` 做地址解析与网段匹配；每次连接前重新检查（未命中白名单时重新解析并校验所有地址）；
- 拒绝表现为 `UPSTREAM_NOT_ALLOWED`：非法 URL/协议/带凭据 → 400；不在允许范围 → 403；`details.reason` 可能为 `invalid-url`、`unsupported-protocol`、`credentials-not-allowed`、`address-not-allowed`（字面 IP 不在允许范围）、`resolved-address-not-allowed`（DNS 解析出的地址不允许）、`dns-resolution-failed`。可在 Web 路由表单、CLI 输出与网关响应中看到原因；网关连接时对多个候选的拒绝原因汇总在 `details.refusals` 中。

```bash
# 查询默认与配置白名单（只读）
curl -s http://127.0.0.1:3001/api/v1/proxy/whitelist
```

## 11. 相关阅读

- [故障排查](./troubleshooting.md)（502/504/403/404/503 的逐项排查）
- [安全边界](./security.md)
- [配置参考](./configuration.md)
- [README](../../README.md)
