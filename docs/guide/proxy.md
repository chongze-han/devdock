# 反向代理与路由

> 适用于 devdock 0.1.x。网关默认监听 `http://127.0.0.1:8080`，与控制 API/Web 的 `3001` 端口相互独立。

devdock 的网关是一个**动态、热更新**的本地反向代理：把 `Host` + 路径前缀匹配到一条路由，再从该路由的 upstream 列表中轮询选择健康目标并转发。它支持 HTTP、SSE、WebSocket，内置健康检查与 SSRF 策略。

## 1. 它是怎么工作的

```text
浏览器 / curl / WebSocket 客户端
        │  Host: gitea.localhost:8080   path: /api/healthz
        ▼
网关 127.0.0.1:8080
        │  registry.resolve({ host, path, search })
        │   ① 只看启用的路由 ② host 精确匹配优先 ③ 路径段边界 + 最长 prefix
        │   ④ 轮询健康 upstream ⑤ 每次连接前做 SSRF 校验
        ▼
上游 dev 服务 / Gitea / 容器（http://127.0.0.1:<port> 等）
```

几条容易踩坑的规则，先说在前面：

1. **`host` 是主机名，不含端口**：`Host: gitea.localhost:8080` 匹配路由里写的 `gitea.localhost`。
2. **用 `localhost` 而不是 `127.0.0.1` 访问基于 host 的路由**：`gitea.localhost` 只有在 Host 头是它时才会命中；直接访问 `http://127.0.0.1:8080` 的 Host 是 `127.0.0.1`。
3. **`prefix` 按路径段边界匹配**：`/api` 能匹配 `/api` 与 `/api/users`，但**不匹配** `/apix`。
4. **路由通过控制 API 修改后立即生效**（写入 DB 后 `registry.refresh()`）；直接改数据库不会触发热更新，需要重启服务或通过 API/CLI 写入。

## 2. 路由字段

`POST /api/v1/proxy/routes` 与 `PUT /api/v1/proxy/routes/:id` 使用同一套校验（`proxyRouteCreateSchema`）：

| 字段          | 必填 | 默认                  | 约束                                                                                                                    |
| ------------- | ---- | --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `name`        | 是   | —                     | 1–60 字符，`[A-Za-z0-9][A-Za-z0-9._-]*`，全局唯一（重名 409）                                                           |
| `host`        | 否   | `null`（不限制 Host） | 合法主机名（如 `gitea.localhost`、`api.dev.local`）；自动转小写；**不能带协议、端口、路径**；空字符串/null 等价于不限制 |
| `prefix`      | 否   | `/`                   | 以 `/` 开头，≤500 字符；不能含 `?`、`#`、`\`、连续斜杠或 `.`/`..` 段；末尾 `/` 会被去掉（根 `/` 除外）                  |
| `upstreams`   | 是   | —                     | 1–8 个，不重复；`http://` 或 `https://` URL；**不能包含用户名/密码、query 或 fragment**；末尾 `/` 会被去掉              |
| `stripPrefix` | 否   | `false`               | 为 `true` 时，转发前从路径中去掉匹配到的 `prefix`（query 保留）                                                         |
| `headers`     | 否   | `{}`                  | 最多 30 个自定义请求头；名称转小写；不能覆盖保留头（见下）；值 ≤2000 字符且不能含 CR/LF/NUL                             |
| `healthCheck` | 否   | 见 §4                 | `{enabled, path, intervalMs, timeoutMs, failThreshold, recoverThreshold, removeUnhealthy}`                              |
| `enabled`     | 否   | `true`                | `false` 时不参与匹配与探测                                                                                              |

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

| 路由                                                            | 请求                                    | 结果                                                   |
| --------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------ |
| A: host=`gitea.localhost`, prefix=`/`；B: host=null, prefix=`/` | `Host: gitea.localhost`、`/api/healthz` | A（host 精确优先）                                     |
| A: host=null, prefix=`/api`；B: host=null, prefix=`/`           | `/api/users`                            | A                                                      |
| A: prefix=`/api`                                                | `/apix`                                 | 不匹配 A；若有 `/` 路由则命中 `/`，否则 404 `NO_ROUTE` |
| 路由 prefix=`/api`，`stripPrefix: true`                         | `/api/users?id=1`                       | 转发到 `http://127.0.0.1:9000/users?id=1`              |
| 路由 prefix=`/api`，`stripPrefix: false`                        | `/api/users?id=1`                       | 转发到 `http://127.0.0.1:9000/api/users?id=1`          |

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
- `GET /api/v1/proxy/routes` 与 Web `/routes` 页面展示这些状态；`registry.start()` 后到期的探测会立即执行，之后按 `intervalMs` 周期探测；未 `start()` 不会自动探测（可手动 `checkNow()`），`stop()` 清理定时器。

> 健康检查路径是相对于 **upstream** 的路径，不包含路由的 `prefix`。例如 Gitea 路由的 `healthCheck.path` 是 `/api/healthz`，不是 `/gitea/api/healthz`。

## 5. Gitea 的三种暴露方式与自动路由

`pnpm devdock init` 会按 `gitea.exposure.mode` 创建（或复用）名为 `gitea` 的路由。三种模式如下（默认 `path`）：

