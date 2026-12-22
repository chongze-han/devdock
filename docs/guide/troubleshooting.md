# 故障排查

> 适用于 sciwork 0.8.x（原 devdock；Node/CLI 方式无需 Docker，另有可选 Docker Compose 部署）。先看 §1 的快速定位，再按主题查找。相关：[安装](./installation.md) · [配置](./configuration.md) · [代理](./proxy.md) · [安全边界](./security.md)。

## 1. 快速定位

```bash
# 环境与进程
node -v; pnpm -v; git --version || true
pnpm sciwork doctor            # Node/配置/数据目录/SQLite/git/Web 资源/服务端入口/控制 API 自检（只读）
pnpm sciwork status            # 控制 API 在线状态、文档统计、路由与数据目录；离线时 rc=1

# 服务是否活着
curl -i http://127.0.0.1:3001/api/v1/health            # 直连 health 免 token
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/docs/stats
curl -s -H "x-api-token: $TOKEN" http://127.0.0.1:3001/api/v1/proxy/routes
curl -s -o /dev/null -w "portal=%{http_code}\n" http://localhost/
curl -s -o /dev/null -w "workbench=%{http_code}\n" http://localhost/devdock/

# 端口与日志
ss -ltnp | grep -E ':(3001|80)\b' || true   # 自定义网关端口时替换 80
tail -n 100 ~/.devdock/logs/server.log
```

