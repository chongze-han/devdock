# 故障排查

> 适用于 sciwork **0.9.x**（单应用、无 CLI；Node 方式一主推，另有可选 Docker Compose）。相关：[安装与快速部署](./installation.md) · [配置参考](./configuration.md) · [代理](./proxy.md) · [安全边界](./security.md) · [README](../../README.md)。

**先记住 v0.9.0 的事实**：旧 CLI（v0.8 及更早）已删除，不再提供；没有 `apps/cli`；配置用 `node scripts/init-config.mjs`，启动用 `node dist/server/index.js`（或 systemd），管理用 **Web / curl / MCP**。旧 v0.8 文档中的 CLI 命令均为历史。

## 1. 快速定位

```bash
# 真实版本/健康（免 token；直连控制端 or 经网关工作台）
curl -s http://127.0.0.1:3001/api/v1/health
curl -s http://localhost/devdock/api/v1/health
TOKEN='<server.apiToken>'
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/stats
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/proxy/routes
curl -s -o /dev/null -w 'portal=%{http_code}\n' http://localhost/
curl -s -o /dev/null -w 'workbench=%{http_code}\n' http://localhost/devdock/
curl -s -o /dev/null -w 'mcp=%{http_code}\n' http://localhost/mcp   # 405/406 也可能表示端点存在，见 MCP 段

# 端口 / 进程 / systemd 日志
ss -ltnp | grep -E ':(3001|80|443)\b' || true     # 自定义端口按实际替换
sudo systemctl status sciwork --no-pager
journalctl -u sciwork -n 100 --no-pager
```

