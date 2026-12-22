# Docker 部署：Gitea 与 Runner

> 适用于 devdock 0.1.x。相关：[README](../../README.md) · [配置参考](./configuration.md) · [故障排查](./troubleshooting.md) · [安全边界](./security.md)。

devdock 可以在本机 Docker 上编排一套「Gitea + act_runner」：Gitea 提供 Git 仓库 / Issues / Actions，runner 负责执行 CI 作业。整个过程由 `devdock up` / `init` 从配置生成并管理，**不修改** `local-workbench-*` 等已有容器。

> 本文命令中的 `pnpm devdock ...` 都假定在仓库根目录、WSL/Linux/macOS 的 shell 中执行。

## 1. 前置条件与快速开始

需要：

- Docker Engine（或 Docker Desktop）已安装并运行；
- Docker Compose v2（`docker compose version` 可用）；
- 当前用户有权访问 Docker（Linux/WSL 下加入 `docker` 组，或使用 root；见 [故障排查](./troubleshooting.md#docker-socket-权限)）；
- 端口 `3000`（Gitea Web）、`2222`（Gitea SSH）空闲，且与 `3001`、`8080` 不冲突（均可改）。

```bash
# 交互式：会询问是否部署 Gitea / Runner 等
pnpm devdock init

# 非交互：使用默认答案（部署 Gitea、生成管理员与 token、启用 path 暴露）
pnpm devdock init --yes

# 之后单独管理容器
pnpm devdock status
pnpm devdock up
pnpm devdock logs gitea --tail 100
pnpm devdock down            # 停止并移除容器，保留数据卷
pnpm devdock down --volumes  # 连同数据卷一起删除（不可恢复）
```

`init` 在 Docker 不可用时的行为：

- 交互模式：显示中文原因与修复提示，并询问「跳过 Docker 部署，仅启动文档服务」；选是则 `gitea.deploy` / `runner.deploy` 写为 `false`，仍会写配置并启动控制台/网关；选否则不写任何文件、非 0 退出；
- `pnpm devdock init --yes`：Docker 未安装 / daemon 未启动 / 无权限 / 缺 Compose 时**直接中文报错并非 0，不写配置**。

## 2. devdock 会生成什么

生成的编排文件在数据目录下（每次 `up` 重新生成，**不要手工编辑**，改配置才是正道）：

```text
<dataDir>/compose/compose.yaml           # Gitea + Runner（+ 可选 postgres）的 Compose 文件（含 token/数据库密码，0600）
<dataDir>/compose/runner-config.yaml     # act_runner 的 config.yaml（0600）
```

资源命名：

| 资源                             | 名称                                                        | 说明                                                                                              |
| -------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Compose 项目名                   | `devdock`（默认；可用 `DEVDOCK_COMPOSE_PROJECT` 覆盖）      | compose 文件顶格 `name`，所有 `docker compose` 命令带 `-p <project>`                              |
| 网络                             | `<project>_devdock`                                         | 独立 bridge 网络，Gitea 与 runner 在其中互通                                                      |
| Gitea 数据卷                     | `<project>_gitea_data`（compose key 为 `gitea_data`）       | Gitea 的 `/data`，SQLite 数据库 `/data/gitea/gitea.db` 在其中                                     |
| Runner 数据卷                    | `<project>_runner_data`（compose key 为 `runner_data`）     | runner 的 `/data`，包含注册后的 `.runner` 等                                                      |
| Postgres 数据卷（postgres 模式） | `<project>_postgres_data`（compose key 为 `postgres_data`） | Postgres 的 `/var/lib/postgresql/data`；仅 `gitea.database.type: postgres` 时创建，不发布宿主端口 |

容器策略：

- `restart: unless-stopped`；
- Gitea 带 `healthcheck`：容器内请求 `http://127.0.0.1:3000/api/healthz`；
- Gitea healthcheck 参数：`interval: 10s`、`timeout: 5s`、`retries: 12`、`start_period: 10s`；
- 端口只在 `gitea.bindHost`（默认 `127.0.0.1`）上暴露到宿主机：`gitea.webPort` → 容器 `3000`，`gitea.sshPort` → 容器 `22`；
- 镜像：`gitea.image`（默认 `gitea/gitea:1.26`）、`runner.image`（默认 `gitea/act_runner:latest`）及 postgres 模式的 `gitea.database.image`（默认 `postgres:16-alpine`）；`up` 时若本地不存在会先 `docker pull`。生产使用建议把浮动 tag 固定到具体版本或 digest。
- `gitea.database.type: postgres` 时额外启动私有 `postgres` 服务（同项目网络、无宿主端口、`restart: unless-stopped`、`pg_isready` healthcheck）；详见 §11。

### 2.1 Gitea 的关键环境变量

由 `renderComposeFile` 根据配置生成：

| 环境变量                                       | 值 / 来源                                                                          |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| `USER_UID` / `USER_GID`                        | `1000` / `1000`                                                                    |
| `GITEA__database__DB_TYPE`                     | `sqlite3`（默认）或 `postgres`（`gitea.database.type`）                            |
| `GITEA__database__PATH`                        | `/data/gitea/gitea.db`（仅 SQLite 模式）                                           |
| `GITEA__database__HOST`                        | `postgres:5432`（仅 Postgres 模式）                                                |
| `GITEA__database__NAME` / `USER`               | `gitea.database.database` / `gitea.database.username`（默认 `gitea`；仅 Postgres） |
| `GITEA__database__PASSWD`                      | `gitea.database.password`（仅 Postgres；敏感，不写日志）                           |
| `GITEA__database__SSL_MODE`                    | `disable`（仅 Postgres；依赖项目私有网络边界）                                     |
| `GITEA__server__DOMAIN` / `SSH_DOMAIN`         | `gitea.domain`（默认 `localhost`）                                                 |
| `GITEA__server__HTTP_PORT` / `SSH_LISTEN_PORT` | 容器内 `3000` / `22`                                                               |
| `GITEA__server__SSH_PORT`                      | `gitea.sshPort`（默认 `2222`，用于生成 clone 地址）                                |
| `GITEA__server__ROOT_URL`                      | 由 `gitea.exposure` 推导（见 §3）                                                  |
| `GITEA__security__INSTALL_LOCK`                | `true`（跳过安装向导）                                                             |
| `GITEA__service__DISABLE_REGISTRATION`         | `true`（关闭自助注册；账号由管理员创建）                                           |
| `GITEA__actions__ENABLED`                      | `true`（启用 Actions）                                                             |
| `GITEA__queue__TYPE`                           | `level`                                                                            |

> Postgres 模式下 Gitea 还声明 `depends_on: postgres: service_healthy`（详见 §11）。
>
> 首次启动后如需修改 Gitea 的这些设置，推荐改 `config.yaml` 再 `pnpm devdock up`（重新生成 compose），而不是直接改数据库/管理界面——否则下次 `up` 会被配置覆盖。

## 3. 三种暴露方式（`gitea.exposure`）

`ROOT_URL` 决定 Gitea 生成的链接、重定向与静态资源地址；`exposure.mode` 同时决定 `init` 是否创建 `gitea` 代理路由以及如何创建。

| 模式           | `ROOT_URL`                                                                        | 自动路由                                                                                                                                        | 浏览器访问                     |
| -------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `path`（默认） | `http://<domain>:<gatewayPort><pathPrefix>/`，默认 `http://localhost:8080/gitea/` | `name=gitea`，无 `host`，`prefix=<pathPrefix>`，**`stripPrefix: true`**，`upstream=http://127.0.0.1:<webPort>`，`healthCheck.path=/api/healthz` | `http://localhost:8080/gitea/` |
| `subdomain`    | `http://gitea.<domain>:<gatewayPort>/`，默认 `http://gitea.localhost:8080/`       | `name=gitea`，`host=gitea.<domain>`，`prefix=/`，`stripPrefix: false`，`upstream=http://127.0.0.1:<webPort>`，`healthCheck.path=/api/healthz`   | `http://gitea.localhost:8080/` |
| `direct`       | `http://<domain>:<webPort>/`，默认 `http://localhost:3000/`                       | 不创建路由                                                                                                                                      | `http://localhost:3000/`       |

> **实测要点（Gitea 1.26）**：`ROOT_URL` 带 `/gitea/` 时，Gitea 的 HTTP 路由仍在根路径（直连 `/gitea/api/healthz` 为 404，`/api/healthz` 为 200）。所以 path 模式的自动路由必须是 `prefix=/gitea` + **`stripPrefix: true`**：网关先去掉 `/gitea` 再转发。手动建路由时若写成 `stripPrefix: false`，会出现 404。详见 [proxy.md §5](./proxy.md#5-gitea-的三种暴露方式与自动路由)。

说明：

- `pathPrefix` 默认 `/gitea`，必须以 `/` 开头，不能包含 `?`、`#`、`\`、`..` 或连续斜杠；末尾 `/` 会被规范化掉；
- 切换模式后，只需修改配置并 `pnpm devdock up`（会重新生成 compose），再在 Web `/routes` 或 CLI 中确认 `gitea` 路由符合上表；
- `direct` 模式不建路由；如果之前存在同名 `gitea` 路由，需要手动删除（`pnpm devdock routes remove gitea`）；
- subdomain 模式依赖 `gitea.<domain>` 的域名解析：`*.localhost` 通常自动解析到回环；否则请在 hosts 文件或 DNS 中添加记录；网关只监听 `127.0.0.1` 时仅本机可访问。

## 4. 管理员账号

- 必须配置 `gitea.admin`（`username`、`email`、`password`），否则配置校验失败（`gitea.deploy: true` 时必填）；
- `pnpm devdock init` 会生成随机强密码（24 位，含大小写、数字与符号），**只在成功摘要里显示一次**；请立即保存到密码管理器；
- 配置写入 `config.yaml`（POSIX 权限 `0600`）。管理员的最终状态以配置为准：
  - 用户不存在：执行 `docker compose ... exec -T -u git gitea gitea admin user create ... --must-change-password=false`；
  - 用户已存在：执行 `change-password` 把密码同步为配置里的值；
- 密码不会写入日志或错误消息；但会出现在 compose 的 `GITEA__...` 环境与 `docker inspect` 中——能执行 Docker 命令的人都能看到，请按此评估权限；
- 修改 `gitea.admin.password` 后再 `up`（或 `restart`）即可让密码与配置重新一致。

> 登录入口：按 §3 的访问地址打开 Gitea，用 `gitea.admin.username` / 密码登录。首次登录后建议在 Gitea 里配置 SSH 公钥、关闭不需要的注册/联邦功能。

## 5. Runner 与注册 token

`runner.deploy: true` 时（需要 `gitea.deploy: true`），devdock 会生成并注册一个 act_runner 实例。

### 5.1 注册 token 的两种来源

| 配置                                                   | 行为                                                                                                                                                                    |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runner.registrationToken: "<token>"`                  | 优先使用你提供的 token（例如在 Gitea 管理后台 → Actions → Runners 中手工创建）                                                                                          |
| `runner.autoGenerateToken: true`（默认）且未配置 token | 使用管理员账号调用 Gitea API `POST <direct>/api/v1/admin/actions/runners/registration-token` 自动获取，写入生成的 compose 的 `GITEA_RUNNER_REGISTRATION_TOKEN` 环境变量 |
| `runner.autoGenerateToken: false` 且未配置 token       | 配置校验失败（`关闭自动生成 token 时必须提供 runner.registrationToken`）                                                                                                |

自动获取的 token：

- **不会写回 `config.yaml`**，只缓存在当前 DockerService 实例内并写入生成的 `compose.yaml`（`0600`）；`down` 后清空缓存；
- 不打印到日志/错误消息；但会出现在 compose 文件与容器环境（`docker inspect`）中，请注意宿主机权限；
- 获取失败时抛出中文 `DockerError` 并带 hint：去 Gitea 管理后台手动创建 runner token，然后写入配置的 `runner.registrationToken` 再重试。

> registration token 可能过期或被撤销；如果 runner 一直不上线，先重新 `pnpm devdock up` 让 devdock 重新获取，或在 Gitea 后台确认 token 有效。

### 5.2 Runner 容器配置

`<dataDir>/compose/runner-config.yaml`（挂载为 `/config.yaml:ro`）由 `renderRunnerConfig` 生成，关键内容（节选）：

```yaml
log:
  level: info
runner:
  file: .runner
  capacity: 1
  timeout: 3h
  insecure: false
  fetch_timeout: 5s
  fetch_interval: 2s
  labels: [...] # 来自 runner.labels
cache:
  enabled: true
container:
  network: devdock_devdock # <project>_devdock
  privileged: false
  valid_volumes: ['**'] # dockerJobs=false 时为 []
  docker_host: unix:///var/run/docker.sock # 仅 dockerJobs=true 时写入
  force_pull: false
  force_rebuild: false
```

Runner 容器的环境变量：`GITEA_INSTANCE_URL=http://gitea:3000`（容器网络内地址）、`GITEA_RUNNER_REGISTRATION_TOKEN`、`GITEA_RUNNER_NAME`、`GITEA_RUNNER_LABELS`、`CONFIG_FILE=/config.yaml`；挂载 `runner_data:/data` 与 `./runner-config.yaml:/config.yaml:ro`；依赖 Gitea `healthy`。

> 实际标签以 `runner-config.yaml` 里的 `runner.labels` 为准（实测 act_runner v0.6.1 会忽略 `GITEA_RUNNER_LABELS` 环境变量并提示以配置文件为准；两处都由 `config.runner.labels` 渲染，结果一致）。改标签时改 `config.yaml` 的 `runner.labels` 再 `pnpm devdock up`，不要只改 compose/环境变量。

配置 schema 的默认 labels 是 `ubuntu-latest:docker://docker.gitea.com/runner-images:ubuntu-latest`；`init` 新建配置且 `dockerJobs: false` 时会写入 host-only 的 `ubuntu-latest:host`（见 §5.3）。

### 5.3 `runner.dockerJobs`：是否允许 runner 启动作业容器

| `runner.dockerJobs`          | 行为                                                                                                                                                                                                  | 风险                                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `true`（配置 schema 默认值） | 挂载 `/var/run/docker.sock:/var/run/docker.sock`；runner 配置写入 `container.docker_host: unix:///var/run/docker.sock` 与 `container.network: <project>_devdock`；Docker 作业可以在同一网络里启动容器 | **高**：workflow 里的任意代码都可控制宿主机 Docker（等同 root）。仅用于你完全信任的仓库                       |
| `false`                      | 不挂载 `docker.sock`，不写 `docker_host`；`valid_volumes` 为空；适合 host-only 或非 Docker 作业                                                                                                       | 需要把 `runner.labels` 改成不依赖 Docker 的标签（如 `ubuntu-latest:host`），否则 docker:// 标签的作业无法运行 |

`DockerService` 不会根据 `dockerJobs` 自动改写 `runner.labels`；`pnpm devdock init` 在交互中关闭 Docker 作业时会使用 host-only 默认标签（`ubuntu-latest:host`）。手动编辑配置时请一并改 `labels`，否则 runner 会按旧标签接活但无法创建容器。

> `act_runner` 的 host-only 作业需要宿主机上有相应工具链；`dockerJobs: false` 并不等于「安全沙箱」，只是缩小了攻击面。对不可信仓库，请不要给它任何 runner 或 Docker socket。

## 6. 命令与幂等行为

### 6.1 `pnpm devdock up`

`up` 是幂等的，重复执行会收敛到配置描述的状态。顺序大致如下（实现细节见 `@devdock/core/docker`）：

1. 检查 Docker 环境（`docker --version`、`docker info`、`docker compose version`）；
2. 生成 compose 与 runner 配置（0600）并确保镜像存在（不存在则 pull；postgres 模式还会确保 `gitea.database.image`）；
3. 校验端口：未运行本项目容器时检查 `server.port`、`server.gatewayPort`、`gitea.webPort`、`gitea.sshPort` 等；已有本项目运行容器时允许端口被占用；
4. `docker compose -f ... -p <project> up -d gitea` → 轮询 `http://127.0.0.1:<webPort>/api/healthz` 就绪（postgres 模式因 Gitea `depends_on: postgres: service_healthy`，会先创建并等待私有 postgres 就绪）；
5. 确保管理员账号（create / change-password）；
6. 获取/确认 runner token（若 `runner.deploy`）；
7. 写入完整的 compose 并 `up -d --remove-orphans` 启动 runner；
8. 返回操作结果与状态（CLI 打印地址与容器状态）。

失败时抛出中文 `DockerError`（含 hint），CLI 非 0 退出；不会打印管理员密码/token。

### 6.2 `down` / `restart` / `status` / `logs`

```bash
pnpm devdock down             # compose down --remove-orphans；保留 gitea_data / runner_data（postgres 模式还保留 postgres_data）卷
pnpm devdock down --volumes   # 额外加 --volumes：删除命名卷（postgres 模式含 postgres_data；数据不可恢复！）
pnpm devdock restart          # 默认重启全部服务（all）
pnpm devdock restart gitea    # 只重启 gitea
pnpm devdock restart runner   # 只重启 runner
pnpm devdock status           # 环境、Compose、容器状态、地址；Docker 不可用时不抛栈
pnpm devdock status --json
pnpm devdock logs             # 默认 gitea，最近 100 行
pnpm devdock logs runner --tail 200
```

- `down` 在 compose 文件不存在时视为「没有可清理的容器」，直接成功返回；
- `down --volumes` 会删除 `<project>_gitea_data` 与 `<project>_runner_data`（postgres 模式还会删除 `<project>_postgres_data`），包括 Gitea 的仓库、用户、Actions/数据库数据与 runner 注册信息；**执行前请确认**，默认的 `down` 不会删卷；
- `restart` 只重启容器，不重新生成配置；修改 `config.yaml` 后请用 `up`（或 `init`）重新生成；postgres 模式下 `restart`（all）会随 compose 重启全部服务（含 postgres），`restart gitea` 仅重启 Gitea、不会重启 postgres；
- `status` 在 Docker 不可用时仍返回可读信息（`environment` 标记 false、容器 `missing`、中文 `message`），不会抛栈；**`status` 只显示 gitea/runner，不显示 postgres 容器**（postgres 模式用 `docker compose ... ps/logs postgres` 查看）；
- Web `/services` 页面提供同样的状态查看、启动/重启/停止（带确认）与日志查看。

### 6.3 容器状态与日志来源

- 容器状态通过 Docker socket API（dockerode）按 compose 标签 `com.docker.compose.project=<project>` + `com.docker.compose.service=gitea|runner` 查找，再 inspect 得到 state/health/startedAt/exitCode；
- 环境检测依赖 `docker` CLI；**没有 Docker CLI 的机器上 `status` 会直接显示未安装**；
- `pnpm devdock logs` 走 `docker compose logs --no-color --tail N`；服务端自身日志在 `<dataDir>/logs/server.log`（daemon 模式），两者不要混淆；
- 需要在 Gitea 容器内排查时：`docker compose -f <dataDir>/compose/compose.yaml -p <project> logs --tail 100 gitea` 或 `docker exec`（注意不要修改已有 `local-workbench` 容器）；postgres 模式查看数据库日志：`docker compose -f <dataDir>/compose/compose.yaml -p <project> logs --tail 100 postgres`。

## 7. 数据、备份与清理

需要备份的内容：

1. `config.yaml`（`~/.config/devdock/config.yaml`）——包含管理员/令牌，请加密保存；
2. 数据卷 `<project>_gitea_data`（仓库、用户、Issue、Actions 数据）、可选 `<project>_runner_data`，以及 postgres 模式的 `<project>_postgres_data`（Gitea 数据库数据）；
3. 文档库与 `devdock.db`（`<dataDir>/devdock.db` 及 `-wal`/`-shm`）如果不在版本库中。

粗略的备份方式（先停服务更稳妥）：

```bash
# 先把卷导出为 tar（示例；卷名以 docker volume ls 为准）
docker run --rm -v devdock_gitea_data:/data:ro -v "$PWD":/backup alpine \
  tar czf /backup/gitea_data-$(date +%F).tgz -C /data .
```

清理：

```bash
pnpm devdock down --volumes    # 删容器 + 命名卷（postgres 模式含 postgres_data；保留配置、compose 文件与 devdock.db）
rm -rf ~/.devdock              # 删除数据目录（DB、日志、pid、生成的 compose、runner 配置）
rm -rf ~/.config/devdock       # 删除配置（含管理员密码/token，确认不再需要）
```

> 以上路径是默认值；若配置了自定义 `dataDir` / `--config`，请替换为实际路径。**不要**把 `rm -rf` 指向不确定的变量或根目录。

## 8. 端口、网络与多实例

默认端口：

| 端口   | 用途                                                       |
| ------ | ---------------------------------------------------------- |
| `3000` | Gitea Web（宿主机 `gitea.webPort`，绑定 `gitea.bindHost`） |
| `2222` | Gitea SSH（宿主机 `gitea.sshPort`，绑定 `gitea.bindHost`） |
| `3001` | devdock 控制 API + Web                                     |
| `8080` | devdock 网关                                               |

`init` 会检测冲突并建议/选择空闲端口；`--yes` 自动选择空闲端口（已在运行的本项目沿用原端口）。手动改配置时，`gitea.deploy: true` 要求这四个端口互不相同（schema 校验）。

**本机可能有其它项目（如 `local-workbench`）占用 2222 等端口**：不要停止/删除它们。为 devdock 另行指定空闲端口即可，例如：

```yaml
server:
  port: 13001
  gatewayPort: 18080
gitea:
  webPort: 13000
  sshPort: 12222
```

需要临时跑一套隔离环境（例如 e2e）时，同时使用独立 `HOME`（决定配置路径）、独立 `dataDir`、`DEVDOCK_COMPOSE_PROJECT` 和不同端口。可以直接用 `init --yes` 的 `init` 专用环境变量一步生成隔离配置：

```bash
HOME=/tmp/devdock-e2e-home \
DEVDOCK_DATA_DIR=/tmp/devdock-e2e-data \
DEVDOCK_PORT=13001 DEVDOCK_GATEWAY_PORT=18080 \
DEVDOCK_GITEA_WEB_PORT=13000 DEVDOCK_GITEA_SSH_PORT=12222 \
DEVDOCK_COMPOSE_PROJECT=devdock-e2e \
node apps/cli/dist/index.js init --yes
# 配置写入 /tmp/devdock-e2e-home/.config/devdock/config.yaml（也可换成 pnpm devdock init --yes）

# 或者使用已有的独立配置文件
DEVDOCK_COMPOSE_PROJECT=devdock-e2e DEVDOCK_CONFIG=/tmp/devdock-e2e.yaml pnpm devdock up
```

> 只改 `DEVDOCK_COMPOSE_PROJECT` 而不改端口/配置，仍可能与真实部署争用端口/数据目录；反之只改端口不改项目名，会与同名 compose 项目冲突。两者要一起改。`DEVDOCK_GITEA_WEB_PORT` / `DEVDOCK_GITEA_SSH_PORT` / `DEVDOCK_DATA_DIR` 只被 `init` 读取；`DEVDOCK_COMPOSE_PROJECT` 由 CLI 透传给 Docker 层。

## 9. 在 Docker 容器里运行 devdock server

仓库提供了多阶段 `Dockerfile`，用于把**控制台 + 网关 + 文档服务**打包为镜像。它的边界：

- 镜像内**不包含** Docker CLI / Compose 插件，也没有挂载 Docker socket；
- 因此镜像内的 `devdock up/down/restart/logs/status` 对 Docker 的检测会显示「未安装 Docker」，`up` 等操作会报错——**这是预期行为**；
- 推荐用法：在宿主机（WSL/Linux）用 `pnpm devdock` 管理 Gitea/Runner 容器；容器镜像仅用于运行控制台/网关/文档服务，并把 `config.yaml` 挂进去（路由 upstream 指向容器能访问到的地址）；
- 如确实需要在容器内发起 Gitea 编排，需要自行在镜像中安装 `docker` CLI + `docker compose` 插件，并挂载 `/var/run/docker.sock`；这会带来很高的权限风险，且 `upstream` 中的 `127.0.0.1` 在容器里指向容器自身而非宿主机，需要相应调整（例如改上游地址或使用 host 网络），不是开箱即用。

镜像构建与运行示例见 [README 的 Dockerfile 章节](../../README.md#dockerfile容器化运行-server)。把 `gitea.deploy` 设为 `false` 的配置挂给容器，是最简单的用法。

## 10. 与安全相关的提醒

- `gitea.bindHost` 默认 `127.0.0.1`，只允许本机访问 Gitea；改为 `0.0.0.0` 或对外暴露前，请评估认证、TLS 与网络边界；
- `dockerJobs: true` 等于把宿主机 Docker 控制权交给 runner 作业；只对可信仓库启用；
- 管理员密码、runner token、API token 均为敏感信息：`config.yaml` 与 compose/runner 配置为 `0600`，但 `docker inspect` 对能访问 Docker socket 的用户可见；
- `act_runner:latest`、`postgres:16-alpine` 等为浮动 tag；如需可复现部署请指定明确 tag/digest；
- Postgres 模式：`gitea.database.password` 位于 0600 的 `config.yaml`/`compose.yaml` 与容器环境，`docker inspect` 对能访问 Docker 的用户可见；postgres 不发布宿主端口，不要为图方便把它映射到宿主机；首次初始化数据卷后再改密码不会自动更新既有角色密码，详见 §11；
- 不要将 Gitea 直接暴露在公网；如必须，请在前面加 TLS 终止与访问控制（devdock 网关本身不做认证）。

更多见 [安全边界](./security.md)。

## 11. 可选：Gitea 使用 Postgres

默认 `gitea.database: { type: sqlite }`（SQLite 文件在 `gitea_data` 卷的 `/data/gitea/gitea.db`），无需额外服务。需要 Postgres 时：

```yaml
gitea:
  database:
    type: postgres
    image: postgres:16-alpine # 默认
    database: gitea # 默认；标识符 [A-Za-z_][A-Za-z0-9_]{0,62}
    username: gitea # 默认；同上
    password: '<8–128 字符强密码>' # 必填
```

- **仅配置文件设置**：`init` 向导不询问，新配置默认 SQLite；已有 Postgres 配置重跑 `init` 会保留。改完执行 `pnpm devdock up` 重新生成 compose；`restart` 不重写配置。
- **compose 变更**（默认 SQLite 模式的布局与行为不变）：
  - 新增私有 `postgres` 服务：`image: gitea.database.image`、`restart: unless-stopped`、同一网络 `<project>_devdock`、**无 `ports`（不发布宿主端口）**、卷 `postgres_data:/var/lib/postgresql/data`；环境变量 `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` 来自配置；healthcheck 为 `pg_isready -U <username> -d <database>`（`interval: 10s`、`timeout: 5s`、`retries: 10`、`start_period: 10s`）。
  - Gitea：`depends_on: postgres: service_healthy`；数据库环境变量改为 `GITEA__database__DB_TYPE=postgres`、`GITEA__database__HOST=postgres:5432`、`NAME`、`USER`、`PASSWD`、`SSL_MODE=disable`。
  - runner：仍 `depends_on: gitea: service_healthy`，不变。
  - 命名卷新增 `postgres_data`（实际 `<project>_postgres_data`）；`down --volumes` 会同时删除它。
- **`up`**：额外确保 `gitea.database.image`（不存在则 pull）；首次 `compose up -d gitea` 因 `depends_on` 会先创建并等待私有 postgres healthy。`status` / `logs` 仍只显示 `gitea` / `runner`（**不显示 postgres 容器**）；用 `docker compose -f <dataDir>/compose/compose.yaml -p <project> ps` 看全部服务，`... logs --tail 100 postgres` 看数据库日志。
- **数据与备份**：Postgres 数据在 `<project>_postgres_data`（不是 `<dataDir>`）；备份需包含该卷（停服后 tar，或 `docker compose ... exec -T postgres pg_dump -U <user> <db>`）；`gitea_data` 仍含 Gitea 的仓库/附件等数据；`down --volumes` 同时删除 `gitea_data`、`postgres_data`、`runner_data`。
- **切换数据库**：SQLite ↔ Postgres 不会自动搬运已有数据；两者保存在不同卷中。切换前请备份，并用 Gitea 的 dump/restore 等工具迁移；切换后首次 `up` 会面对空库并重新初始化。
- **密码与安全**：`gitea.database.password` 会出现在 0600 的 `config.yaml`、`compose.yaml` 与 Gitea/postgres 容器环境；不进日志/错误消息，但 `docker inspect` 对能访问 Docker 的用户可见。Postgres 不发布宿主端口、仅项目私有网络可达；`SSL_MODE=disable` 依赖这层网络边界。首次初始化卷后再改 `password`，官方 Postgres 镜像不会更新已有角色密码——需在库内同步（如 `ALTER ROLE`）或重建 `postgres_data`（会丢数据；先备份），详见 [故障排查](./troubleshooting.md#gitea-使用-postgres-时起不来--健康检查失败)。
- **验证范围**：SQLite 与 Postgres 两条路径均已在 2026-12-22 通过真实 Docker 验证（SQLite e2e 启用 runner；Postgres e2e 设置 `runner.deploy=false`，runner 由 SQLite e2e 与单测覆盖）；Postgres 限制（仅配置文件、无自动迁移、密码修改不自动同步、`status` 不显示、`down --volumes` 删除 `postgres_data`、镜像 tag）仍适用。详见 README「验证方法与结果」。

## 12. 相关阅读

- [反向代理与路由](./proxy.md)（path / subdomain 的匹配与 `stripPrefix`）
- [配置参考](./configuration.md)
- [故障排查](./troubleshooting.md#docker-与-gitea--runner)
- [README](../../README.md)
