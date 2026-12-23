# 故障排查

> 适用于 sciwork **0.10.x**（单应用、无 CLI；Node 方式一主推，另有可选根 Dockerfile 单应用）。相关：[安装与快速部署](./installation.md) · [配置参考](./configuration.md) · [代理](./proxy.md) · [安全边界](./security.md) · [README](../../README.md)。

**先记住 v0.10.0 的事实**：当前为单应用、无 CLI；配置用 `node scripts/init-config.mjs`，启动用 `node dist/server/index.js`（或 systemd），管理用 **Web / curl / MCP**。**v0.10.0 是破坏性标识统一**：旧环境变量前缀、旧默认配置/数据路径、旧 DB 文件名、旧默认工作台路径、旧 localStorage 键、旧 HTTP 头与旧日志 service 不再读取/不自动迁移；升级必须按 [v0.10.0 迁移](#从-v09x-升级到-v0100破坏性标识统一) 手工迁移。**当前工作区（0.10.0 同版本内）还包含仓库分类/标签改造**（旧文档分类移除、仓库分类字典与按仓库标签、MCP 31 工具）；首次启动会自动迁移 schema v3（不可回滚，升级前备份 DB），见 [仓库分类/标签迁移](#从-v0100仓库分类标签改造前升级)。旧 CLI（v0.8 及更早）已删除，旧文档仅历史。

## 1. 快速定位

```bash
# 真实版本/健康（免 token；直连控制端 or 经网关工作台）
curl -s http://127.0.0.1:3001/api/v1/health
curl -s http://localhost/sciwork/api/v1/health
TOKEN='<server.apiToken>'
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/stats
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/proxy/routes
curl -s -o /dev/null -w 'portal=%{http_code}\n' http://localhost/
curl -s -o /dev/null -w 'workbench=%{http_code}\n' http://localhost/sciwork/
curl -s -o /dev/null -w 'mcp=%{http_code}\n' http://localhost/mcp   # 405/406 也可能表示端点存在，见 MCP 段

# 端口 / 进程 / systemd 日志
ss -ltnp | grep -E ':(3001|80|443)\b' || true     # 自定义端口按实际替换
sudo systemctl status sciwork --no-pager
journalctl -u sciwork -n 100 --no-pager
```

| 症状                                                   | 先看                                                            |
| ------------------------------------------------------ | --------------------------------------------------------------- |
| 启动失败 / 构建 / init-config / systemd                | [构建、启动与 systemd](#构建启动与-systemd)                     |
| 80 端口权限/占用、域名打不开、HTTPS                    | [80 端口 / 域名 / 防火墙](#80-端口--域名--防火墙)               |
| 工作台 401/403、令牌忘记/轮换                          | [工作台与 API 令牌](#工作台与-api-令牌)                         |
| MCP 401/403、initialize/tools/list/31 工具、`/mcp` 404 | [MCP 服务问题](#mcp-服务问题)                                   |
| `/sciwork` 或 `/mcp` 前缀被拒                          | [保留前缀 / 路由冲突](#保留前缀--路由冲突)                      |
| 根门户被覆盖 / 门户不对                                | [根门户与根路由](#根门户与根路由)                               |
| Gitea `/gitea` 502、裸页/无样式、ROOT_URL              | [Gitea /gitea 与 ROOT_URL](#gitea-gitea-与-root_url)            |
| 添加仓库/同步/搜索/索引                                | [文档导入、搜索与索引](#文档导入搜索与索引)                     |
| Docker 可选部署（根 Dockerfile 单应用）                | [Docker 可选部署](#docker-可选部署v091根-dockerfile-单应用)     |
| v0.9.x → v0.10.0 标识迁移（必读）                      | [从 v0.9.x 升级到 v0.10.0](#从-v09x-升级到-v0100破坏性标识统一) |
| 旧 CLI/旧版本升级                                      | [从 v0.8 升级到 v0.9.1（历史）](#从-v08-升级到-v091历史) 等     |
| 日志、停止、清理                                       | [日志与重置](#日志与重置)                                       |

## 构建、启动与 systemd

- **`pnpm build` / 启动失败**：确认 Node ≥20、pnpm 10.18.0、在仓库根；先 `pnpm install --frozen-lockfile`；`pnpm.onlyBuiltDependencies` 允许 `better-sqlite3`/`esbuild` 构建，不要 `--ignore-scripts` 跳过；WSL 若 better-sqlite3 无预编译需 `python3 make g++`。构建后应存在 `dist/server/index.js` 与 `dist/public/index.html`（`pnpm build` = server + client）；缺 Web 时 `/` 会提示未构建。
- **找不到命令 `sciwork` / 旧 CLI**：v0.9.0 起 CLI 已删除；这是预期。使用 `node scripts/init-config.mjs`、`pnpm build`、`node dist/server/index.js`、Web/curl/MCP、systemd。旧 CLI 的全部命令均不再提供；停止用 `systemctl stop sciwork`/`Ctrl+C`。
- **`init-config` 没改端口/主机，或没打印新 token**：已有配置且已有 token 且**未加 `--force`** 时脚本按幂等保护直接退出，不应用其它参数也不重印 token；要改请 `--force` 并带所需参数（注意会轮换 token）或手工编辑配置；忘记 token 查配置 `server.apiToken` 或 `--force` 轮换后重启并更新客户端。`--help` 可看全部参数。
- **配置/环境变量非法**：启动退出码 1，stderr 中文错误；检查端口冲突（`server.port === gatewayPort`）、非回环 `server.host` 缺 `apiToken`、`workbenchPath` 非法、`SCIWORK_*` 值、未知配置键（旧版 Gitea 编排字段、`docs.roots`/`docs.watch` 会被忽略；其它未知键报错）。`SCIWORK_CONFIG`/`SCIWORK_HOST`/`PORT`/`GATEWAY_*`/`WORKBENCH_PATH`/`API_TOKEN`/`WEB_DIST_DIR`/`LOG_FILE` 见 [配置参考 §4](./configuration.md#4-环境变量服务端)。
- **端口被占用**：`ss -ltnp`；默认控制 3001 / 网关 80；旧 CLI/旧进程可能残留（旧 daemon 的 pid 文件不再由 v0.9 管理，确认旧进程后停止）。改端口：`node scripts/init-config.mjs --force --port ... --gateway-port ...`（会轮换 token）或编辑配置；临时用 `SCIWORK_PORT`/`SCIWORK_GATEWAY_PORT` 覆盖；改后重启。80 权限见下。
- **systemd 起不来**：`journalctl -u sciwork -n 200 --no-pager`；常见：`ExecStart` node 路径不对（用 `command -v node` 的绝对路径；nvm/volta 的 Node 不在 systemd PATH）、`WorkingDirectory` 不对、`config.yaml` 对运行用户不可读（0600+属主错）、`/var/lib/sciwork` 无写权限、`ProtectSystem=strict` 下 `ReadWritePaths` 未包含 dataDir、缺 `CAP_NET_BIND_SERVICE`（非 root 绑定 80）。按 [installation.md §5](./installation.md#5-systemd-服务linux-服务器) 修正后 `daemon-reload` + `restart sciwork`。
- **`SCIWORK_CONFIG` 没生效**：systemd `Environment=`/`EnvironmentFile=` 是否传入；`--config` 仅 init-config 用；`.env` 不会自动加载；`WorkingDirectory`/权限；`EnvironmentFile` 的变量不要带引号（systemd 语法）。`SCIWORK_WEB_DIST_DIR` 若设自定义路径需含 `index.html`；默认 `dist/public`。
- **更新代码后旧页面/旧行为**：`pnpm install --frozen-lockfile && pnpm build` → 重启；清浏览器缓存/强刷；确认不是旧 v0.8 CLI 或旧 `apps/*` dist（已删除）；v0.9 产物只有 `dist/server/index.js` + `dist/public`。
- **旧 v0.8 的 CLI 及其构建产物**：已全部删除（`apps/cli`、旧脚本）；旧 CLI 命令不再提供；旧脚本/文档中的调用请替换为 Web/curl/MCP/systemd。旧 CLI-only env（`SCIWORK_DATA_DIR`、`SCIWORK_SERVE_TIMEOUT_MS`、`SCIWORK_NO_OPEN`、`SCIWORK_SKIP_WEB_BUILD` 等）不再读取；`SCIWORK_API_TOKEN` 仍是服务端运行时覆盖，并可在 `init-config` 新建/补写/`--force` 时指定新 token（不回显；已有 token 未 `--force` 不覆盖）。

## 80 端口 / 域名 / 防火墙

- **80 权限**：Linux 绑定 80 需 root 或 `CAP_NET_BIND_SERVICE`（systemd 用 `AmbientCapabilities=CAP_NET_BIND_SERVICE`，见 installation §5；或让 Nginx/Caddy 监听 80/443 反代到非 80 的网关端口，改 `gatewayPort`/`SCIWORK_GATEWAY_PORT`，如 18080）。`init-config --gateway-port` 写配置；注意已有 token 时需 `--force` 才会应用参数（或手工编辑配置）。
- **域名打不开**：DNS A/AAAA 指向服务器公网 IP；安全组/防火墙放行 80/443；确认网关监听 `0.0.0.0:80`（或实际端口）且本机 `curl -I http://127.0.0.1/` 可达；`server.host` 仍只应 `127.0.0.1:3001`，**不要把 3001 当对外入口**；域名/端口/HTTPS 与实际访问不一致会导致 Gitea 登录/资源/克隆错位。
- **HTTPS**：建议 Caddy/Nginx 443 终止 TLS → 网关（`reverse_proxy 127.0.0.1:80`）；或 `server.tls` 手工证书（控制+网关同时 HTTPS，WS→wss；无 ACME/续期）。反代保留 `Host`/`X-Forwarded-*`；`/mcp`、`/sciwork`、`/gitea` 路径/Authorization 头要透传；HSTS 只由 TLS 侧发送。`SCIWORK_WEB_DIST_DIR`/`SCIWORK_LOG_FILE` 路径注意权限。
- **`/mcp` 经反代 404/308**：反代只转发到网关并能透传 `/mcp`（不要剥离/改写该路径）；不要把它当成用户路由；`url: https://<域名>/mcp`；Bearer/`x-api-token` 头不要被代理丢弃。MCP 未配置 token 时远程请求会被拒（仅回环）——服务器对外提供 MCP 必须配置 token。
- **网关默认暴露**：v0.9 新配置 `0.0.0.0:80` 对网络可见；用户路由（Gitea 等）没有 sciwork 认证，请用 Gitea 自身认证 + 防火墙/TLS/前置认证；只本机用就 `gatewayHost: 127.0.0.1`（编辑配置或 `--force` 参数）并自选端口。门户公开服务名称/前缀/host/健康摘要（不显示 upstream URL）；工作台 API 与 MCP 由 token 保护。
- **域名/ICP/HTTPS**：DNS 解析、ICP 备案、证书由你自行解决（sciwork 不代办）；就绪前先用 IP/本机地址；HTTPS 由 Caddy/Nginx 终止 TLS 后反代网关，或 `server.tls`。Gitea 等外部服务的域名/ROOT_URL/证书由该服务自行配置。

## 工作台与 API 令牌

- **入口混淆**：`http://127.0.0.1:3001/` 控制端直连（仅本机、内部）；`http://localhost/` 网关根门户；`http://localhost/sciwork/` 工作台；`http://localhost/mcp` MCP；`http://localhost/gitea/` 你手动添加的用户路由。`/sciwork` 会 308 到 `/sciwork/`（自定义 `workbenchPath` 同理）。
- **401**：配置了 `server.apiToken` 后，除 `/api/v1/health` 外的管理 API（含 `/sciwork/api/*`）都要 token；Web 右上角「API 令牌」填一次（本机直连与工作台都需填）；`curl` 带 `x-api-token` 或 `Authorization: Bearer`；**无 CLI 自动读配置**。`/sciwork/api/v1/health` 免 token。
- **403 `WORKBENCH_TOKEN_REQUIRED`**：**未配置 `server.apiToken`** 时经网关的 `/sciwork/api/*` 被拒（仅 health 豁免），`/sciwork/` 静态可加载但数据 API 403；本机 3001 直连在未配置时仍可用。修复：`node scripts/init-config.mjs`（已有配置无 token 会补写并打印一次）或编辑 `server.apiToken`，重启后填入；要临时对外请配置 token。
- **忘记/更换 token**：查看运行用户可读的配置 `server.apiToken`（0600，勿外传）；`node scripts/init-config.mjs --force` 重新生成（保留其它字段）→ 重启服务 → 所有 Web/MCP/curl 客户端更新；旧 token 失效。`SCIWORK_API_TOKEN` 可临时运行时覆盖（不写回配置）。旧 CLI 已删除，不再提供状态/诊断命令；不要找它看 token。
- **`/sciwork/` 404 / 白屏 / 资源 404 / 双重前缀**：确认已 `pnpm build`（`dist/public/index.html` 存在）并重启；`/sciwork/` 应返回 `<base href="/sciwork/">`、`/sciwork/theme-boot.js` 200；直连 3001 的 `/` `<base href="/">`。文档 HTML 中 `/sciwork/docs/...`、`/sciwork/api/v1/assets/...` 由 server 按网关头加前缀（直连保持 `/docs/...`、`/api/v1/assets/...`）；出现 `/sciwork/sciwork/...` 多为旧构建/缓存/前置代理重复加前缀；强刷、清缓存、确认 `SCIWORK_WEB_DIST_DIR` 指向当前 `dist/public`。自定义 `workbenchPath` 后入口随之变化。
- **Web 不自动刷新**：v0.6.1 起无轮询；`/` 点「刷新仓库」、`/index` 点「刷新统计」、`/routes` 点「刷新」、API 状态 pill 点击才更新；服务端 `ProxyRegistry` 仍按 `intervalMs` 探测，页面是最近快照；不是故障。索引重建可 POST `/api/v1/docs/reindex` 或 Web `/index` 按钮。
- **共享浏览器**：使用后清除 `localStorage['sciwork.apiToken']`；轮换 token 后所有客户端重新填。

## MCP 服务问题

- **端点/协议**：`http://<host>/mcp`（**仅网关**；本机 `http://localhost/mcp`；**控制端 3001 没有 `/mcp`**）；**MCP Streamable HTTP，无状态、JSON 响应模式**（官方 `@modelcontextprotocol/sdk` 1.32.3；每次 POST 独立 Server/transport，无 `Mcp-Session-Id`、非 SSE；`enableJsonResponse: true`）；支持 `initialize`、`notifications/initialized`、`tools/list`、`tools/call`、`ping`；工具与 HTTP API 共用同一组 feature services、同一 token/边界；**31 个工具**（10 文档/搜索 + 14 仓库分类/标签 + 6 代理 + 1 系统；精确清单见 [README](../../README.md#31-个工具精确名称)）。
- **401（token）**：配置 `server.apiToken` 后 MCP 请求必须带 `Authorization: Bearer <token>` 或 `x-api-token: <token>`（**本机回环也一样**）；缺失/错误 → **HTTP 401 + JSON-RPC error -32001**（带 `www-authenticate: Bearer`）；检查 token 是否最新（`--force` 后旧 token 失效）、是否复制完整、反代是否透传头；`config.yaml` 0600 但运行用户可读。
- **未配置 token 仅回环**：v0.9 新配置/旧配置无 token 时，`/mcp` **只允许本机回环**；远程来源 → **HTTP 403 + JSON-RPC error -32003**。对外提供 MCP 请 `node scripts/init-config.mjs` 生成 token（已有无 token 配置会补写；已有 token 不覆盖）或配置 `server.apiToken`，重启。**注意**：若同机 Caddy/Nginx 反代且未配置 token，远端请求会以回环身份被放行——对外必须配置 token。经网关 `/sciwork/api/*` 未配置 token 时是 403 `WORKBENCH_TOKEN_REQUIRED`（与 MCP 的 403 JSON-RPC 不同）。
- **`initialize`/`tools/list` 失败**：
  - HTTP 层：`POST` + `Content-Type: application/json` + token；`Accept: application/json, text/event-stream` 可带（缺失时服务端会补全 JSON/SSE，若显式给了错误 Content-Type 仍可能 415）。**无状态 JSON 响应**：无 `Mcp-Session-Id`、不是 SSE；每个 POST 独立；`initialize` 返回协议版本/能力/`serverInfo`；`notifications/initialized` 可发但无会话状态；旧客户端若坚持等 SSE/会话，请改用支持 Streamable HTTP 且接受 JSON 响应的客户端，或直接按 curl/Python 示例发送。
  - **curl 返回 405/400/415/413**：405 = 用了 GET/HEAD 等（仅 POST）；400 = body 为空/JSON 非法；415 = Content-Type 不是 application/json（如 `text/plain`）；413 = body 超过 1 MiB；检查 `Accept`（旧式 `Accept: application/json` 现在会被补全，但建议带两个值）。
  - **不要访问 `127.0.0.1:3001/mcp`**：MCP 只挂载在网关；请用 `http://localhost/mcp`（自定义网关端口 `http://localhost:<port>/mcp`）或 `https://<域名>/mcp`。若 `/mcp` 404，确认访问的是网关端口、已构建/重启到 v0.9.x（v0.8 无 MCP）、反代保留 `/mcp` 路径与鉴权头。
  - **tools/list 不是 31 个**：可能是旧构建/旧服务（旧版为 17 个工具）；确认运行的是含仓库分类/标签改造的 0.10.0 单应用 `dist/server/index.js`（`curl /api/v1/health` → version 0.10.0）；`tools/list` 的 `result.tools` 应有 31 个：docs/search 5、repos 5、taxonomy（仓库分类/标签/历史）14、proxy 6、system 1。MCP 实现文件 `src/server/mcp/tools/{docs,taxonomy,proxy,system}.ts`。
  - **tools/call 返回 `isError: true`**：工具执行失败（校验/仓库/分类/标签不存在、重复 slug、SSRF/保留前缀等）；`content` 内是安全错误（不泄漏堆栈/token/路径）；检查参数（如 `search_docs` 的 `q`/`tags`、`add_doc_repo` 的 `url/folder`/`categoryId`/`autoRegisterTags`、`list_repo_tags` 的 `repo`、`create_proxy_route` 的 `prefix/upstreams`）与 HTTP 对应 API 的规则。协议/鉴权错误返回 JSON 错误信封带 `requestId`。
  - **分类/标签工具失败**：常见 `CATEGORY_NOT_FOUND`/`TAG_NOT_FOUND`/`REPO_NOT_FOUND`（对象不存在或已软删）、`CATEGORY_ALREADY_EXISTS`/`TAG_ALREADY_EXISTS`（同 slug 冲突，含软删墓碑）、`CATEGORY_LIMIT_EXCEEDED`/`TAG_LIMIT_EXCEEDED`（活跃分类 100 / 每仓库活跃标签 500 上限）；错误以 `isError: true` 返回并附错误码，修复后可重试。
- **`/mcp` 404/被当成用户路由**：`/mcp` 是保留端点（`/mcp`、`/mcp/*`），优先于动态路由；不能在 `/routes` 中添加 `/mcp` 前缀（`ROUTE_PREFIX_RESERVED`）；`/mcp-extra` 等可作普通路由；查看 `GET /api/v1/proxy/routes` 不应有 `/mcp`（也不在门户）；若旧 v0.8 服务/旧 dist 没有 MCP，升级/重建并重启。
- **MCP 客户端配置**：用 `url: http://<host>/mcp`（HTTPS 用 https）+ `Authorization: Bearer <token>`（或 `x-api-token`）；不同客户端字段名不同（`type: "http"` 等按客户端文档）；不要走 stdio 启动旧 CLI（CLI 已删除）；不要提交含 token 的配置。
- **Docker 可选部署（根 Dockerfile 单应用）**：`http://<host>/mcp` 同样可用；token 在挂载的 `/config/sciwork.yaml`；容器网关 80 暴露、控制端仅映射宿主 `127.0.0.1`；MCP 不用额外配置；跨主机访问需防火墙/反代允许（见 Docker 段）。
- **旧 CLI 的 `doctor` 检查不存在**：v0.9 没有 `doctor`；用 `curl /api/v1/health`（name/version/uptime）、`/api/v1/docs/stats`、`/api/v1/proxy/routes`、`journalctl -u sciwork`、`ss -ltnp` 检查。

## 保留前缀 / 路由冲突

- 错误 `ROUTE_PREFIX_RESERVED`（HTTP 400）：用户路由 `prefix` 不能等于/位于 `server.workbenchPath`（默认 `/sciwork`）或 `/mcp` 之下——`/sciwork`、`/sciwork/x`、`/mcp`、`/mcp/x` 被拒；`/gitea`、`/sciwork-extra`、`/mcp-extra`、`/`（根/host 路由）允许。**无 CLI 预校验**；Web `/routes` 保存或 `POST/PUT /api/v1/proxy/routes`、MCP `create/update_proxy_route` 都会返回中文错误（说明保留前缀）；不写 DB、不 refresh、不请求上游。
- 根 `/` 不是保留前缀：可作根/host 路由（会覆盖门户）；无根路由时 `/` 显示门户。`/sciwork`（或自定义 `workbenchPath`）与 `/mcp` 是保留；若自定义 `workbenchPath` 为 `/console`，则 `/console` 子树保留、`/sciwork` 可作普通路由；不要把自定义 path 设为 `/mcp`（与 MCP 冲突）。
- `routes list`（旧 CLI）已删除；用 Web `/routes` 或 `GET /api/v1/proxy/routes`（`items` 只含用户路由；不含工作台/门户/MCP）。门户出现 `gitea` 卡片说明路由已加；不出现检查是否 enabled/根路由覆盖/门户缓存。

## 根门户与根路由

- `/` 仅在**没有匹配根路由**时显示导航门户；若你添加了 host 限定或 `prefix: /` 的路由，该根路由优先（设计如此，用于兼容根路由）。要恢复门户：Web `/routes` 或 `DELETE /api/v1/proxy/routes/:id` 删除该根路由；`/gitea` 等普通路由不影响门户。门户每次请求读取 registry；加/删路由后刷新即可。
- 门户不显示 upstream URL；只显示工作台与启用用户路由名称/prefix·host/健康摘要；`/mcp` 与 `/sciwork` 不在门户/`proxy_routes`。禁用路由不显示；无用户路由空态提示 Web `/routes` 或 API 手动添加（没有只读旧 CLI）。

## Gitea `/gitea` 与 ROOT_URL

- **不会自动创建 Gitea 路由**（v0.3 起；v0.9 仍如此）；必须 Web `/routes` 或 curl 手动添加。**旧 CLI 已删除**；Docker 可选部署也不例外。
- 推荐 curl（服务端本机；token 来自配置）：

  ```bash
  TOKEN='<server.apiToken>'
  curl -sS -X POST http://127.0.0.1:3001/api/v1/proxy/routes \
    -H "x-api-token: $TOKEN" -H 'content-type: application/json' \
    -d '{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://127.0.0.1:3000"],"healthCheck":{"path":"/api/healthz"}}'
  ```

  Web：`/routes` → 名称 `gitea`、前缀 `/gitea`、upstream `http://127.0.0.1:3000`、勾「去掉前缀」、健康 `/api/healthz`。**Docker 可选（根 Dockerfile 单应用）**：upstream 用**容器内可达**的 Gitea 地址（如 `http://host.docker.internal:3000`，必要时 `--add-host=host.docker.internal:host-gateway`；或宿主机内网 IP），不是宿主 `127.0.0.1`。

- **Gitea 裸页/无样式/资源 404/登录无功能**：`ROOT_URL` 必须与外部访问一致并带 `/gitea/`（如 `https://example.com/gitea/`）；Gitea 1.26 在 ROOT_URL 带子路径时 HTTP 路由仍在自身根路径，所以路由需 **`stripPrefix: true`**；健康路径是 upstream 自身 `/api/healthz`（不是 `/gitea/api/healthz`）。Gitea 的 `DOMAIN`/`SSH_DOMAIN` 与实际主机一致；这些都是外部 Gitea 自身配置；如仍异常检查 Gitea 的 `app.ini`/`ROOT_URL`（sciwork 不管理 Gitea）。
- **502**：upstream 未运行/端口错/绑定地址不对；`routes` 的健康/lastError；Docker 时检查 Gitea 是否在**容器内可达**（`docker exec sciwork node -e "fetch('http://host.docker.internal:3000').then(r=>console.log(r.status)).catch(e=>console.error(e.message))"` 或相应地址/curl）；`curl -I http://127.0.0.1:3000/`（Gitea 在宿主时）。**403**：SSRF 不允许（公网 Gitea 需 `security.allowedUpstreamHosts`）；**504**：`gateway.upstreamTimeoutMs`；**404**：prefix/`stripPrefix`/ROOT_URL/访问了 `/gitea/api...` 错误路径；**`/gitea` 没卡片**：路由没加/禁用/根路由覆盖/未刷新。
- **首次安装 Gitea**：Gitea 自行运行（本镜像/本仓库不提供 Gitea）；先加 `/gitea` 路由 → 访问 `http://<Gitea 外部地址>/gitea/` → 按 Gitea 安装向导完成（SQLite 等由 Gitea 自行配置）。旧 Gitea 数据迁移/备份由 Gitea 自行处理；不要覆盖已有数据。
- **SSH/克隆**：Web 克隆 URL 带 `/gitea` 前缀（来自 Gitea ROOT_URL）；SSH 地址/端口由 Gitea 自己配置并在防火墙放行；sciwork 只代理 HTTP/WS，不代理 git SSH。Docker 下 Gitea 的 SSH/域名/HTTPS/证书由 Gitea 自身与你的网络配置负责。

## 文档导入、搜索与索引

- **添加仓库**：Web「添加仓库」或 `POST /api/v1/docs/repos`（MCP `add_doc_repo`）；**无 CLI**。先 discover 看候选 docs；folder 手动/自动；支持 GitHub `/tree/<ref>/<folder>`、Gitea `/src/branch/<ref>/<folder>`；私有仓库用服务端运行用户 git 凭据/SSH；错误看响应 `{error:{code,message,requestId}}`。
- **无可选候选/克隆失败/同步失败**：确认 git 已安装、服务端能访问 GitHub/Gitea、URL/ref/folder 正确、私有凭据可用、Gitea 自签证书/内网可达；`sync` 失败保留旧索引并写 `syncError`；看 `GET /api/v1/docs/stats` 的 `indexErrors`、`journalctl -u sciwork`。旧 `docs.sample` 不自动索引；示例需推到仓库再导入。
- **添加成功但无文档/搜不到**：folder 选错、无 `.md`、`docs.ignore`、`maxFileBytes` 超限、frontmatter 错误；看 `stats` 仓库计数/`errors`；`POST /api/v1/docs/reindex`（Web `/index`）重建；搜索词 <3 字符走 LIKE 回退、检查 `tag`/`tags`/`repo`/`directory`/`folder` 过滤过窄（`tags` 为 AND）；**旧 `category` 查询参数已移除，传入会 400**；搜索不是语义/LLM（无向量）；**Web 不自动轮询**——点刷新或重新加载。
- **文档标签不显示/筛选不命中**：文档标签只来自 Markdown frontmatter `tags`（数组或字符串），并按所属仓库的活跃 `repo_tags` 字典解析；`category` frontmatter 被忽略。若导入时 `autoRegisterTags=false` 或标签未定义/已软删，标签会被忽略；在仓库详情「管理标签」创建标签、用 `POST /api/v1/docs/repos/:name/tags/discover` 发现未知标签后 `import` 导入，或恢复已删除标签（会刷新文档标签快照）。手动删除是软删墓碑，`sync`/`reindex` **不会自动复活**，必须显式 restore；标签改名后旧 raw 名需在原文改为新名（或定义改回）才命中；`docs.raw_tags` 始终保留原文标签。
- **仓库分类异常**：默认种子分类为 `research`（科研仓库）、`software`（软件仓库）、`course`（课程笔记仓库）。`GET /api/v1/docs/repo-categories` 默认只返回未删除项；查软删用 `?includeDeleted=true`。删除分类会清空引用该分类的仓库 `categoryId`（返回 `clearedRepos`），恢复分类只恢复字典项、**不自动恢复仓库归属**；`GET /api/v1/docs/repos?category=<slug>` 对未知/已删除分类返回空列表；旧文档分类分布仅在 `GET /api/v1/docs/taxonomy/history` 的 `legacy_doc_categories` 事件中保留，不会自动映射为仓库分类。
- **`/index` 看不到更新**：Web 不自动轮询；点「刷新统计」/重建；服务端无 watcher；上游改动后必须 `sync`，`reindex` 只重扫本地已有 `doc_repos`（不 fetch）；`docs.ignore`/`maxFileBytes` 修改后重启并重建。
- **文档 404/资源 404**：仓库 name/folder/文档 ID（`<name>/<相对路径>`）URL 编码；直连 `/docs/...` vs 工作台 `/sciwork/docs/...`、直连 `/api/v1/assets/...` vs `/sciwork/api/v1/assets/...`；asset 扩展名白名单/realpath；图片 token（Web 用带 token fetch→blob）；直接打开非图片附件可能 401（已知限制）。
- **旧 CLI 报错**：旧 CLI 已删除；用 Web/curl/MCP；旧 v0.4–v0.8 的 `doc_repos`/`repos/` 可继续用，无需重新导入；旧 v0.3 本地 roots/sidecar 不迁移。

## Docker 可选部署（v0.9.1：根 Dockerfile 单应用）

> 仅**可选**；主推方式一（Node/systemd）。Docker 仅根 `Dockerfile` 的单应用 `sciwork` 镜像：只运行 sciwork，**不含 Gitea 等其它服务容器、不提供旧的多容器部署或部署脚本**；完整说明见 [README Docker 部署](../../README.md#docker-部署可选v091) 与 [`Dockerfile`](../../Dockerfile)。无 CLI；手动 `/gitea` 用 Web/curl；不自动建路由。

```bash
# 仓库根构建
docker build -t sciwork:local .

# 宿主机生成配置（scripts/ 不在镜像内；需 Node ≥20 + pnpm 依赖已安装）
mkdir -p ./sciwork-config ./sciwork-data
node scripts/init-config.mjs --config ./sciwork-config/sciwork.yaml --data-dir /data \
  --host 0.0.0.0 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80
# 首次打印 32 字符 token（仅本次）；config 0600；--data-dir /data 是容器内路径

# 启动（网关 80；控制端仅映射到宿主回环）
docker run -d --name sciwork -p 80:80 -p 127.0.0.1:3001:3001 \
  -v "$PWD/sciwork-config:/config" -v "$PWD/sciwork-data:/data" sciwork:local
docker logs -f sciwork
```

- **`docker build` / `docker run` 失败**：确认在仓库根、Docker daemon 可用；镜像默认 `node:22-alpine`；不使用多容器部署/部署脚本；80/3001 占用时改宿主映射（如 `-p 18080:80 -p 127.0.0.1:13001:3001`，访问 URL 用 18080、控制 curl 用 13001）；`docker logs sciwork`、`docker inspect sciwork` 查退出/挂载。容器以 root 运行，可绑定 80。
- **找不到配置 / 配置未生效**：镜像 `SCIWORK_CONFIG=/config/sciwork.yaml`，宿主 `<config-dir>` 挂载到 `/config`，所以宿主机必须是 `<config-dir>/sciwork.yaml`（`init-config --config` 的宿主机路径）；`--data-dir /data` 是容器内路径，宿主数据目录挂载 `<data-dir>:/data`。如用其它文件名需自行 `-e SCIWORK_CONFIG=/config/<name>`。改配置/轮换 token 后 `docker restart sciwork`；`init-config` 必须在**宿主机**运行（`scripts/` 被 `.dockerignore` 排除，镜像内没有）；已有 token 默认不重印，`--force` 才轮换。
- **health 200 但工作台/MCP 401 或 403**：`/api/v1/health` 与 `/sciwork/api/v1/health` 免 token；配置 token 后其余管理 API 与 `/mcp` 需要 token（Web 右上角填 `<config-dir>/sciwork.yaml` 的 `server.apiToken`）；未配置 token 时经网关 `/sciwork/api/*` 403 `WORKBENCH_TOKEN_REQUIRED`、MCP 远程 403；容器控制端直连需用宿主映射端口（如 `http://127.0.0.1:3001` 或 13001）；MCP 只在网关 `/mcp`（`http://localhost/mcp` 或 `http://localhost:18080/mcp`），控制端 3001 没有 `/mcp`。Docker 与方式一的 MCP/工作台/令牌行为相同。
- **手动 `/gitea`（无 CLI；不自动）**：Gitea 自行运行，不在本镜像/本仓库中。Web `/routes` 或宿主机 curl 调控制端；upstream 必须是**容器内可达的 Gitea 地址**（Gitea 在宿主机可用 `http://host.docker.internal:3000`，Linux 可加 `--add-host=host.docker.internal:host-gateway`；或宿主机内网 IP/其它地址）；**不要写宿主 `127.0.0.1:3000` 或任何旧容器服务名**。`stripPrefix`/健康 `/api/healthz` 同方式一；`/gitea` 502 先确认容器内可达 Gitea、Gitea 日志/端口/绑定；`/gitea` 404 检查前缀/ROOT_URL；`/sciwork`、`/mcp` 保留前缀拒。
- **Gitea 裸页/ROOT_URL**：`ROOT_URL` 必须与外部访问一致并带 `/gitea/`；Gitea 1.26 在 ROOT_URL 带子路径时 HTTP 路由仍在自身根路径，路由用 `stripPrefix: true`；健康路径是 upstream 自身 `/api/healthz`。这些是外部 Gitea 配置，不由本镜像管理；首次安装访问 `http://<Gitea 外部地址>/gitea/`；SSH 地址/端口由 Gitea 自行配置并在防火墙放行，sciwork 只代理 HTTP/WS。
- **v0.10.0 Docker 标识迁移**：Docker 结构不变，但旧 env 前缀不再被容器读取、旧默认路径/旧 DB 文件名不再使用；宿主机 `config`/`data`/`DB` 需按 [v0.10.0 迁移](#从-v09x-升级到-v0100破坏性标识统一) 更新为 `sciwork.yaml`（挂载 `/config/sciwork.yaml`）、`sciwork.db`、`SCIWORK_*` env，重新 `docker rm -f`/`docker run`，并重新填 Web token/主题。
- **数据/备份/清理**：宿主 `<config-dir>`（`sciwork.yaml` 0600）与 `<data-dir>`（`sciwork.db`、`repos/`）就是持久化；`docker rm -f sciwork` 不删除 bind mount；重建镜像/重跑 `docker run` 数据保留；备份/迁移两个宿主目录；修改 token 后同步所有客户端。旧 v0.9.0 及更早的多容器 Docker 部署已移除（仅 CHANGELOG）；如仍在使用，备份 config/data 后改用根 Dockerfile 或方式一；旧 Gitea 数据由 Gitea 自行管理，不由本项目接管。
- **域名/HTTPS/ICP**：Caddy/Nginx 在 443 终止 TLS 后反代到宿主 80（保留 `/mcp`、`/sciwork`、`/gitea` 路径与 `Authorization`/`x-api-token` 头），或自行在前端终止；DNS/备案/证书由你自行处理；`/mcp` 仅网关，未配置 token 仅回环（对外必须配置 token）。
- **没有 CLI**：旧 CLI 已删除；Docker 下用 Web `/routes`、宿主机 curl `/api/v1/proxy/routes` 或 MCP 管理；`docker` 命令只负责构建/运行/日志，不提供 `up/down` 等旧部署脚本语义。

## 升级与迁移（v0.10.0 / 历史）

### 从 v0.9.x 升级到 v0.10.0（破坏性标识统一）

**v0.10.0 把所有配置/数据/协议/浏览器标识统一为 sciwork；旧前缀、旧默认路径、旧 DB 文件名、旧工作台路径、旧 localStorage 键、旧 HTTP 头、旧日志 service 不再读取，不自动迁移。该标识迁移本身数据 schema 与配置字段结构不变**（仓库分类/标签改造另行执行 schema v3 自动迁移，见下一节）。完整步骤见 [README v0.10.0 迁移](../../README.md#从-v09x-升级到-v0100破坏性标识统一) 与 [配置参考 §7.1](./configuration.md#71-从-v09x-升级到-v0100破坏性标识统一)；要点：

1. 停服务（systemd/前台/Docker），确认 3001/80 空闲；完整备份旧配置、旧 dataDir（DB + WAL/SHM + `repos/`）、systemd/env/Docker 配置。
2. 配置移到 `~/.config/sciwork/config.yaml`（或新 `--config`/`SCIWORK_CONFIG`）；显式 `dataDir` 改 `~/.sciwork`/实际新目录；显式旧默认 `workbenchPath` 改 `/sciwork`。
3. 数据迁到 `~/.sciwork`（或新 dataDir）；DB 改名为 `sciwork.db`（WAL/SHM 一并改名）；保留 `repos/`；该标识迁移本身 schema 不变；如旧库有路由占用新保留前缀 `/sciwork`，请改前缀（`/sciwork-extra` 等可用）。
4. env 改 `SCIWORK_*`；systemd 的 `SCIWORK_CONFIG` 等同步；日志 service 改 `sciwork-server` 并更新采集；Docker 用户更新宿主 config/data/DB/env/挂载并重建；反代若自定义 `x-sciwork-workbench-path` 同步。
5. 启动后验证 health `version: 0.10.0`、`/` 门户、`/sciwork/` 工作台、`/mcp`、管理 API 401/200、手动 `/gitea`；Web 重新填 `sciwork.apiToken` 与主题 `sciwork.theme`（旧 localStorage 键不读）；MCP/脚本更新 token/URL/env。
6. 回滚需旧版本 + 旧配置/旧数据（原路径/文件名）；保留备份。

### 从 v0.10.0（仓库分类/标签改造前）升级

**版本号仍为 0.10.0，但改造改变 schema（v3）与 HTTP/MCP/前端行为；迁移不可回滚。** 完整说明见 [README 仓库分类/标签改造迁移](../../README.md#从-v0100仓库分类标签改造前升级) 与 [配置参考 §7.1.1](./configuration.md#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移)；要点：

1. 停服务（systemd/前台/Docker），备份 `sciwork.db`（含 `-wal`/`-shm`）、`repos/` 与 `config.yaml`；保留旧备份用于回滚。
2. 启动新构建：自动执行 migration v3（新增 `repo_categories`/`repo_tags`/`taxonomy_events`；`docs` 移除 `category`、新增 `raw_tags`；`doc_repos` 新增 `category_id`/`auto_register_tags`；旧 `docs.tags` 全部转为各仓库 active `repo_tags`；旧分类分布写入 `taxonomy_events` 的 `legacy_doc_categories` 事件；重建 FTS；种子分类 `research`/`software`/`course`）。**旧文档分类不会自动映射为仓库分类**，仓库初始未分类。
3. 验证：`GET /api/v1/docs/repo-categories` 返回 3 个种子分类；`GET /api/v1/docs/stats` 含 `tags` 且不含 `categories`；`GET /api/v1/docs?tag=...`/`?tags=a,b`（AND）生效，旧 `?category=` 返回 400 `VALIDATION_ERROR`；`GET /api/v1/docs/taxonomy/history` 可见 `legacy_doc_categories` 事件；MCP `tools/list` 为 31 个工具。
4. 消费者调整：前端/脚本/MCP 客户端更新 `category` 过滤为 `tag`/`tags`；`GET /docs/repos?category=` 改用仓库分类 slug；`add_doc_repo`/`POST /docs/repos` 使用 `categoryId`/`autoRegisterTags`；文档标签需由 frontmatter + 仓库标签字典解析（未定义/墓碑需创建/导入/恢复，无文档标签修改 API）。
5. 回滚：停止服务，恢复旧 DB（含 WAL/SHM）并切回旧代码；schema v3 已提交的 DB 不能由旧代码读取。

### 从 v0.8 升级到 v0.9.1（历史）

- **v0.10.0 起标识已统一**：本节及更早版本的升级只作历史参考；从 v0.9.x 升级请按上一节执行。
- **v0.9.0 → v0.9.1（仅 Docker）**：Node/systemd/配置/数据/MCP 行为不变；Docker 改为根 `Dockerfile` 单应用镜像（容器 `/config/sciwork.yaml`、`/data`；不含其它服务容器/旧多容器部署）；旧 Docker 用户停旧部署、备份 config/data 后按 [installation §7](./installation.md#7-docker-部署可选v091) 迁移；Gitea 改为外部自行运行并手动加 `/gitea`；旧多容器部署仅 CHANGELOG 历史。
- **CLI 删除 / 单应用**：`apps/cli` 与旧 CLI 全部不再提供；代码合并根单 package（`src/server`、`src/client`、`src/shared`、`tests`），构建 `dist/server/index.js` + `dist/public`。请按 [installation.md](./installation.md) 方式一或 systemd 运行；迁移旧脚本到 `node scripts/init-config.mjs` + `pnpm build` + `node dist/server/index.js` + Web/curl/MCP。
- **v0.9.x 当时**：配置字段/数据 schema 与 v0.8 相同；`gatewayPort: 8080`/`gatewayHost: 127.0.0.1` 等显式字段语义保留；**但 v0.10.0 起标识/默认路径/DB 文件名统一需按上一节迁移**；旧 CLI-only env 在 v0.9 已不再读取。
- **新增 MCP**：`/mcp`；`/sciwork` 与 `/mcp` 保留；`/gitea` 手动路由用 Web/curl；旧 v0.8 CLI 的 `routes add`/`docs add` 不再可用；Docker 在 v0.9.1 改为根 Dockerfile 单应用；`init-config` 无 `--yes`/`--start`（它是非交互脚本）。
- **验证**：v0.9 最终全量/MCP/方式一/smoke 结果见 [README 验证表](../../README.md#验证方法与结果)；旧 v0.8 数字仅历史。

### 从 v0.6 升级 / 网关工作台

- 新默认仅新配置：控制 `127.0.0.1:3001`、网关 `0.0.0.0:80`、工作台 `/sciwork`；旧显式值保留；根 `/` 门户；`/sciwork` 保留；手动 `/gitea`；旧配置无 token 时经网关工作台 API 403 `WORKBENCH_TOKEN_REQUIRED`（本机直连仍可用）；用 `init-config` 补 token；v0.9 无 CLI。
- 旧 v0.6 CLI/`open`/`status` 等历史；v0.7 无 DB 迁移；v0.8 的 CLI 改名历史。

### 从 v0.3 升级 / v0.4 文档仓库化

- v0.4 起文档仅来自 GitHub/Gitea 仓库；`docs.roots`/`docs.watch` 忽略并保存后移除；旧本地 roots 索引不迁移；旧 sidecar/`source.json` 不自动注册，需重新添加仓库；`index --watch`/`docs add --name/--no-index` 已移除（v0.9 连 CLI 一起删除）；`doc_repos`/`repos/` 数据可继续用；无 watcher，上游更新需 `sync`。

### 从 v0.2 升级 / Docker 移除

- v0.3 起 CLI 不再部署/管理 Docker/外部服务：`up/down/restart/logs`、`open gitea`、旧 Gitea 编排配置、自动 `gitea` 路由、Web `/services`、`/api/v1/docker/*` 移除；旧 Gitea 编排字段忽略/保存后移除；旧管理员凭据不残留；旧 Docker 容器/卷/数据不自动删除（自行评估）；`SCIWORK_GITEA_*` 等旧部署变量无效。v0.9.1 的 Docker 仅根 Dockerfile 单应用（无其它服务容器/自动路由）；Gitea 自行部署并作为外部来源/upstream。

## 日志与重置

- **日志**：默认 stdout（systemd → `journalctl -u sciwork -f`；前台终端）；`SCIWORK_LOG_FILE=/var/log/sciwork/server.log` 时写文件、不再 stdout（运行用户可写；systemd 将日志目录加入 `ReadWritePaths`）；`SCIWORK_LOG_LEVEL` 调级别；pino JSON；请求带 `requestId`；不输出 token（如发现敏感信息请脱敏后再反馈）。
- **停止/重启**：`sudo systemctl stop/restart sciwork`（SIGTERM 优雅关闭：关闭监听/WS/健康定时器/SQLite）；前台 `Ctrl+C`；无 `serve --stop`/pid 命令；旧 `sciwork.pid` 不再由 v0.9 写入。
- **重置**：`systemctl stop sciwork` → 确认绝对路径 → 删除 `dataDir`（`/var/lib/sciwork` 或 `~/.sciwork`：DB/WAL、`repos/`、logs）与配置（`/etc/sciwork/config.yaml` 或 `~/.config/sciwork/config.yaml`）→ 重新 `node scripts/init-config.mjs` / `pnpm build` / 启动；会丢索引/仓库登记/路由/检出副本，上游仓库不丢。不要删除不属于你的旧容器；根 Dockerfile 单应用的数据在宿主 `<data-dir>`（挂载 `/data`），`docker rm -f sciwork` 不删除 bind mount 数据；要清数据请确认后手工处理。
- **备份**：停止后复制 dataDir+config（Docker 时备份宿主 `<config-dir>` 与 `<data-dir>`）；或 SQLite 一致性备份；旧 v0.2 配置残留凭据自行清理；不要把 token/config/DB 上传 Issue。

## 相关阅读

- [安装与快速部署](./installation.md)（方式一、systemd、Docker 可选）
- [配置参考](./configuration.md)（init-config、env、TLS、升级）
- [反向代理](./proxy.md)（手动 `/gitea`、保留前缀、SSRF）
- [文档库、搜索与索引](./search.md) · [GitHub/Gitea 导入](./docs-import.md)
- [安全边界](./security.md)
- [README](../../README.md)（MCP 工具/示例、验证表、已知限制）
- [README：Docker 部署（可选，根 Dockerfile 单应用）](../../README.md#docker-部署可选v091)（`/config/sciwork.yaml`、`/data`；外部 Gitea）
