# 配置参考

> 适用于 sciwork 0.8.x（原 devdock）。字段定义以 `packages/shared/src/config.ts` 为准；本页与之一致，并补充行为说明。

sciwork 的配置是一个 YAML 文件，通常由 `pnpm sciwork init` 生成，也可以手工编辑。**配置只在服务启动时读取**；修改后需要重启控制 API/网关（`pnpm sciwork serve --stop` 后重新 `serve --daemon`，或重启前台 `serve`）。

> **v0.8.0 变更**：CLI 命令更名为 `sciwork`（`pnpm sciwork`；`DEVDOCK_*`、`~/.config/devdock`、`~/.devdock`、`/devdock` 等兼容保留）；新增可选 Docker Compose 部署（`dockers/` + `pnpm run deploy-docker.mjs`，脚本 `scripts/deploy-docker.mjs`；含 sciwork + Gitea；使用 `dockers/config/sciwork.yaml` 与 `dockers/.env`，配置结构与字段不变）。**没有新增/变更配置字段**。
>
> **v0.7.0 默认值变更（仅新配置）**：控制 API `127.0.0.1:3001`（仅本机）；网关 **`0.0.0.0:80`**（服务器可直接部署；本机访问 `localhost`，80 省略端口）；`server.workbenchPath=/devdock`；根路径 `/` 为导航门户；`init --yes` 默认自动生成 32 字符 `apiToken` 并只打印一次。**已有配置显式值保留**（旧 `gatewayHost: 127.0.0.1` / `gatewayPort: 8080` 等不会被强制改）。
>
> 历史：**v0.6.1** 取消 Web 自动轮询（仅手动刷新，无配置项变更）；**v0.6.0** One Light/Dark + Gitea 式界面、主题按钮去“主题”、仓库详情右树（无配置项变更）；**v0.5.0** 新增 KaTeX 数学公式（无配置项变更）；**v0.4.0** 文档来源改为 GitHub/Gitea 仓库（`docs` 仅 `ignore`/`maxFileBytes`，无 `docs.roots`/`docs.watch`）；**v0.3.0** 移除 Docker/Gitea/runner 部署（剥离 `gitea`/`runner`）。

## 1. 配置文件位置与优先级

```text
--config <path>   >   DEVDOCK_CONFIG   >   ~/.config/devdock/config.yaml
```

- 默认路径：`~/.config/devdock/config.yaml`；`HOME` 决定默认路径（WSL/Linux 的 `~` 是 Linux 家目录，不是 `C:\Users\...`）；
- `--config` 是全局参数，可放在命令前或后：`pnpm sciwork --config /tmp/a.yaml status` 或 `pnpm sciwork status --config /tmp/a.yaml`；
- 配置中的相对路径（`dataDir`、`server.tls.certFile/keyFile`）**相对配置文件所在目录**解析；`~` 展开为当前用户主目录；保存时统一写成绝对路径；
- 配置是 YAML；未知字段会被拒绝（旧版 `gitea`/`runner`、`docs.roots`/`docs.watch` 例外：加载时自动忽略并在保存后移除）；YAML 语法错误会报行列；校验失败会给出字段路径；
- 写入由 sciwork 完成时：递归创建父目录（0700），临时文件 + rename 原子替换，POSIX 下权限 **0600**（可能含 API token；不要提交或外传）；
- `config.yaml` 与数据目录都在本机；`config.yaml` 中没有 Docker/Gitea/runner 段。**可选的 Docker Compose 部署（v0.8.0）**使用独立 `dockers/` 目录（`dockers/config/sciwork.yaml`、`dockers/.env`、`dockers/compose.yaml`、`dockers/data/`），由 `pnpm run deploy-docker.mjs` 管理（脚本 `scripts/deploy-docker.mjs`）；详见 [`dockers/README.md`](../../dockers/README.md)。

## 2. 最小示例

```yaml
version: 1
dataDir: ~/.devdock
```

其余字段都有默认值。`docs` 可省略（默认 `ignore`/`maxFileBytes`）；`server` 省略时使用默认（控制 `127.0.0.1:3001`、网关 `0.0.0.0:80`、工作台 `/devdock`）。**注意**：若用 `init --yes`，通常会在 `server.apiToken` 写入自动生成的 token；最小配置不写 token 时，本机直连管理 API 仅回环可用，且经网关 `/devdock/` 的工作台 API 被拒绝（仅静态资源/health 可用）。

