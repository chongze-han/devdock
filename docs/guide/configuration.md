# 配置参考

> 适用于 devdock 0.2.x。字段定义以 `packages/shared/src/config.ts` 为准；本页与之一致，并补充行为说明。

devdock 的配置是一个 YAML 文件，通常由 `pnpm devdock init` 生成，也可以手工编辑。**配置只在服务启动时读取**；修改后需要重启控制 API/网关（`pnpm devdock serve --stop` 后重新 `serve --daemon`，或重启前台 `serve`）。

## 1. 配置文件位置与优先级

```text
--config <path>   >   DEVDOCK_CONFIG   >   ~/.config/devdock/config.yaml
```

- 默认路径：`~/.config/devdock/config.yaml`；Windows 下对应 `%USERPROFILE%\.config\devdock\config.yaml`（建议在 WSL 中运行，见 [安装指南](./installation.md)）；
- `--config` 是全局参数，可放在命令前或后：`pnpm devdock --config /tmp/a.yaml status` 或 `pnpm devdock status --config /tmp/a.yaml`；
- 配置中的相对路径（`dataDir`、`docs.roots[].path`、`server.tls.certFile/keyFile`）**相对配置文件所在目录**解析；`~` 展开为当前用户主目录；保存时统一写成绝对路径；
- 文件为 YAML；未知字段会被拒绝（各层都是 strict 对象），拼错键名会导致启动失败并给出字段路径；
- 写入由 devdock 自己完成时：递归创建父目录（0700），临时文件 + rename 原子替换，POSIX 下权限 **0600**（可能含管理员密码、API token、runner token）；
- 配置包含敏感信息，请勿提交到 Git、不要发到聊天/Issue 中。

## 2. 最小示例

```yaml
version: 1
dataDir: ~/.devdock
docs:
  roots:
    - name: sample
      path: ~/devdock/docs/sample
```

其余字段都有默认值。`version` 可省略（默认 1），但推荐保留。

## 3. 完整参考（含默认值）

```yaml
version: 1

# 数据目录：SQLite、日志、pid、生成的 compose/runner 配置都在这里
dataDir: ~/.devdock

docs:
  roots: # 必填，1–32 个
    - name: sample # 文档 ID 的第一段；[A-Za-z0-9][A-Za-z0-9._-]*，≤40，不区分大小写唯一
      path: ~/devdock/docs/sample
  watch: true # 监听文件变化并增量重建索引
  ignore: # 按路径段忽略；默认值如下
    - .git
    - .obsidian
    - .trash
    - node_modules
    - dist
    - coverage
  maxFileBytes: 2097152 # 2 MiB；范围 1024 .. 52_428_800（50 MiB）

server:
  host: 127.0.0.1 # 控制 API + Web 监听地址
  port: 3001 # 控制 API + Web 端口
  gatewayHost: 127.0.0.1 # 网关监听地址
  gatewayPort: 8080 # 网关端口
  corsOrigins: # 允许的浏览器 Origin；默认仅 Vite 开发端口
    - http://localhost:5173
    - http://127.0.0.1:5173
  # apiToken: "<16–256 字符的随机字符串>"   # 配置后所有管理 API（health 除外）都要带 token
  # tls:                         # 配置后控制 API 与网关都改用 HTTPS
  #   certFile: /etc/devdock/tls/cert.pem
  #   keyFile: /etc/devdock/tls/key.pem
  logLevel: info # fatal | error | warn | info | debug | trace | silent

gateway:
  upstreamTimeoutMs: 30000 # 100 .. 600000；HTTP 转发/WS 握手超时（SSE 收到头后取消）
  maxBodyBytes: 10485760 # 10 MiB；1024 .. 1_073_741_824（1 GiB）

security:
  allowedUpstreamHosts: [] # 额外放行的 upstream 主机（默认已允许本机/内网）；最多 100 条

gitea:
  deploy: false # true 时必须有 admin，且四个端口互不相同
  image: gitea/gitea:1.26
  webPort: 3000 # 宿主机端口
  sshPort: 2222 # 宿主机端口
  bindHost: 127.0.0.1 # Gitea 端口绑定的宿主机地址
  domain: localhost # Gitea 对外域名（用于 ROOT_URL / clone 地址）
  # admin:                       # deploy: true 时必填
  #   username: admin
  #   email: admin@example.com
  #   password: "<8–128 字符强密码>"
  database:
    type: sqlite # 默认；Postgres 示例见下（仅配置文件设置；init 不询问）
  # database: # 改为 Postgres 时，用下面的块替换上面的 database
  #   type: postgres
  #   image: postgres:16-alpine
  #   database: gitea
  #   username: gitea
  #   password: "<8–128 字符强密码>" # 必填
  exposure:
    mode: path # direct | path | subdomain
    pathPrefix: /gitea # path 模式的前缀；以 / 开头

runner:
  deploy: false # 需要 gitea.deploy: true
  image: gitea/act_runner:latest
  name: devdock-runner # [A-Za-z0-9][A-Za-z0-9._-]*，≤60
  labels:
    - 'ubuntu-latest:docker://docker.gitea.com/runner-images:ubuntu-latest'
  dockerJobs: true # true 时挂载 docker.sock；仅用于可信仓库
  # registrationToken: "<8–500 字符>"   # 手工 token；优先于自动获取
  autoGenerateToken: true # false 时必须提供 registrationToken
```

