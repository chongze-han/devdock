# 安全边界

> 适用于 devdock 0.1.x。相关：[配置参考](./configuration.md) · [反向代理](./proxy.md) · [Docker 部署](./docker.md) · [README](../../README.md)。

devdock 是一个**单用户、本地优先**的开发工具，而不是面向公网的多租户平台。本文说明它做了什么防护、默认信任边界在哪里，以及哪些事情**明确不做**——在把端口暴露到局域网/公网、接入不可信仓库或让其他人使用你的实例之前，请先读完。

## 1. 默认信任模型

默认配置假设：

- devdock 运行在你自己的机器/用户下，能访问它的本机用户是可信的；
- 控制 API/Web 只监听 `127.0.0.1:3001`，网关只监听 `127.0.0.1:8080`；
- 文档根、SQLite 数据、`config.yaml` 都受操作系统文件权限保护；
- 只有你信任的代码（仓库/笔记）会进入文档库与 CI。

**默认不假设**：多用户隔离、不可信租户、公网暴露、不可信 workflow。把这些场景套在默认配置上是不安全的。

## 2. 控制 API / Web 的访问控制

### 2.1 本机守卫与 API token

除 `GET /api/v1/health` 外，所有 `/api/v1/*` 都经过 `localOnlyGuard`：

| 配置                                    | 行为                                                                                                                                                                        |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 未配置 `server.apiToken`                | 只接受回环来源（`127.0.0.1`、`::1`、`::ffff:127.0.0.1`）；其它来源返回 `403 FORBIDDEN`。`health` 始终免鉴权                                                                 |
| 配置了 `server.apiToken`（16–256 字符） | **包括本机回环在内**，所有管理 API 请求都必须带 `x-api-token: <token>` 或 `Authorization: Bearer <token>`；缺失 `401 UNAUTHORIZED`，错误 `403 FORBIDDEN`。`health` 仍免鉴权 |

token 通过 `config.yaml` 设置，或仅运行时用 `DEVDOCK_API_TOKEN` 覆盖（不写回配置）。Web 端把 token 存在浏览器 `localStorage` 的 `devdock.apiToken`，请求时自动附带；文档正文里的 `<img src="/api/v1/assets/...">` 也由 Web 使用带 token 的 fetch 转成 blob URL 渲染，所以启用 token 后控制台内图片仍可显示。外部客户端（curl/脚本）与其它站点直接访问 assets 则必须自带 `x-api-token` / `Authorization: Bearer`；文档内非图片资源（PDF/音视频等）的直接链接点击可能因浏览器导航无法带自定义头而 401，属已知限制。`localStorage` 不是安全保险箱：共享电脑上使用后请清除，且不要在不信任的浏览器扩展环境里保留 token。

**绑定到非回环地址**（`server.host` 为 `0.0.0.0`、局域网 IP 等）时：

- 必须配置 `apiToken`，否则远程请求会被守卫拒绝（403），服务对外不可用；
- 若同时启用 `server.tls`，配置 schema 会强制要求 `apiToken`；
- 只靠「IP 白名单/防火墙」不够，建议 token + TLS 同时启用。

### 2.2 CORS

- 只对 `server.corsOrigins` 中列出的 `Origin` 返回 `Access-Control-Allow-Origin`；其它 Origin 不返回 ACAO（浏览器会拦截跨源读取）；
- 允许请求头包含 `content-type`、`x-api-token`、`authorization`、`x-request-id`，暴露响应头 `x-request-id`；
- 预检 `OPTIONS` 交给 CORS 插件处理，但**真正的请求仍走鉴权**；
- 默认 origins 只有 `http://localhost:5173` 与 `http://127.0.0.1:5173`（Vite 开发服务器）；如果 Web 通过其它源访问（例如自定义反向代理域名），需要显式加入；
- **CORS 不是认证**：它只约束浏览器跨源读取；curl / 脚本不受 CORS 限制。不要用「加了 CORS 白名单」代替 token 与网络隔离。

### 2.3 安全响应头

控制 API/Web 使用 `@fastify/helmet` 设置安全头（包括 CSP、`X-Content-Type-Options: nosniff`、点击劫持防护、Referrer Policy 等）；启用 TLS 时还会发送 HSTS。为兼容本地 HTTP 开发、Swagger UI 与带 token 的图片 blob 渲染，CSP 允许 inline 脚本/样式，图片允许 `data:`/`blob:`，并且不强制 `upgrade-insecure-requests`。因此**不要把 CSP 当作唯一的 XSS 防线**——Markdown 内容已在服务端严格清洗。Swagger 文档：`/api/docs`（OpenAPI JSON 由 Swagger 插件提供，通常为 `/api/docs/json`）。