## 3. 完整参考（含默认值）

```yaml
version: 1

# 数据目录：SQLite、日志、pid、repos/ 文档仓库检出目录都在这里
dataDir: ~/.devdock

docs:
  ignore: # 在文档仓库检出目录内按路径段忽略；默认值如下
    - .git
    - .obsidian
    - .trash
    - node_modules
    - dist
    - coverage
  maxFileBytes: 2097152 # 2 MiB；范围 1024 .. 52_428_800（50 MiB）
  # 没有 roots / watch：文档仓库通过 docs add 或 Web 添加，由服务端克隆到 <dataDir>/repos/

server:
  host: 127.0.0.1 # 控制 API + Web 仅本机监听
  port: 3001
  gatewayHost: 0.0.0.0 # 新配置默认（服务器可直接部署）；已有配置显式值保留；只想本机可改 127.0.0.1
  gatewayPort: 80 # 新配置默认；旧配置显式 8080 等保留
  workbenchPath: /devdock # 网关工作台路径；非根、以 / 开头、无尾斜杠、无 .. / ? / #
  corsOrigins: # 允许的浏览器 Origin；默认仅 Vite 开发端口
    - http://localhost:5173
    - http://127.0.0.1:5173
  # apiToken: "<16–256 字符的随机字符串>"   # init --yes 默认自动生成并只打印一次；配置后本机直连与网关工作台都需 token
  # tls:                         # 配置后控制 API 与网关都改用 HTTPS
  #   certFile: /etc/devdock/tls/cert.pem
  #   keyFile: /etc/devdock/tls/key.pem
  logLevel: info # fatal | error | warn | info | debug | trace | silent

gateway:
  upstreamTimeoutMs: 30000 # 100 .. 600000；HTTP 转发/WS 握手超时（SSE 收到头后取消）
  maxBodyBytes: 10485760 # 10 MiB；1024 .. 1_073_741_824（1 GiB）

security:
  allowedUpstreamHosts: [] # 额外放行的 upstream 主机（默认已允许本机/内网）；最多 100 条
```

> 上面的注释是说明，不是合法 YAML 的可选项本身；要启用某个字段，请取消注释并填入真实值。`init --yes` 生成的配置会包含必填项与实际值（含自动生成的 `apiToken`），请妥善保管。

## 4. 字段详解

### 4.1 顶层与 `dataDir`

| 字段      | 类型           | 默认                     | 说明                                               |
| --------- | -------------- | ------------------------ | -------------------------------------------------- |
| `version` | `1`            | `1`                      | 配置版本；当前只接受字面量 `1`                     |
| `dataDir` | 字符串（必填） | `init` 默认 `~/.devdock` | 数据目录；相对路径按配置文件所在目录解析；不能为空 |

数据目录结构：

```text
<dataDir>/
  devdock.db                 # SQLite 主库（docs、docs_fts、doc_repos、index_errors、proxy_routes、meta）
  devdock.db-wal             # WAL 模式运行时存在
  devdock.db-shm             # WAL 模式运行时存在
  logs/server.log            # serve --daemon 时服务端日志（pino JSON）
  devdock.pid                # serve --daemon 写入的进程号
  repos/                     # 服务端文档仓库检出目录（仅 docs add 后出现）
    <name>/                  # git sparse checkout（只含所选 folder 与 .git/）
      <folder>/              # 被索引的文档文件夹
```

数据库在首次启动服务或 `index` 时自动创建并迁移，无需手工 `sqlite3` 操作。数据库是本地索引/路由/仓库登记，**删除它不会删除你的 Markdown 源仓库**；但 `doc_repos` 登记也会丢失，需要重新 `docs add` 仓库（检出目录不自动重新登记）。v0.3.0 起没有 `compose/`、`runner-config.yaml` 或 Docker 卷；旧 v0.2.x 的 `<dataDir>/compose/` 不再被读取，可自行确认后清理。

### 4.2 `docs`

| 字段           | 默认                                                              | 约束与行为                                                               |
| -------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `ignore`       | `.git`、`.obsidian`、`.trash`、`node_modules`、`dist`、`coverage` | 最多 100 项；在**仓库检出文件夹内**按路径段匹配；以 `.` 开头的段总会跳过 |
| `maxFileBytes` | `2097152`（2 MiB）                                                | 1024 – 52428800；超过的单文件不解析并记入 `index_errors`（移除旧索引）   |