> 上面的注释是说明，不是合法 YAML 的可选项本身；要启用某个字段，请取消注释并填入真实值。`init --yes` 生成的配置会包含所有必填项与实际值（含密码/token），请妥善保管。

## 4. 字段详解

### 4.1 顶层与 `dataDir`

| 字段      | 类型           | 默认                     | 说明                                               |
| --------- | -------------- | ------------------------ | -------------------------------------------------- |
| `version` | `1`            | `1`                      | 配置版本；当前只接受字面量 `1`                     |
| `dataDir` | 字符串（必填） | `init` 默认 `~/.devdock` | 数据目录；相对路径按配置文件所在目录解析；不能为空 |

数据目录结构：

```text
<dataDir>/
  devdock.db                 # SQLite 主库（docs、index_errors、proxy_routes、meta、docs_fts 等）
  devdock.db-wal             # WAL 模式运行时存在
  devdock.db-shm             # WAL 模式运行时存在
  logs/server.log            # serve --daemon 时服务端日志（pino JSON）
  devdock.pid                # serve --daemon 写入的进程号
  compose/compose.yaml       # 生成的 Gitea/Runner（+ 可选 postgres）Compose（0600，含 token/数据库密码）
  compose/runner-config.yaml # 生成的 act_runner 配置（0600）
```

Gitea/Runner/Postgres 的持久化数据不在 `<dataDir>` 内，而在 Docker 命名卷：`<project>_gitea_data`、`<project>_runner_data`；`gitea.database.type: postgres` 时另有 `<project>_postgres_data`（Postgres 数据目录 `/var/lib/postgresql/data`）。卷名前缀随 `DEVDOCK_COMPOSE_PROJECT` 变化；`down --volumes` 会删除它们（不可恢复）。

数据库在首次启动服务或 `index` 时自动创建并迁移，无需手工 `sqlite3` 操作。数据库是本地索引/路由配置，**删除它不会删除你的 Markdown 源文件**；重建即可（`pnpm devdock index`）。

### 4.2 `docs`

| 字段           | 默认                                                              | 约束与行为                                                                                                     |
| -------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `roots`        | 无（必填）                                                        | 1–32 个 `{name, path}`；`name` 见上，不能重复（不区分大小写）；`path` 不存在时记录 root 级索引错误但不阻止启动 |
| `watch`        | `true`                                                            | 服务启动后 chokidar 监听全部根并增量重建索引；关闭后需手动 `pnpm devdock index` / 点击重建                     |
| `ignore`       | `.git`、`.obsidian`、`.trash`、`node_modules`、`dist`、`coverage` | 最多 100 项；按路径段匹配；以 `.` 开头的段总会跳过                                                             |
| `maxFileBytes` | `2097152`（2 MiB）                                                | 1024 – 52428800；超过的单文件不解析并记入 `index_errors`（移除旧索引）                                         |

