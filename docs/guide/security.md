# 安全边界

> 适用于 sciwork 0.8.x（原 devdock）。相关：[配置参考](./configuration.md) · [反向代理](./proxy.md) · [故障排查](./troubleshooting.md) · [README](../../README.md)。

sciwork 是一个**单用户、本地优先、但也可直接服务器部署**的文档与代理工具，而不是面向公网的多租户平台。**v0.7.0 起新配置默认网关监听 `0.0.0.0:80`（对网络可见）**，控制 API/Web 仍只监听 `127.0.0.1:3001`（仅本机）。本文说明它做了什么防护、默认信任边界在哪里，以及哪些事情**明确不做**。v0.3.0 起 CLI 不再编排或管理 Docker / Gitea / act_runner / Postgres，运行时也不持有容器/数据库管理员凭据。**v0.8.0 另提供可选的 Docker Compose 部署**（`dockers/` + `scripts/deploy-docker.mjs`，运行 sciwork + Gitea），其 `.env`、配置、数据卷与 Gitea 管理员凭据由部署者管理（见 §4.5）。

## 1. 默认信任模型

默认假设：

- sciwork 运行在你自己的机器/用户下，能访问它的本机用户是可信的；
- 控制 API/Web 只监听 `127.0.0.1:3001`（仅本机/内部）；**网关默认监听 `0.0.0.0:80`**（服务器可直接部署、对网络可见）；已有配置的显式 `gatewayHost`/`gatewayPort` 保留（旧 `127.0.0.1:8080` 不强制改）；
- 文档仓库检出副本（`<dataDir>/repos/<name>/<folder>`）、SQLite 数据、`config.yaml` 都受操作系统文件权限保护；
- 只有你信任的笔记、仓库与 URL 会进入文档库 / 被导入 / 被配置为 upstream；**用户路由的 upstream 服务自行负责认证**；工作台 API 由 `apiToken` 保护；根 `/` 导航门户公开但只展示服务名称/前缀/host/健康摘要（不展示 upstream URL）。

**默认不假设**：多用户隔离、不可信租户、公网暴露、不可信上游或不可信 Git 仓库。

## 2. 控制 API / Web 的访问控制

### 2.1 本机守卫与 API token

除 `GET /api/v1/health` 外，所有 `/api/v1/*` 都经过 `localOnlyGuard`：

| 配置                                    | 行为                                                                                                                                                                        |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 未配置 `server.apiToken`                | 只接受回环来源（`127.0.0.1`、`::1`、`::ffff:127.0.0.1`）；其它来源返回 `403 FORBIDDEN`。`health` 始终免鉴权                                                                 |
| 配置了 `server.apiToken`（16–256 字符） | **包括本机回环在内**，所有管理 API 请求都必须带 `x-api-token: <token>` 或 `Authorization: Bearer <token>`；缺失 `401 UNAUTHORIZED`，错误 `403 FORBIDDEN`。`health` 仍免鉴权 |

`init --yes` 在无 `DEVDOCK_API_TOKEN` 且无现有 `apiToken` 时**自动生成 32 字符令牌并写入 `server.apiToken`**，仅 stdout 打印一次（请立即保存；Web 右上角「API 令牌」填入）；`DEVDOCK_API_TOKEN` 有值时 init 也会写入 0600 配置（运行时 env 仍覆盖；不想持久化 env secret 可留意）。已有 token 默认保留；`status`/`doctor`/日志不输出 token 值；更换可删除配置值后重新 init/编辑/改 env。Web 端把 token 存在浏览器 `localStorage` 的 `devdock.apiToken`，请求时自动附带；文档正文里的 `<img src="/api/v1/assets/...">` 也由 Web 使用带 token 的 fetch 转成 blob URL 渲染。外部客户端（curl/脚本）与其它站点直接访问 assets 必须自带 token；文档内非图片资源（PDF/音视频等）的直接链接点击可能因浏览器导航无法带自定义头而 401，属已知限制。

**网关工作台（`/devdock/`）的令牌行为（v0.7.0）**：

- 配置 `server.apiToken` 后：`/devdock/api/*` 经网关去前缀代理到控制 API，`/devdock/api/v1/health` 免 token，其余与管理 API 一样需要 `x-api-token`/Bearer（本机直连 3001 与网关工作台都一样；缺失 401、错误 403）；
- **未配置 token**：网关对 `/devdock/api/*`（仅 `/devdock/api/v1/health` 豁免）返回 **403 `WORKBENCH_TOKEN_REQUIRED`**，提示配置 `server.apiToken`/重新 `init`；`/devdock/` 静态页面可加载但数据 API 被拒；本机直连 3001 在未配置时仍仅回环可用；
- 工作台 HTML 与静态资源可公开加载（无敏感数据）；令牌存在浏览器 `localStorage['devdock.apiToken']`；共享浏览器用完清除。