- 没有 `roots` / `watch`：v0.4.0 起不再索引本地目录、不监听文件变化；文档全部来自 `doc_repos` 中登记的 GitHub / Gitea 仓库。
- 文档仓库由 `sciwork docs add <url>` 或 Web「添加仓库」创建：服务端克隆/检出到 `<dataDir>/repos/<name>/<folder>`，写入 `doc_repos` 并索引。文档 ID 为 `<name>/<相对检出文件夹路径>`。
- `docs remove <name>` 删除该仓库文档、索引错误、检出目录与 `doc_repos` 记录（不改配置）；`docs sync` 重新 fetch+reset 并重索引。
- 修改 `docs.ignore` / `docs.maxFileBytes` 后重启 `serve`，再 `pnpm sciwork index`（或 Web `/index` 重建）使其生效。
- 详见 [GitHub / Gitea 文档仓库导入](./docs-import.md) 与 [文档库、索引与搜索](./search.md)。

### 4.3 `server`

| 字段                          | 默认                                             | 说明                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host` / `port`               | `127.0.0.1` / `3001`                             | 控制 API 与 Web 静态站点的监听地址（**仅本机**）；也是 `sciwork serve --daemon` 健康检查的地址                                                                                                                                                                                                                                          |
| `gatewayHost` / `gatewayPort` | `0.0.0.0` / `80`（新配置）                       | 网关监听地址；服务器可直接部署；本机用 `localhost`（80 省略端口）；必须与 `server.port` 不同。**已有配置显式值保留**（旧 `127.0.0.1:8080` 不会强制改）；80 被占用/无权限时可用 env 或改配置（如 `127.0.0.1:18480`）                                                                                                                     |
| `workbenchPath`               | `/devdock`                                       | 网关内置工作台路径；**不能是根 `/`**、必须以 `/` 开头、**无尾斜杠**、不含 `..`/`?`/`#`；如 `/console`；`routes` 的 `prefix` 不能占用该路径及子树；env `DEVDOCK_WORKBENCH_PATH`；根路径 `/` 在无根路由时为导航门户                                                                                                                       |
| `corsOrigins`                 | `http://localhost:5173`、`http://127.0.0.1:5173` | 合法 URL 数组，最多 50 个；只对列表内的 `Origin` 返回 `Access-Control-Allow-Origin`；`pnpm dev:web` 的 Vite 开发端口已包含                                                                                                                                                                                                              |
| `apiToken`                    | `init` 自动生成（32 字符）；手工未设置时为空     | 16–256 字符；设置后除 `GET /api/v1/health` 外的所有管理 API（含 assets、经网关的 `/devdock/api/*`）都必须带 `x-api-token` 或 `Authorization: Bearer`（**本机直连也一样**）；缺失 401、错误 403。`init --yes` 在无 env/无现有值时会生成并只打印一次；Web 右上角「API 令牌」填入；CLI 自动读取配置；`status`/`doctor`/日志不输出 token 值 |
| `tls`                         | 未设置                                           | `{ certFile, keyFile }`，路径相对配置文件目录；设置后**控制 API 与网关都使用 HTTPS**（WebSocket 相应为 `wss://`）；不会自动申请或续期证书（无 ACME），替换证书后需重启；默认端口仍按配置（如 80/443 自行设）                                                                                                                            |
| `logLevel`                    | `info`                                           | `fatal` / `error` / `warn` / `info` / `debug` / `trace` / `silent`；服务端 pino 日志级别                                                                                                                                                                                                                                                |

**校验规则（启动/保存时强制）**：