`init` 默认把 `<cwd>/docs/sample`（存在时）登记为根 `sample`；否则登记 `<cwd>/docs` 为根 `docs`。多根场景下，每个根有独立名称，文档 ID 为 `<rootName>/<relPath>`。`devdock docs add <url>` 会把导入仓库的 docs 子目录登记为新根（`path` 为 `<dataDir>/repos/<rootName>/<subdir>`），并保留现有根与其他字段；`docs.roots` 在 server 启动时加载，变更后需重启 `serve`。详见 [从 GitHub / Gitea 导入 docs](./docs-import.md)。

### 4.3 `server`

| 字段                          | 默认                                             | 说明                                                                                                                                                                                                                                                                  |
| ----------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host` / `port`               | `127.0.0.1` / `3001`                             | 控制 API 与 Web 静态站点的监听地址；也是 `devdock serve --daemon` 健康检查的地址                                                                                                                                                                                      |
| `gatewayHost` / `gatewayPort` | `127.0.0.1` / `8080`                             | 网关监听地址；必须与 `server.port` 不同                                                                                                                                                                                                                               |
| `corsOrigins`                 | `http://localhost:5173`、`http://127.0.0.1:5173` | 合法 URL 数组，最多 50 个；只对列表内的 `Origin` 返回 `Access-Control-Allow-Origin`；`pnpm dev:web` 的 Vite 开发端口已包含                                                                                                                                            |
| `apiToken`                    | 未设置                                           | 16–256 字符；设置后除 `GET /api/v1/health` 外的所有 `/api/v1/*` 请求都必须带 `x-api-token: <token>` 或 `Authorization: Bearer <token>`（**本机回环访问也一样**）；缺失 401、错误 403。`/api/docs` 的静态 Swagger 页面不在 `/api/v1` 守卫内，但页面中的 API 调用受保护 |
| `tls`                         | 未设置                                           | `{ certFile, keyFile }`，路径相对配置文件目录；设置后**控制 API 与网关都使用 HTTPS**（WebSocket 相应为 `wss://`）；不会自动申请或续期证书（无 ACME），替换证书后需重启                                                                                                |
| `logLevel`                    | `info`                                           | `fatal` / `error` / `warn` / `info` / `debug` / `trace` / `silent`；服务端 pino 日志级别                                                                                                                                                                              |

**校验规则（启动/保存时强制）**：

1. `server.port !== server.gatewayPort`；
2. 配置了 `server.tls` 且 `server.host` 不是 `127.0.0.1`/`localhost` 时，必须配置 `apiToken`；
3. 绑定非回环地址时强烈建议同时配置 `apiToken`：未配置 token 时 `localOnlyGuard` 只允许回环来源，远端请求会被 403 拒绝（无论是否 TLS）；
4. `gitea.deploy: true` 时，`server.port`、`server.gatewayPort`、`gitea.webPort`、`gitea.sshPort` 四个端口必须互不相同。
5. `gitea.database.type: postgres` ⇒ 必须提供 `password`（8–128 字符）；`database` / `username` 必须匹配 `[A-Za-z_][A-Za-z0-9_]{0,62}`；默认 `image: postgres:16-alpine`、`database: gitea`、`username: gitea`。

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

### 4.6 `gitea`