| 症状                                                   | 先看                                                                        |
| ------------------------------------------------------ | --------------------------------------------------------------------------- |
| 启动失败 / 构建 / init-config / systemd                | [构建、启动与 systemd](#构建启动与-systemd)                                 |
| 80 端口权限/占用、域名打不开、HTTPS                    | [80 端口 / 域名 / 防火墙](#80-端口--域名--防火墙)                           |
| 工作台 401/403、令牌忘记/轮换                          | [工作台与 API 令牌](#工作台与-api-令牌)                                     |
| MCP 401/403、initialize/tools/list/17 工具、`/mcp` 404 | [MCP 服务问题](#mcp-服务问题)                                               |
| `/devdock` 或 `/mcp` 前缀被拒                          | [保留前缀 / 路由冲突](#保留前缀--路由冲突)                                  |
| 根门户被覆盖 / 门户不对                                | [根门户与根路由](#根门户与根路由)                                           |
| Gitea `/gitea` 502、裸页/无样式、ROOT_URL              | [Gitea /gitea 与 ROOT_URL](#gitea-gitea-与-root_url)                        |
| 添加仓库/同步/搜索/索引                                | [文档导入、搜索与索引](#文档导入搜索与索引)                                 |
| Docker 可选部署（init/up/Gitea/迁移）                  | [Docker 可选部署](#docker-可选部署v090)                                     |
| 旧 CLI/旧配置/旧数据迁移                               | [从 v0.8 升级到 v0.9.0](#从-v08-升级到-v090) 与 [历史升级](#历史升级v06v02) |
| 日志、停止、清理                                       | [日志与重置](#日志与重置)                                                   |

## 构建、启动与 systemd

- **`pnpm build` / 启动失败**：确认 Node ≥20、pnpm 10.18.0、在仓库根；先 `pnpm install --frozen-lockfile`；`pnpm.onlyBuiltDependencies` 允许 `better-sqlite3`/`esbuild` 构建，不要 `--ignore-scripts` 跳过；WSL 若 better-sqlite3 无预编译需 `python3 make g++`。构建后应存在 `dist/server/index.js` 与 `dist/public/index.html`（`pnpm build` = server + client）；缺 Web 时 `/` 会提示未构建。
- **找不到命令 `sciwork` / 旧 CLI**：v0.9.0 CLI 已删除；这是预期。使用 `node scripts/init-config.mjs`、`pnpm build`、`node dist/server/index.js`、Web/curl/MCP、systemd。旧 CLI 的全部命令均不再提供；停止用 `systemctl stop sciwork`/`Ctrl+C`。
- **`init-config` 没改端口/主机，或没打印新 token**：已有配置且已有 token 且**未加 `--force`** 时脚本按幂等保护直接退出，不应用其它参数也不重印 token；要改请 `--force` 并带所需参数（注意会轮换 token）或手工编辑配置；忘记 token 查配置 `server.apiToken` 或 `--force` 轮换后重启并更新客户端。`--help` 可看全部参数。
- **配置/环境变量非法**：启动退出码 1，stderr 中文错误；检查端口冲突（`server.port === gatewayPort`）、非回环 `server.host` 缺 `apiToken`、`workbenchPath` 非法、`DEVDOCK_*` 值、未知配置键（旧 `gitea`/`runner`/`docs.roots`/`docs.watch` 会被忽略；其它未知键报错）。`DEVDOCK_CONFIG`/`DEVDOCK_HOST`/`PORT`/`GATEWAY_*`/`WORKBENCH_PATH`/`API_TOKEN`/`WEB_DIST_DIR`/`LOG_FILE` 见 [配置参考 §4](./configuration.md#4-环境变量服务端)。
- **端口被占用**：`ss -ltnp`；默认控制 3001 / 网关 80；旧 CLI/旧进程可能残留（旧 daemon 的 pid 文件不再由 v0.9 管理，确认旧进程后停止）。改端口：`node scripts/init-config.mjs --force --port ... --gateway-port ...`（会轮换 token）或编辑配置；临时用 `DEVDOCK_PORT`/`DEVDOCK_GATEWAY_PORT` 覆盖；改后重启。80 权限见下。
- **systemd 起不来**：`journalctl -u sciwork -n 200 --no-pager`；常见：`ExecStart` node 路径不对（用 `command -v node` 的绝对路径；nvm/volta 的 Node 不在 systemd PATH）、`WorkingDirectory` 不对、`config.yaml` 对运行用户不可读（0600+属主错）、`/var/lib/sciwork` 无写权限、`ProtectSystem=strict` 下 `ReadWritePaths` 未包含 dataDir、缺 `CAP_NET_BIND_SERVICE`（非 root 绑定 80）。按 [installation.md §5](./installation.md#5-systemd-服务linux-服务器) 修正后 `daemon-reload` + `restart sciwork`。
- **`DEVDOCK_CONFIG` 没生效**：systemd `Environment=`/`EnvironmentFile=` 是否传入；`--config` 仅 init-config 用；`.env` 不会自动加载；`WorkingDirectory`/权限；`EnvironmentFile` 的变量不要带引号（systemd 语法）。`DEVDOCK_WEB_DIST_DIR` 若设自定义路径需含 `index.html`；默认 `dist/public`。
- **更新代码后旧页面/旧行为**：`pnpm install --frozen-lockfile && pnpm build` → 重启；清浏览器缓存/强刷；确认不是旧 v0.8 CLI 或旧 `apps/*` dist（已删除）；v0.9 产物只有 `dist/server/index.js` + `dist/public`。
- **旧 v0.8 的 CLI 及其构建产物**：已全部删除（`apps/cli`、`@devdock/cli`、旧脚本）；旧 CLI 命令不再提供；旧脚本/文档中的调用请替换为 Web/curl/MCP/systemd。旧 CLI-only env（`DEVDOCK_DATA_DIR`、`DEVDOCK_SERVE_TIMEOUT_MS`、`DEVDOCK_NO_OPEN`、`DEVDOCK_SKIP_WEB_BUILD` 等）不再读取；`DEVDOCK_API_TOKEN` 仍是服务端运行时覆盖，并可在 `init-config` 新建/补写/`--force` 时指定新 token（不回显；已有 token 未 `--force` 不覆盖）。

## 80 端口 / 域名 / 防火墙

- **80 权限**：Linux 绑定 80 需 root 或 `CAP_NET_BIND_SERVICE`（systemd 用 `AmbientCapabilities=CAP_NET_BIND_SERVICE`，见 installation §5；或让 Nginx/Caddy 监听 80/443 反代到非 80 的网关端口，改 `gatewayPort`/`DEVDOCK_GATEWAY_PORT`，如 18080）。`init-config --gateway-port` 写配置；注意已有 token 时需 `--force` 才会应用参数（或手工编辑配置）。
- **域名打不开**：DNS A/AAAA 指向服务器公网 IP；安全组/防火墙放行 80/443；确认网关监听 `0.0.0.0:80`（或实际端口）且本机 `curl -I http://127.0.0.1/` 可达；`server.host` 仍只应 `127.0.0.1:3001`，**不要把 3001 当对外入口**；域名/端口/HTTPS 与实际访问不一致会导致 Gitea 登录/资源/克隆错位。
- **HTTPS**：建议 Caddy/Nginx 443 终止 TLS → 网关（`reverse_proxy 127.0.0.1:80`）；或 `server.tls` 手工证书（控制+网关同时 HTTPS，WS→wss；无 ACME/续期）。反代保留 `Host`/`X-Forwarded-*`；`/mcp`、`/devdock`、`/gitea` 路径/Authorization 头要透传；HSTS 只由 TLS 侧发送。`DEVDOCK_WEB_DIST_DIR`/`DEVDOCK_LOG_FILE` 路径注意权限。
- **`/mcp` 经反代 404/308**：反代只转发到网关并能透传 `/mcp`（不要剥离/改写该路径）；不要把它当成用户路由；`url: https://<域名>/mcp`；Bearer/`x-api-token` 头不要被代理丢弃。MCP 未配置 token 时远程请求会被拒（仅回环）——服务器对外提供 MCP 必须配置 token。
- **网关默认暴露**：v0.9 新配置 `0.0.0.0:80` 对网络可见；用户路由（Gitea 等）没有 sciwork 认证，请用 Gitea 自身认证 + 防火墙/TLS/前置认证；只本机用就 `gatewayHost: 127.0.0.1`（编辑配置或 `--force` 参数）并自选端口。门户公开服务名称/前缀/host/健康摘要（不显示 upstream URL）；工作台 API 与 MCP 由 token 保护。
- **域名/ICP 现实（Docker/服务器）**：`henize.icu` 根域名当前无 A/AAAA、`www.henize.icu` → 47.95.1.184 被阿里云 ICP 403 拦截；DNS/备案/证书不是 sciwork 能代办的；就绪前用 `http://47.95.1.184` 或本机地址，就绪后再改 `SCIWORK_PUBLIC_URL=https://henize.icu` 并重建 Gitea 容器（Docker）或改外部访问配置。

## 工作台与 API 令牌

- **入口混淆**：`http://127.0.0.1:3001/` 控制端直连（仅本机、内部）；`http://localhost/` 网关根门户；`http://localhost/devdock/` 工作台；`http://localhost/mcp` MCP；`http://localhost/gitea/` 你手动添加的用户路由。`/devdock` 会 308 到 `/devdock/`（自定义 `workbenchPath` 同理）。
- **401**：配置了 `server.apiToken` 后，除 `/api/v1/health` 外的管理 API（含 `/devdock/api/*`）都要 token；Web 右上角「API 令牌」填一次（本机直连与工作台都需填）；`curl` 带 `x-api-token` 或 `Authorization: Bearer`；**无 CLI 自动读配置**。`/devdock/api/v1/health` 免 token。
- **403 `WORKBENCH_TOKEN_REQUIRED`**：**未配置 `server.apiToken`** 时经网关的 `/devdock/api/*` 被拒（仅 health 豁免），`/devdock/` 静态可加载但数据 API 403；本机 3001 直连在未配置时仍可用。修复：`node scripts/init-config.mjs`（已有配置无 token 会补写并打印一次）或编辑 `server.apiToken`，重启后填入；要临时对外请配置 token。
- **忘记/更换 token**：查看运行用户可读的配置 `server.apiToken`（0600，勿外传）；`node scripts/init-config.mjs --force` 重新生成（保留其它字段）→ 重启服务 → 所有 Web/MCP/curl 客户端更新；旧 token 失效。`DEVDOCK_API_TOKEN` 可临时运行时覆盖（不写回配置）。旧 CLI 已删除，不再提供状态/诊断命令；不要找它看 token。
- **`/devdock/` 404 / 白屏 / 资源 404 / 双重前缀**：确认已 `pnpm build`（`dist/public/index.html` 存在）并重启；`/devdock/` 应返回 `<base href="/devdock/">`、`/devdock/theme-boot.js` 200；直连 3001 的 `/` `<base href="/">`。文档 HTML 中 `/devdock/docs/...`、`/devdock/api/v1/assets/...` 由 server 按网关头加前缀（直连保持 `/docs/...`、`/api/v1/assets/...`）；出现 `/devdock/devdock/...` 多为旧构建/缓存/前置代理重复加前缀；强刷、清缓存、确认 `DEVDOCK_WEB_DIST_DIR` 指向当前 `dist/public`。自定义 `workbenchPath` 后入口随之变化。
- **Web 不自动刷新**：v0.6.1 起无轮询；`/` 点「刷新仓库」、`/index` 点「刷新统计」、`/routes` 点「刷新」、API 状态 pill 点击才更新；服务端 `ProxyRegistry` 仍按 `intervalMs` 探测，页面是最近快照；不是故障。索引重建可 POST `/api/v1/docs/reindex` 或 Web `/index` 按钮。
- **共享浏览器**：使用后清除 `localStorage['devdock.apiToken']`；轮换 token 后所有客户端重新填。

## MCP 服务问题

- **端点/协议**：`http://<host>/mcp`（**仅网关**；本机 `http://localhost/mcp`；**控制端 3001 没有 `/mcp`**）；**MCP Streamable HTTP，无状态、JSON 响应模式**（官方 `@modelcontextprotocol/sdk` 1.32.3；每次 POST 独立 Server/transport，无 `Mcp-Session-Id`、非 SSE；`enableJsonResponse: true`）；支持 `initialize`、`notifications/initialized`、`tools/list`、`tools/call`、`ping`；工具与 HTTP API 共用同一组 feature services、同一 token/边界；**17 个工具**（10 文档/搜索 + 6 代理 + 1 系统；精确清单见 [README](../../README.md#17-个工具精确名称)）。
- **401（token）**：配置 `server.apiToken` 后 MCP 请求必须带 `Authorization: Bearer <token>` 或 `x-api-token: <token>`（**本机回环也一样**）；缺失/错误 → **HTTP 401 + JSON-RPC error -32001**（带 `www-authenticate: Bearer`）；检查 token 是否最新（`--force` 后旧 token 失效）、是否复制完整、反代是否透传头；`config.yaml` 0600 但运行用户可读。
- **未配置 token 仅回环**：v0.9 新配置/旧配置无 token 时，`/mcp` **只允许本机回环**；远程来源 → **HTTP 403 + JSON-RPC error -32003**。对外提供 MCP 请 `node scripts/init-config.mjs` 生成 token（已有无 token 配置会补写；已有 token 不覆盖）或配置 `server.apiToken`，重启。**注意**：若同机 Caddy/Nginx 反代且未配置 token，远端请求会以回环身份被放行——对外必须配置 token。经网关 `/devdock/api/*` 未配置 token 时是 403 `WORKBENCH_TOKEN_REQUIRED`（与 MCP 的 403 JSON-RPC 不同）。
- **`initialize`/`tools/list` 失败**：
  - HTTP 层：`POST` + `Content-Type: application/json` + token；`Accept: application/json, text/event-stream` 可带（缺失时服务端会补全 JSON/SSE，若显式给了错误 Content-Type 仍可能 415）。**无状态 JSON 响应**：无 `Mcp-Session-Id`、不是 SSE；每个 POST 独立；`initialize` 返回协议版本/能力/`serverInfo`；`notifications/initialized` 可发但无会话状态；旧客户端若坚持等 SSE/会话，请改用支持 Streamable HTTP 且接受 JSON 响应的客户端，或直接按 curl/Python 示例发送。
  - **curl 返回 405/400/415/413**：405 = 用了 GET/HEAD 等（仅 POST）；400 = body 为空/JSON 非法；415 = Content-Type 不是 application/json（如 `text/plain`）；413 = body 超过 1 MiB；检查 `Accept`（旧式 `Accept: application/json` 现在会被补全，但建议带两个值）。
  - **不要访问 `127.0.0.1:3001/mcp`**：MCP 只挂载在网关；请用 `http://localhost/mcp`（自定义网关端口 `http://localhost:<port>/mcp`）或 `https://<域名>/mcp`。若 `/mcp` 404，确认访问的是网关端口、已构建/重启到 v0.9.0（旧 v0.8 无 MCP）、反代保留 `/mcp` 路径与鉴权头。
  - **tools/list 不是 17 个**：可能是旧构建/旧服务；确认运行的是 v0.9.0 单应用 `dist/server/index.js`（`curl /api/v1/health` → version 0.9.0）；`tools/list` 的 `result.tools` 应有 17 个：docs/search 5、repos 5、proxy 6、system 1。MCP 实现文件 `src/server/mcp/tools/{docs,proxy,system}.ts`。
  - **tools/call 返回 `isError: true`**：工具执行失败（校验/仓库不存在/SSRF/保留前缀等）；`content` 内是安全错误（不泄漏堆栈/token/路径）；检查参数（如 `search_docs` 的 `q`、`add_doc_repo` 的 `url/folder`、`create_proxy_route` 的 `prefix/upstreams`）与 HTTP 对应 API 的规则。协议/鉴权错误返回 JSON 错误信封带 `requestId`。
- **`/mcp` 404/被当成用户路由**：`/mcp` 是保留端点（`/mcp`、`/mcp/*`），优先于动态路由；不能在 `/routes` 中添加 `/mcp` 前缀（`ROUTE_PREFIX_RESERVED`）；`/mcp-extra` 等可作普通路由；查看 `GET /api/v1/proxy/routes` 不应有 `/mcp`（也不在门户）；若旧 v0.8 服务/旧 dist 没有 MCP，升级/重建并重启。
- **MCP 客户端配置**：用 `url: http://<host>/mcp`（HTTPS 用 https）+ `Authorization: Bearer <token>`（或 `x-api-token`）；不同客户端字段名不同（`type: "http"` 等按客户端文档）；不要走 stdio 启动旧 CLI（CLI 已删除）；不要提交含 token 的配置。
- **Docker 可选部署**：`http://<host>/mcp` 同样可用；token 在 `dockers/config/sciwork.yaml`；容器已暴露网关 80；控制端只在宿主 127.0.0.1；MCP 不用额外配置；跨主机访问需网关监听/防火墙/反代允许（Docker 默认 80 对宿主网络可见，见 Docker 段）。
- **旧 CLI 的 `doctor` 检查不存在**：v0.9 没有 `doctor`；用 `curl /api/v1/health`（name/version/uptime）、`/api/v1/docs/stats`、`/api/v1/proxy/routes`、`journalctl -u sciwork`、`ss -ltnp` 检查。

## 保留前缀 / 路由冲突

- 错误 `ROUTE_PREFIX_RESERVED`（HTTP 400）：用户路由 `prefix` 不能等于/位于 `server.workbenchPath`（默认 `/devdock`）或 `/mcp` 之下——`/devdock`、`/devdock/x`、`/mcp`、`/mcp/x` 被拒；`/gitea`、`/devdock-extra`、`/mcp-extra`、`/`（根/host 路由）允许。**无 CLI 预校验**；Web `/routes` 保存或 `POST/PUT /api/v1/proxy/routes`、MCP `create/update_proxy_route` 都会返回中文错误（说明保留前缀）；不写 DB、不 refresh、不请求上游。
- 根 `/` 不是保留前缀：可作根/host 路由（会覆盖门户）；无根路由时 `/` 显示门户。`/devdock`（或自定义 `workbenchPath`）与 `/mcp` 是保留；若自定义 `workbenchPath` 为 `/console`，则 `/console` 子树保留、`/devdock` 可作普通路由；不要把自定义 path 设为 `/mcp`（与 MCP 冲突）。
- `routes list`（旧 CLI）已删除；用 Web `/routes` 或 `GET /api/v1/proxy/routes`（`items` 只含用户路由；不含工作台/门户/MCP）。门户出现 `gitea` 卡片说明路由已加；不出现检查是否 enabled/根路由覆盖/门户缓存。

## 根门户与根路由

- `/` 仅在**没有匹配根路由**时显示导航门户；若你添加了 host 限定或 `prefix: /` 的路由，该根路由优先（设计如此，用于兼容根路由）。要恢复门户：Web `/routes` 或 `DELETE /api/v1/proxy/routes/:id` 删除该根路由；`/gitea` 等普通路由不影响门户。门户每次请求读取 registry；加/删路由后刷新即可。
- 门户不显示 upstream URL；只显示工作台与启用用户路由名称/prefix·host/健康摘要；`/mcp` 与 `/devdock` 不在门户/`proxy_routes`。禁用路由不显示；无用户路由空态提示 Web `/routes` 或 API 手动添加（没有只读旧 CLI）。

## Gitea `/gitea` 与 ROOT_URL

- **不会自动创建 Gitea 路由**（v0.3 起；v0.9 仍如此）；必须 Web `/routes` 或 curl 手动添加。**旧 CLI 已删除**；Docker 可选部署也不例外。
- 推荐 curl（服务端本机；token 来自配置）：

  ```bash
  TOKEN='<server.apiToken>'
  curl -sS -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
    -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
    -d '{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://127.0.0.1:3000"],"healthCheck":{"path":"/api/healthz"}}'
  ```

  Web：`/routes` → 名称 `gitea`、前缀 `/gitea`、upstream `http://127.0.0.1:3000`、勾「去掉前缀」、健康 `/api/healthz`。**Docker 可选**：upstream 用 `http://gitea:3000`（compose 服务名；不是宿主 127.0.0.1:3000）。

- **Gitea 裸页/无样式/资源 404/登录无功能**：`ROOT_URL` 必须与外部访问一致并带 `/gitea/`（如 `https://example.com/gitea/`）；Gitea 1.26 在 ROOT_URL 带子路径时 HTTP 路由仍在自身根路径，所以路由需 **`stripPrefix: true`**；健康路径是 upstream 自身 `/api/healthz`（不是 `/gitea/api/healthz`）。Gitea 的 `DOMAIN`/`SSH_DOMAIN` 与实际主机一致；Docker compose 已设 `ROOT_URL`/`PUBLIC_URL_DETECTION=never`，旧迁移残留错误 `app.ini` 时以 `dockers/README.md` 为准。
- **502**：upstream 未运行/端口错/绑定地址不对；`routes` 的健康/lastError；Docker 内 DNS `gitea`；`curl -I http://127.0.0.1:3000/`（Docker 宿主绑定）或容器内检查。**403**：SSRF 不允许（公网 Gitea 需 `security.allowedUpstreamHosts`）；**504**：`gateway.upstreamTimeoutMs`；**404**：prefix/`stripPrefix`/ROOT_URL/访问了 `/gitea/api...` 错误路径；**`/gitea` 没卡片**：路由没加/禁用/根路由覆盖/未刷新。
- **首次安装 Gitea**：先加 `/gitea` 路由 → 访问 `http://<Public>/gitea/` → 安装向导（SQLite；Docker 数据 `/data` → `dockers/data/gitea`）；无需按旧 `docker run` 手改 ROOT_URL（compose 环境变量已配）。旧 `docker run` Gitea 迁移：停旧容器释放 3000/2223 → 备份并复制旧 `/data` → `dockers/data/gitea` → `chown -R 1000:1000` → `pnpm run deploy-docker.mjs up`；不要覆盖已有数据；旧卷留作回滚。
- **SSH/克隆**：Web 克隆 URL 带 `/gitea` 前缀（来自 ROOT_URL）；SSH 地址/端口由 Gitea 自己配置并在防火墙放行；Docker 外网 SSH 需 `GITEA_SSH_BIND=0.0.0.0`；sciwork 只代理 HTTP/WS，不代理 git SSH。Docker 部署不解决 DNS/ICP（`henize.icu` 根无解析、`www` 被 ICP 403）；先 `http://47.95.1.184`。

## 文档导入、搜索与索引

- **添加仓库**：Web「添加仓库」或 `POST /api/v1/docs/repos`（MCP `add_doc_repo`）；**无 CLI**。先 discover 看候选 docs；folder 手动/自动；支持 GitHub `/tree/<ref>/<folder>`、Gitea `/src/branch/<ref>/<folder>`；私有仓库用服务端运行用户 git 凭据/SSH；错误看响应 `{error:{code,message,requestId}}`。
- **无可选候选/克隆失败/同步失败**：确认 git 已安装、服务端能访问 GitHub/Gitea、URL/ref/folder 正确、私有凭据可用、Gitea 自签证书/内网可达；`sync` 失败保留旧索引并写 `syncError`；看 `GET /api/v1/docs/stats` 的 `indexErrors`、`journalctl -u sciwork`。旧 `docs.sample` 不自动索引；示例需推到仓库再导入。
- **添加成功但无文档/搜不到**：folder 选错、无 `.md`、`docs.ignore`、`maxFileBytes` 超限、frontmatter 错误；看 `stats` 仓库计数/`indexErrors`；`POST /api/v1/docs/reindex`（Web `/index`）重建；搜索词 <3 字符走 LIKE 回退、检查 tag/category/repo/folder 过滤过窄；搜索不是语义/LLM（无向量）；**Web 不自动轮询**——点刷新或重新加载。
- **`/index` 看不到更新**：Web 不自动轮询；点「刷新统计」/重建；服务端无 watcher；上游改动后必须 `sync`，`reindex` 只重扫本地已有 `doc_repos`（不 fetch）；`docs.ignore`/`maxFileBytes` 修改后重启并重建。
- **文档 404/资源 404**：仓库 name/folder/文档 ID（`<name>/<相对路径>`）URL 编码；直连 `/docs/...` vs 工作台 `/devdock/docs/...`、直连 `/api/v1/assets/...` vs `/devdock/api/v1/assets/...`；asset 扩展名白名单/realpath；图片 token（Web 用带 token fetch→blob）；直接打开非图片附件可能 401（已知限制）。
- **旧 CLI 报错**：旧 CLI 已删除；用 Web/curl/MCP；旧 v0.4–v0.8 的 `doc_repos`/`repos/` 可继续用，无需重新导入；旧 v0.3 本地 roots/sidecar 不迁移。

## Docker 可选部署（v0.9.0）

> 完整命令/变量/迁移以 [`dockers/README.md`](../../dockers/README.md) 为准（已更新 v0.9 单应用；§0 也给出方式一主推流程）。Docker 仅可选；无 CLI；手动 `/gitea` 用 Web/curl；不自动建路由；不含 act_runner。

```bash
pnpm run deploy-docker.mjs init     # .env / 目录 / 0600 config / 32 字符 token（只打印一次）
pnpm run deploy-docker.mjs up       # 构建 sciwork:local + 启动 sciwork/gitea；等健康；不自动建路由
pnpm run deploy-docker.mjs ps       # 也可 logs [service] / restart / down / help
```

- **`init`/`up` 失败**：Docker Engine + Compose v2 可用、在仓库根、`dockers/.env` 存在；`docker compose -f dockers/compose.yaml --env-file dockers/.env ps`、`logs`；默认宿主端口 80/3001/3000/2223，旧 `docker run` Gitea 先停释放 3000/2223；改 `.env` 的 `SCIWORK_HTTP_PORT`/`SCIWORK_CONTROL_PORT`/`GITEA_HTTP_PORT`/`GITEA_SSH_PORT`；80 权限/占用见上。旧 v0.8 的 CLI 路由命令不可用，改为 Web/curl。
- **Gitea 裸页/无样式/资源 404**：`ROOT_URL` 必须带 `/gitea/`、`SCIWORK_PUBLIC_URL/HOST` 与实际一致；compose 已设 `ROOT_URL=${SCIWORK_PUBLIC_URL}/gitea/`、`PUBLIC_URL_DETECTION=never`；改 `.env` 后 `up`/重建 Gitea；访问 `http://<Public>/gitea/`（不是裸 `/`）。
- **`/gitea` 502/404**：手动添加（Web `/routes` 或 curl；upstream `http://gitea:3000`，stripPrefix，健康 `/api/healthz`）；先访问 `http://127.0.0.1:3000/` 或容器日志确认 Gitea 运行；首次安装先加路由再访问 `/gitea/`；不自动建路由。
- **SSH/迁移/域名**：默认 Gitea SSH 仅绑 `127.0.0.1:2223`；外网需 `GITEA_SSH_BIND=0.0.0.0` + 防火墙；旧 `docker run` Gitea 先备份/停旧容器/复制 `/data` 到 `dockers/data/gitea`/`chown -R 1000:1000`/勿覆盖；`henize.icu` 根无解析、`www` ICP 403，Compose 不解决 DNS/备案；就绪前 `http://47.95.1.184`。备份/升级/安全/日志见 `dockers/README.md`。
- **Docker 下没有 CLI**：旧 v0.8 `dockers/README.md`/旧文档中的 CLI 命令已过期；v0.9 请用 Web `/routes` 或 curl 调 `/api/v1/proxy/routes`（upstream `http://gitea:3000`、stripPrefix、健康 `/api/healthz`）；若在 `dockers/README.md` 仍看到旧 CLI 命令，以 Web/curl 为准并告知维护者更新。

## 历史升级（v0.6/v0.2）

### 从 v0.8 升级到 v0.9.0

- **CLI 删除 / 单应用**：`apps/cli`、`@devdock/cli`、旧 CLI 全部不再提供；代码合并根单 package（`src/server`、`src/client`、`src/shared`、`tests`），构建 `dist/server/index.js` + `dist/public`。请按 [installation.md](./installation.md) 方式一或 systemd 运行；迁移旧脚本到 `node scripts/init-config.mjs` + `pnpm build` + `node dist/server/index.js` + Web/curl/MCP。
- **配置/数据兼容**：`~/.config/devdock/config.yaml`、`~/.devdock`、`devdock.db`、`/devdock`、`DEVDOCK_*` 沿用；旧 `gatewayPort: 8080`/`gatewayHost: 127.0.0.1` 显式值保留；无需迁移 DB/重新导入仓库；旧配置无 token 可用 `init-config` 补写（已有 token 默认不动；`--force` 才轮换）；旧 CLI-only env 不再读取。
- **新增 MCP**：`/mcp`；`/devdock` 与 `/mcp` 保留；`/gitea` 手动路由改 Web/curl；旧 v0.8 CLI 的 `routes add`/`docs add` 不再可用；Docker 可选文件更新（`dockers/README.md`）；`init-config` 无 `--yes`/`--start`（它是非交互脚本）。
- **验证**：v0.9 最终全量/MCP/方式一/smoke 结果见 [README 验证表](../../README.md#验证方法与结果)；旧 v0.8 数字仅历史。

### 从 v0.6 升级 / 网关工作台

- 新默认仅新配置：控制 `127.0.0.1:3001`、网关 `0.0.0.0:80`、工作台 `/devdock`；旧显式值保留；根 `/` 门户；`/devdock` 保留；手动 `/gitea`；旧配置无 token 时经网关工作台 API 403 `WORKBENCH_TOKEN_REQUIRED`（本机直连仍可用）；用 `init-config` 补 token；v0.9 无 CLI。
- 旧 v0.6 CLI/`open`/`status` 等历史；v0.7 无 DB 迁移；v0.8 的 CLI 改名历史。

### 从 v0.3 升级 / v0.4 文档仓库化

- v0.4 起文档仅来自 GitHub/Gitea 仓库；`docs.roots`/`docs.watch` 忽略并保存后移除；旧本地 roots 索引不迁移；旧 sidecar/`source.json` 不自动注册，需重新添加仓库；`index --watch`/`docs add --name/--no-index` 已移除（v0.9 连 CLI 一起删除）；`doc_repos`/`repos/` 数据可继续用；无 watcher，上游更新需 `sync`。

### 从 v0.2 升级 / Docker 移除

- v0.3 起 CLI 不再部署/管理 Docker/Gitea/act_runner/Postgres：`up/down/restart/logs`、`open gitea`、`gitea.*`/`runner.*`、自动 `gitea` 路由、Web `/services`、`/api/v1/docker/*` 移除；旧 `gitea`/`runner` 段忽略/保存后移除；旧管理员/runner/Postgres 凭据不残留；旧 Docker 容器/卷/数据不自动删除（自行评估）；`DEVDOCK_GITEA_*`/`DEVDOCK_COMPOSE_PROJECT` 无效。可选 Docker Compose 自 v0.8 恢复为**仅部署文件/脚本**（v0.9 同步单应用；无 CLI、无自动路由、无 act_runner）；Gitea 仍自行部署/由 compose 启动。

## 日志与重置

- **日志**：默认 stdout（systemd → `journalctl -u sciwork -f`；前台终端）；`DEVDOCK_LOG_FILE=/var/log/sciwork/server.log` 时写文件、不再 stdout（运行用户可写；systemd 将日志目录加入 `ReadWritePaths`）；`DEVDOCK_LOG_LEVEL` 调级别；pino JSON；请求带 `requestId`；不输出 token（如发现敏感信息请脱敏后再反馈）。
- **停止/重启**：`sudo systemctl stop/restart sciwork`（SIGTERM 优雅关闭：关闭监听/WS/健康定时器/SQLite）；前台 `Ctrl+C`；无 `serve --stop`/pid 命令；旧 `devdock.pid` 不再由 v0.9 写入。
- **重置**：`systemctl stop sciwork` → 确认绝对路径 → 删除 `dataDir`（`/var/lib/sciwork` 或 `~/.devdock`：DB/WAL、`repos/`、logs）与配置（`/etc/sciwork/config.yaml` 或 `~/.config/devdock/config.yaml`）→ 重新 `node scripts/init-config.mjs` / `pnpm build` / 启动；会丢索引/仓库登记/路由/检出副本，上游仓库不丢。不要删除不属于你的 `devdock-gitea-1`/`devdock-runner-1` 等参考容器；Docker 可选部署数据在 `dockers/data`，`down` 不加 `-v` 保留；要清数据请确认后手工处理。
- **备份**：停止后复制 dataDir+config；或 SQLite 一致性备份；旧 v0.2 compose 残留凭据自行清理；不要把 token/config/DB 上传 Issue。

## 相关阅读

- [安装与快速部署](./installation.md)（方式一、systemd、Docker 可选）
- [配置参考](./configuration.md)（init-config、env、TLS、升级）
- [反向代理](./proxy.md)（手动 `/gitea`、保留前缀、SSRF）
- [文档库、搜索与索引](./search.md) · [GitHub/Gitea 导入](./docs-import.md)
- [安全边界](./security.md)
- [README](../../README.md)（MCP 工具/示例、验证表、已知限制）
- [`dockers/README.md`](../../dockers/README.md)（可选 Docker）