1. `server.port !== server.gatewayPort`；
2. `server.host` 不是 `127.0.0.1` / `localhost` / `::1` 时，必须配置 `apiToken`（`gatewayHost: 0.0.0.0` 不强制，但强烈建议配置；默认 `init` 会生成）；
3. `server.workbenchPath` 必须非根 `/`、以 `/` 开头、无尾斜杠、不含 `..`/`?`/`#`；`DEVDOCK_WORKBENCH_PATH` 非法时中文报错、rc=1，不写文件；
4. 配置了 `apiToken` 时，除 `/api/v1/health` 外全部管理 API 都需要 token（本机直连与网关工作台都一样）；未配置时管理 API 仅回环来源可访问，且**经网关 `/devdock/` 的工作台 API 被拒绝**（仅静态资源/health 可用；本机控制台直连仍可用）；
5. `routes add` 的 `prefix` 不能等于或位于 `workbenchPath` 之下（默认 `/devdock`、`/devdock/`、`/devdock/x` 拒绝，`ROUTE_PREFIX_RESERVED`）；`/`（根/host 路由）与 `/devdock-extra` 允许；自定义 `/console` 时 `/console` 子树保留而 `/devdock` 可作普通路由。

> `apiToken` 只在配置里设置，不要写进 URL。Web 端会把用户输入的 token 存在浏览器 `localStorage`（`devdock.apiToken`）；在共享浏览器上使用后请清除。CORS 不是认证，不能替代 token。

### 4.4 `gateway`

| 字段                | 默认       | 说明                                                                                                            |
| ------------------- | ---------- | --------------------------------------------------------------------------------------------------------------- |
| `upstreamTimeoutMs` | `30000`    | 100–600000；HTTP 转发超时（与上游的连接/空闲超时）与 WebSocket 上游握手超时；SSE 在上游响应头到达后取消空闲超时 |
| `maxBodyBytes`      | `10485760` | 1024–1073741824；请求体上限（`Content-Length` 与 chunked 流都检查），超过返回 413 JSON                          |

### 4.5 `security`