| 字段                  | 默认                 | 说明                                                                                                                                                                                                                                        |
| --------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy`              | `false`              | 是否由 devdock 编排 Gitea；`true` 时 `admin` 必填                                                                                                                                                                                           |
| `image`               | `gitea/gitea:1.26`   | Gitea 镜像（本地不存在时 `up` 会 pull）                                                                                                                                                                                                     |
| `webPort` / `sshPort` | `3000` / `2222`      | 宿主机端口；与 `server.port`、`server.gatewayPort` 互不相同                                                                                                                                                                                 |
| `bindHost`            | `127.0.0.1`          | Gitea 端口绑定地址；改成 `0.0.0.0` 会暴露到局域网/公网，请先评估安全                                                                                                                                                                        |
| `domain`              | `localhost`          | Gitea 对外域名（小写合法主机名）；用于 `ROOT_URL` 与 SSH clone 地址                                                                                                                                                                         |
| `admin`               | 未设置               | `{username, email, password}`；`username` 1–39、`[A-Za-z0-9][A-Za-z0-9._-]*`；`email` 合法邮箱；`password` 8–128；`deploy: true` 时必填                                                                                                     |
| `database`            | `{ type: "sqlite" }` | Gitea 数据库类型；仅配置文件设置（`init` 不询问、默认 SQLite；已有 Postgres 配置重跑 `init` 会保留）。Postgres：`{type:"postgres", image?:"postgres:16-alpine", database?:"gitea", username?:"gitea", password:"8–128 必填"}`；详见下方说明 |
| `exposure.mode`       | `path`               | `path` / `subdomain` / `direct`，见 [docker.md §3](./docker.md#3-三种暴露方式giteaexposure)                                                                                                                                                 |
| `exposure.pathPrefix` | `/gitea`             | 仅 `path` 模式使用；以 `/` 开头，≤200 字符                                                                                                                                                                                                  |

**Gitea 数据库（`gitea.database`）**：

- 默认 `{ type: "sqlite" }`：使用 SQLite，数据文件位于 `gitea_data` 卷的 `/data/gitea/gitea.db`；`init` 向导不询问数据库类型，新配置写 SQLite。
- 可选 Postgres（**仅能通过配置文件设置**；已有 Postgres 配置重跑 `init` 会保留）：

  ```yaml
  gitea:
    database:
      type: postgres
      image: postgres:16-alpine # 默认
      database: gitea # 默认；标识符 [A-Za-z_][A-Za-z0-9_]{0,62}
      username: gitea # 默认；同上
      password: '<8–128 字符强密码>' # 必填
  ```

  compose 会新增私有 `postgres` 服务（同项目网络、不发布宿主端口、命名卷 `postgres_data`、`pg_isready` healthcheck），Gitea 改用 `GITEA__database__DB_TYPE=postgres` / `HOST=postgres:5432` / `NAME` / `USER` / `PASSWD` / `SSL_MODE=disable` 并 `depends_on: postgres: service_healthy`；runner 仍依赖 gitea healthy。`status` 只显示 gitea/runner（不显示 postgres 容器）。详见 [docker.md §11](./docker.md#11-可选gitea-使用-postgres)。

- `password` 敏感：写入 0600 的 `config.yaml` 与生成的 `compose.yaml`（Gitea/postgres 容器环境），不进日志/错误消息，但 `docker inspect` 对能访问 Docker 的用户可见；postgres 不发布宿主端口，仅在 `<project>_devdock` 私有网络内可达。已初始化数据卷后修改密码不会自动更新既有 Postgres 角色密码（见 [故障排查](./troubleshooting.md#gitea-使用-postgres-时起不来--健康检查失败)）。
- SQLite ↔ Postgres 切换**不会自动迁移数据**（分别保存在 `gitea_data` / `postgres_data`）；请先备份并用 Gitea 自带工具迁移。

`ROOT_URL` 推导：

- `direct` → `http://<domain>:<webPort>/`
- `path` → `http://<domain>:<gatewayPort><pathPrefix>/`
- `subdomain` → `http://gitea.<domain>:<gatewayPort>/`

### 4.7 `runner`