| 现象                                         | 优先看                                                                      |
| -------------------------------------------- | --------------------------------------------------------------------------- |
| 端口被占用 / 服务起不来                      | [端口冲突](#端口冲突)                                                       |
| 网关 502 / 504 / 403 / 404 / 503             | [代理与网关](#代理与网关)                                                   |
| 打开 `/` 是 404 JSON 或页面空白              | [Web 未构建 / 页面异常](#web-未构建--页面异常)                              |
| 主题切换 / 深色模式不生效                    | [主题切换 / 深色模式不生效](#主题切换--深色模式不生效)                      |
| 数学公式不渲染 / 红色错误 / 字体异常         | [数学公式不渲染 / 显示异常](#数学公式不渲染--显示异常)                      |
| 统计/健康状态不自动更新、点击刷新没变化      | [统计 / 健康状态不自动更新](#统计--健康状态不自动更新--点击刷新没变化)      |
| 80 端口权限/占用、域名打不开                 | [80 端口 / 域名 / 防火墙](#80-端口--域名--防火墙)                           |
| 工作台 401/403、API 令牌忘记                 | [工作台打不开 / 401 / API 令牌](#工作台打不开--401--api-令牌)               |
| 路由前缀 /devdock 被拒绝                     | [路由前缀被拒绝](#路由前缀被拒绝reserved-workbench-path)                    |
| 根门户被根路由覆盖                           | [根门户被覆盖](#根门户被根路由覆盖--想恢复门户)                             |
| Gitea 的 /gitea 502 / ROOT_URL               | [Gitea 502 与 ROOT_URL](#gitea-的-gitea-502-与-root_url)                    |
| Docker 部署失败 / Gitea 裸页 / `/gitea` 502  | [Docker 部署（可选）](#docker-部署可选v080)                                 |
| 搜索不到文档 / 文档缺失                      | [索引与搜索](#索引与搜索)                                                   |
| 启动时报配置错误、401/403                    | [配置与启动](#配置与启动)                                                   |
| 日志在哪、如何带 requestId 查                | [日志位置与采集](#日志位置与采集)                                           |
| `docs` 命令报控制服务未运行                  | 先 `pnpm sciwork serve --daemon`；`docs` 全部走 API，离线 rc=1、不写配置/DB |
| 旧 `docs.roots`/`docs.watch`/`index --watch` | [从 v0.3 升级](#从-v03-升级--v04-文档仓库化)                                |
| 旧 `up/down/logs/restart` 报 unknown command | [从 v0.2 升级 / Docker 移除](#从-v02-升级--docker-移除)                     |
| 想清空数据/重来                              | [重置与清理](#重置与清理)                                                   |

> 默认配置为 `~/.config/devdock/config.yaml`、数据目录 `~/.devdock`；**新配置**控制 API `127.0.0.1:3001`（仅本机）、网关 `0.0.0.0:80`、工作台 `/devdock`；**已有配置显式值保留**（旧 `gatewayPort: 8080` 等仍按旧值，命令中请替换为实际端口）。sciwork **Node/CLI 部署不需要 Docker**；**v0.8.0 另有可选 Docker Compose 部署**（`dockers/` + `scripts/deploy-docker.mjs`，见 [Docker 部署](#docker-部署可选v080)）；不要操作 `local-workbench-*` 容器。

## 端口冲突

**症状**：`init` 提示端口被占用；`serve` 启动报 `EADDRINUSE`；`/api/v1/health` 连不上但进程似乎存在。

```bash
# 谁占用了端口（Linux/WSL）
ss -ltnp | grep -E ':(3001|80|443)\b' || true   # 自定义端口时按实际替换
lsof -iTCP:3001 -sTCP:LISTEN
ps -fp "$(cat ~/.devdock/devdock.pid 2>/dev/null || true)" 2>/dev/null || true
```

- `pnpm sciwork init` 交互会建议空闲端口；`--yes` 自动选空闲端口；再次 `init` 会沿用正在运行的本项目服务端口；
- 显式用 `DEVDOCK_PORT` / `DEVDOCK_GATEWAY_PORT` 指定了被占用端口时，`init --yes` 会报错非 0 且不写文件；
- 被旧的 sciwork 进程占用：`pnpm sciwork serve --stop`（或 `kill $(cat ~/.devdock/devdock.pid)`）；pid 文件过期时先确认进程存在再处理；不要盲杀其它 node 进程；
- 其它程序占用 3001/80：改 `server.port` / `server.gatewayPort` 并重启 `serve`；或 `ss -ltnp` 找到程序后自行决定是否停掉；
- **网关默认 80**：Linux 上监听 80 需 root 或 `CAP_NET_BIND_SERVICE`（如给 node 赋 capability/systemd 绑定/前置代理转发）；无权限或冲突时 `init` 会建议/沿用空闲端口（不会静默替换），或临时 `DEVDOCK_GATEWAY_HOST=127.0.0.1 DEVDOCK_GATEWAY_PORT=18480`；旧配置 `gatewayPort: 8080` 保留、不会强制改，请按实际配置排障；
- 修改端口后，`sciwork status` / `open` 会按新配置显示；浏览器书签也用新端口。

## 代理与网关

先确认**请求是否到达网关、路由是否匹配、upstream 是否可达、健康状态如何**：

```bash
# 1) 路由与健康状态（含每个 upstream 的 lastError/lastLatencyMs）
curl -s http://127.0.0.1:3001/api/v1/proxy/routes | python3 -m json.tool

# 2) 请求带 x-request-id，便于在日志里对齐
curl -i -H 'x-request-id: debug-1' http://localhost/<prefix>/...
grep 'debug-1' ~/.devdock/logs/server.log

# 3) 绕过网关直连 upstream，区分「网关问题」还是「上游问题」
curl -i http://127.0.0.1:<upstreamPort>/<path>

# 4) 路由主机名不匹配时，用 Host 头验证
curl -i -H 'Host: app.localhost' http://127.0.0.1/
```

### 404 `NO_ROUTE`（路由不匹配）

- **`host` 只写主机名，不带端口**；`Host: app.localhost` 匹配 `app.localhost`；
- 用 `127.0.0.1` 访问不会命中 `host: app.localhost` 的路由；改用 `http://app.localhost/...` 或 curl `-H 'Host: ...'`；也可以用无 `host` 的 `/prefix` 路由；
- `prefix` 按**路径段边界**匹配：`/api` 不匹配 `/apix`；`/app` 不匹配 `/app2`；
- 路由被 `enabled: false`；或者你只写了 DB、服务未刷新——用 Web `/routes` 或 CLI 写入，或重启 `serve`；
- 带 `host` 的路由优先于无 `host` 的路由；检查是否有更具体/更早的路由先命中；
- 网关端口（新配置默认 80；旧配置可能 8080）与控制台端口（3001，仅本机直连）不同：`http://localhost:3001/api/...` 是管理 API，不是网关；浏览器入口通常是 `http://localhost/devdock/`（或旧配置的 `http://localhost:8080/devdock/`）与根门户 `http://localhost/`；`/devdock/` 不是用户路由。

### 403 `UPSTREAM_NOT_ALLOWED`（SSRF 拒绝）

查看响应/表单里的 `details.reason`：

| `reason`                                                           | 含义                                                     | 处理                                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `address-not-allowed`                                              | 字面 IP（公网/链路本地/特殊地址）不在默认允许范围        | 若确实需要，加入 `security.allowedUpstreamHosts` 后重启服务                     |
| `resolved-address-not-allowed`                                     | 主机名解析出的某个地址不允许（**所有** A/AAAA 都需允许） | 换用内网主机名/IP，或显式白名单该主机名（注意 DNS 重绑定风险）                  |
| `dns-resolution-failed`                                            | 解析失败                                                 | 检查拼写、DNS、网络；容器/沙箱内注意 DNS 与可达性                               |
| `invalid-url` / `unsupported-protocol` / `credentials-not-allowed` | URL 不是合法 http/https、带账号密码、query/fragment 等   | 修正 upstream（只写 `http(s)://host:port[/base]`，不带 `?`、`#`、`user:pass@`） |

常见误配：

- 把 `http://169.254.169.254` 或公网 API 当 upstream，被默认策略拒绝；公网目标必须显式加入 `allowedUpstreamHosts`（精确 host/`*.suffix`/IP/CIDR，**不带端口**）；
- 用 `localhost` 无 `host` 路由？`localhost`/`*.localhost` 默认允许；
- 创建/更新时 403：同样是策略校验；`details.reason` 相同；
- 改 `allowedUpstreamHosts` 后忘记重启 `serve`；
- 若你的 Gitea 在另一个主机/公网，需用白名单放行其主机或使用隧道/内网地址；`upstream` 里带账号密码/query 会被 schema 拒绝。

### 401 / 403 来自控制 API（不是网关）

- `401 UNAUTHORIZED`：配置了 `server.apiToken` 但请求**没带** token；`curl` 加 `-H 'x-api-token: <token>'`，或 `-H 'Authorization: Bearer <token>'`；Web 端在设置/令牌对话框输入 token（存 `localStorage` 的 `devdock.apiToken`）；
- `403 FORBIDDEN`：
  - 有 token 但值错误；
  - 没配 token，但从非回环地址访问管理 API（只允许 `127.0.0.1`/`::1`）；需配置 `apiToken`（并重启）；
  - 浏览器跨源被 CORS 拦截：把 Web 的 Origin 加入 `server.corsOrigins`；CORS 错误不是 401/403 JSON，而是浏览器控制台报错；
- `/api/v1/health` 永远免 token；`/api/docs` 页面本身可打开，但页面内发起的 API 请求仍需 token（在 Swagger UI 的 Authorize 里填）。

### 413 `PAYLOAD_TOO_LARGE`

- 请求体超过 `gateway.maxBodyBytes`（默认 10 MiB）；大文件上传/长 JSON 会触发；
- `Content-Length` 超限会在转发前直接拒绝；chunked 超限会在流式转发过程中被中止；
- 调大 `gateway.maxBodyBytes`（≤1 GiB）并重启 `serve`；同时确认上游自己的 body 限制也足够大。

### 502 `BAD_GATEWAY`

网关匹配到了路由，但连接/转发上游失败：

1. **上游没在监听**：`curl -i http://127.0.0.1:<port>/...` 检查；确认 upstream 的 host/port 拼写；
2. **端口/地址视角错误**：upstream 的 `127.0.0.1` 在网关所在进程里解析；如果服务在别的容器/网络命名空间，`127.0.0.1` 不是它；改用可达地址；
3. **上游只监听 `::1` 或另一个地址**：用 `ss -ltnp` 确认；
4. **上游崩溃/重启中**：看上游日志；
5. **TLS 证书问题**：upstream 是 `https://` 自签证书时，网关校验失败也会连接失败——改用受信任证书或先走 http；
6. **WebSocket 握手失败或握手超时**：也返回 502（JSON 后关闭）；确认上游支持 WS、路径/子协议正确、`upstreamTimeoutMs` 足够；
7. 看 `~/.devdock/logs/server.log` 中带 `x-request-id` 的错误行（debug 级别更详细）。

### 504 `GATEWAY_TIMEOUT`

- 上游在 `gateway.upstreamTimeoutMs`（默认 30s）内没响应；先直连上游测耗时：`curl -w '%{time_total}\n' -o /dev/null -s http://127.0.0.1:<port>/...`；
- 慢接口/大查询：在合理范围内调大 `upstreamTimeoutMs`（≤600000）并重启；同时优化上游；
- 健康检查的 `timeoutMs` 是另一个独立值（默认 3s），别混淆；
- **SSE**：收到上游响应头后网关会取消空闲超时；若事件一次性到达，确认响应是 `text/event-stream` 且上游分块 flush，用 `curl -N` 直连上游验证；中间反向代理/Nginx 的缓冲可能让事件「看起来一次性到达」，需关闭其代理缓冲；
- WebSocket 握手超时同样用 `upstreamTimeoutMs`，但超时归为 **502 BAD_GATEWAY**（不是 504）。

### 503 `NO_HEALTHY_UPSTREAM`

- 路由匹配成功，但所有 upstream 被健康检查判为 `unhealthy` 且 `removeUnhealthy: true`；
- 查看 `/routes` 或 `GET /api/v1/proxy/routes` 中的 `lastError`/`lastLatencyMs`；
- 常见原因：`healthCheck.path` 写成了带路由前缀的路径（应是 upstream 自身路径，如 `/healthz`）、健康路径返回 404/401/5xx（探针把 4xx/5xx 当失败）、上游未启动、超时过短；
- 修复：改正 `healthCheck.path` 与 `timeoutMs`（必须小于 `intervalMs`）；等待恢复（连续成功 `recoverThreshold` 次）或重启；临时关闭健康检查（`enabled: false`）或 `removeUnhealthy: false`——此时所有/更多 upstream 仍可用，但故障 upstream 也会被轮询到；
- 初始 `unknown` 仍会参与轮询，所以「刚启动就 503」通常意味着探测已失败并达到阈值；
- 更新路由或重启 `serve` 会触发/重新开始探测。

## Web 未构建 / 页面异常

**症状**：打开 `http://127.0.0.1:3001/`（旧入口）或 `http://localhost/devdock/`（网关工作台）返回 JSON：

```json
{"error":{"code":"NOT_FOUND","message":"Web 前端尚未构建，请先构建 apps/web（pnpm --filter @devdock/web build）或使用 Vite 开发服务器", ...}}
```

原因：`apps/web/dist`（或 `DEVDOCK_WEB_DIST_DIR`）下没有 `index.html`；API 仍正常。

处理：

```bash
pnpm --filter @devdock/web build     # 或 pnpm build（构建全部包）
# 确认产物
ls apps/web/dist/index.html apps/web/dist/theme-boot.js apps/web/dist/assets
pnpm sciwork serve --stop && pnpm sciwork serve --daemon   # 重启（若通过 init 启动）
```

- `pnpm sciwork init` 在 `start` 时会自动构建缺失的 Web（`DEVDOCK_SKIP_WEB_BUILD=1` 可跳过）；若自动构建失败，init 只警告不失败，请手动构建并看上方输出；
- 开发时也可以：`pnpm dev:server`（3001）+ `pnpm dev:web`（Vite 5173，代理 `/api` 到 3001），浏览器打开 `http://localhost:5173`；不要在 3001 已经 `serve --daemon` 时再启动 `dev:server`；
- `DEVDOCK_WEB_DIST_DIR` 必须是包含 `index.html` 的目录；
- 页面白屏/资源 404：看浏览器 Network 与 console；确认 `index.html` 引用的 `/assets/*` 与 `/theme-boot.js` 存在；刷新清缓存；检查是否被前面的反向代理改写了路径；
- 打开 `/api/...` 返回 HTML：说明请求被某个 SPA fallback 错配；sciwork 自己的 `/api/*` 永远不返回 HTML；检查是否访问了错误端口或前面还有别的代理；
- 搜索/文档页接口 401/403：见上文「401/403 来自控制 API」；若配置了 `apiToken`，在页面提示/设置里填 token；
- `/api/docs` 页面打不开：看 `/api/docs/json` 是否返回 OpenAPI JSON；若前面有代理/浏览器插件拦截，请临时禁用后重试。

### 主题切换 / 深色模式不生效

- **入口**：顶栏右侧三段控件：**浅色 / 深色 / 系统**（**可见界面不显示“主题”文字**；≤1120px/窄屏/移动端仅显示图标；无障碍组 `role="group" aria-label="主题模式"`、按钮 `aria-label="浅色模式/深色模式/跟随系统"`、`aria-pressed`；键盘 `←`/`→`、Home/End、Enter/Space）；所有页面可用（v0.3.0 已移除 `/services` 页面）。
- **默认跟随系统**：首次访问（无 `devdock.theme`）跟随 `prefers-color-scheme`；OS 切换时仅「系统」模式（跟随系统）的页面实时变化。选择「浅色」或「深色」后固定，不再受 OS 切换影响；切回「系统」恢复跟随。
- **偏好存储**：`localStorage['devdock.theme']`（`'light' | 'dark' | 'system'`）；跨标签页通过 `storage` 事件同步；值非法或 localStorage 不可用时按 `system` 处理；清除站点数据（DevTools → Application → Local Storage 删除该键）即恢复跟随系统。不同源（不同端口/协议）不共享偏好。
- **首屏防闪烁 / meta**：`/theme-boot.js`（`apps/web/public/theme-boot.js`，外部静态脚本，无内联脚本/无外部请求）在 `<head>` 中、样式与主脚本之前同步设置 `html[data-theme]`、`html[data-theme-preference]`、`color-scheme`、`<meta name="theme-color">`（**浅色 `#fafafa` / 深色 `#282c34`**；`index.html` 默认 `#fafafa`）。没有 JS 时回退浅色。
- **One Light / One Dark 与 Gitea 式界面**：v0.6.0 用 Atom One Light / One Dark 重写主题（light bg `#fafafa`、dark bg `#21252b`、accent `#4078f2`/`#61afef`；light 侧栏 `#fff`、dark `#21252b`）；去掉 hero 渐变/光晕、`sidebar-glow`、深色侧栏渐变、glass `backdrop-filter`、大阴影/重圆角；主题继承 `currentColor`，KaTeX/代码高亮/表格/Modal/路由/索引统一。主题 `theme.css`（159 tokens）与 `styles.css` 基础层均已换色，旧 teal/navy 已清除。
- **仍是旧配色（teal/navy）或旧侧栏**：确认服务托管的是 v0.6.0 最新 `apps/web/dist`（`pnpm --filter @devdock/web build` 后重启 `serve`；`index.html` 引用的 CSS hash 应更新；`ls apps/web/dist/theme-boot.js` 应存在）；浏览器强刷/清缓存；看 DevTools Console 是否有 CSP 或 404；在页面检查 `html` 上的 `data-theme` 与 `data-theme-preference`。`/theme-boot.js` 404 通常是 Web 产物未重建或 `DEVDOCK_WEB_DIST_DIR` 指向了旧目录。
- **主题控件显示“主题”文字或旧「跟随系统」文案**：v0.6.0 起顶栏只显示「浅色 / 深色 / 系统」（窄屏仅图标），可见界面不再出现“主题”；请清缓存/重启确认新 Web 产物（无障碍组名仍为“主题模式”，这是给读屏用的，不是可见文案）。
- **不是故障的情况**：选了深色后 OS 切到浅色页面不变（固定偏好，属预期）；浅色主题下侧栏是白色（v0.6.0 起不再深色侧栏）；主题偏好只保存在本机浏览器，不跨设备同步；主题仅影响 Web 控制台样式，不影响 API/CLI 行为。
- **验证覆盖**：主题相关 **40** 测试（theme 16 + boot 9 + toggle 14 + topbar 1）在 v0.6.1 全量中仍通过；36 张 light/dark/移动/Modal 截图 QA 为 v0.6.0 视觉验证（v0.6.1 仅行为/文案改动、未重做视觉设计），仍代表当前配色/布局；真实后端 light 截图已目检；未验证 Firefox/Safari。

### 数学公式不渲染 / 显示异常

- **只认 `$` / `$$`**：行内 `$...$`，块级 `$$...$$`（多行、单行、带空格均可；段落中的 `$$...$$` 也按 display 渲染；行内 `\begin{aligned}...\end{aligned}` 同样 display）。不支持 `\(...\)` / `\[...\]`；原始 HTML `<math>` 会被清洗，必须写成 `$` 语法。
- **行内 `$` 规则**：开 `$` 后必须非空白、闭 `$` 前必须非空白、闭 `$` 后不能紧跟数字；`\$` 表示字面美元；`价格 $5 和 $10` 这类货币金额不会解析。`$` 紧贴中文/标点时请按规则留空格或改用 `$$`。未闭合的 `$` 保持文本。
- **`$$` 未闭合**：`$$` 严格要求匹配闭合，未闭合不会吞到文末（保持原文）；检查是否漏了结尾 `$$` 或中间被空行/代码块打断。
- **代码不解析**：行内 code span 与围栏代码块中的 `$`/`$$` 保持原样；不要在代码块里写公式并期望渲染。
- **红色错误文本**：不支持的 TeX 命令/语法错误会显示红色 `.math-error`（`errorColor #cc0000`），不会抛错、不影响其它内容或索引；按 KaTeX 0.16.47 支持的标准 TeX 命令改写即可（不支持 `\href`/`\url`/`\htmlStyle` 等，`trust:false`）。
- **字体/样式异常**：KaTeX CSS 与字体由 Web 构建本地打包（`katex/dist/katex.min.css` + woff2/woff/ttf，同源、无 CDN）；确认 `apps/web/dist` 是最新构建并重启 `serve`、浏览器强刷；检查 Network 中 KaTeX CSS/字体 200；CSP 不需要新增外链。
- **深色主题**：KaTeX 继承 `currentColor`；v0.6.0 的 36 张 light/dark QA 截图包含含 KaTeX 的文档（mock API；真实后端 light 截图已目检），如有局部颜色异常请附页面/主题/截图。
- **搜索/标题**：公式在 `bodyText`/摘要、标题/TOC 中保存 TeX 源串（如 `E = mc^2`、`\int_0^1 x^2 dx`）；可按 TeX 文本搜索，摘要显示 TeX 而不是渲染 HTML；MathML 不进入 `bodyText`。
- **示例**：`docs/sample/course/graduate/凸优化笔记.md` 含 2 个 `$$` 块和 3 个行内 `$...$`（`\theta_{k+1}`、`f(\theta_k)`、`\eta`、`L`）；导入 `docs/sample` 为仓库文件夹后可对照检查。

### 统计 / 健康状态不自动更新 / 点击刷新没变化

- **不是故障**：v0.6.1 起 Web **不再自动轮询**，停留页面时仓库列表、统计、路由健康状态、API 状态都不会自己变；这是有意的行为变更（首屏/路由挂载仍会加载）。
- **刷新入口**：
  - `/` 文档库：点「**刷新仓库**」→ 同时重取 `/api/v1/docs/repos` 与 `/api/v1/docs/stats`；
  - `/index` 索引：点「**刷新统计**」→ 重取 `/api/v1/docs/stats`；重建索引成功会自动刷新相关查询；
  - `/routes` 路由：点「**刷新**」→ 重取 `/api/v1/proxy/routes`（含健康状态、延迟、`lastCheckedAt`）；
  - 顶栏 **API 状态 pill**：现为可点击按钮，点击重取 `/api/v1/health`（tooltip 说明点击刷新、不自动轮询）；无 spinner 属正常。
- **多久刷新一次 / 为什么数值不变**：没有固定周期；只有首次加载、你点击上述刷新按钮/API pill，或你完成添加/同步/移除仓库、增删改路由、重建索引等操作（mutation 成功后 `invalidateQueries`）才更新。页面不会因切回标签页/重连网络自动刷新（`refetchOnWindowFocus:false`、`refetchOnReconnect:false`）。
- **服务端仍在探测**：网关 `ProxyRegistry` 仍按路由的 `healthCheck.intervalMs`（默认 15000ms）周期探测 upstream，`GET /api/v1/proxy/routes` / CLI `routes list` 返回的是最新快照；Web 只是不自动拉取。若点击「刷新」后健康状态变了，说明期间服务端探测更新了快照（可看 `lastCheckedAt`/延迟）；等待更久再点一次即可，不是“刷新没生效”。
- **搜索与操作后的自动刷新仍保留**：搜索输入有 250ms 防抖，会随输入触发搜索；添加/同步/删除仓库、重建索引、增删改路由等用户操作成功后会刷新相应查询，这不是轮询。
- **还是没变化**：确认浏览器已加载 v0.6.1 的新 Web 产物（强刷/清缓存、`index.html` 引用新 JS/CSS hash）；看 Network 是否有对应请求；`/api/v1/proxy/whitelist`? 与本问题无关；检查 `server.log` 是否有 401/404/500；控制 API 离线/401 时顶部 pill 也可点击查看状态。
- **代码/测试**：`apps/web/src` 无 `setInterval`/`refetchInterval`；`manual-refresh.test.tsx` 5 用例覆盖 fake timers 120s 无轮询、显式 refetch 及四个刷新入口。

## 服务器部署 / 网关工作台 / 门户

### 80 端口 / 域名 / 防火墙

- **80 需要权限**：Linux 绑定 80 需 root 或 `CAP_NET_BIND_SERVICE`（可给 node 赋 capability、用 systemd 绑定低端口，或让 Caddy/Nginx 监听 80/443 反代到非 80 的网关端口）。`init` 遇到 80 被占用会建议/沿用可用端口（不会静默替换）；改 `gatewayPort` 后重启 `serve`，旧配置的 `gatewayPort: 8080` 保留、请按实际配置访问（`http://localhost:8080/devdock/`）。临时可用 `DEVDOCK_GATEWAY_HOST=127.0.0.1 DEVDOCK_GATEWAY_PORT=18480`。
- **域名打不开**：确认 DNS A/AAAA 指向服务器公网 IP、云安全组/防火墙放行 80（和 HTTPS 443）、网关实际监听 `0.0.0.0:80`（或你配置的端口）、`curl -I http://127.0.0.1/` 在服务器本机可达；`server.host` 仍只监听 `127.0.0.1:3001`，**不要把 3001 当作对外入口**。
- **HTTPS**：建议 Caddy/Nginx 在 443 终止 TLS 反代到网关（如 `reverse_proxy 127.0.0.1:80`），或配置 `server.tls` 手工证书；`status` 打印的 URL 仍按 `http://`，HTTPS 下请手动用 `https://`；无 ACME/自动续期。
- **暴露面**：网关默认 `0.0.0.0:80` 对网络可见；**用户路由（Gitea 等）没有 sciwork 认证**，由服务自身认证负责；工作台 API 由 `apiToken` 保护，根门户公开但只展示服务名称/前缀/host/健康摘要（不展示 upstream URL）。防火墙只放行必需端口。
- **`open` 打不开**：`open` 默认打开 `http://localhost/devdock/`（或实际配置的 gatewayPort/workbenchPath）；服务器上请直接访问 `http://<域名>/devdock/`；`DEVDOCK_NO_OPEN=1 pnpm sciwork open` 只打印 URL（可用于确认当前计算值）。

### 工作台打不开 / 401 / API 令牌

- **入口混淆**：`http://127.0.0.1:3001/` 是本机直连控制台（内部）；`http://localhost/` 是网关导航门户；`http://localhost/devdock/` 是网关工作台；`http://localhost/gitea/` 是你手动添加的用户路由。`/devdock` 会 308 到 `/devdock/`。
- **401**：配置了 `server.apiToken` 后，除 `/api/v1/health` 外的管理 API（包括 `/devdock/api/*`）都要 token；在 Web 右上角「**API 令牌**」填入（本机直连与网关工作台都需填；CLI 自动读取配置）。`/devdock/api/v1/health` 免 token。
- **403 `WORKBENCH_TOKEN_REQUIRED`**：**未配置 `server.apiToken`** 时，经网关的 `/devdock/api/*` 被拒（仅 `/devdock/api/v1/health` 豁免）；`/devdock/` 静态页面可加载但数据 API 403；本机 3001 直连在未配置 token 时仍可用。修复：`pnpm sciwork init --yes`（会自动生成并打印一次新 token）或设置 `server.apiToken`/`DEVDOCK_API_TOKEN` 后重启。
- **忘记/更换 token**：`config.yaml` 的 `server.apiToken`（0600，不打印完整值）；`DEVDOCK_API_TOKEN` 会覆盖运行时。更换可删除配置中的值后重新 `init`/编辑配置/改 env；`init --yes` 只在无 env/无现有 token 时生成并**只打印一次**（stderr/server.log/`status` 均不输出；`DEVDOCK_API_TOKEN` 有值时 init 也会写入 0600 配置，留意持久化）。更换后所有已打开 Web 需重新在右上角「API 令牌」填入。
- **`/devdock/` 404 / 白屏 / 资源 404 / 双重前缀**：确认 Web 构建为 v0.7.0+ 且 `apps/web/dist` 最新、重启 `serve`、强刷；`/devdock/` 应返回 `<base href="/devdock/">`、`/devdock/theme-boot.js` 200；直连 3001 应 `<base href="/">`。文档 HTML 中 `/devdock/docs/...`、`/devdock/api/v1/assets/...` 是 server 按网关头加的前缀（直连保持 `/docs/...`、`/api/v1/assets/...`）；若出现 `/devdock/devdock/...` 通常是旧 Web/旧代理缓存，清缓存并确认没有在前面再叠加一次前缀。自定义 `workbenchPath` 后入口随之变化。

### 路由前缀被拒绝（reserved workbench path）

- 错误：`前缀 /devdock 为工作台保留路径（server.workbenchPath）；请改用 /gitea 等前缀`（rc=1；API 400 `ROUTE_PREFIX_RESERVED`，CLI 映射同一中文错误、不回退本地、不写 DB/不发 API）。
- `/devdock`、`/devdock/`、`/devdock/x` 等 workbenchPath 及其子树保留；`/gitea`、`/devdock-extra`、`/`（根/host 路由）允许。自定义 `server.workbenchPath`（如 `/console`）后，`/console` 子树保留而 `/devdock` 可作普通路由。
- `routes list` 非 JSON 会提示「内置工作台：/devdock/（不在路由表）；根 / 为门户；Gitea 等手动 routes add，不会自动创建」；`--json` items 仅用户路由。`routes add --prefix /devdock` 不会出现在路由表里是预期。

### 根门户被根路由覆盖 / 想恢复门户

- 根路径 `/` 仅在**没有匹配根路由**时显示导航门户；如果你创建了 host 限定或 `prefix: /` 的路由，该根路由优先（这是为兼容根路由设计）。要恢复门户，删除该根路由（Web `/routes` 或 `routes remove <name>`）；普通 `/gitea` 等路由不会覆盖门户。
- 门户每次请求读取 registry 实时路由；添加/删除路由后刷新门户即可。门户静态 HTML 无 JS，动态字段已转义；若显示旧内容，强刷浏览器/确认服务在运行。

### Gitea 的 /gitea 502 与 ROOT_URL

- sciwork **不会自动创建 Gitea 路由**；必须手动添加（`routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000 --health-path /api/healthz` 或 Web `/routes`）。先 `curl http://127.0.0.1:3000/` 确认 Gitea 可达、`routes list` 查看健康/lastError。
- Gitea 1.26 在 `ROOT_URL=http://<域名>/gitea/`（带子路径）时 HTTP 路由仍在自身根路径：路由需 **`--strip-prefix`**；健康路径是 upstream 自身 `/api/healthz`，不是 `/gitea/api/healthz`。Gitea 的 `ROOT_URL` 必须与外部访问地址一致（如 `https://example.com/gitea/`），否则登录跳转/Cookie/静态资源/克隆地址异常。
- 502 先查上游是否运行/端口/绑定地址（Gitea 只绑 `127.0.0.1` 时 sciwork 在同机可访问；不同主机/容器需可达地址）；403 可能是 SSRF 策略（Gitea 在公网需加 `security.allowedUpstreamHosts`）；504 可调 `gateway.upstreamTimeoutMs`；`/gitea` 404 检查前缀/是否 `--strip-prefix`/是否只访问了门户路径。
- SSH/克隆：Web 克隆 URL 带 `/gitea` 前缀（如 `https://example.com/gitea/owner/repo.git`）；SSH 地址/端口由 Gitea 自己配置并在防火墙放行，sciwork 只代理 HTTP/WS。

## 索引与搜索

v0.4.0 起文档来源只有 **GitHub / Gitea 文档仓库**：先 `docs add`（需服务在线），由服务端克隆到 `<dataDir>/repos/<name>/<folder>` 并登记 `doc_repos`；没有本地文档目录、没有 `docs.roots`/`docs.watch`、没有文件 watcher。

### 文档没出现 / 搜索不到

1. 先确认仓库已添加、服务在线：

   ```bash
   pnpm sciwork docs list
   curl -s http://127.0.0.1:3001/api/v1/docs/stats | python3 -m json.tool
   ```

   - `docs list` 是否有该仓库？`syncError` 是否非空？`docs stats` 的 `repos:[{name,title,docCount}]` 是否包含、`errors` 是否有该文件？
   - 新 `docs add` 后索引可能尚未完成（看 `indexing`/`lastIndexedAt`）；等待完成或 `pnpm sciwork index`；
   - 文件解析错误常见：YAML 语法（标题冒号未加引号、Tab 缩进）、`category` 非法、`tags` 不是字符串数组/标签重复、文件超过 `maxFileBytes`、符号链接越界、文件位于 `docs.ignore` 或 `.` 开头的路径段；
   - 文件扩展名是否为 `.md`/`.markdown`；`--path` 是否指向包含 Markdown 的文件夹（不是 URL 子目录语义；`docs discover` 可看候选）；

2. 手动重建：

   ```bash
   pnpm sciwork index
   ```

   服务运行时优先走 API（重建 DB 中全部 `doc_repos` 仓库）；服务未运行时本地回退（只读 DB `doc_repos` + 检出目录）；

3. 上游（GitHub/Gitea）已更新但文档没变：v0.4.0 **没有自动同步/没有 watcher**；在本地改 `repos/` 也不会被自动索引。执行 `pnpm sciwork docs sync <name>`（服务端 fetch+reset 后重索引）；如果改了 `docs.ignore`/`maxFileBytes`，重启 `serve` 后 `pnpm sciwork index`；
4. 搜不到但文档存在：搜索命中规则见下：
   - 中文查询词需 **≥3 字** 才走 FTS；两字词走 LIKE，且最多扫描 5000 行（按 `indexed_at DESC, id ASC`）；文档很多时旧文档可能漏召回；
   - 查询按空白分词，每个 token 作为整词子串匹配（不做中文分词）；长句可能因要求连续整词而不命中，建议拆成 2–4 个字的关键词用空格组合；
   - FTS5 运算符（`OR`/`NEAR`/`*`/引号等）不会作为运算符生效，特殊字符被安全处理；
   - 检查是否带了 `category`/`directory`/`tag` 过滤；看响应的 `mode` 是 `fts` 还是 `like`；检查 `total`；
   - 标题/标签/路径命中会计分但 snippet 只展示正文片段，可能看不到高亮——这是预期；
   - 用 `curl -s 'http://127.0.0.1:3001/api/v1/search?q=...' | python3 -m json.tool` 看原始结果；
5. 仓库添加失败/多候选：`pnpm sciwork docs discover <url>` 看候选（path/title/★推荐），再用 `pnpm sciwork docs add <url> --path <folder>`；`REPO_FOLDER_REQUIRED` 会在错误 details 中带候选；`docs add` 省略 `--path` 时只有唯一候选或根 `docs` 优先会自动选；完整错误表见 [导入指南](./docs-import.md#7-错误与排错)；
6. `docs sync` 失败：单个失败保留旧 docs 并在 `docs list` 写 `syncError`；全量同步部分失败 rc=1，但其它仓库成功；修复 git/网络/权限/ref 后 `docs sync <name>` 重试可清除；`docs remove <name>` 可移除整个仓库；
7. 旧 v0.3 的本地文档目录/`docs.roots` 不再被索引：请通过 `docs add` 添加仓库；`docs/sample` 只是示例文件，需作为仓库导入。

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

其他常见原因：Tab 缩进（YAML 只允许空格）；`category` 无法识别（会归 `other`）；`date` 非字符串；文件 >2 MiB；frontmatter 没有以 `---` 开始/结束。修正并在上游更新后执行 `docs sync <name>`（或 `pnpm sciwork index` 若检出目录已更新——但推荐 `docs sync`，不要手工改 `repos/`）。

### 图片不显示

- 图片需放在**所选文档文件夹内**（`<dataDir>/repos/<name>/<folder>` 中的相对路径），用相对路径引用；绝对路径 `/...` 不会被重写；
- 扩展名必须在资源白名单内（`.svg`、`.png` 等）；`realpath` 后必须仍在仓库检出文件夹内；越界时 `src` 被移除；
- 直接访问 `http://127.0.0.1:3001/api/v1/assets/<name>/...` 看响应（中文文件名按段 URL 编码；`<name>` 是 `docs list` 中的仓库 name）；若配置了 `server.apiToken`，直接访问需加 `-H 'x-api-token: <token>'`；
- **若配置了 `server.apiToken`**：Web 控制台会自动带 token 获取文档图片（fetch → blob URL 渲染），因此正常浏览时图片应能显示；外部客户端（curl/脚本/其它站点直接嵌入）访问 assets 需要带 token；
- 文档内的**非图片资源链接**（如 PDF、音视频）在启用 apiToken 时直接点击可能因浏览器导航无法带自定义头而返回 401，属于当前已知限制；
- SVG 若自行添加脚本/外部资源，会被 `sandbox` CSP 拦截（安全设计）。

### 数据库锁 / SQLITE_BUSY

- v0.4.0 没有 watcher；但 server 的 `docs sync/add/remove`、API `index` 与手工 CLI `index`/`routes`（离线回退）仍可能并发写 DB。WAL + `busy_timeout=5000` 下一般会自动重试；仍报错时：

  ```bash
  pnpm sciwork serve --stop        # 停止 server 与正在进行的同步/索引
  pnpm sciwork index               # 单进程重建（本地回退读取 doc_repos）
  pnpm sciwork serve --daemon
  ```

- `docs` 子命令必须服务在线，不会与 CLI 本地回退并发；`routes`/`index` 离线回退时才直连 DB；
- 不要手工删除运行中的 `devdock.db-wal`/`-shm`；要重置请先停进程（见 [重置与清理](#重置与清理)）；
- `indexed`/`unchanged`/`errors` 数字与 `GET /api/v1/docs/stats` 可核对索引结果。

## 配置与启动

### 启动报配置错误（`CONFIG_INVALID` / `CONFIG_NOT_FOUND`）

- 配置文件不存在：`~/.config/devdock/config.yaml` 或 `--config`/`DEVDOCK_CONFIG` 指向的路径错误；先 `pnpm sciwork init`；
- YAML 语法错误：错误信息会给行/列，检查缩进（只用空格）、冒号后空格、引号；标题里含 `: ` 要加引号；
- 字段校验失败：错误 `details.issues` 会列出字段路径，如 `server.port`、`server.gatewayPort`、`docs.maxFileBytes`；对照 [配置参考](./configuration.md)；
- **未知字段**：schema 是 strict 的，拼错的键会被拒绝；旧版遗留的 `gitea`/`runner`、`docs.roots`/`docs.watch` 会被自动忽略（会提示）；其它未知顶层键仍报错；
- 常见规则：端口冲突（`server.port === gatewayPort`）；非回环 `server.host` 未配 `apiToken`；`server.workbenchPath` 非根/以 `/` 开头/无尾斜杠/无 `..`/`?`/`#`；`docs.ignore` 最多 100 条；`docs.maxFileBytes` 范围 1024–52428800；
- 错误提示 `DEVDOCK_WORKBENCH_PATH` 非法：它必须非根、以 `/` 开头、无尾斜杠、无 `..`/`?`/`#`；修正后重试（不会写文件）。
- 环境变量覆盖后无效：`DEVDOCK_HOST`/`DEVDOCK_PORT` 等覆盖后也会重新校验；检查是否残留了环境变量；`DEVDOCK_GITEA_*` / `DEVDOCK_COMPOSE_PROJECT` 已无效，删除即可；
- 修好后：前台 `pnpm sciwork serve` 可看到清晰的启动错误；`DEVDOCK_DEBUG=1` 可看堆栈；`pnpm sciwork doctor` 可做自检。

### `serve` 启动失败 / `--stop` 无效

- 端口被占用（见 [端口冲突](#端口冲突)）；
- `serve --daemon` 已在运行：会提示并成功返回；重复启动不会起第二个进程；`--daemon` 与 `--stop` 不能同时使用（用法错 2）；
- **首次启动很慢 / `serve --daemon` 报「等待 server 健康检查超时」**：daemon/`init` 的健康等待默认 **120 秒**（可用 `DEVDOCK_SERVE_TIMEOUT_MS` 调整，1000–600000 毫秒，如 `180000`）。在 WSL 的 `/mnt/c`（9p 文件系统）上、尤其同时构建/测试时，`tsx` 源码入口冷启动可能到 30–45 秒（`dist` 入口更快；首次索引另计）；重命令冷启动也可能 5–13 秒（`routes` 本地回退约 5 秒、`index` 本地约 12 秒，含 tsx/依赖加载）——这是加载慢不是 hang，`--help`/`--version` 在 dist 下约 0.25 秒。仍超时时先看 `~/.devdock/logs/server.log` 与进程是否仍在启动，稍候重试；可先 `pnpm --filter @devdock/server build` 再以 `DEVDOCK_SERVER_MODE=dist pnpm sciwork serve --daemon` 启动，或把仓库移到 WSL 原生文件系统（如 `~/devdock`）。超时后 CLI 会终止启动中的进程并打印脱敏的日志尾部；
- pid 文件过期：`cat ~/.devdock/devdock.pid` 查看进程；确认是 sciwork 的 server 进程后再 `kill <pid>`；`serve --stop` 会清理过期 pid；不要盲杀 PID 被复用的进程；
- `serve --stop` 只停由 pid 文件管理的 server，不影响数据与配置；旧 v0.2 的 `down` 命令已移除——Docker 容器请自行管理；
- 日志文件不存在：前台运行不会写文件；`DEVDOCK_LOG_FILE` 会写到指定文件；daemon 模式写 `<dataDir>/logs/server.log`。

### 端口/地址相关

- `server.host` / `gatewayHost` 默认都是 `127.0.0.1`；`0.0.0.0` 会监听所有网卡，注意同时配置 `apiToken`；
- 控制台 URL 与网关 URL 由配置推导；启用 TLS 后请手动把 `http://` 改为 `https://`（`status`/日志里的 URL 可能仍显示 http，属于已知限制）；
- `server.port` 改了但 `sciwork status` 看不到服务：`status` 按配置中的 host/port 查询；如果服务是用临时 env 覆盖端口启动的，`status` 未必知道该端口——用 `DEVDOCK_PORT=... pnpm sciwork status` 或在配置里固定。

## 从 v0.6 升级 / 网关工作台

- **仅新配置用新默认**：控制 `127.0.0.1:3001`、网关 `0.0.0.0:80`、`workbenchPath: /devdock`。已有配置显式 `gatewayHost`/`gatewayPort` 保留（旧 `127.0.0.1:8080` 不会强制改）；`open`/`status` 按实际配置生成 URL（如 `http://localhost:8080/devdock/`）。想用 80/0.0.0.0 可编辑配置或重新 `init`。
- **新增 `server.workbenchPath`**（默认 `/devdock`；env `DEVDOCK_WORKBENCH_PATH`）。根 `/` 在无根路由时为导航门户；`/devdock/` 为内置工作台；路由不能占用 workbenchPath 子树（`ROUTE_PREFIX_RESERVED`；`/` 与 `/devdock-extra` 允许）。旧配置没有该字段时自动用默认 `/devdock`。
- **API 令牌**：旧配置可能无 `apiToken` → 经网关 `/devdock/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`（本机 3001 直连仍可用）；重跑 `pnpm sciwork init --yes` 会自动生成并打印一次，或配置 `server.apiToken`/`DEVDOCK_API_TOKEN`。已有 token 保留；`init --yes` 在无 env/无现有值时才生成；`DEVDOCK_API_TOKEN` 有值时 init 也会写入 0600 配置（运行时 env 仍覆盖）。
- **`open` 默认打开工作台**（不再默认 3001）；`status` 新增 `gateway.portalUrl/workbenchUrl` 与 `apiTokenConfigured`；`doctor` 新增 API 令牌检查（未配置 warn，不改 ok/退出码）。
- **除内置工作台/门户（不在路由表）外不会自动创建任何用户路由**；Gitea 等需手动 `routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 或 Web `/routes`；`ROOT_URL` 要与外部地址一致。
- **旧 Web 构建**：v0.7.0 的 `<base href>`/相对资源/文档链接前缀由新 server+web 配合；升级后务必重建 Web 并重启 `serve`（旧 dist 可能导致 `/devdock/` 资源 404/双重前缀）。无 DB 迁移；旧直连 `127.0.0.1:3001` 仍可用。

## 从 v0.3 升级 / v0.4 文档仓库化

- 旧 v0.3 的本地文档目录、`docs.roots`、`docs.watch`、`source.json`、`docs add --name/--no-index`、`docs sync` 本地 git 逻辑、`index --watch` 均已移除；`docs.roots`/`docs.watch` 会被自动忽略并在 `init --yes` 重写后移除；旧本地文档不会再被索引；
- **旧 sidecar 不自动注册**：DB migration v2 只新增 `doc_repos`；旧 `repos/<rootName>.source.json` 不再使用，旧 v0.3 CLI 导入的仓库不会自动变成卡片，需用 `docs add` 或 Web「添加仓库」重新添加；旧本地 roots 的文档索引不迁移；
- 文档来源改为 GitHub/Gitea 仓库：先 `pnpm sciwork serve --daemon`，再 `docs discover <url>` / `docs add <url> --path <folder>`（或 Web「添加仓库」）；
- `index --watch` 报 unknown option（rc=1）；用 `docs sync [name]` 更新仓库内容，`pnpm sciwork index` 重建 DB 索引；
- 旧 `docs add --name` 改为服务端自动命名（`docs list` 查看）；`--no-index` 移除（`docs add` 自动索引）；`--path` 现在是仓库内文件夹；
- 旧 `docs sync` 依赖 `<dataDir>/repos/<rootName>.source.json`；v0.4.0 无 source.json/sidecar，来源在 DB `doc_repos`；旧 `docs.roots` 配置不会自动转成仓库（需重新 `docs add`）；
- 旧 `docs/sample` 等本地文件只是示例，需推到 GitHub/Gitea 后用 `docs add` 导入；示例：`pnpm sciwork docs add https://github.com/chongze-han/sciwork --path docs/sample`（或你的 Gitea 仓库）；
- **升级后索引为空**：这是预期——旧本地 roots/旧 sidecar 不迁移；运行 `docs list` 看是否为空，通过 Web「添加仓库」或 `docs discover` + `docs add --path <folder>` 添加；`status` 的 `docs.repos` 应出现新卡片；
- DB 的 `docs`/`docs_fts`/`proxy_routes` 表兼容；新增 `doc_repos` 表由迁移自动创建。

## 从 v0.2 升级 / Docker 移除

- 旧命令 `up` / `down` / `restart` / `logs` 报 unknown command（rc=1）：v0.3.0 已移除 Docker/Gitea/runner 编排；请自行部署 Gitea 等，用 `routes add` 接入、`docs add` 导入；
- `open gitea` 报用法错（rc=2）：改用 `open`（仅 web）；Gitea 用其自己的地址/网关路由访问；
- 旧配置中的 `gitea` / `runner` 段：加载时自动忽略；`pnpm sciwork init --yes` 会提示并重写移除；旧管理员密码/runner token/Postgres 密码不残留；其它未知键仍报错；
- `DEVDOCK_GITEA_*`、`DEVDOCK_COMPOSE_PROJECT` 等无效；`<dataDir>/compose/`、`runner-config.yaml` 不再被读取，旧 Docker 容器/卷/数据不会自动删除/清理；
- 旧 Web `/services` 页面与 `/api/v1/docker/*` 不再存在，浏览器访问相关路径会 404 / SPA 回退；
- 迁移后 `server`（apiToken/tls/cors/logLevel）、`gateway`、`security`、`docs.ignore`/`maxFileBytes` 保留；旧本地文档需按 v0.4 方式重新导入。

## Docker 部署（可选，v0.8.0）

> 完整说明以 [`dockers/README.md`](../../dockers/README.md) 与 [README Docker 章节](../../README.md#docker-部署推荐--可选v080) 为准。Node/CLI 部署不需要 Docker；Docker 部署是可选方案，不自动创建任何用户路由、不含 act_runner。

```bash
pnpm run deploy-docker.mjs init    # .env / 目录 / 0600 config / 32 字符 token（只打印一次）
pnpm run deploy-docker.mjs up      # docker compose -f dockers/compose.yaml --env-file dockers/.env up -d --build；等健康
pnpm run deploy-docker.mjs ps     # 也可 logs [service] / restart / down / help
# 默认动作 up；首次先 init。数据：dockers/config/sciwork.yaml、dockers/data/{sciwork,gitea}
```

### 常见问题

- **`up` 失败 / 端口冲突**：确认 Docker + Compose 可用、在仓库根执行、`dockers/.env` 存在；`docker compose -f dockers/compose.yaml --env-file dockers/.env ps`、`logs` 查看。默认宿主端口：sciwork 网关 80、控制 `127.0.0.1:3001`、Gitea HTTP `127.0.0.1:3000`、SSH `127.0.0.1:2223`；旧 `docker run` Gitea 常占 3000/2223，先停旧容器释放；改 `.env` 的 `SCIWORK_CONTROL_PORT`/`GITEA_HTTP_PORT`/`GITEA_SSH_PORT`（80 端口/权限见 [80 端口 / 域名 / 防火墙](#80-端口--域名--防火墙)）。
- **Gitea 是裸页/无样式/资源 404/登录无功能**：几乎都是 `ROOT_URL` 没有 `/gitea/` 或 `SCIWORK_PUBLIC_URL` 与实际访问不一致。compose 已设 `ROOT_URL=${SCIWORK_PUBLIC_URL}/gitea/`、`DOMAIN`/`SSH_DOMAIN=${SCIWORK_PUBLIC_HOST}`；把 `.env` 的 `SCIWORK_PUBLIC_URL`/`SCIWORK_PUBLIC_HOST` 改成实际地址（默认 `http://47.95.1.184`/`47.95.1.184`；域名 `https://henize.icu`/`henize.icu`），重新 `up`/重建 Gitea 容器，并访问 `http://<Public>/gitea/`（不是裸 `/`）。
- **`/gitea/` 502 / 404 / 门户没有 Gitea 卡片**：**不会自动创建路由**。手动加：`DEVDOCK_CONFIG=dockers/config/sciwork.yaml pnpm sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://gitea:3000 --health-path /api/healthz`（或 Web `/devdock/routes`，upstream `http://gitea:3000`；compose 内服务名 `gitea`）。Gitea 1.26 在 ROOT_URL 带子路径时 HTTP 路由在自身根路径，需 `--strip-prefix`；健康路径是 `/api/healthz`（不是 `/gitea/api/healthz`）。添加后门户出现 gitea。
- **首次安装 Gitea**：先加 `/gitea` 路由，再访问 `http://<Public>/gitea/` 完成安装向导；数据库选 SQLite，数据在容器 `/data` → `dockers/data/gitea`；不需要按旧 `docker run` 手改 ROOT_URL。
- **SSH 克隆失败**：默认 SSH 只绑 `127.0.0.1:2223`；外部克隆需在 `.env` 设 `GITEA_SSH_BIND=0.0.0.0` 并放行防火墙，同时让 Gitea 的 SSH 域名/端口与实际一致；sciwork 只代理 HTTP/WS，不代理 git SSH。Web 克隆 URL 会带 `/gitea` 前缀（来自 ROOT_URL）。
- **域名 / HTTPS 打不开**：`henize.icu` 根域名当前无 A/AAAA、`www.henize.icu` → `47.95.1.184` 被阿里云 ICP 403 拦截；**Compose 不解决 DNS/ICP**。在解析+备案+反代/证书可用前，先用 `http://47.95.1.184` 或本机地址；就绪后再改 `SCIWORK_PUBLIC_URL=https://henize.icu` 并重建 Gitea 容器。
- **从旧 `docker run` Gitea 迁移**：停旧容器释放 3000/2223 → 备份并把旧容器 `/data`（或卷）复制到 `dockers/data/gitea` → `chown -R 1000:1000 dockers/data/gitea` → `pnpm run deploy-docker.mjs up`。不要直接覆盖已有数据；旧外部卷保留作回滚。完整步骤见 [`dockers/README.md`](../../dockers/README.md)。
- **日志/停止/数据**：`logs gitea|sciwork`、`ps`、`restart`；`down` 停止并移除容器（**不加 `-v`**，保留 `dockers/data` 数据与配置）；脚本不提供 `--volumes` 清数据（要清请自行确认目录后处理）；sciwork 数据 `dockers/data/sciwork`、Gitea 数据 `dockers/data/gitea`、配置 `dockers/config/sciwork.yaml`。

## 日志位置与采集

| 日志                                 | 位置 / 命令                                                                             |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| 服务端（控制 API + 网关）daemon 模式 | `<dataDir>/logs/server.log`（pino JSON 行）；`serve --daemon` 重定向 stdout/stderr 到此 |
| 服务端前台                           | 终端 stdout（pino JSON）；`DEVDOCK_LOG_FILE` 可写文件（设置后不再写 stdout）            |
| 开发模式 `dev:server`                | 终端；`pnpm dev:server` 的 tsx watch 输出                                               |
| CLI 错误                             | stderr；`DEVDOCK_DEBUG=1` 显示堆栈；`--json` 时 stdout 仅 JSON                          |
| 浏览器                               | DevTools Console / Network（CORS、401/403、静态资源/theme-boot 404）                    |

> 服务启动失败（env/config 非法、端口占用等）会以非 0 退出；`stderr` 输出 `[sciwork] 启动失败: ...`。env 校验失败发生在 logger 创建之前，因此此时没有 pino 日志行，只有 stderr 文本；配置错误发生在 logger 之后时还会出现 pino `fatal` 行。`DEVDOCK_LOG_FILE` 设置后只写该文件、不再写 stdout；daemon 模式 stdout/stderr 重定向到 `<dataDir>/logs/server.log`。SIGINT/SIGTERM 会优雅关闭并退出 0。

按请求追踪：

```bash
grep 'debug-1' ~/.devdock/logs/server.log | tail -20
# pino JSON 每条日志含 requestId/method/path/status/durationMs；
# 响应头 x-request-id 与 error.requestId 可用于对齐客户端与网关/上游日志
```

调高日志级别：

```bash
DEVDOCK_LOG_LEVEL=debug pnpm sciwork serve
# 或改配置 server.logLevel: debug 后重启
```

日志可能包含路径、主机名、状态码与错误信息，不包含 API token/密码；仍建议不要把完整日志直接贴到公开 Issue（可能含内网地址/路径），必要时脱敏。日志文件不会自动轮转，长期运行请自行 logrotate/清理。

## 重置与清理

```bash
# 1) 停止服务（只停 server）
pnpm sciwork serve --stop

# 2) 清理数据目录（DB、日志、pid、repos/ 检出目录）
rm -rf ~/.devdock

# 3) 清理配置（含 API token 等）
rm -f ~/.config/devdock/config.yaml
```

其他重置场景：

- **只重建索引**：`pnpm sciwork index`（API 优先）即可，不需要删 DB；若确实删除 `~/.devdock/devdock.db*`，`doc_repos` 登记与路由表也会清空，需要重新 `docs add` 仓库并重建路由（`repos/` 检出目录不会自动重新登记）；
- **只清路由**：Web `/routes` 逐条删除，或 `curl -X DELETE http://127.0.0.1:3001/api/v1/proxy/routes/<id>`（有 token 时加头）；直接删 DB 需停服务；
- **文档仓库**：用 `pnpm sciwork docs remove <name>`（或 Web 仓库详情）删除索引、错误、检出目录与 `doc_repos` 登记；`docs remove` 不改配置、无交互确认，删除前先 `docs list --json` 确认并备份上游；不要只手工删 `repos/` 目录而保留登记（`docs list` 会显示缺失/`REPO_DIR_MISSING`）；
- **旧 Docker 资源**：v0.2.x 的 Gitea/runner/Postgres 容器、卷与 compose 文件不由当前 sciwork 管理；用 `docker ps`/`docker volume ls` 自行确认后处理（例如旧 `devdock_gitea_data`、`devdock_runner_data`、`devdock_postgres_data`，或 `devdock-e2e*`）；不要误删 `local-workbench-*`；不要运行 `docker system prune -a --volumes` 这类全局命令；
- **e2e / 临时环境**：使用独立 `HOME`、独立数据目录/配置与不同端口（如 13401/18480）；清理时只针对该配置/目录/端口；
- 删除前务必确认路径与卷名，`rm -rf` 不可恢复。

## 仍无法解决？

收集以下信息（**先脱敏**：去掉 token、内网主机名、真实路径与文档内容）：

1. `pnpm sciwork doctor` / `pnpm sciwork status --json` 输出；
2. `node -v`、`pnpm -v`、`git --version`、OS/WSL 版本；
3. 相关配置片段（去掉 `apiToken` 等）；
4. 失败请求的 `curl -i` 输出（含 `x-request-id` 与响应体）及 `~/.devdock/logs/server.log` 中相同 requestId 的日志；
5. 复现步骤与期望/实际行为。

提交 Issue 前请检查模板/仓库说明（如可用）；不要把 `config.yaml` 整份上传，也不要上传未脱敏的日志。

## 相关阅读

- [安装与快速开始](./installation.md)
- [配置参考](./configuration.md)
- [反向代理与路由](./proxy.md)
- [文档库、索引与搜索](./search.md)
- [GitHub / Gitea 文档导入](./docs-import.md)
- [安全边界](./security.md)
- [README](../../README.md)
