# 安全边界

> 适用于 sciwork **0.10.x**。相关：[README](../../README.md) · [配置参考](./configuration.md) · [反向代理](./proxy.md) · [故障排查](./troubleshooting.md) · [README MCP 章节](../../README.md#mcp-服务)。

sciwork 是一个**单用户、本地优先、也可直接服务器部署**的文档与代理工具，不是面向公网的多租户平台。**v0.10.0 为当前单应用、无 CLI 版本**：所有配置/数据/协议/浏览器标识统一为 sciwork（`SCIWORK_*`、`~/.config/sciwork`、`~/.sciwork`、`sciwork.db`、`/sciwork`、`x-sciwork-workbench-path`、`sciwork.apiToken`/`sciwork.theme`、`sciwork-server`）；**旧前缀/旧默认路径/旧文件名不再读取、不自动迁移**，升级见 [README 迁移](../../README.md#从-v09x-升级到-v0100破坏性标识统一)；该标识迁移本身 schema 不变。**当前工作区（0.10.0 同版本内）包含仓库分类/标签改造**（schema v3 自动迁移不可回滚，升级前备份 DB；旧文档分类移除、仓库分类字典与按仓库标签），迁移见 [README 仓库分类/标签迁移](../../README.md#从-v0100仓库分类标签改造前升级)。v0.9.1 根 Dockerfile 单应用与 v0.9.0 单应用重构为历史基线；MCP（`/mcp`）与 HTTP 管理 API 复用同一 `server.apiToken` 与同一组 feature services。v0.7.0 起新配置默认网关 `0.0.0.0:80`（对网络可见）、控制 API/Web/MCP 仍只监听 `127.0.0.1:3001`（仅本机）；已有配置的显式值保留。

## 1. 默认信任模型

默认假设：

- 运行在你自己控制的机器/服务器上；能访问控制端或持有 `apiToken` 的人是可信的；服务器由你负责 systemd/防火墙/系统补丁/备份。
- 控制 API/Web/MCP 直连默认仅 `127.0.0.1:3001`；**网关默认 `0.0.0.0:80`**（服务器可直接部署、对网络可见）；迁移后的配置中显式 `gatewayHost`/`gatewayPort` 等字段仍按配置生效（旧配置/旧默认路径需先按 v0.10.0 迁移步骤迁移与改名）。
- **网关上的用户路由（Gitea、应用等）没有 sciwork 认证**：能访问网关端口并匹配路由的人即可访问；由各服务自身认证负责。工作台 API 与 `/mcp` 由 `apiToken` 保护；根 `/` 门户公开但只展示服务名称/前缀/host/健康摘要（不展示 upstream URL）。
- 数据/配置/检出副本受操作系统文件权限保护；只信任你导入的仓库、文档内容与配置的 upstream URL。

**默认不假设**：多用户隔离、不可信租户、公网级防护、不可信的网关 upstream/用户路由、不可信 Git 仓库/文档内容、对 Docker 主机或外部 Gitea 管理员凭据的保护。旧 v0.3.0 起 CLI 不再编排/管理 Docker；v0.9.1 的 Docker 仅可选的根 Dockerfile 单应用（无其它服务容器/旧多容器部署），由部署者管理。

## 2. 控制 API / Web / MCP 的访问控制

### 2.1 API token（`server.apiToken`）

- `node scripts/init-config.mjs` 首次生成 **24 随机字节 base64url（32 字符）** token，写入 0600 配置的 `server.apiToken`；**仅本次 stdout 打印一次**；不写日志/错误/HTML；已有 token 默认不覆盖/不重印；`--force` 轮换（旧 token 失效）；`SCIWORK_API_TOKEN` 可运行时覆盖（不写回配置）；也可在 `init-config` 新建/补写/`--force` 时指定新 token（不回显；已有 token 未 `--force` 不覆盖）；`status`/doctor 类 CLI 已删除，不再有相关输出。
- **配置了 token 后**：除 `GET /api/v1/health` 外所有管理 API（含 `/api/v1/docs/*`、`/api/v1/search`、`/api/v1/assets/*`、`/api/v1/docs/repos*`、`/api/v1/proxy/*`、经网关的 `/sciwork/api/*`）与 MCP `/mcp` 都需 `x-api-token: <token>` 或 `Authorization: Bearer <token>`；**本机回环也一样**；缺失 `401 UNAUTHORIZED`，错误 `403 FORBIDDEN`；常量时间比较；token 不写日志/错误。
- **未配置 token**：控制端 `localOnlyGuard` 只接受回环来源（`127.0.0.1`、`::1`、`::ffff:127.0.0.1`；远程 `403 FORBIDDEN`），`/api/v1/health` 始终免鉴权；**经网关的 `/sciwork/api/*` 由网关直接拦截为 403 `WORKBENCH_TOKEN_REQUIRED`**（仅 `/sciwork/api/v1/health` 豁免；否则网关转发会被控制端视为回环而放行）；本机 3001 直连在未配置时仍可用；**MCP `/mcp` 未配置 token 时仅本机回环允许，远程 403（JSON-RPC -32003）**。
- 非回环 `server.host`（如 `0.0.0.0`/局域网 IP）在配置 schema 中**强制要求** `apiToken`（`init-config` 自动生成）；`server.tls` 不替代 token。
- Web 把 token 存在浏览器 `localStorage['sciwork.apiToken']`（v0.10.0 起旧浏览器键不再读取，升级后需重新填入）；请求自动附带；文档图片用带 token 的 fetch→blob；**共享浏览器使用后清除**。非图片文档附件（PDF/音视频等）直接浏览器导航可能因无法带 `x-api-token` 而 401（已知限制；可用 API/带 token 的客户端取）。
- **MCP 客户端配置**（如 JSON 中的 `url` + `Authorization: Bearer <token>`）包含敏感 token：不要提交仓库、贴日志或截图；轮换用 `init-config --force` 或编辑配置后重启，并更新所有客户端。
- Swagger UI `/api/docs` 页面不在 `/api/v1` guard 内、可打开；调用 API 仍需 token（本地无 token 时按回环来源判断）。`/api/docs/json` 同。

### 2.2 MCP（`/mcp`）安全属性

- 端点：`http://<host>/mcp`（**仅网关** :80；本机 `http://localhost/mcp`；**控制端 3001 无 `/mcp`**）；**Streamable HTTP，无状态、JSON 响应模式**（官方 `@modelcontextprotocol/sdk` 1.32.3；每次 POST 独立 Server/transport；无 session、非 SSE）；支持 `initialize`、`notifications/initialized`、`tools/list`、`tools/call`、`ping`；独立 JSON body 解析（≤1 MiB），不经过/不干扰普通代理转发。
- 鉴权：复用 `server.apiToken`；`Authorization: Bearer <token>` 或 `x-api-token: <token>` 等价；**配置 token 时缺失/错误 → HTTP 401 + JSON-RPC error（-32001），回环也一样**；**未配置 token 时回环允许、远程 → HTTP 403 + JSON-RPC error（-32003）**；常量时间比较（SHA-256 digest + timingSafeEqual）；非 POST → 405（-32000）。**注意：未配置 token 且经同机反向代理时，远端请求对网关呈现为回环——对外必须配置 token。**
- **31 个工具**覆盖文档/搜索、文档仓库、仓库分类与标签（14 个）、代理路由、系统状态（见 [README 31 工具](../../README.md#31-个工具精确名称)）；**与 HTTP API 共用同一组 `DocsService`/`ReposService`/`ProxyService` 等 service 实例**（同一 DB/仓库管理器/索引器/registry），不经过内部 HTTP；权限边界与 HTTP 管理 API 相同——没有额外授权，能带 token 调用 MCP 就等于能调用 HTTP 管理 API；`create/update_proxy_route` 同样受 SSRF/保留前缀校验（`/sciwork`、`/mcp`），分类/标签工具同样受 zod/限制/软删规则校验。
- 错误：工具失败以结果 `isError: true` 返回（不抛未处理异常）；协议/鉴权错误返回 JSON 错误信封；**不泄漏堆栈、token、内部路径**；MCP 请求不写 token 到日志。`/mcp`/`/mcp/*` 为保留前缀，用户路由不可占用（`ROUTE_PREFIX_RESERVED`）；`/mcp` 不在门户/路由表中。
- 工具本身是管理操作：`add_doc_repo`/`sync_doc_repo`/`remove_doc_repo`/`reindex_docs`、仓库分类/标签创建/更新/删除/恢复/赋值/导入、`create/update/delete_proxy_route` 会真实改 DB/仓库/registry；只把 MCP 端点/token 给可信客户端。

### 2.3 CORS 与安全头

- CORS 只对 `server.corsOrigins`（默认 `http://localhost:5173`、`http://127.0.0.1:5173`）返回 `Access-Control-Allow-Origin`；允许头 `content-type`、`x-api-token`、`authorization`、`x-request-id`；暴露 `x-request-id`；`credentials: false`；`maxAge: 600`。
- helmet：CSP `default-src 'self'`（脚本/样式 `'unsafe-inline'` 为 SPA/KaTeX/图片 blob、data 等必要放宽）、`object-src 'none'`、`frame-ancestors 'none'`、`base-uri 'self'`、`form-action 'self'`、`upgradeInsecureRequests: null`；`crossOriginEmbedderPolicy: false`；HSTS 仅在 TLS 时；CSP 不是 XSS 主防线（Markdown 服务端清洗为主）；Swagger UI 的 CSP 按 `@fastify/swagger-ui` 处理。
- 网关门户/工作台静态资源也有安全头/无缓存/HEAD（门户）；工作台 HTML 由 server 注入 base 时转义；门户动态字段 HTML 转义；不展示 upstream URL。

## 3. 文档、Markdown 与资源安全

- **Markdown**：markdown-it + sanitize-html 严格白名单；原始 HTML `<script>`/`<iframe>`/事件属性等被清洗；外链 `rel="noopener noreferrer"` + `target="_blank"`；标题锚点/任务列表/表格/代码高亮/KaTeX 输出经安全流程；SVG 等资源以沙箱 CSP 返回。
- **数学公式（v0.5.0）**：`$...$`/`$$...$$` 由 sciwork 自己解析、KaTeX 0.16.47 渲染为 HTML+MathML；_**原始 HTML `<math>` 仍被清洗**_；KaTeX 输出在 sanitize 之后用随机占位符注入，用户不能借公式绕过白名单；`trust:false`（`\href`/`\url`/`\htmlStyle`/`\htmlId` 等不生效）、`strict:'ignore'`、`throwOnError:false`、`maxExpand:1000`、`maxSize:20`；`\text{<script>...}` 等被转义；KaTeX CSS/字体由 Vite 本地打包、同源提供（无 CDN）；数学 TeX 源进搜索/摘要；不支持 `\(...\)`/`\[...\]`。
- **文档资源**：`/api/v1/assets/*` 仅允许已导入仓库 docs 根内、扩展名白名单（图片/PDF/音视频/字体/txt/csv/json 等）的普通文件；`realpath` 越界校验、拒绝 symlink 逃逸；需要 token（图片由 Web 带 token fetch→blob）。
- **文档仓库**：`doc_repos` 是唯一来源；服务端 git sparse clone 到 `<dataDir>/repos/<name>/<folder>`；仅校验 URL/路径安全，不执行仓库脚本/不构建上游代码；导入是显式出站访问（不受网关 SSRF 白名单限制）；私有仓库凭据用系统 git credential helper/SSH，勿写入 URL/日志/仓库。
- **frontmatter 与标签**：前端只解析 `title`/`tags`/`date`/`description`，`category` 被忽略；标签只来自 Markdown frontmatter `tags`，在索引时按所属仓库 `repo_tags` 字典解析（未定义默认忽略，`autoRegisterTags` 开启时自动登记），删除为软删墓碑需显式恢复；**不提供修改文档标签归属的 API**；`taxonomy_events` 仅记录分类/标签/仓库生命周期审计，不是通用安全审计日志。
- **文档 ID/路径**：`<repo>/<相对路径>`；路由 wildcard 做 URL 解码/规范化；`..`/越界/非法扩展名拒绝；`index_errors` 只记录安全摘要（不泄漏绝对路径/堆栈给未授权客户端）。

## 4. 网关安全

### 4.1 用户路由没有 sciwork 认证（默认对网络可见）

- 新配置（v0.7.0 起默认，v0.10.x 沿用）网关默认 `0.0.0.0:80`；任何能访问网关端口并匹配用户路由的人都能使用（包括你挂的 Gitea/内部服务）。只想本机使用请 `gatewayHost: 127.0.0.1`（并自选端口）；服务器请用防火墙/安全组、TLS、前置认证。
- **内置工作台 API/`/mcp` 有 token**（见 §2）；工作台静态/根门户本身无认证；`/sciwork`、`/mcp` 为保留前缀；根路由可覆盖门户（由你配置）。Gitea 登录/授权/2FA、SSH 访问控制由 Gitea 自身负责。
- 对公网建议 Caddy/Nginx 在 443 终止 TLS → 网关（或 `server.tls`）；控制 API 3001 不直接暴露；仅放行必需端口；不要在网关后挂无认证的敏感内部服务。

### 4.2 SSRF、转发与限制

- SSRF：默认仅本机/内网/`localhost`/`*.localhost`；拒绝公网、链路本地（云元数据 `169.254.169.254`）、CGNAT、`0.0.0.0`、组播等；`security.allowedUpstreamHosts` 可显式追加精确主机/`*.suffix`/IP/CIDR（命中即放行并跳过 DNS 结果校验——显式信任，注意 DNS 重绑定）；创建/更新与每次连接/探测前校验；非白名单解析全部 A/AAAA 都须允许；端口不参与策略；探针不跟随重定向。
- 请求头：剥离逐跳头；`X-Forwarded-*` 明确边界；自定义头不能覆盖保留头；`x-request-id` 校验；请求体上限 `gateway.maxBodyBytes`（默认 10MiB，413）；超时 `upstreamTimeoutMs`；错误不泄露堆栈/内部细节；WS 与 HTTP 同一套策略，`permessage-deflate` 不协商；SSE 不缓冲。
- 边界：不是通用出口防火墙；upstream 自身发起的请求不由网关策略覆盖；文档仓库导入/MCP 仓库工具是显式 git 出站（不受 SSRF 白名单限制）；不要把 API/MCP/仓库导入暴露给不可信输入。

### 4.3 可选 Docker 部署（根 Dockerfile 单应用，v0.9.1 引入；v0.10.0 沿用）

- Docker 是**可选**的根 `Dockerfile` 单应用镜像（`docker build -t sciwork:local .`）：只运行 sciwork（文档库/搜索/工作台/网关/MCP/代理）；**不包含其它服务容器、多容器部署或部署脚本**；主推方式一 Node/systemd。Gitea 等由你自行运行，sciwork 通过手动 `/gitea` 路由接入（不自动创建）。
- **挂载与权限**：宿主 `<config-dir>:/config`（容器内 `/config/sciwork.yaml`，`SCIWORK_CONFIG`，0600、含 `server.apiToken`）与 `<data-dir>:/data`（`sciwork.db`、`repos/`）；权限/属主/备份由部署者负责，不要提交/外传或放进公开备份；`docker inspect`/`docker cp` 可能暴露 token；备份加密。可把 config 目录以只读方式挂载（启动时只读即可），data 目录必须可写。
- **暴露面**：容器内以 root 运行（可绑定 80/读写挂载）；只把网关 `80` 暴露给所需网络；控制端 `-p 127.0.0.1:3001:3001` 仅宿主回环，**不要**映射到 `0.0.0.0`，也不要暴露 Docker socket。工作台 API（`/sciwork/api/*`，health 豁免）与 `/mcp` 由 `server.apiToken` 保护；`/sciwork`、`/mcp` 保留前缀；**用户路由（Gitea 等）无 sciwork 认证**，由外部服务自身认证 + 防火墙/TLS/前置认证；门户公开信息同方式一（不显示 upstream URL）。
- **Gitea/外部服务**：Gitea 不在本镜像/本仓库中运行；upstream 必须是**容器内可达的 Gitea 地址**（Gitea 在宿主机可用 `http://host.docker.internal:3000`，Linux 可加 `--add-host=host.docker.internal:host-gateway`；或宿主机内网 IP/其它地址）；Gitea `ROOT_URL`/登录/SSH/管理员凭据/SSH 端口与防火墙由 Gitea 自行负责；带子路径时 sciwork 路由用 `stripPrefix: true`、健康 `/api/healthz`；手动 `/gitea` 用 Web 或 curl。
- **HTTPS/域名**：建议 Caddy/Nginx 在 443 终止 TLS 后反代到宿主 80（`/mcp`、`/sciwork`、`/gitea` 路径与 `Authorization`/`x-api-token` 头透传），或自行在前端终止；DNS/ICP 备案/证书由部署者解决。镜像/基础镜像/系统包/tag 的更新与漏洞巡检由部署者负责；不要挂载 Docker socket；容器内以 root 运行是默认行为（非 root 运行需自行调整端口/挂载权限）。
- **验证（v0.9.1 历史基线，已通过）**：根 Dockerfile 真实 `docker build` 成功，镜像 **404,807,326 B（约 405 MB）**；容器内 `/app/package.json` version 0.9.1；隔离挂载 `/config`、`/data` 后 health 0.9.1、`/` 门户 200、`/sciwork/` base、无 token stats 401/带 token 200、`/mcp` 401/initialize/ping/GET 405、控制端直连 401/200、清理/端口释放均通过。**v0.10.0 的 Docker 指南沿用此结构，但 env/DB/默认路径须按迁移步骤更新为 sciwork 标识（旧 env 不再被容器读取）；v0.10.0 未重跑 Docker 镜像构建（仅标识同步）**，方式一 smoke 20/20 与全量 643 tests 见 README 验证表。

## 5. TLS、网络与部署加固

- 默认不启用 TLS（网关 80 明文 HTTP）。公网/服务器建议 **443 HTTPS**：Caddy/Nginx 终止 TLS → 网关 `127.0.0.1:80`，或 `server.tls`（手工证书；控制端与网关同时 HTTPS；WS `wss`；无 ACME/自动续期/热加载；续期后重启）；HSTS 仅 TLS 时发送；TLS 不替代 token/CORS/网络隔离；网关→upstream 默认 HTTP。
- 防火墙/安全组只放行必需端口（通常 80/443，SSH 按需）；**不要直接暴露控制端 3001**；80 非 root 用 `CAP_NET_BIND_SERVICE`（systemd `AmbientCapabilities`）或前置代理。DNS 解析/ICP 备案/证书需自行解决，Docker/示例不代办。
- **systemd 加固**（主题：运行用户最小权限、NoNewPrivileges、PrivateTmp、ProtectHome、ProtectSystem=strict、ProtectKernel*/ControlGroups、RestrictSUIDSGID、LockPersonality、ReadWritePaths=dataDir）：示例见 [installation.md §5](./installation.md#5-systemd-服务linux-服务器)；务必让 `ReadWritePaths` 仅包含 dataDir（和可选日志目录），`config.yaml` 0600 属主=运行用户、只读；不要以 root 前台跑（除非必要，如 80 无 capability 方案）。
- `SCIWORK_LOG_FILE` 写文件时设 0600/运行用户可写；journald 日志按系统配置保留/脱敏；日志不含 token（服务端 logger 脱敏）；不要在日志/错误里打印完整配置/token。
- 共享机器：数据/检出副本权限、备份加密、退出登录/停止服务；共享浏览器清 `localStorage['sciwork.apiToken']`；`.env`/`config.yaml` 与 Docker 挂载的 config/data 不进 Git。
- 旧 `sciwork.pid`/旧 CLI 的 daemon/pid 机制已删除；进程管理交给 systemd/supervisor；不要恢复旧 CLI 脚本绕过权限/日志。

## 6. 凭据与敏感文件

| 项                                                                             | 说明                                                                                                                                      |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.config/sciwork/config.yaml`（或 `/etc/sciwork/config.yaml`）               | YAML 配置；可能含 `apiToken`、TLS 路径、upstream 白名单；`init-config` 写 0600、父目录 0700；不要提交/外传；编辑后保持 0600 属主=运行用户 |
| `~/.sciwork` / `/var/lib/sciwork`                                              | `sciwork.db`（WAL）、`repos/` 文档检出副本、可选 logs；按运行用户权限；备份加密；删除前确认路径                                           |
| `.env.example` / `.env`                                                        | 服务端 env 示例/本地覆盖；不含默认密钥但可能含 `SCIWORK_API_TOKEN`；不自动加载；`.env` 不提交                                             |
| 浏览器 `sciwork.apiToken`                                                      | Web/MCP 客户端 token；共享浏览器清除；轮换 token 后所有客户端更新                                                                         |
| Git 凭据（私有仓库）                                                           | 用系统 credential helper/SSH；不要写入仓库 URL/日志；`docs` 仓库导入是显式出站，不经过 SSRF 白名单                                        |
| Docker 挂载 `<config-dir>`（`/config/sciwork.yaml`）与 `<data-dir>`（`/data`） | 含 token/数据库/仓库；权限/属主/备份由部署者负责；不要提交/外传；`docker inspect` 可能暴露 token；外部 Gitea 管理员/SSH 由 Gitea 自行管理 |

## 7. 明确不做（非目标）

- 多用户账户、OIDC/LDAP/OAuth 登录、RBAC/细粒度权限、团队/多租户隔离、审计/计费；
- 运行时 CLI（v0.9 已删除）与容器编排 API；Docker 仅可选的根 Dockerfile 单应用镜像（无其它服务容器/部署脚本/自动路由）；其它数据库/服务托管；Git 镜像同步；
- 公网级 WAF、速率限制、IP 黑名单、DDoS、网关用户路由认证、MCP 工具级权限/配额/审计（MCP 与 HTTP 同 token 权限；不做每工具授权）；
- Kubernetes/Helm/多机高可用/副本复制/自动故障切换；
- ACME/Let's Encrypt 自动签发/续期/热加载（手工证书或前置反代）；
- 语义/向量搜索、中文分词训练、拼写纠错、LLM 问答（只有 BM25/FTS5 + LIKE 回退；MCP 是工具接口，不内置模型）；
- 密钥管理服务/Vault、磁盘/静态加密、自动备份、密钥轮换编排；
- Windows 服务/systemd 自动安装/开机自启安装器（示例手工配置）；
- Mermaid 渲染、任意 HTML 注入；KaTeX 非标准扩展；MCP resources/prompts/sampling 等其它协议能力（仅 initialize/initialized/tools/list/tools/call/ping）；
- 对自行部署 Gitea/upstream/容器运行时/基础镜像的漏洞修复或隔离保证。

## 8. 加固清单

- [ ] 明确 `gatewayHost` 暴露范围：v0.9 新配置默认 `0.0.0.0:80`；只本机使用改 `127.0.0.1` 并自选端口；服务器防火墙只放行 80/443（SSH 按需）；**控制端 3001 不直接对外**。
- [ ] 保持 `server.host=127.0.0.1`（除非有远程管理需求，且 `apiToken` + TLS + 访问控制）。
- [ ] `init-config` 生成的 token 只打印一次——立即存密码管理器；Web 右上角/MCP 客户端配置填入；`--force` 轮换时更新所有客户端；不要把 token 写进 URL/日志/仓库/截图。
- [ ] 服务器优先 Caddy/Nginx 443 TLS → 网关，或 `server.tls`；用户路由（Gitea 等）自身登录/授权/2FA、SSH 访问控制；能加前置认证就加。
- [ ] 不暴露 `/api/docs`、`/api/v1`、`/mcp` 到不可信网络；MCP 只给可信客户端；共享机器禁用/清除浏览器 token；检查 Swagger 可打开但调用仍要 token。
- [ ] `security.allowedUpstreamHosts` 最小化（避免通配/过宽 CIDR）；不把内部无认证服务挂公网网关；SSRF 显式白名单是信任决策。
- [ ] `config.yaml` 0600、属主=运行用户；`.env`、Docker 挂载的 `<config-dir>`/`<data-dir>` 不进 Git；备份加密；`dataDir` 可写；`SCIWORK_LOG_FILE` 权限/脱敏。
- [ ] **v0.9.x → v0.10.0 升级**：停服务→备份→按迁移步骤移动/重命名配置数据（`~/.config/sciwork/config.yaml`、`~/.sciwork`、`sciwork.db`）→更新 `SCIWORK_*`/systemd/Docker→重启→重新填 Web token/主题；旧前缀/旧默认路径/旧文件名不再读取。
- [ ] **升级到含仓库分类/标签改造的 0.10.0**：先停服务并备份 `sciwork.db`（含 WAL/SHM）与 `repos/`；首次启动自动迁移 schema v3（不可回滚）；按 [仓库分类/标签迁移](../../README.md#从-v0100仓库分类标签改造前升级) 检查消费者（旧 `category` 查询已移除）。
- [ ] systemd 加固项（NoNewPrivileges/ProtectSystem=strict/PrivateTmp/ReadWritePaths/限制 capability）；非 root 80 用 `CAP_NET_BIND_SERVICE`；定期更新 Node/pnpm/依赖/镜像/Gitea。
- [ ] Docker 可选（根 Dockerfile 单应用）：`<config-dir>/sciwork.yaml` 0600、`<data-dir>` 权限/备份；仅映射网关 80 与宿主回环控制 3001；不挂 Docker socket；外部 Gitea 自行负责强密码/2FA/SSH 防火墙；不要把 token/config/data 提交或放进公开镜像/备份。
- [ ] 私有仓库用 credential helper/SSH；定期检查旧 v0.2 配置残余凭据；旧 Docker 容器/卷由你处理。
- [ ] 清理前确认绝对路径；`rm -rf` 不可恢复；旧 Docker 容器/卷/挂载目录由你评估；不要动不属于你的旧容器。

## 9. 相关阅读

- [README：安全边界与已知限制](../../README.md#安全边界)
- [README：MCP 服务](../../README.md#mcp-服务)
- [配置参考](./configuration.md)（token、TLS、`workbenchPath`、env）
- [反向代理](./proxy.md)（SSRF、保留前缀、手动 `/gitea`、Docker upstream 可达地址）
- [故障排查](./troubleshooting.md)（401/403/令牌/MCP/证书/旧 CLI 迁移）
- [README：Docker 部署（可选，根 Dockerfile 单应用）](../../README.md#docker-部署可选v091)（挂载/权限/外部 Gitea 可达地址）