| 字段                | 默认                                                                      | 说明                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy`            | `false`                                                                   | `true` 时要求 `gitea.deploy: true`                                                                                                              |
| `image`             | `gitea/act_runner:latest`                                                 | runner 镜像                                                                                                                                     |
| `name`              | `devdock-runner`                                                          | runner 名称；1–60、`[A-Za-z0-9][A-Za-z0-9._-]*`                                                                                                 |
| `labels`            | `["ubuntu-latest:docker://docker.gitea.com/runner-images:ubuntu-latest"]` | 最多 30 条；每个 `label[:schema]` 字符串；`dockerJobs: false` 时需自行改为 host-only 标签（如 `ubuntu-latest:host`）                            |
| `dockerJobs`        | `true`                                                                    | true：挂载 `/var/run/docker.sock` 并让 runner 在 `<project>_devdock` 网络内启动作业容器；false：不挂 socket、不写 `docker_host`。**高风险选项** |
| `registrationToken` | 未设置                                                                    | 8–500 字符；配置后优先使用，不自动获取                                                                                                          |
| `autoGenerateToken` | `true`                                                                    | true 且未配置 token 时，通过 Gitea Admin API 获取 registration token；false 且无 token 时校验失败                                               |

> 自动获取的 runner token 不写回 `config.yaml`，只出现在生成的 `compose.yaml` 与容器环境里。`init` 的随机管理员密码则写入 `config.yaml`。

## 5. 环境变量

环境变量用于 CI、容器或临时覆盖；优先级为：**进程环境变量（覆盖项） > 配置文件 > 字段默认值**。

### 5.1 服务端启动时读取（均已校验）

| 变量                                            | 作用                                                                                    |
| ----------------------------------------------- | --------------------------------------------------------------------------------------- |
| `DEVDOCK_CONFIG`                                | 配置文件路径（等价于 `--config`）                                                       |
| `DEVDOCK_HOST` / `DEVDOCK_PORT`                 | 覆盖 `server.host` / `server.port`；覆盖后重新整体校验（端口冲突、非回环 token 规则等） |
| `DEVDOCK_GATEWAY_HOST` / `DEVDOCK_GATEWAY_PORT` | 覆盖 `server.gatewayHost` / `server.gatewayPort`                                        |
| `DEVDOCK_LOG_LEVEL`                             | 覆盖 `server.logLevel`（`fatal`…`silent`）                                              |
| `DEVDOCK_API_TOKEN`                             | 覆盖 `server.apiToken`（仅运行时，不写回配置）                                          |
| `DEVDOCK_WEB_DIST_DIR`                          | 静态 Web 构建产物目录（默认 `apps/web/dist`）；独立运行时选项                           |
| `DEVDOCK_LOG_FILE`                              | 把 pino 日志写入指定文件（自动创建父目录）；设置后不再写 stdout                         |
| `DEVDOCK_COMPOSE_PROJECT`                       | Compose 项目名（默认 `devdock`）；由 Docker 层读取，CLI 会透传                          |
| `NODE_ENV`                                      | 标准 Node 环境（如 `production`）                                                       |

> 无效值会启动失败（`ConfigError`，非 0 退出）。`DEVDOCK_API_TOKEN` 若用来覆盖，也需满足 16–256 字符。

### 5.2 CLI / 开发相关

| 变量                                                | 作用                                                                                                                                   |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `DEVDOCK_NO_OPEN`                                   | `1` 时 `devdock open` 只打印 URL，不调用系统打开器                                                                                     |
| `DEVDOCK_DEBUG`                                     | `1` 时 CLI 错误输出堆栈（默认只给简洁中文信息）                                                                                        |
| `DEVDOCK_SERVER_MODE`                               | `auto`（默认）/ `source` / `dist`：`serve` 选择 tsx 源码还是构建后的 server                                                            |
| `DEVDOCK_SKIP_WEB_BUILD`                            | `1` 时 `init` 不自动构建缺失的 Web 产物                                                                                                |
| `DEVDOCK_SERVE_TIMEOUT_MS`                          | `serve --daemon` / `init` 等待后台 server 健康检查的超时毫秒数，默认 `120000`（1000–600000）；超时才终止启动中的进程并输出脱敏日志尾部 |
| `DEVDOCK_DATA_DIR`                                  | 仅 `init`：新配置的 `dataDir`（默认 `~/.devdock`）；已有配置时沿用配置值                                                               |
| `DEVDOCK_GITEA_WEB_PORT` / `DEVDOCK_GITEA_SSH_PORT` | 仅 `init`：预设 Gitea 宿主机端口（未设置时用 3000/2222；合并现有配置后参与端口冲突检测与自动避让，便于隔离 e2e）                       |
| `HOME`                                              | 决定默认配置路径 `$HOME/.config/devdock/config.yaml` 与 `~` 展开；e2e 可指向临时目录以隔离配置                                         |
| `NO_COLOR` / `FORCE_COLOR`                          | 控制 CLI 颜色输出                                                                                                                      |

示例：

```bash
# 临时换端口 + token（不修改 config.yaml）
DEVDOCK_PORT=13001 DEVDOCK_GATEWAY_PORT=18080 DEVDOCK_API_TOKEN="$(openssl rand -hex 24)" \
  pnpm devdock serve --daemon

# 使用独立配置与数据目录
DEVDOCK_CONFIG=/tmp/devdock-e2e.yaml DEVDOCK_COMPOSE_PROJECT=devdock-e2e pnpm devdock up