**绑定到非回环地址**（`server.host` 为 `0.0.0.0`、局域网 IP 等）时：

- 配置 schema 会强制要求 `apiToken`（即使未启用 TLS）；未配置会校验失败；
- 同时建议启用 `server.tls`（手工证书）或在前置做 TLS 终止；
- 只靠 IP 白名单/防火墙不够；不要随意放宽 `corsOrigins`。

### 2.2 CORS

- 只对 `server.corsOrigins` 中列出的 `Origin` 返回 `Access-Control-Allow-Origin`；其它 Origin 不返回 ACAO；
- 允许请求头含 `content-type`、`x-api-token`、`authorization`、`x-request-id`，暴露响应头 `x-request-id`；
- 预检 `OPTIONS` 交给 CORS 插件处理，但真正的请求仍走鉴权；
- 默认 origins 只有 `http://localhost:5173` 与 `http://127.0.0.1:5173`（Vite 开发服务器）；
- **CORS 不是认证**：curl / 脚本不受 CORS 限制，不要用 CORS 白名单代替 token 与网络隔离。

### 2.3 安全响应头

控制 API/Web 使用 `@fastify/helmet` 设置安全头（CSP、`X-Content-Type-Options: nosniff`、点击劫持防护、Referrer Policy 等）；启用 TLS 时还会发送 HSTS。为兼容本地 HTTP 开发、Swagger UI 与带 token 的图片 blob 渲染，CSP 允许 inline 脚本/样式、图片允许 `data:`/`blob:`，不强制 `upgrade-insecure-requests`。因此**不要把 CSP 当作唯一 XSS 防线**——Markdown 内容已在服务端严格清洗。数学公式的 KaTeX CSS/字体由 Vite 本地打包并同源提供（无 CDN/外链），**不需要为数学公式放宽 CSP 或新增外部来源**。Swagger 文档：`/api/docs`（OpenAPI JSON 在 `/api/docs/json`）。

## 3. 文档渲染与存储安全

### 3.1 Markdown 清洗（XSS 防线）

文档 HTML 在服务端渲染时经过严格 allowlist 清洗，前端只对已清洗的 HTML 使用 `dangerouslySetInnerHTML`：

- 允许：标题、段落、列表、引用、代码块、表格、链接、图片、`details/summary`、`kbd`、`sup/sub`、`figure/figcaption`、只读任务列表 checkbox 等；
- 移除：`script`、`style`、`iframe`、`object`、`embed`、`form`、`svg`（正文内）、`link`、`meta`、`base` 等；
- 移除所有 `on*` 事件属性与 `style` 属性；
- 拒绝 `javascript:`、`data:`、`vbscript:` 等协议；不允许协议相对 URL；
- 标题 `id` 与 class 只保留白名单内的安全值；
- 外部链接强制 `rel="noopener noreferrer"` 并加 `target="_blank"`；站内链接不加 `target`。

**注意**：原始用户 HTML 的 `<math>` 也仍会被清洗移除；数学公式必须写成 `$...$` / `$$...$$`，由 sciwork 的可信 KaTeX 渲染并在 sanitize **之后**注入（见 §3.5）。

**边界**：清洗器只保证 HTML 层面安全；它不会阻止你主动把敏感内容写进文档、也不会阻止你点击外链。

### 3.2 相对链接与资源接口

- 只重写相对路径；越出**仓库检出文件夹**的相对链接 `href` 置为 `#`、图片 `src` 移除；
- `/api/v1/assets/*` 在 `realpath` 之后校验目标必须仍在对应**仓库检出文件夹**内、是普通文件、扩展名在允许列表内；拒绝 `..`、反斜杠、NUL、符号链接越界、隐藏/禁止扩展名；
- 资源响应带 `X-Content-Type-Options: nosniff` 与 `Cache-Control: private, max-age=60`；
- SVG 以 `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'` 返回，限制内嵌脚本在站点源下执行；PDF/音视频等由浏览器/本机阅读器打开，其自身解析漏洞不在 sciwork 防护范围内；
- `/api/v1/docs/*` 同样做解码与 `realpath` 安全校验，不允许借文档路径读取根外文件；**detail/assets 只能访问 `doc_repos` 中已导入仓库的 docs 根**，不接受任意本地路径参数；资源接口不提供目录列表。