| 字段                   | 默认 | 说明                                                                                                                                                                                                                          |
| ---------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowedUpstreamHosts` | `[]` | 最多 100 条、每条 ≤253 字符；在默认允许（本机/内网/`localhost`/`*.localhost`）之上**额外**放行；支持精确主机名、`*.suffix`（仅子域）、IP、CIDR（`ipaddr.js`）。命中即放行并跳过 DNS 结果校验（显式信任，注意 DNS 重绑定风险） |

详见 [proxy.md 的 SSRF 章节](./proxy.md#10-ssrf-策略与白名单)。

### 4.6 网关工作台 / 导航门户（v0.7.0）

- **根路径 `/`**：没有根路由时由网关渲染导航门户（title `sciwork · 服务导航`，列出 `/devdock/` 与启用路由/健康状态）；若你添加了匹配根路径的路由（如 host 路由 `prefix: /`），门户让位给路由。门户/工作台不计入 `proxy_routes`。
- **`/devdock/` 工作台**：`/devdock` → 308 `/devdock/`；`/devdock/` 返回控制台 SPA（服务器注入 `<base href="/devdock/">`；静态资源相对/同源；`/devdock/theme-boot.js` 200）；`/devdock/api/*` 去前缀代理到控制 API（`/devdock/api/v1/health` 免 token；其余按 `apiToken` 守卫；未配置 token 时经网关的工作台 API 被拒绝，本机直连仍可用）。
- **保留前缀**：`routes` 的 `prefix` 不能占用 `workbenchPath` 及子树（`/devdock`、`/devdock/`、`/devdock/x` 拒绝；`/` 与 `/devdock-extra` 允许）；自定义 `/console` 后 `/console` 子树保留而 `/devdock` 可作普通路由。
- **服务器部署**：默认网关 `0.0.0.0:80`，使用 `http://<域名>/devdock/`（80 省略端口）；控制 API 仍仅 `127.0.0.1:3001`。用户路由仍无认证，工作台 API 由 token 保护；对外建议加 TLS/反向代理/防火墙。
- **除内置工作台/门户（不在路由表）外不会自动创建任何用户路由**：Gitea 等请手动 `sciwork routes add --name gitea --prefix /gitea --strip-prefix --upstream http://127.0.0.1:3000` 或 Web `/routes`。

### 4.7 已移除的旧字段

| 字段                                                                                              | 状态                                                                                                            |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `docs.roots` / `docs.watch`                                                                       | **v0.4.0 起移除**；旧配置加载时忽略、保存后移除。文档来源改为 GitHub/Gitea 仓库 + `doc_repos`；不再索引本地目录 |
| `gitea.*`（deploy / image / webPort / sshPort / bindHost / domain / admin / exposure / database） | **v0.3.0 起移除**；旧配置加载时忽略、保存后移除。Gitea 请自行部署，用 `routes add` 接入、`docs add` 导入        |
| `runner.*`（deploy / image / name / labels / dockerJobs / registrationToken / autoGenerateToken） | **v0.3.0 起移除**；同上                                                                                         |
| `DEVDOCK_GITEA_WEB_PORT` / `DEVDOCK_GITEA_SSH_PORT` / `DEVDOCK_COMPOSE_PROJECT`                   | 不再生效（忽略）                                                                                                |

其它未知顶层键不会被忽略，仍会触发 `CONFIG_INVALID`。

## 5. 环境变量

环境变量用于 CI、容器或临时覆盖；优先级为：**进程环境变量（覆盖项） > 配置文件 > 字段默认值**。

### 5.1 服务端启动时读取（均已校验）

| 变量                                            | 作用                                                                                                              |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `DEVDOCK_CONFIG`                                | 配置文件路径（等价于 `--config`）                                                                                 |
| `DEVDOCK_HOST` / `DEVDOCK_PORT`                 | 覆盖 `server.host` / `server.port`；覆盖后重新整体校验                                                            |
| `DEVDOCK_GATEWAY_HOST` / `DEVDOCK_GATEWAY_PORT` | 覆盖 `server.gatewayHost` / `server.gatewayPort`（默认 0.0.0.0/80；旧配置显式值保留）                             |
| `DEVDOCK_WORKBENCH_PATH`                        | 覆盖 `server.workbenchPath`（如 `/console`；必须非根、以 `/` 开头、无尾斜杠、无 `..`/`?`/`#`；非法中文报错 rc=1） |
| `DEVDOCK_LOG_LEVEL`                             | 覆盖 `server.logLevel`（`fatal`…`silent`）                                                                        |
| `DEVDOCK_API_TOKEN`                             | 覆盖/提供 `server.apiToken`（16–256 字符；仅运行时/init 用，不写回配置除非 init 场景）；不打印完整值              |
| `DEVDOCK_WEB_DIST_DIR`                          | 静态 Web 构建产物目录（默认 `apps/web/dist`）                                                                     |
| `DEVDOCK_LOG_FILE`                              | 把 pino 日志写入指定文件（自动创建父目录）；设置后不再写 stdout                                                   |
| `NODE_ENV`                                      | 标准 Node 环境（如 `production`）                                                                                 |

> 无效值会启动失败（`ConfigError`，非 0 退出）。`DEVDOCK_API_TOKEN` 若用来覆盖，也需满足 16–256 字符。

### 5.2 CLI / 开发相关

| 变量                                                                              | 作用                                                                                                                                   |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `DEVDOCK_NO_OPEN`                                                                 | `1` 时 `sciwork open` 只把**网关工作台 URL** 打印到 stdout，不调用系统打开器                                                           |
| `DEVDOCK_DEBUG`                                                                   | `1` 时 CLI 错误输出堆栈（默认只给简洁中文信息）                                                                                        |
| `DEVDOCK_SERVER_MODE`                                                             | `auto`（默认）/ `source` / `dist`：`serve` 选择 tsx 源码还是构建后的 server                                                            |
| `DEVDOCK_SKIP_WEB_BUILD`                                                          | `1` 时 `init` 不自动构建缺失的 Web 产物                                                                                                |
| `DEVDOCK_SERVE_TIMEOUT_MS`                                                        | `serve --daemon` / `init` 等待后台 server 健康检查的超时毫秒数，默认 `120000`（1000–600000）；超时才终止启动中的进程并输出脱敏日志尾部 |
| `DEVDOCK_DATA_DIR`                                                                | 仅 `init`：新配置的 `dataDir`（默认 `~/.devdock`）；已有配置时沿用配置值                                                               |
| `DEVDOCK_HOST` / `DEVDOCK_PORT` / `DEVDOCK_GATEWAY_HOST` / `DEVDOCK_GATEWAY_PORT` | 仅 `init`：写入新配置的 host/port（也作为运行时覆盖）                                                                                  |
| `DEVDOCK_WORKBENCH_PATH`                                                          | 仅 `init`/服务端：写入/覆盖工作台路径（如 `/console`）                                                                                 |
| `DEVDOCK_API_TOKEN`                                                               | 仅 `init`：写入/沿用为 `server.apiToken`（不打印完整值）；服务端也可用来覆盖运行时 token                                               |
| `HOME`                                                                            | 决定默认配置路径 `$HOME/.config/devdock/config.yaml` 与 `~` 展开；e2e 可指向临时目录以隔离配置                                         |
| `NO_COLOR` / `FORCE_COLOR`                                                        | 控制 CLI 颜色输出                                                                                                                      |

示例：

```bash
# 临时换网关端口 + token（不修改 config.yaml）——例如 80 被占用/无权限
DEVDOCK_GATEWAY_HOST=127.0.0.1 DEVDOCK_GATEWAY_PORT=18480 \
DEVDOCK_API_TOKEN="$(openssl rand -hex 24)" pnpm sciwork serve --daemon
# 工作台：http://127.0.0.1:18480/devdock/（open 会按实际 env 计算）

# init --yes 隔离 e2e：独立 HOME、dataDir、端口（网关改用 18480，避免占用 80）
HOME=/tmp/devdock-e2e-home \
DEVDOCK_DATA_DIR=/tmp/devdock-e2e-home/data \
DEVDOCK_PORT=13401 DEVDOCK_GATEWAY_HOST=127.0.0.1 DEVDOCK_GATEWAY_PORT=18480 \
node apps/cli/dist/index.js init --yes
# 配置写入 $HOME/.config/devdock/config.yaml（上例为 /tmp/devdock-e2e-home/.config/devdock/config.yaml）
```

> 在 `serve --daemon` 时，CLI 会把 DEVDOCK_HOST/PORT、DEVDOCK_GATEWAY_*、DEVDOCK_WORKBENCH_PATH 等环境变量传递给后台 server 进程；端口/路径覆盖不会写回 `config.yaml`（`init --yes` 例外——它会把 host/端口/workbenchPath 覆盖写入新配置）。`DEVDOCK_DATA_DIR` 只影响 `init` 生成的配置，不会被服务端运行时读取。`DEVDOCK_GITEA_*` / `DEVDOCK_COMPOSE_PROJECT` 已移除。

## 6. TLS（非 ACME）

```yaml
server:
  host: 0.0.0.0
  port: 3443
  gatewayHost: 0.0.0.0
  gatewayPort: 8443
  workbenchPath: /devdock
  apiToken: '<至少 16 字符的随机字符串>'
  tls:
    certFile: /etc/devdock/tls/fullchain.pem
    keyFile: /etc/devdock/tls/privkey.pem
```

- 配置 `server.tls` 后，**控制 API/Web（3443）与网关（8443）都用 HTTPS 服务**；WebSocket 用 `wss://`；默认端口（80）与 TLS 不冲突，可自行设置 443 等；
- `certFile` / `keyFile` 必须存在且可读，否则启动失败；相对路径相对配置文件目录；
- 不包含 ACME / 自动签发 / 自动续期；请使用你自己的证书（内部 CA、Let's Encrypt 的 certbot 等工具签发后指向文件），续期后重启服务；
- 证书需覆盖你访问用的主机名（如 `sciwork.example.com`）；自签证书浏览器会告警，需手动信任或使用内部 CA；
- TLS 只是传输层加密，不会替代 `apiToken`；绑定非回环控制地址时务必同时配置 `apiToken`；
- 修改证书/端口后需重启；`sciwork status` 打印的 URL 仍使用 `http://` 字面量，HTTPS 下请手动改用 `https://`（见 [README 的已知限制](../../README.md#已知限制与下一步)）。

## 7. 从旧版升级到 v0.7.0

### 7.1 从 v0.6.x 升级

- **新默认仅用于新配置**：控制 `127.0.0.1:3001`、网关 `0.0.0.0:80`、`server.workbenchPath=/devdock`。**已有配置的显式值保留**：旧 `gatewayHost`/`gatewayPort`（常见 `127.0.0.1:8080`）不会被强制改；`open`/`status` 按实际配置生成工作台 URL（如 `http://localhost:8080/devdock/`）。要换新默认可编辑配置或重新 `init`；
- **新增 `server.workbenchPath`**（默认 `/devdock`；env `DEVDOCK_WORKBENCH_PATH`）。根 `/` 在无根路由时为导航门户，`/devdock/` 代理到控制台；路由 `prefix` 不能占用 workbenchPath 子树（`ROUTE_PREFIX_RESERVED`）；`/`、`/devdock-extra` 不保留；
- **API 令牌**：v0.6.x 配置可能没有 `apiToken`。`init --yes`（或交互确认“是”）会在无 `DEVDOCK_API_TOKEN` 且无现有 `apiToken` 时自动生成 32 字符 token 并只打印一次；已有 token/env 优先并保留（`DEVDOCK_API_TOKEN` 有值时 init 也会写入 0600 配置，运行时 env 仍覆盖；不想持久化 env secret 可留意）。配置后本机直连 Web 与网关工作台都要在右上角「API 令牌」填入；未配置时经网关 `/devdock/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`（本机直连仍可用）；
- **`open` 默认打开工作台**（不再默认 3001）；`status` 增加 `gateway.portalUrl/workbenchUrl` 与 `apiTokenConfigured`；`doctor` 新增 API 令牌检查（未配置 warn，不改退出码）；
- **不会自动创建路由**（v0.3.0 起一直如此）；旧 `DEVDOCK_GITEA_*`/`DEVDOCK_COMPOSE_PROJECT` 仍无效。

### 7.2 从 v0.4/v0.5/v0.6 的历史变更（配置侧）

- v0.4.0：文档来源仅 GitHub/Gitea 仓库；`docs.roots`/`docs.watch` 被忽略并在保存后移除；旧本地 roots 索引不迁移、旧 v0.3 sidecar 导入不自动注册，需重新 `docs add`；DB migration v2 只新增 `doc_repos`；
- v0.5.0：KaTeX 数学公式（`$...$` / `$$...$$`）无需新配置；
- v0.6.0：配色/布局/主题文案变更无需新配置；v0.6.1：仅手动刷新无需新配置。

### 7.3 从 v0.2.x 升级

- `gitea` / `runner` 段会被忽略，`init --yes` 重写后移除；旧管理员密码、runner token、Postgres 密码不残留；旧 Docker 容器/卷/数据不自动删除（自行评估清理）；
- `up`/`down`/`restart`/`logs`、`open gitea`、`gitea.*`/`runner.*` 与自动 `gitea` 路由已移除；Gitea 自行部署，用 `routes add` 接入、`docs add` 导入；
- `DEVDOCK_GITEA_*`、`DEVDOCK_COMPOSE_PROJECT` 等变量不再生效；`DEVDOCK_DATA_DIR`、`DEVDOCK_SERVE_TIMEOUT_MS` 等仍有效。

## 8. 修改配置的标准流程

```bash
# 1) 编辑配置文件（路径以实际为准；建议保持 0600 权限）
chmod 600 ~/.config/devdock/config.yaml

# 2) 停止正在运行的后台服务（前台 serve 直接 Ctrl+C）
pnpm sciwork serve --stop

# 3) 重新启动并确认健康
pnpm sciwork serve --daemon
curl -s http://127.0.0.1:3001/api/v1/health
pnpm sciwork status
```

- 路由（`proxy_routes`）不写在 `config.yaml` 中，由 Web `/routes` 或 `sciwork routes` 管理，修改后**热生效**，无需重启；工作台/门户不在路由表中；
- 文档仓库（`doc_repos`）不写在 `config.yaml` 中，通过 `docs discover/add/list/sync/remove` 或 Web 管理；`docs` 命令全部走 API（需服务在线），不要直接改 DB；
- 修改 `docs.ignore` / `docs.maxFileBytes` 需要重启并重建索引（`pnpm sciwork index` 或 Web `/index`）；
- 改 `server.*` / `gateway.*` / `security.*` 后，重启 `serve`；改 `apiToken` 后所有已打开的 Web 需用新 token 重新填入右上角「API 令牌」；
- 不要直接改 SQLite 的 `proxy_routes` / `doc_repos` 表来绕过 API/CLI——服务下次写入会覆盖或忽略；需要离线写路由时请用 `sciwork routes`（服务未运行会直写 DB 并提示启动后生效）；文档仓库请等 `serve` 运行后用 `docs` 命令。

## 9. 相关阅读

- [安装与快速开始](./installation.md)
- [反向代理与路由](./proxy.md)（工作台/门户/保留前缀/健康检查）
- [文档库、索引与搜索](./search.md)
- [GitHub / Gitea 文档导入](./docs-import.md)
- [故障排查](./troubleshooting.md)
- [安全边界](./security.md)
- [README](../../README.md)
