# 反向代理与网关

> 适用于 sciwork **0.10.x**。相关：[README 反向代理章节](../../README.md#反向代理域名与-https) · [MCP 服务](../../README.md#mcp-服务) · [配置参考](./configuration.md) · [安全边界](./security.md) · [故障排查](./troubleshooting.md)。

sciwork 的网关把 `Host` + 路径前缀匹配到用户路由，再从 upstream 列表中轮询健康目标转发。**v0.9.0 起网关内置**：根 `/` 导航门户、`/sciwork/`（或自定义 `workbenchPath`）工作台、`/mcp` MCP 端点；**其余路径都由你手动添加路由**（不会自动创建任何用户路由）。**CLI 已删除**：用 Web `/routes`、HTTP API（curl）或 MCP 代理工具管理路由。

## 1. 请求路径与内置入口

```text
浏览器 / curl / MCP 客户端
        │
        ▼
网关 0.0.0.0:80（本机 localhost；服务器 http://<域名>/）
        ├─ /                 → 无根路由时：静态导航门户（有根路由则按路由）
        ├─ /sciwork/         → 内置工作台（去前缀 → 控制端 127.0.0.1:3001）
        ├─ /mcp              → MCP Streamable HTTP（保留端点，先于动态路由）
        ├─ /mcp/*            → 保留前缀（不能作为用户路由）
        ├─ /gitea/* 等       → 你手动添加的用户路由 → upstream（轮询/健康/SSRF）
        └─ 其它              → registry.resolve({ host, path, search })；无匹配 → NO_ROUTE 404
```

- 控制 API/Web/MCP 直连仍是 `127.0.0.1:3001`（仅本机、不直接对外）；网关默认 `0.0.0.0:80`。**新配置默认；已有配置显式值保留**（旧 `127.0.0.1:8080` 仍按 8080；`open`/`status` 已无，无 CLI）。
- 网关是**通用**的：本地 dev server、自己的 Gitea、容器服务等任意 HTTP/WS upstream 都可挂；Gitea 只是示例。

几条容易踩坑的规则：

1. **`host` 只写主机名（不含端口）**：`Host: app.localhost` 匹配 `host: app.localhost`。
2. **用 `localhost` 而不是 `127.0.0.1` 访问 host 路由**：`app.localhost` 仅在 Host 是它时命中；`http://127.0.0.1` 的 Host 是 `127.0.0.1`。
3. **`prefix` 按路径段边界匹配**：`/api` 匹配 `/api`、`/api/users`，不匹配 `/apix`。
4. **CRUD 热生效**：通过 API/Web/MCP 修改后立即 `registry.refresh()`；直接改 DB 不会触发热更新，需重启。
5. **保留前缀优先**：`/sciwork`（或自定义 `workbenchPath`）与 `/mcp` 及其子树永远归内置端点；用户路由不能占用。

## 2. 路由字段

`POST /api/v1/proxy/routes`、`PUT /api/v1/proxy/routes/:id` 与 MCP `create_proxy_route`/`update_proxy_route` 用同一套校验（`src/shared/proxy.ts` 的 `proxyRouteCreateSchema` / `proxyRouteUpdateSchema`）：

| 字段          | 必填/默认                   | 说明                                                                                                 |
| ------------- | --------------------------- | ---------------------------------------------------------------------------------------------------- |
| `name`        | 必填                        | 1–60 字符；`[A-Za-z0-9][A-Za-z0-9._-]*`；唯一；重名 409                                              |
| `host`        | 可选（空/null = 不限 host） | 合法主机名（小写、不含协议/端口/路径）；优先级高于 prefix-only                                       |
| `prefix`      | 默认 `/`                    | 以 `/` 开头、≤500；不能含 `..`、`?`、`#`、`\`、`//`；尾斜杠归一化；`/sciwork`、`/mcp` 及其子树拒绝   |
| `upstreams`   | 必填                        | 1–8 个 http/https URL；禁止账号密码/查询串/片段；去尾斜杠；不可重复；创建/更新时逐个做 SSRF 校验     |
| `stripPrefix` | 默认 `false`                | 转发前是否去掉匹配的 prefix（如 `/gitea/...` → `/...`）；Gitea 子路径场景需 `true`                   |
| `headers`     | 默认 `{}`                   | 自定义请求头（最多 30）；不能覆盖逐跳/保留头；值不得含 CR/LF/NUL                                     |
| `healthCheck` | 默认见 §4                   | `enabled`、`path`、`intervalMs`、`timeoutMs`、`failThreshold`、`recoverThreshold`、`removeUnhealthy` |
| `enabled`     | 默认 `true`                 | 禁用后不参与匹配/转发（门户不显示禁用路由）                                                          |

- 更新是**整条替换**：HTTP `PUT /api/v1/proxy/routes/:id` 的 body 与 MCP `update_proxy_route` 的 `route` 字段都是完整的 `proxyRouteUpdateSchema`（同 create 字段；MCP 参数为 **`{ id, route }`**，不是平铺字段）；`GET /api/v1/proxy/routes/:id` 返回单条（含实时健康）。
- `GET /api/v1/proxy/whitelist` 查看 SSRF 默认/额外允许范围。
- `GET /api/v1/proxy/routes` 返回 `{ source? , gateway: { host, port, baseUrl }, items: ProxyRouteView[] }`（`routes` 列表包含用户路由与各 upstream 健康；不含工作台/门户/MCP）。
- 服务未运行时没有离线路由管理：控制 API 不可用；请先启动 `node dist/server/index.js`（或 systemd）。

## 3. 路由匹配与优先级

- 只看**启用**的路由；`host` 精确匹配（忽略端口、大小写归一化）与 prefix 匹配一起判断：
  1. 有 `host` 且精确等于请求 Host（去端口）的路由优先于无 host 的 prefix 路由；在 host 路由内按最长路径段前缀匹配；
  2. 无 host 的 prefix 路由按最长路径段匹配；
  3. 同长度冲突由存储顺序/创建顺序决定（避免依赖，尽量使用不同 host 或更长 prefix）；
- `prefix: /` 的 host 路由可匹配该 host 的根路径；无 host 的 `prefix: /` 是**根路由**，会覆盖根导航门户（见 §5）。
- 无匹配 → **404 `NO_ROUTE`**；路径非法 → 400 `INVALID_PATH`。
- 网关会先处理内置 `/sciwork`（或 `workbenchPath`）与 `/mcp`；这些路径/子树不进入用户路由匹配。

## 4. 健康检查、轮询与 Web 刷新

默认（`defaultProxyHealthCheck`）：

```yaml
healthCheck:
  enabled: true
  path: /
  intervalMs: 15000 # 1_000 .. 300_000
  timeoutMs: 3000 # 100 .. 60_000，且必须小于 intervalMs
  failThreshold: 3 # 连续失败多少次判 unhealthy（1..20）
  recoverThreshold: 2 # unhealthy 后连续成功多少次恢复 healthy（1..20）
  removeUnhealthy: true
```

- 状态机：初始 `unknown`；首次成功 → `healthy`；`unknown`/`healthy` 连续失败达到 `failThreshold` → `unhealthy`；`unhealthy` 连续成功达到 `recoverThreshold` 才恢复；成功清零失败计数，失败清零成功计数。
- 探针：对 upstream 自身路径（去尾 `/` + `healthCheck.path`）发 `GET`，**不跟随重定向**，超时 `timeoutMs`；upstream `http://127.0.0.1:3000` + `/api/healthz` → `http://127.0.0.1:3000/api/healthz`；**health path 不含路由 prefix**。`2xx/3xx` 健康，`4xx/5xx`/网络/超时失败；探针同样做 SSRF 校验。
- 轮询：每路由最多 8 个 upstream；健康路由中轮询；`removeUnhealthy: true` 时跳过不健康；全部不健康 → `503 NO_HEALTHY_UPSTREAM`；`removeUnhealthy: false` 时仍可能轮询到坏 upstream。每个 upstream 记录 `status`、`consecutiveFailures`、`consecutiveSuccesses`、`lastCheckedAt`、`lastLatencyMs`、`lastError`。
- **服务端探测始终按 `intervalMs` 运行**；**Web 不自动轮询（v0.6.1 起）**：`/routes` 只在首次加载或点击「刷新」时取 `GET /api/v1/proxy/routes` 快照（含健康/延迟/`lastCheckedAt`）；顶栏 API 状态 pill 点击刷新 `/api/v1/health`；`QueryClient` 关闭 `refetchOnWindowFocus`/`refetchOnReconnect`。两次点击之间 `lastCheckedAt` 可能已更新，页面显示的是上次拉取快照。
- 健康检查仅在 `ProxyRegistry.start()` 后周期执行（server 启动时启动）；`stop()` 清理定时器；新增/修改路由后新配置立即参与。

## 5. 内置工作台、根门户与保留前缀（v0.9.0）

- **根 `/` 导航门户**：**当没有匹配根路径的用户路由时**，网关返回服务端静态导航门户（无 JS/外链；`prefers-color-scheme` 自动 One Light/Dark；One Light/Dark + Gitea 式简洁卡片；列出工作台 `/sciwork/` 与所有启用用户路由的名称、prefix/host、健康摘要（healthy/部分异常/unknown；禁用不显示）与链接；**不展示 upstream URL**；空态提示用 Web `/routes` 或 API 添加；动态字段转义、CSP/安全头/HEAD/无缓存）；每次请求读取 registry 实时路由。若你创建了 host 限定或 `prefix: /` 的根路由，根路由优先，门户让位；删除根路由后刷新即恢复门户。
- **内置工作台 `/sciwork/`**：`/sciwork` → **308** `/sciwork/`；`/sciwork/` 是同一 Web 构建（server 按 `x-sciwork-workbench-path` 注入 `<base href="/sciwork/">`、相对资源、SPA 深链）；`/sciwork/theme-boot.js`、`/sciwork/assets/...` 正常；`/sciwork/api/*` 去前缀代理到控制端 `127.0.0.1:3001`（不经用户路由、不占 upstream 轮询）。文档 HTML 中 `/docs/`→`/sciwork/docs/`、`/api/v1/assets/`→`/sciwork/api/v1/assets/`（直连保持原路径，不写回 DB；无双重前缀）。
- **工作台鉴权**：`/sciwork/api/v1/health` 免 token；配置 `server.apiToken` 后其余 `/sciwork/api/*` 与直连 3001 一样按管理 API 校验（缺失 401、错误 403）；**未配置 token** 时网关对 `/sciwork/api/*`（health 豁免）返回 **403 `WORKBENCH_TOKEN_REQUIRED`**，静态页面仍可加载但数据 API 被拒；本机 3001 直连在未配置时仍可用。Web 右上角「API 令牌」填入后，本机直连与网关工作台共用同一 token；无 CLI 自动读配置。
- **自定义 `workbenchPath`**：`server.workbenchPath` 或 `SCIWORK_WORKBENCH_PATH`（如 `/console`）；必须非根、以 `/` 开头、无尾斜杠、无 `.`/`..`、URL 安全字符；保留路径随之改变，`/sciwork` 此时可作普通路由。
- **`/mcp` 保留前缀（v0.9.0）**：`/mcp` 与 `/mcp/*` 归 MCP（Streamable HTTP，见 [README MCP](../../README.md#mcp-服务)）；`GET/POST /mcp` 在用户动态路由之前处理；用户路由 `prefix` 不能等于或位于 `/mcp` 之下（`/mcp`、`/mcp/x` 拒绝；`/mcp-extra` 允许）。`/mcp` 不是代理路由、不在 `proxy_routes` 表/门户卡片里。MCP 与 HTTP 共用 `DocsService`/`ReposService`/`ProxyService` 等服务；MCP 的 `create_proxy_route`/`update_proxy_route` 同样校验 SSRF 与保留前缀；仓库分类/标签工具同样走同一 `ReposService` 校验。
- **保留前缀错误**：API 返回 **400 `ROUTE_PREFIX_RESERVED`**（中文错误，说明 `/sciwork`/workbenchPath 或 `/mcp` 为保留前缀；不写 DB、不 refresh、不触发上游）；Web `/routes` 保存时显示错误。旧 CLI 的预校验已随 CLI 删除。`/gitea`、`/sciwork-extra`、`/mcp-extra`、`/`（根/host 路由）允许。
- **自动创建**：除内置工作台/门户/MCP 外**无自动路由**；`init-config`/server 启动不会创建 `gitea` 等路由。

## 6. 用 Web 或 curl 管理路由（无 CLI）

**Web `/routes`**：打开 `http://<host>/sciwork/routes`（或直连 `http://127.0.0.1:3001/routes`）；填 token；新增/编辑/删除路由、多 upstream、`stripPrefix`、自定义头、健康检查阈值、SSRF 错误提示；保存后立即热生效。表单校验失败会在界面提示。旧 CLI 的 routes 命令已随 CLI 删除，不再可用。

**curl**（控制端地址按实际；token 来自配置）：

```bash
TOKEN='<server.apiToken>'
BASE='http://127.0.0.1:3001'

# 列路由 / 白名单
curl -sS -H "x-api-token: $TOKEN" "$BASE/api/v1/proxy/routes"
curl -sS -H "x-api-token: $TOKEN" "$BASE/api/v1/proxy/whitelist"

# 创建（示例：/app → 127.0.0.1:9000，保留完整路径）
curl -sS -X POST "$BASE/api/v1/proxy/routes" \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"app","prefix":"/app","upstreams":["http://127.0.0.1:9000"]}'

# 带 host 的路由（用 app.localhost 访问；prefix / 匹配该 host 根）
curl -sS -X POST "$BASE/api/v1/proxy/routes" \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"app-host","host":"app.localhost","prefix":"/","upstreams":["http://127.0.0.1:9000"]}'

# 更新（整条替换：含 name/prefix/upstreams 等；示例把 upstream 改 9001）
curl -sS -X PUT "$BASE/api/v1/proxy/routes/<id>" \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"app","prefix":"/app","upstreams":["http://127.0.0.1:9001"]}'

# 删除（id 来自列表）
curl -sS -X DELETE -H "x-api-token: $TOKEN" "$BASE/api/v1/proxy/routes/<id>"
```

- 错误：`400` 校验失败（路径/upstream/保留前缀等）、`403 UPSTREAM_NOT_ALLOWED`（SSRF 拒绝）、`404` 不存在、`409` 重名；统一 JSON 错误信封 `{error:{code,message,details?,requestId}}`。写操作热生效，无需重启。
- MCP 代理工具：`list_proxy_routes`、`get_proxy_route`、`create_proxy_route`、`update_proxy_route`、`delete_proxy_route`、`get_proxy_whitelist`（同一校验/服务；无 CLI）。

## 7. 请求转发、头、超时、SSE/WS 与错误

- **请求头卫生**：剥离逐跳头（`connection`、`keep-alive`、`proxy-connection`、`transfer-encoding`、`te`、`upgrade` 及 `Connection` 列出的头）；附加 `X-Forwarded-For`（追加）、`X-Forwarded-Proto`（按实际 TLS）、`X-Forwarded-Host`（原始 Host）；自定义头不能覆盖保留头。
- **`x-request-id`**：合法 `[A-Za-z0-9._:-]{1,128}` 透传/回显，否则生成 UUID；响应带 `x-request-id`。
- **请求体上限**：`gateway.maxBodyBytes` 默认 10 MiB（`Content-Length` + chunked 流双重检查；超限 413 `PAYLOAD_TOO_LARGE`）；请求体不解析/不缓冲；控制 API 自身 JSON body 上限 1 MiB。
- **超时**：`gateway.upstreamTimeoutMs` 默认 30000（100–600000）；SSE 收到响应头后取消空闲超时；WS 上游握手使用同一超时。超时 `504 GATEWAY_TIMEOUT`；上游连接/协议错误 `502 BAD_GATEWAY`；无健康 `503 NO_HEALTHY_UPSTREAM`；SSRF `403 UPSTREAM_NOT_ALLOWED`；无路由 `404 NO_ROUTE`。
- **SSE**：流式转发不缓冲；响应头到达后不套空闲超时；客户端断开清理上游。
- **WebSocket**：独立 `upgrade` 处理，与 HTTP 同一套 host/prefix 匹配、健康选择、SSRF 策略；透传子协议；不协商 `permessage-deflate`；不做消息级检查/认证。
- **错误信封**：`{error:{code,message,details?,requestId}}`；不泄露堆栈/内部细节；`details` 可能含 SSRF 拒绝原因/校验问题。

## 8. 手动接入 Gitea 与 `/gitea` 示例（无 CLI）

Gitea 自行部署，常见监听 `127.0.0.1:3000`；`ROOT_URL` 与外部访问一致（如 `http://<域名>/gitea/` 或 `https://<域名>/gitea/`）。Gitea 1.26 在 `ROOT_URL` 带子路径时 HTTP 路由仍在自身根路径，因此**通常需 stripPrefix**：

```bash
TOKEN='<server.apiToken>'
curl -sS -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
  -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://127.0.0.1:3000"],"healthCheck":{"path":"/api/healthz"}}'
# 等价 Web：/routes → 名称 gitea、前缀 /gitea、上游 http://127.0.0.1:3000、勾选去掉前缀、健康 /api/healthz
```

- 添加后：`/gitea/` 200（或安装向导）；门户 `/` 立即出现 `gitea` 卡片；`curl -I http://127.0.0.1/gitea/`（按实际网关端口）；`GET /api/v1/proxy/routes` 看健康/`lastError`。Gitea 首次安装访问 `http://<域名>/gitea/` 完成向导（SQLite；数据由 Gitea 自身管理）。
- **Docker 可选部署（根 Dockerfile 单应用）**：Gitea 等外部服务自行运行；sciwork 镜像只含 sciwork。容器内可达的 Gitea 地址才可作为 upstream（Gitea 在宿主机可用 `http://host.docker.internal:3000`，必要时 `docker run --add-host=host.docker.internal:host-gateway`；或宿主机内网 IP/其它地址）；不要写宿主 `127.0.0.1` 或其它容器服务名。健康路径 `/api/healthz`；Web `/routes` 或宿主机 curl 手动添加。Gitea `ROOT_URL` 与外部访问一致（带子路径时用 `stripPrefix: true`）；Gitea 的 HTTP/SSH/认证/防火墙由 Gitea 自身配置。详见 [README Docker 部署](../../README.md#docker-部署可选v091)。
- **SSH/克隆**：Web 克隆 URL 带 `/gitea` 前缀（由 Gitea `ROOT_URL` 决定）；SSH 地址/端口由 Gitea 配置并在防火墙放行；sciwork 只代理 HTTP/WS，不代理 git SSH。
- 根路由示例（兼容 host/root 路由；会覆盖根门户）：`{"name":"root-site","host":"app.localhost","prefix":"/","upstreams":["http://127.0.0.1:9000"]}`；无 host 的 `/` 同样覆盖根门户。想恢复门户删除该根路由即可。
- Gitea 等**用户路由没有 sciwork 认证**（默认网关 0.0.0.0:80 对网络可见）；请用 Gitea 自身登录/授权、TLS、防火墙/前置认证；不要依赖 sciwork token 保护用户路由。

## 9. SSRF 策略与白名单

默认只允许本机/内网/`localhost`/`*.localhost`；默认拒绝公网、链路本地（含云元数据 `169.254.169.254`）、CGNAT、`0.0.0.0`、组播等。`security.allowedUpstreamHosts` 可追加精确主机、`*.suffix`、IP、CIDR（`ipaddr.js`；最多 100 条、每条 ≤253 字符）；命中即放行并跳过 DNS 结果校验（显式信任，注意 DNS 重绑定）。

- 路由创建/更新时与**每次连接/探测前**校验；非白名单主机名解析全部 A/AAAA，**所有**地址都必须在允许范围；端口不参与策略（允许主机可指向任意端口）；不允许的目标不会被实际请求（探测记为失败）。
- 拒绝：`UPSTREAM_NOT_ALLOWED`（非法 URL/协议/凭据 400；不在范围 403）；`details.reason` 可能为 `invalid-url`、`unsupported-protocol`、`credentials-not-allowed`、`address-not-allowed`、`resolved-address-not-allowed`、`dns-resolution-failed`；连接时多候选拒绝原因汇总于 `details.refusals`。
- 边界：不是通用出口防火墙；upstream 自身发起的请求不由网关策略覆盖；健康探针不跟随重定向；代理响应 3xx 原样返回。
- **文档仓库导入不受网关 SSRF 白名单限制**：`docs` 仓库 discover/add/sync 是用户显式 git 出站操作（仅校验 http(s) URL、拒绝 URL 内凭据/查询串/片段/`..`/反斜杠/通配符；凭据由服务端 git credential helper/SSH 处理）；不要把仓库导入/API 暴露给不可信用户输入，它不能像网关白名单那样限制目标主机。MCP 的仓库/分类/标签工具同理。
- 查看白名单：`GET /api/v1/proxy/whitelist`（或 MCP `get_proxy_whitelist`）；示例配置：

  ```yaml
  security:
    allowedUpstreamHosts: ['gitea.example.com', '*.internal.example.com', '10.0.0.0/8']
  ```

## 10. Docker 可选部署的路由注意（根 Dockerfile 单应用，v0.9.1）

- Docker 仅可选的**根 `Dockerfile` 单应用 `sciwork` 镜像**（无其它服务容器/旧多容器部署）；Gitea 等外部服务自行运行。`/sciwork`、`/mcp` 保留前缀与方式一相同；Docker 不自动创建路由；方式一（Node/systemd）仍为主推。
- 用 Web `/routes` 或宿主机 curl 调控制端（`http://127.0.0.1:3001/api/v1/proxy/routes`；控制口只映射宿主回环；token 在 `<config-dir>/sciwork.yaml`）添加 `/gitea`。
- upstream 必须是**容器内可达的 Gitea 地址**：例如 `http://host.docker.internal:3000`（Linux 可加 `--add-host=host.docker.internal:host-gateway`）或宿主机内网 IP/其它可达地址；**不要**写宿主 `127.0.0.1` 或任何其它容器服务名。`stripPrefix: true`、健康 `/api/healthz` 与方式一相同（Gitea ROOT_URL 带子路径时）；Gitea 的 ROOT_URL/SSH/登录由外部 Gitea 负责。
- 容器内配置 `/config/sciwork.yaml`（`SCIWORK_CONFIG`）、数据 `/data`（挂载 `<config-dir>:/config`、`<data-dir>:/data`）；网关 80 对所需网络暴露，控制端 3001 仅宿主回环；完整构建/运行/挂载见 [README Docker 部署](../../README.md#docker-部署可选v091) 与 [installation §7](./installation.md#7-docker-部署可选v091)。

## 11. 相关阅读

- [README：反向代理、域名与 HTTPS](../../README.md#反向代理域名与-https)（Caddy 示例、DNS/防火墙）
- [README：MCP 服务](../../README.md#mcp-服务)（`/mcp`、工具与鉴权）
- [配置参考](./configuration.md)（`gateway.*`、`security.allowedUpstreamHosts`、TLS、`workbenchPath`）
- [安全边界](./security.md)（SSRF、网关认证、保留前缀）
- [故障排查](./troubleshooting.md)（502/504/403/404/503、Gitea 裸页/ROOT_URL、`/mcp` 保留前缀）
- [README：Docker 部署（可选，根 Dockerfile 单应用）](../../README.md#docker-部署可选v091)（挂载 `/config/sciwork.yaml`、`/data`；外部 Gitea 手动 `/gitea`）