### 3.3 搜索摘要

搜索 `snippet` 是唯一允许含 `<mark>` 的字段：所有正文先 HTML 转义，再把内部标记替换为 `<mark>`/`</mark>`；不会注入 `<script>` 或其它标签。其余字段为纯文本，由 React 转义。

### 3.4 数据存储

- SQLite 数据库（`<dataDir>/devdock.db`）与 WAL 文件默认由当前用户可读写，**未加密**；文档正文的纯文本/HTML 摘要保存在数据库中；
- `docs add` 的检出目录 `<dataDir>/repos/<name>/` 是服务端 git sparse checkout 副本（只含所选 folder 与 `.git/`）；`doc_repos` 表保存 name/title/来源/owner/repo/folder/ref/最近提交/同步时间/syncError 等非敏感元数据，**没有 `source.json`/sidecar**。私有仓库认证由服务端 git credential helper 或 SSH 配置管理，**sciwork 不保存仓库凭据**；不要将 token 写入 URL、检出脚本或仓库内容；
- 文本搜索基于 SQLite FTS5；所有用户输入通过参数绑定/安全转义进入查询，不拼接 SQL；特殊字符不会导致语法错误或 SQL 注入；
- 备份与清理见 [故障排查](./troubleshooting.md#重置与清理) 与 [导入指南 §5](./docs-import.md)。

### 3.5 数学公式（KaTeX）的信任边界

- **原始 HTML vs KaTeX 输出**：用户直接写的 `<math>`、`<svg>`、`<script>` 等仍被 sanitize-html 清洗；只有 `$...$` / `$$...$$` 由 sciwork 自己解析、交给 KaTeX 渲染。KaTeX 输出不受用户 HTML 白名单限制（它包含 MathML/复杂的 KaTeX HTML），但**只来自 KaTeX、且在 sanitize 之后用随机占位符注入**；用户不能借公式绕过白名单；
- 处理顺序：markdown-it（自定义数学行内/块级规则）→ 数学结果暂存为随机占位符 → 其余 HTML 经 `sanitize-html` → KaTeX 渲染数学并回填占位符；异常/非法命令 catch 为转义后的 `<code class="math-error">`；
- KaTeX 选项：`trust:false`（`\href`、`\url`、`\htmlStyle`、`\htmlId` 等不生效）、`strict:'ignore'`、`throwOnError:false`、`maxExpand:1000`、`maxSize:20`；`\text{<script>...}`、`\text{<img onerror=...>}` 等被转义，不产生真实 script/img/on* 属性；raw `<math>` + 合法 `$...$` 同文档时仅可信 KaTeX MathML 输出存在；
- **资源**：`katex/dist/katex.min.css` 与 KaTeX 字体（woff2/woff/ttf）由 `apps/web` 的 Vite 构建打包、同源提供，不请求 CDN/外链；CSP 不新增外部来源；
- **边界**：公式仍是用户内容，可能包含敏感信息；数学符号会进入索引/搜索（保存 TeX 源），不会把 MathML 重复写入 `bodyText`；不支持 `\(...\)` / `\[...\]` 定界符。

## 4. 网关（默认 80）的安全属性

### 4.1 用户路由**没有** sciwork 认证（网关默认对网络可见）

- 只要请求能到达网关端口并匹配用户路由，就会被转发到对应 upstream；**v0.7.0 新配置默认监听 `0.0.0.0:80`**（服务器可直接部署，任何能访问该端口的人都能使用这些用户路由，包括你挂上去的 Gitea 或任意内部服务）；已有配置显式 `gatewayHost`/`gatewayPort` 保留。
- **内置 `/devdock/` 工作台 API 由 `apiToken` 保护**：配置 token 后 `/devdock/api/*` 按管理 API guard 校验（`/devdock/api/v1/health` 免 token）；未配置时网关返回 403 `WORKBENCH_TOKEN_REQUIRED`（静态/health 可访问，本机 3001 直连仍可用）。工作台静态资源和根 `/` 导航门户本身无认证。
- **根 `/` 导航门户**：无匹配根路由时显示，公开只展示工作台/启用路由的名称、prefix·host、健康摘要，**不展示 upstream URL**；动态字段转义；CSP/HEAD/无缓存；若你手动设置了根路由（host 或 `prefix: /`），根路由优先、门户让位——此时该根路由的行为由你配置。
- **保留前缀**：`routes` 的 `prefix` 不能占用 `server.workbenchPath` 及子树（默认 `/devdock`；`/devdock`、`/devdock/`、`/devdock/x` 被拒，`ROUTE_PREFIX_RESERVED`），`/` 与 `/devdock-extra` 允许；自定义 `workbenchPath` 后保留路径随之改变。
- 需要对网关做访问控制时，请在前置反向代理/防火墙做认证与 TLS；sciwork 不实现用户级路由权限，不代替 Gitea 的登录/授权。对公网使用建议用 Caddy/Nginx 在 443 终止 TLS 并反代到网关，或用 `server.tls`（手工证书）；防火墙仅放行必需端口，**不要直接暴露控制 API 3001**。

### 4.2 SSRF 策略

默认拒绝公网与云元数据目标，只允许本机/内网/`localhost`/`*.localhost`；`security.allowedUpstreamHosts` 可显式追加精确主机名、子域通配、IP、CIDR。

- 路由创建/更新时与**每次连接/探测前**都校验；
- 非白名单主机名会解析全部 A/AAAA 记录，**所有**地址都必须在允许范围内；
- 命中白名单的主机名/字面 IP 会**跳过 DNS 结果校验**——这是显式信任，DNS 重绑定风险由你承担；只放行你控制的域名；
- 端口不参与策略（允许指向任意端口的允许主机）；
- 拒绝原因会以 `UPSTREAM_NOT_ALLOWED`（400 非法 URL/协议/凭据，403 不在范围）返回，`details.reason` 帮助定位（`address-not-allowed`、`resolved-address-not-allowed`、`dns-resolution-failed`、`credentials-not-allowed` 等；连接时多候选的拒绝原因汇总于 `details.refusals`）。

**边界**：这不是通用出口防火墙。upstream 自身发起的请求（例如你自行部署的 Gitea 的 webhook 或你的应用代码）不在网关策略覆盖范围内。健康探针不跟随重定向；代理响应中的 3xx 原样返回给客户端。

**GitHub / Gitea 文档仓库导入不受网关 SSRF 白名单限制**：`docs add`/`sync` 是用户显式提供的远端仓库 URL（服务端 git 按该 URL 访问网络），属于有意的出站访问而非网关转发；因此仅校验 http(s) URL、拒绝 URL 内凭据/查询串/片段/`..`/反斜杠/通配符，并由服务端 git 的 credential helper/SSH 处理认证。不要把 `docs add` 暴露给不可信用户输入；它无法像网关白名单那样限制目标主机。

### 4.3 请求头与转发

- 逐跳头（`connection`、`keep-alive`、`proxy-connection`、`transfer-encoding`、`te`、`upgrade` 及 `Connection` 中列出的头）不转发、不回传；
- 自定义请求头不能覆盖保留头；头名称/值做格式校验，值不能含 CR/LF/NUL；
- `X-Forwarded-For` 追加、`X-Forwarded-Proto` 按实际 TLS 设置、`X-Forwarded-Host` 为原始 Host；上游应用若据此做访问控制，请确保可信代理边界清晰；
- `x-request-id` 只接受 `[A-Za-z0-9._:-]{1,128}`，其它会被替换为新的 UUID；
- 请求体按 `gateway.maxBodyBytes` 限流（413），不解析/不缓存；错误响应不泄露堆栈与内部细节。

### 4.4 WebSocket

与 HTTP 使用同一套路由匹配、健康选择、SSRF 校验；上游握手失败返回 JSON 错误后关闭。`Sec-WebSocket-Protocol` 透传，`permessage-deflate` 不协商。网关不做 WS 消息级检查，也不做认证。

### 4.5 可选 Docker Compose 部署（v0.8.0）的安全边界

- **文件与数据权限**：`dockers/.env`（公开地址/端口）、`dockers/config/sciwork.yaml`（0600，含 32 字符 API token）与 `dockers/data/{sciwork,gitea}` 由 `pnpm run deploy-docker.mjs init` 创建/管理；它们含敏感配置/数据，不要提交 Git（脚本/`.gitignore` 管理）或外传；备份加密。
- **默认暴露**：sciwork 网关 `host 80 → 容器 80` 对网络可见；控制 API 仅绑 `127.0.0.1:${SCIWORK_CONTROL_PORT:-3001}`；Gitea HTTP 默认 `127.0.0.1:${GITEA_HTTP_PORT:-3000}`、SSH 默认 `127.0.0.1:${GITEA_SSH_PORT:-2223}`（**外网 SSH 克隆需 `GITEA_SSH_BIND=0.0.0.0`**，会暴露 SSH，请用防火墙/密钥策略保护）；如只本机使用，改 `.env` 的绑定地址/前置代理。
- **Gitea 认证**：Gitea 由 compose 启动，管理员账号/密码在首次安装向导中设置，由 Gitea 自身认证负责；sciwork **不会自动创建 `/gitea` 路由**，需手动 `routes add`/Web `/routes`（upstream `http://gitea:3000`、`--strip-prefix`）。不要把 Gitea 管理后台/SSH 无认证暴露到公网。
- **ROOT_URL / 公开地址**：`SCIWORK_PUBLIC_URL`、`SCIWORK_PUBLIC_HOST` 必须与实际访问地址一致（否则 Gitea 跳转/资源/克隆地址异常）；compose 已设 `ROOT_URL=${SCIWORK_PUBLIC_URL}/gitea/`。HTTPS 建议 Caddy/Nginx 终止 TLS 后反代到 80，或自行配置证书；Compose 不解决 DNS/ICP 备案。
- **镜像与依赖**：`sciwork:local` 由 `dockers/Dockerfile` 多阶段本地构建（Node 22/pnpm + 构建产物）；基础镜像/Gitea 镜像 tag 由你负责升级与漏洞巡检；Docker 部署不包含 act_runner，也不改变 sciwork 的业务逻辑与 API token/工作台门禁语义。
- **旧数据迁移**：复制旧 Gitea `/data` 到 `dockers/data/gitea` 前先备份，`chown -R 1000:1000 dockers/data/gitea`；不要直接覆盖已有数据；旧外部卷保留作回滚。详见 [`dockers/README.md`](../../dockers/README.md)。

## 5. TLS 与传输

- `server.tls.certFile` / `keyFile` 支持**手工证书**；配置后控制 API 与网关都用 HTTPS，WebSocket 用 `wss://`；
- 不包含 ACME / 自动申请 / 自动续期 / 自动重载；请自行签发/续期并在之后重启；
- 默认不启用 TLS（网关默认 80 明文 HTTP）；**公网/服务器部署建议 443 HTTPS**：用 Caddy/Nginx 在 443 终止 TLS 并反代到网关，或配置 `server.tls`（默认端口按 `gatewayPort`，可设 443）；防火墙只放行 80/443（SSH 按需），不要直接暴露控制 API `127.0.0.1:3001`；本机回环 HTTP 对本地开发通常可接受；
- TLS 只加密传输，不替代 token/CORS/网络隔离；网关到 upstream 默认是 HTTP（除 upstream 配置为 `https://`）。

## 6. 凭据与敏感文件

| 内容                        | 位置                                                                  | 注意事项                                                                                             |
| --------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| API token                   | `config.yaml`（0600）或 `DEVDOCK_API_TOKEN` 环境、浏览器 localStorage | 不写 URL；日志/错误不打印；共享浏览器用完清除；`localStorage` 不是安全保险箱                         |
| 文档内容与索引              | `<dataDir>/repos/<name>/<folder>` 检出副本、`devdock.db`              | 本地明文、未加密；不要把敏感文件放进被索引的仓库文件夹，除非接受其进入 SQLite/检出副本               |
| Git 凭据（私有仓库）        | 服务端 git 的 credential helper / SSH agent / `~/.ssh` 管理           | sciwork 不保存；不要将 token 写入 URL、仓库脚本或检出目录；`doc_repos` 仅保存非敏感来源信息          |
| 路由自定义头                | `proxy_routes` 表（SQLite）                                           | 明文；通过管理 API 返回给授权客户端；不要放长期高价值密钥（可使用本机密钥代理/由 upstream 处理认证） |
| 日志                        | `<dataDir>/logs/server.log`                                           | pino JSON；不打印密码/token；仍建议对外分享前脱敏（可能含路径/内网地址）                             |
| `config.yaml`、DB、`repos/` | 数据目录/配置目录                                                     | 由宿主机文件权限保护；备份请加密保存                                                                 |

> v0.3.0 不再保存 Gitea 管理员密码、runner token、Postgres 密码，也不再写 `compose.yaml`/`runner-config.yaml`。**旧 v0.2.x 的 `config.yaml` 或生成的 compose 文件里可能仍残留这些凭据**：升级时请检查并清理旧配置/旧 compose；`init --yes` 重写配置后会移除 `gitea`/`runner` 段，但旧 compose 文件/旧 Docker 卷不会自动删除。

## 7. 明确不做（非目标）

以下能力**不在当前范围**，不要假定存在：

- 多用户账户体系、OAuth/OIDC/LDAP 登录、RBAC/细粒度权限、团队/多租户隔离、审计日志；
- CLI 运行时的 Docker / Gitea / act_runner / Postgres 编排（v0.3.0 起移除）；v0.8.0 只提供**可选** Docker Compose 部署文件（`dockers/`，sciwork + Gitea），不包含 act_runner/Postgres 管理、容器编排 API、镜像仓库或 Git 镜像同步；其它服务仍请自行部署/托管；
- 公网级 WAF、速率限制、IP 黑名单、DDoS 防护、网关认证；
- Kubernetes / Helm / 多机高可用 / 副本复制 / 自动故障切换；
- ACME/Let's Encrypt 自动签发、自动续期、证书热加载；
- 语义/向量搜索、中文分词、拼写纠错、LLM 问答（当前只有 BM25 + trigram/LIKE）；
- 密钥管理服务/Vault、磁盘加密、静态数据加密、自动备份；
- Windows 服务/系统守护进程、systemd 单元、开机自启（后台运行用 `serve --daemon` 与 pid 文件）；
- Mermaid、目录嵌入等渲染；数学公式仅支持 KaTeX 标准 TeX（`$`/`$$`，不支持 `\(...\)`/`\[...\]`，不支持宏定义/任意 HTML 注入）；
- 对自行部署的 Gitea 等服务的漏洞修复或隔离保证。

## 8. 加固清单

- [ ] **明确 `gatewayHost` 暴露范围**：v0.7.0 默认 `0.0.0.0:80` 对网络可见；只本机使用请改 `gatewayHost: 127.0.0.1` 并自选端口；服务器部署用防火墙只放行必需端口（通常 80/443），**不要直接暴露控制 API 3001**；
- [ ] 保持 `server.host` 为 `127.0.0.1`（仅本机），除非确有远程管理需求（那需要 `apiToken`+TLS）；
- [ ] `init` 生成的 `apiToken` 只打印一次——立即保存到密码管理器；Web 右上角「API 令牌」填入；检查 `status`/`doctor` 只显示“已配置”，不泄露值；
- [ ] 服务器部署：优先 Caddy/Nginx 在 443 终止 TLS → 网关（或 `server.tls`）；用户路由（Gitea 等）仍无 sciwork 认证，由服务自身登录/授权负责；能加前置认证就加；
- [ ] 不要把工作台带 token 的配置/日志/备份外传；`config.yaml` 0600；共享浏览器清除 localStorage 的 `devdock.apiToken`；
- [ ] Docker 部署：`dockers/.env`、`dockers/config/sciwork.yaml`、`dockers/data/` 权限与备份；Gitea SSH 仅按需 `GITEA_SSH_BIND=0.0.0.0` 并加防火墙；Gitea 自身强密码/2FA；不要提交 `.env`/数据目录；
- [ ] 检查 `security.allowedUpstreamHosts`：只加入确需的公网主机/网段，避免通配或过宽 CIDR；
- [ ] 不把真实 token/密码写进文档、Issue、截图、日志或 Git；`.env` 不提交；
- [ ] `config.yaml` 保持 0600，备份加密；共享机器上检查数据目录/文档仓库检出副本的权限；
- [ ] 私有 Git 仓库用 credential helper / SSH，不把 token 写进 URL；定期检查旧 v0.2 `config.yaml`/compose 中残余凭据；
- [ ] 定期备份 `devdock.db`、上游仓库、`repos/` 与配置；
- [ ] 共享浏览器使用后清除 localStorage 中的 `devdock.apiToken`；离开机器时 `serve --stop`；
- [ ] 清理时先确认路径：`rm -rf` 不可恢复；旧 Docker 卷/容器由你自行评估清理。

## 9. 相关阅读

- [配置参考](./configuration.md)
- [反向代理：SSRF 与白名单](./proxy.md#10-ssrf-策略与白名单)
- [GitHub / Gitea 文档导入](./docs-import.md)
- [故障排查](./troubleshooting.md)
- [README](../../README.md)