## 3. 文档渲染与存储安全

### 3.1 Markdown 清洗（XSS 防线）

文档 HTML 在服务端渲染时经过严格 allowlist 清洗，前端只对**已清洗过的 HTML** 使用 `dangerouslySetInnerHTML`：

- 允许：标题、段落、列表、引用、代码块、表格、链接、图片、`details/summary`、`kbd`、`sup/sub`、`figure/figcaption`、只读任务列表 checkbox 等；
- 移除：`script`、`style`、`iframe`、`object`、`embed`、`form`、`svg`（正文内）、`math`、`link`、`meta`、`base` 等；
- 移除所有 `on*` 事件属性与 `style` 属性；
- 拒绝 `javascript:`、`data:`、`vbscript:` 等协议；不允许协议相对 URL；
- 标题 `id` 与 class 只保留白名单内的安全值；
- 外部链接强制 `rel="noopener noreferrer"` 并加 `target="_blank"`；站内链接不加 `target`。

这层清洗由 `@devdock/core/markdown` 负责，并有包含 XSS 载荷的单元测试。示例文档中不含恶意样本。

**边界**：清洗器只保证 HTML 层面的安全；它不会阻止你主动把敏感内容写进文档、也不会阻止你点击外链。贴入的未知 HTML 会被剥离而不是执行。

### 3.2 相对链接与资源接口

- 只重写相对路径；越出文档根的相对链接 `href` 置为 `#`、图片 `src` 移除；
- `/api/v1/assets/*` 在 `realpath` 之后校验目标必须仍在对应文档根内、是普通文件、扩展名在允许列表内；拒绝 `..`、反斜杠、NUL、符号链接越界、隐藏/禁止扩展名；
- `/api/v1/assets/*` 与其它管理 API 一样受 `localOnlyGuard` 保护：配置 `apiToken` 后，外部客户端访问需要 token；Web 控制台对图片做了带 token 的 fetch → blob URL 处理，但非图片资源（PDF/音视频）的直接链接点击可能 401（已知限制）；
- 资源响应带 `X-Content-Type-Options: nosniff` 与 `Cache-Control: private, max-age=60`；
- SVG 以 `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'` 返回，限制内嵌脚本在站点源下执行；
- `/api/v1/docs/*` 同样做解码与 `realpath` 安全校验，不允许借文档路径读取根外文件；
- 资源接口不提供目录列表，只按文件提供内容。

> 图片/PDF/音视频等资源按白名单扩展名直接提供；其中 PDF/音视频由浏览器/本机阅读器打开，其自身解析漏洞不在 devdock 防护范围内。

### 3.3 搜索摘要

搜索 `snippet` 是唯一允许含 `<mark>` 的字段：所有正文先 HTML 转义，再把内部标记替换为 `<mark>`/`</mark>`；不会注入 `<script>` 或其它标签。其余字段（title、tags 等）为纯文本，由 React 转义。

### 3.4 数据存储