| `gitea.exposure.mode`                | Gitea `ROOT_URL`                       | 自动路由                                                                                                                                      | 访问入口                       |
| ------------------------------------ | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `path`（默认，`pathPrefix: /gitea`） | `http://<domain>:<gatewayPort>/gitea/` | `name=gitea`、无 `host`、`prefix=/gitea`、**`stripPrefix: true`**、`upstream=http://127.0.0.1:<webPort>`、`healthCheck.path=/api/healthz`     | `http://localhost:8080/gitea/` |
| `subdomain`                          | `http://gitea.<domain>:<gatewayPort>/` | `name=gitea`、`host=gitea.<domain>`、`prefix=/`、`stripPrefix: false`、`upstream=http://127.0.0.1:<webPort>`、`healthCheck.path=/api/healthz` | `http://gitea.localhost:8080/` |
| `direct`                             | `http://<domain>:<webPort>/`           | 不创建代理路由                                                                                                                                | `http://localhost:3000/`       |

### 5.1 path 模式为什么要 `stripPrefix: true`

实测 Gitea 1.26：当 `ROOT_URL=http://localhost:8080/gitea/` 时，Gitea 的 HTTP 路由**仍然挂在自身根路径**（`/api/healthz` 返回 200），并不会自动加 `/gitea` 前缀。因此：

- 浏览器访问 `http://localhost:8080/gitea/...`；
- 网关匹配 `prefix=/gitea` 并**去掉该前缀**，把 `/api/healthz`、`/user/login` 等转发给 `http://127.0.0.1:3000`；
- `ROOT_URL` 里的 `/gitea/` 让 Gitea 生成带前缀的页面链接、重定向与资源地址，浏览器继续走网关；
- 若手动把路由配成 `stripPrefix: false`，会转发 `/gitea/api/healthz` 到 Gitea 并得到 **404**（或者由 Gitea 返回 404 页面）——这是 path 模式最常见的配置错误。

验证（path 模式）：

```bash
# 经网关 → strip /gitea → Gitea /api/healthz → 200
curl -i http://localhost:8080/gitea/api/healthz

# 直连 Gitea 自身 → 200
curl -i http://127.0.0.1:3000/api/healthz
```

### 5.2 subdomain 模式

- 浏览器访问 `http://gitea.localhost:8080/`；路由 `host=gitea.localhost`、`prefix=/`、`stripPrefix=false`；
- `*.localhost` 在多数现代浏览器/系统中会解析到回环地址；如果你的环境不解析，请在 hosts 文件中加入 `127.0.0.1 gitea.localhost`（Windows：`C:\Windows\System32\drivers\etc\hosts`；Linux/macOS：`/etc/hosts`）；
- 自定义 `gitea.domain`（如 `dev.test`）时，需要自行把 `gitea.dev.test` 解析到网关所在主机；
- 网关监听在 `127.0.0.1` 时，只能从本机访问；远程访问需调整 `server.gatewayHost` 并自行处理防火墙/名称解析。

验证：

```bash
curl -i -H 'Host: gitea.localhost:8080' http://127.0.0.1:8080/api/healthz
# 或（Host 解析生效时）
curl -i http://gitea.localhost:8080/api/healthz
```

### 5.3 direct 模式

- 不经过网关；Gitea 直接监听 `http://localhost:3000/`（`ROOT_URL=http://localhost:3000/`）；
- `init` 不创建 `gitea` 代理路由（已有同名路由也不会被自动删除，可手动清理）；
- 端口是 `gitea.webPort`，不是网关端口；如果 `webPort` 改过，以配置为准。

## 6. 用 CLI 管理路由

```bash
# 列出路由（含健康状态；服务未运行时显示数据库中的配置）
pnpm devdock routes list

# 添加路由：把 /api 前缀转发到本机 9000
pnpm devdock routes add \
  --name internal-api \
  --prefix /api \
  --upstream http://127.0.0.1:9000

# 带 host 的路由；--strip-prefix 去掉 /docs 前缀
pnpm devdock routes add \
  --name docs-app \
  --host docs.localhost \
  --prefix /docs \
  --strip-prefix \
  --upstream http://127.0.0.1:4000

# 按名称或 ID 删除
pnpm devdock routes remove internal-api
```

具体 flag 以 `pnpm devdock routes add --help` 为准（例如是否支持 `--no-health-check`、`--header`、`--json`）。CLI 的写入策略：

- **控制 API 可达**：优先走 `GET/POST/PUT/DELETE /api/v1/proxy/routes`，立即热更新；
- **API 不可达**：直接写 `<dataDir>/devdock.db` 的 `proxy_routes` 表，并提示「服务未运行，路由已保存，启动后生效」；本地回退同样会做 SSRF 校验；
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
- 测试时用 `curl -N http://localhost:8080/<route>/events` 观察增量输出；浏览器端用 `EventSource`；若前面还有 Nginx/CDN 等中间层，请确认它们没有开启响应缓冲。

```bash
curl -N -H 'Accept: text/event-stream' http://localhost:8080/sse/events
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
npx wscat -c ws://localhost:8080/ws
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
- [Docker 部署：Gitea 与 Runner](./docker.md)（三种暴露模式与自动路由的实际部署）
- [安全边界](./security.md)
- [配置参考](./configuration.md)
- [README](../../README.md)