# init --yes 隔离 e2e：独立 HOME、dataDir、端口、compose 项目
HOME=/tmp/devdock-e2e-home \
DEVDOCK_DATA_DIR=/tmp/devdock-e2e-data \
DEVDOCK_PORT=13001 DEVDOCK_GATEWAY_PORT=18080 \
DEVDOCK_GITEA_WEB_PORT=13000 DEVDOCK_GITEA_SSH_PORT=12222 \
DEVDOCK_COMPOSE_PROJECT=devdock-e2e \
node apps/cli/dist/index.js init --yes
# 配置写入 $HOME/.config/devdock/config.yaml（上例为 /tmp/devdock-e2e-home/.config/devdock/config.yaml）
```

> 在 `serve --daemon` 时，CLI 会把 DEVDOCK_HOST/PORT 等环境变量传递给后台 server 进程；端口覆盖不会写回 `config.yaml`（`init --yes` 例外——它会把 host/端口覆盖写入新配置）。`DEVDOCK_GITEA_*_PORT` / `DEVDOCK_DATA_DIR` 只影响 `init` 生成的配置，不会被服务端运行时读取。

## 6. TLS（非 ACME）

```yaml
server:
  host: 0.0.0.0
  port: 3443
  gatewayHost: 0.0.0.0
  gatewayPort: 8443
  apiToken: '<至少 16 字符的随机字符串>'
  tls:
    certFile: /etc/devdock/tls/fullchain.pem
    keyFile: /etc/devdock/tls/privkey.pem
```

- 配置 `server.tls` 后，**控制 API/Web（3443）与网关（8443）都用 HTTPS 服务**；WebSocket 用 `wss://`；
- `certFile` / `keyFile` 必须存在且可读，否则启动失败；相对路径相对配置文件目录；
- 不包含 ACME / 自动签发 / 自动续期；请使用你自己的证书（内部 CA、Let's Encrypt 的 certbot 等工具签发后指向文件），续期后重启服务；
- 证书需覆盖你访问用的主机名（如 `devdock.local`）；自签证书浏览器会告警，需手动信任或使用内部 CA；
- TLS 只是传输层加密，不会替代 `apiToken`；绑定非回环地址时务必同时配置 `apiToken`，并且不要随意放宽带 `ApiToken` 的 CORS 来源；
- 修改证书/端口后需重启；`devdock status` 打印的控制台 URL 仍使用 `http://` 字面量，HTTPS 下请手动改用 `https://`（见 [README 的已知限制](../../README.md#已知限制与下一步)）。

## 7. 修改配置的标准流程

```bash
# 1) 编辑配置文件（路径以实际为准；建议保持 0600 权限）
chmod 600 ~/.config/devdock/config.yaml

# 2) 停止正在运行的后台服务（前台 serve 直接 Ctrl+C）
pnpm devdock serve --stop

# 3) 重新启动并确认健康
pnpm devdock serve --daemon
curl -s http://127.0.0.1:3001/api/v1/health
```

- 路由（`proxy_routes`）不写在 `config.yaml` 中，由 Web `/routes` 或 `devdock routes` 管理，修改后**热生效**，无需重启；
- 文档目录变更后，watcher 可能自动感知；修改 `docs.roots` / `ignore` / `maxFileBytes` 需要重启服务；重启后首次扫描会做增量对账；
- 改 `gitea.*` / `runner.*` 后，用 `pnpm devdock up` 重新生成 compose 并应用（`restart` 不会重写 compose）；
- 改 `gitea.database` 同样需要 `pnpm devdock up` 重新生成 compose；切换 SQLite ↔ Postgres 不会自动迁移已有数据，切换前请备份并按 Gitea 工具迁移；首次初始化 Postgres 卷后再改 `password` 不会自动更新已有角色密码（见故障排查）。
- 改 `server.*` / `gateway.*` / `security.*` 后，重启 `serve`；
- 不要直接改 `<dataDir>/compose/*` 或 SQLite 的 `proxy_routes` 表来绕过配置——下次 `up` / 刷新会覆盖或忽略。

## 8. 相关阅读

- [安装与快速开始](./installation.md)
- [反向代理与路由](./proxy.md)
- [文档库、索引与搜索](./search.md)
- [Docker 部署](./docker.md)
- [故障排查](./troubleshooting.md)
- [安全边界](./security.md)
- [README](../../README.md)