- SQLite 数据库（`<dataDir>/devdock.db`）与 WAL 文件默认由当前用户可读写，**未加密**；
- 文档正文的纯文本/HTML 摘要保存在数据库中；数据目录与文档根一样需要文件系统权限保护；
- 文本搜索基于 SQLite FTS5；所有用户输入通过参数绑定/安全转义进入查询，不拼接 SQL；特殊字符不会导致语法错误或 SQL 注入；
- 备份与清理见 [docker.md §7](./docker.md#7-数据备份与清理) 与 [troubleshooting.md](./troubleshooting.md)。

## 4. 网关（8080）的安全属性

### 4.1 网关**没有**认证

网关按路由配置转发请求，**不校验 API token、不校验用户身份**。也就是说：

- 只要请求能到达网关端口并匹配路由，就会被转发到对应 upstream；
- 网关默认只监听 `127.0.0.1`，本机用户/本机进程可访问；
- 如果改为监听 `0.0.0.0` 或暴露到局域网/公网，**任何能访问该端口的人都能使用这些路由**（包括 `path`/`subdomain` 模式下的 Gitea，以及你添加的所有 dev 服务）；
- 需要对网关做访问控制时，请在前置反向代理/防火墙做认证与 TLS，不要依赖 devdock 自身；devdock 也不实现用户级路由权限。

### 4.2 SSRF 策略

默认拒绝公网与云元数据目标，只允许本机/内网/`localhost`/`*.localhost`；`security.allowedUpstreamHosts` 可显式追加精确主机名、子域通配、IP、CIDR。

要点：

- 路由创建/更新时与**每次连接/探测前**都校验；
- 非白名单主机名会解析全部 A/AAAA 记录，**所有**地址都必须在允许范围内；
- 命中白名单的主机名/字面 IP 会**跳过 DNS 结果校验**——这是显式信任，DNS 重绑定风险由你承担；只放行你控制的域名；
- 端口不参与策略（允许指向任意端口的允许主机）；
- 拒绝原因会以 `UPSTREAM_NOT_ALLOWED`（400 非法 URL/协议/凭据，403 不在范围）返回，`details.reason` 帮助定位（`address-not-allowed`、`resolved-address-not-allowed`、`dns-resolution-failed`、`credentials-not-allowed` 等；连接时多候选的拒绝原因汇总于 `details.refusals`）；
- 默认拒绝 `169.254.0.0/16`（cloud metadata）等 link-local、CGNAT、`0.0.0.0`、组播与公网。

**边界**：这不是通用的出站防火墙。它保护的是「devdock 网关被当成开放代理/访问元数据」这一路径；upstream 自身若主动访问其它地址（例如 Gitea 的 webhook、你的应用代码发起的请求），不在网关策略覆盖范围内。健康探针不跟随重定向；代理响应中的 3xx 原样返回给客户端，由客户端决定是否跟随。

### 4.3 请求头与转发

- 逐跳头（`connection`、`keep-alive`、`proxy-connection`、`transfer-encoding`、`te`、`upgrade` 及 `Connection` 中列出的头）不转发、不回传，降低请求走私/连接头滥用风险；
- 自定义请求头不能覆盖保留头；头名称/值做格式校验，值不能含 CR/LF/NUL；
- `X-Forwarded-For` 追加、`X-Forwarded-Proto` 按实际 TLS 设置、`X-Forwarded-Host` 为原始 Host；上游应用若据此做访问控制，请确保可信代理边界清晰；
- `x-request-id` 只接受 `[A-Za-z0-9._:-]{1,128}`，其它会被替换为新的 UUID，不会直接进入日志/响应造成注入；
- 请求体按 `gateway.maxBodyBytes` 限流（413），不解析/不缓存；错误响应不泄露堆栈与内部细节。

### 4.4 WebSocket

与 HTTP 使用同一套路由匹配、健康选择、SSRF 校验；上游握手失败返回 JSON 错误后关闭。`Sec-WebSocket-Protocol` 会透传，`permessage-deflate` 不协商。网关不做 WS 消息级检查（原样双向转发），也不做认证。

## 5. TLS 与传输

- `server.tls.certFile` / `keyFile` 支持**手工证书**；配置后控制 API 与网关都用 HTTPS，WebSocket 用 `wss://`；
- 不包含 ACME / 自动申请 / 自动续期 / 自动重载；请自行签发/续期并在之后重启；
- 默认不启用 TLS；本机回环 HTTP 对本地开发通常可接受，但同机其它用户/恶意进程可嗅探本机流量——在共享主机上建议启用 HTTPS 或确保系统权限隔离；
- TLS 只加密传输，不替代 token/CORS/网络隔离；
- 自签证书浏览器会告警，需要信任内部 CA 或手动接受；
- 网关到 upstream 默认是 HTTP（除 upstream 配置为 `https://`）；本机内网链路的明文取决于你的部署环境。

## 6. Docker / Gitea / Runner 的安全边界

### 6.1 Docker socket 等于宿主机 root

- 能访问 `/var/run/docker.sock` 的进程/用户，基本等同于拥有宿主机 root（可挂载宿主目录、提升权限）；
- 因此：**不要**把 Docker socket 暴露给不可信用户或不可信容器；Linux 下不要用 `chmod 666` 解决权限问题，正确做法是把可信用户加入 `docker` 组或使用 rootless Docker；
- devdock 自身在宿主机上运行并调用 Docker；若把 server 放进容器里再挂 Docker socket，同样等于把宿主机控制权交给该容器（见 [docker.md §9](./docker.md#9-在-docker-容器里运行-devdock-server)）。

### 6.2 Runner 的 `dockerJobs`

- `runner.dockerJobs: true` 会把 `/var/run/docker.sock` 挂进 runner 容器，并允许作业在 `<project>_devdock` 网络内启动容器。workflow 中的任意代码都可以通过该 socket 控制宿主机 Docker——**等同 root**；
- 只在完全信任的仓库/工作流上启用；对不可信 PR 或公开仓库，请保持 `dockerJobs: false` 或不要提供 runner；
- `dockerJobs: false` 也**不是沙箱**：host-only 作业在容器内运行，但能访问挂载的卷/网络；它只是移除了 Docker socket 这个最大风险面；
- 默认 `init` 向导关闭 `dockerJobs`（host-only 标签），配置 schema 的默认值为 `true`——手工写配置时请明确决定，不要盲抄默认值。

### 6.3 凭据与生成文件

| 内容            | 位置                                                                                                      | 注意事项                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 管理员密码      | `config.yaml`（0600）、生成的 `compose.yaml`（0600）Gitea 环境、容器环境                                  | `docker inspect` 对能访问 Docker 的用户可见；不要提交、不要贴日志                          |
| API token       | `config.yaml` 或 `DEVDOCK_API_TOKEN` 环境、浏览器 localStorage                                            | 不写 URL；日志/错误不打印；共享浏览器用完清除                                              |
| Runner token    | 手工：`config.yaml`；自动：仅内存缓存 + 生成 `compose.yaml`（不写回 config）                              | 同上；token 可能过期；`down` 后缓存清空                                                    |
| Postgres 密码   | `config.yaml`（0600）、`compose.yaml`（0600）的 postgres/Gitea 环境、容器环境                             | 与管理员密码同等敏感：`docker inspect` 可见；不进日志/错误；不要提交、不要贴日志；备份加密 |
| Gitea 仓库/数据 | 命名卷 `<project>_gitea_data`、SQLite `/data/gitea/gitea.db`；postgres 模式另有 `<project>_postgres_data` | 未加密；靠宿主机/卷权限保护；备份要加密                                                    |
| 路由自定义头    | `proxy_routes` 表（SQLite）                                                                               | 明文；通过管理 API 返回给授权客户端；不要放长期高价值密钥                                  |
| 文档内容        | 你配置的文档根；`devdock.db` 中有 HTML/纯文本索引                                                         | 本地明文；不要把敏感文件放进被索引的根，除非你接受其进入 SQLite                            |

### 6.4 Gitea 暴露

- `gitea.bindHost` 默认 `127.0.0.1`；`gitea.exposure` 的 `path`/`subdomain` 只是在本机网关上加路由，**不改变 Gitea 监听地址**；
- 网关本身没有认证；把 `server.gatewayHost` 暴露到网络等于把 Gitea 登录页与 Actions 暴露出去（Gitea 自身有登录，但攻击面显著增加）；
- Gitea 生成的 `ROOT_URL` 是 HTTP（无 TLS 配置项）；对外请在前置做 TLS 终止，或使用 `server.tls` 仅保护 devdock 监听端（网关到 Gitea 仍为 HTTP）；
- 默认 `DISABLE_REGISTRATION=true`、`INSTALL_LOCK=true`，但请检查 Gitea 管理后台的注册/开放登录/API 设置，并定期更新 Gitea 镜像；
- 认证与授权（谁可以登录 Gitea、谁可以 push/触发 Actions）由 Gitea 自己管理；devdock 不做 Gitea 用户管理（只确保 `gitea.admin` 账号/密码与配置一致）。
- **Postgres 模式**：`gitea.database.type: postgres` 会启动私有 `postgres` 服务，**不发布宿主端口**，只在 `<project>_devdock` 网络内可达；`GITEA__database__SSL_MODE=disable` 依赖这层私有网络边界，请不要擅自发布 5432 或在不可信网络上改为明文连接；
- **Postgres 密码**：`gitea.database.password` 写入 0600 配置/生成的 compose 与容器环境（`docker inspect` 可见），与管理员密码同等敏感；首次初始化数据卷后再改 `password` 不会自动更新已有角色的密码。需在库内同步（如 `ALTER ROLE`）或重建 `postgres_data`（会丢数据；先备份），详见 [故障排查](./troubleshooting.md#gitea-使用-postgres-时起不来--健康检查失败)。

### 6.5 镜像供应链

- 默认镜像 `gitea/gitea:1.26` 使用浮动 tag；`gitea/act_runner:latest` 是 `latest`；postgres 模式默认 `postgres:16-alpine` 也是浮动 tag；
- 可复现/生产部署建议固定到具体版本或 digest，并在升级前查看变更说明；
- devdock 依赖通过 `pnpm-lock.yaml` 锁定；Dockerfile 用 `pnpm install --frozen-lockfile` 构建。定期更新依赖并重跑测试是你的责任，devdock 不自动升级。

## 7. 明确不做（非目标）

以下能力**不在当前范围**，不要假定存在：

- 多用户账户体系、OAuth/OIDC/LDAP 登录、RBAC/细粒度权限、团队/多租户隔离、审计日志；
- 公网级 WAF、速率限制、IP 黑名单、DDoS 防护、网关认证；
- Kubernetes / Helm / 多机高可用 / 副本复制 / 自动故障切换；
- ACME/Let's Encrypt 自动签发、自动续期、证书热加载；
- 镜像仓库（Registry）、Git 镜像同步/远端克隆；
- 语义/向量搜索、中文分词、拼写纠错、LLM 问答（当前只有 BM25 + trigram/LIKE）；
- 密钥管理服务/Vault、磁盘加密、静态数据加密、自动备份；
- Windows 服务/系统守护进程、systemd 单元、开机自启（后台运行用 `serve --daemon` 与 pid 文件）；
- 不可信 workflow 的安全沙箱；`dockerJobs` 的风险由使用者承担；
- Markdown 的 Math/LaTeX、Mermaid、目录嵌入等渲染；
- 对 Gitea/Runner 容器内漏洞的修复或隔离保证；它们的安全由上游镜像与你的 Docker 配置决定。
- SQLite ↔ Postgres 的自动数据迁移、数据库自动备份/恢复调度（需自行用 Gitea 工具与卷备份完成）。

> 有些限制在未来版本可能变化；以 README 的「已知限制与下一步」和实际代码为准。

## 8. 加固清单

- [ ] 保持 `server.host` / `gatewayHost` / `gitea.bindHost` 为 `127.0.0.1`，除非确有远程访问需求；
- [ ] 需要非本机访问时：配置 `server.apiToken`（16+ 随机字符），启用 `server.tls`，必要时再加前置认证代理与防火墙；
- [ ] 不要把 `gatewayHost` 暴露给不可信网络（网关无认证）；Gitea 对外时使用前面板认证/TLS；
- [ ] 只在可信仓库上启用 runner；默认 `dockerJobs: false`；限制能访问 Docker socket 的系统用户；
- [ ] 检查 `security.allowedUpstreamHosts`：只加入确需的公网主机/网段，避免通配或过宽 CIDR；
- [ ] 不把真实 token/密码写进文档、Issue、截图、日志或 Git；`.env` 不提交；
- [ ] `config.yaml`、`compose.yaml`、`runner-config.yaml` 保持 0600 且备份加密；共享机器上检查文件权限；
- [ ] 固定 Gitea/Runner（以及 postgres 模式下的 Postgres）镜像版本；定期升级并复测；
- [ ] Postgres 模式：`gitea.database.password` 保持强密码；保持 postgres 不发布宿主端口、仅项目私有网络可达；备份 `postgres_data` 与 `gitea_data`（先停服/加密保存）；不要依赖「改配置密码」更新已初始化的数据库角色；
- [ ] 定期备份 `gitea_data` 卷（postgres 模式还包括 `postgres_data` 卷）、`devdock.db`、文档源；
- [ ] 共享浏览器使用后清除 localStorage 中的 `devdock.apiToken`；离开机器时 `serve --stop`；
- [ ] 清理时先确认路径：`down --volumes` 与 `rm -rf` 不可恢复。

## 9. 相关阅读

- [配置参考：安全相关字段](./configuration.md)
- [反向代理：SSRF 与白名单](./proxy.md#10-ssrf-策略与白名单)
- [Docker 部署：dockerJobs 风险与清理](./docker.md)
- [故障排查](./troubleshooting.md)
- [README：安全边界与明确不做范围](../../README.md#安全边界与明确不做范围)
