# 配置参考

> 适用于 sciwork **0.10.x**。字段定义以 `src/shared/config.ts` 为准；本页与之一致，并补充行为说明。

sciwork v0.10.0 是单应用、无 CLI 版本：配置由 **`node scripts/init-config.mjs`** 初始化/更新（或手工编辑），服务由 `node dist/server/index.js`（或 systemd）启动。配置只在进程**启动时读取**；修改后要重启（`systemctl restart sciwork` 或重新运行 node 进程）。

> **v0.10.0 标识全面统一（破坏性）**：默认配置 `~/.config/sciwork/config.yaml`（`SCIWORK_CONFIG`）、数据 `~/.sciwork`、DB `sciwork.db`、默认工作台 `/sciwork`、env `SCIWORK_*`、请求头 `x-sciwork-workbench-path`、浏览器键 `sciwork.apiToken`/`sciwork.theme`、日志 service `sciwork-server`。**旧前缀/旧默认路径/旧文件名不再读取、不自动迁移**；旧配置显式 `workbenchPath` 为旧默认值时须改 `/sciwork`；旧配置/数据需停服务→备份→移动/重命名→更新 env/systemd/Docker→重启→Web 重新填 token/主题；**该标识迁移本身 schema 与配置字段结构不变**。详见 [§7.1](#71-从-v09x-升级到-v0100破坏性标识统一)。
>
> **仓库分类/标签改造（0.10.0 同版本内，schema v3，破坏性 API）**：旧文档分类已移除；新增全局仓库分类字典（默认种子 科研仓库/软件仓库/课程笔记仓库）与按仓库标签定义；MCP 31 工具；首次启动会自动迁移 schema v3（新增 `repo_categories`/`repo_tags`/`taxonomy_events`、`docs` 去 `category` 加 `raw_tags`、`doc_repos` 加 `category_id`/`auto_register_tags`、旧标签转 `repo_tags`、旧分类分布写入历史事件；**不可回滚，升级前备份 DB**）。详见 [§7.1.1](#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移)。
>
> **v0.9.1 历史基线**：Docker 改为**根 `Dockerfile` 单应用 `sciwork` 镜像**（`docker build -t sciwork:local .`；不含其它服务容器/旧多容器部署/部署脚本）；容器内配置 `/config/sciwork.yaml`、数据 `/data`，挂载 `<config-dir>:/config`、`<data-dir>:/data`；v0.10.0 起需按 §7.1 更新标识。
>
> **v0.9.0 历史基线**：单应用重构（`src/server`/`src/client`/`src/shared`、单 package），**CLI 删除**；新增 MCP（`/mcp`，复用 `server.apiToken`）；`init-config` 取代旧 `init` 向导。v0.10.0 起标识统一，需迁移。
>
> **v0.8.0 历史**：曾引入可选多容器 Docker 部署（v0.9.1 已移除；配置字段结构不变）。
>
> **v0.7.0 历史**：网关默认 `0.0.0.0:80`、控制 `127.0.0.1:3001`、`server.workbenchPath=/sciwork`；根 `/` 门户；`/sciwork` 保留前缀；当时已有配置的显式 `gatewayHost`/`gatewayPort` 保留（v0.10.0 标识/默认路径迁移见 §7.1）。
>
> **v0.6.1 / 0.6.0 / 0.5.0 / 0.4.0 / 0.3.0 历史**：v0.6.1 仅手动刷新；v0.6.0 配色/界面/右树；v0.5.0 KaTeX；v0.4.0 文档只来自仓库（无 `docs.roots`/`docs.watch`）；v0.3.0 移除 CLI 的旧 Docker 编排（旧版 Gitea 编排字段加载时忽略并移除）。

## 1. 配置文件位置与优先级

```text
--config <path>（仅 init-config）  >  SCIWORK_CONFIG  >  ~/.config/sciwork/config.yaml
```

- 默认路径：`~/.config/sciwork/config.yaml`；`HOME`（Windows 为 `USERPROFILE`）决定默认路径；WSL/Linux 的 `~` 是 Linux 家目录（不是 `C:\Users\...`）。
- `SCIWORK_CONFIG` 对 **server 启动**与 `init-config` 都生效；`init-config` 的 `--config` 优先于它。
- 配置是 YAML；未知字段被拒绝（旧版 Gitea 编排字段与 `docs.roots`/`docs.watch` 例外：加载时自动忽略并在保存后移除）；YAML 语法/字段错误会给出中文错误与字段路径；校验失败进程不启动。
- 配置中的 `dataDir`、`server.tls.certFile/keyFile` 相对**配置文件所在目录**解析；`~` 展开；`init-config --data-dir` 的相对路径相对**当前目录**，写入时转为绝对路径。
- `init-config` 写入：自动创建父目录（0700），临时文件 + rename 原子替换，`chmod 0600`；`config.yaml` 可能含 API token，不要提交/外传。既有 token 默认不覆盖。
- **优先级**：进程环境变量（`SCIWORK_*`）> `config.yaml` > 字段默认值；环境变量覆盖后会整体重新校验（端口冲突/非回环 token 等）。`SCIWORK_API_TOKEN` 在服务端做运行时覆盖（不写回配置）；`init-config` 在**新建/补写 token/`--force`** 时也读取它作为新 token（不回显）。
- **不会自动加载 `.env`**：`.env.example` 只是服务端环境变量示例；可 `set -a; . ./.env; set +a` 或写入 systemd `EnvironmentFile`；`.env` 不要提交。**`init-config` 不自动读取 `.env`**；`SCIWORK_API_TOKEN` 需在 shell/env 中显式提供（新建/补写/`--force` 时作为新 token）。

## 2. 配置初始化：`scripts/init-config.mjs`

唯一“init”入口；只做配置/令牌，不启动服务、不构建、不管理进程/路由/文档。`scripts/init-config.mjs` 由根脚本 **`node scripts/init-config.mjs`** 运行（不需要 pnpm，只要 Node ≥20；依赖 `yaml` 已在根 node_modules，先 `pnpm install`）。

```bash
node scripts/init-config.mjs [选项]
node scripts/init-config.mjs --help
```

### 2.1 全部参数

| 选项                      | 默认                                                   | 说明                                                                                             |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `--config <path>`         | `~/.config/sciwork/config.yaml`（或 `SCIWORK_CONFIG`） | 配置路径；`--config` 优先；目录自动创建                                                          |
| `--data-dir <path>`       | `~/.sciwork`                                           | 数据目录（SQLite/`repos/`）；相对当前 cwd 解析并写绝对路径；未指定时沿用已有配置的 `dataDir`     |
| `--host <host>`           | `127.0.0.1`                                            | `server.host`（控制 API/Web/MCP）；默认仅本机；非回环需 token（自动生成）                        |
| `--port <port>`           | `3001`                                                 | `server.port`；1–65535；不能等于 `gatewayPort`                                                   |
| `--gateway-host <host>`   | `0.0.0.0`                                              | `server.gatewayHost`（网关 + 门户/工作台/MCP 入口）；只想本机用 `127.0.0.1`                      |
| `--gateway-port <port>`   | `80`                                                   | `server.gatewayPort`；1–65535；不能等于 `port`                                                   |
| `--workbench-path <path>` | `/sciwork`                                             | `server.workbenchPath`；非根 `/`、以 `/` 开头、无尾斜杠、无 `.`/`..`、仅 URL 安全字符、≤120 字符 |
| `--force` / `force`       | 关                                                     | 重新生成 `apiToken` 并覆盖配置；保留已有配置里的其它字段；未显式指定的选项沿用旧值               |
| `-h` / `--help`           | —                                                      | 打印帮助并退出 0                                                                                 |

- 同时支持 `--flag value` 与 `--flag=value`；未知参数/缺值/空值/非法端口/非法 `workbenchPath` → stderr 中文错误、退出码 1；选项值会 trim。**所有选项会先校验/试构造合并配置，即使已有 token 且未加 `--force` 也先报错不写**。
- `--config`、`--data-dir` 等相对路径在“当前 cwd”解析；`dataDir` 建议绝对路径（systemd 下更清晰）。
- 没有 `--token`/`--no-token`/`--yes`/`--start` 等旧 CLI 选项；token 默认自动生成 32 字符，或用环境变量 `SCIWORK_API_TOKEN` 指定（16–256、无换行；仅写入时生效、不回显）；`--force` 轮换。

### 2.2 行为、幂等与 `--force`

| 场景                                                                                                                           | 行为                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **无配置文件（首次）**                                                                                                         | 生成完整配置（`version: 1`、`dataDir`、`docs`、`server`（含 `apiToken`）、`gateway`、`security`）；token 默认 `randomBytes(24).toString('base64url')` → **32 字符**；若设置 `SCIWORK_API_TOKEN`（16–256、无换行）则用该值、不回显；原子写入 0600（WSL DrvFs 等未保留时 stderr 警告）；stdout 打印配置路径、数据目录、控制/网关/工作台、**API 令牌（仅本次显示，请立即保存）** |
| 已有配置 + 已有合法 `apiToken`，**无 `--force`**                                                                               | **原样保留**（不写文件、不重新生成、不打印 token）；仅提示已存在/默认不覆盖/需要时加 `--force`，退出码 0。**此时其它合法参数不会生效**（要改 host/port/dataDir 等：加 `--force` 并带所需参数，或手工编辑配置）；但脚本会先校验所有选项/试构造合并配置，非法参数仍报错不写；即使设置了 `SCIWORK_API_TOKEN` 也不覆盖已有 token                                                  |
| 已有配置但无 `apiToken`（或 <16 字符）                                                                                         | 保留已有字段/值，补写 token（默认随机 32 字符；若设置 `SCIWORK_API_TOKEN` 则用该值、不回显）；保存 0600；默认随机 token 打印一次；未指定选项沿用旧值                                                                                                                                                                                                                          |
| **`--force`**                                                                                                                  | 重新生成 token（默认随机 24 字节/32 字符；若设置 `SCIWORK_API_TOKEN` 则用该值、不回显）并重写配置；保留已有配置其它字段（`tls`、自定义 `docs`/`gateway`/`security` 等）；显式选项覆盖对应字段；默认随机新 token 打印一次。旧 token 立即失效                                                                                                                                   |
| 参数/校验错误（未知参数、端口非法/相等、`workbenchPath` 非法、已有 YAML 无法解析、写入时 `SCIWORK_API_TOKEN` 长度/换行非法等） | stderr 中文错误、退出码 1；**写入前失败，不产生半成品**；已有 token 未 `--force` 时仍会先校验选项/合并配置（非法参数报错）；已有 YAML 损坏请先修复/备份（`--force` 也不会绕过 YAML 解析失败）                                                                                                                                                                                 |
| 权限/IO 错误                                                                                                                   | 退出码 1；检查目录权限/磁盘；不会打印 token 到 stderr                                                                                                                                                                                                                                                                                                                         |

- **token 只打印一次**：新生成时 stdout 一行 `API 令牌（server.apiToken，仅本次显示，请立即保存）：...`；用 `SCIWORK_API_TOKEN` 指定时**不回显**（只提示已使用环境变量）；已有 token 不打印完整值；不写日志/其它文件。忘记 token 查看配置（0600）或 `--force` 轮换（会改所有客户端）。
- **保留字段**：`buildConfig` 会保留已有 `tls`、`docs`（未指定时的 ignore/maxFileBytes）、`gateway`、`security`、`corsOrigins`、`logLevel` 等；`--data-dir`/`--host`/`--port`/... 未指定时沿用已有配置（否则默认）。`--force` 不是“恢复默认”，是“重新生成 token 并重写（保留其它字段）”。
- **原子/权限**：临时文件 + rename；父目录 0700；`chmod 0600`。WSL `/mnt/c`（DrvFs）可能无法保留 0600，服务器 ext4 上请 `stat -c '%a %U:%G'` 核对；若运行用户与配置属主不同，确保其可读（建议 0600、属主=运行用户）。
- **不启动/不重载服务**：初始化后仍需 `pnpm build`（首次/更新后）与启动/重启服务；`init-config` 不会检查/修改 DB/路由/文档。
- **`SCIWORK_API_TOKEN`（init 侧）**：在**新建配置、补写 token 或 `--force`** 时作为新 token（16–256、不含换行；非法则报错不写；有效则不回显）；已有合法 token 且未 `--force` 时提前返回、不读取/不覆盖；它同时是服务端运行时覆盖变量。
- 路径：`--config` > `SCIWORK_CONFIG` > `~/.config/sciwork/config.yaml`；`HOME`/`USERPROFILE` 决定默认路径。

### 2.3 示例

```bash
# 本机开发/默认（~/.config/sciwork/config.yaml、~/.sciwork、127.0.0.1:3001、0.0.0.0:80、/sciwork）
node scripts/init-config.mjs

# 服务器标准路径（systemd 用；以运行用户或 chown）
sudo -u sciwork node scripts/init-config.mjs \
  --config /etc/sciwork/config.yaml --data-dir /var/lib/sciwork \
  --host 127.0.0.1 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80

# 轮换 token（保留其它字段；旧 token 失效；之后重启服务）
node scripts/init-config.mjs --config /etc/sciwork/config.yaml --force

# 已有配置只改网关端口（--force 会同时轮换 token；不需要轮换时请编辑配置）
node scripts/init-config.mjs --config /etc/sciwork/config.yaml --gateway-port 18080
```

> 注意最后一条：已有 token 且未 `--force` 时脚本**直接退出、不应用 `--gateway-port`**（幂等保护）。若只想改端口而不轮换 token：手工编辑配置后重启；或用 `--force --gateway-port 18080` 并接受新 token。
>
> 旧 CLI 的全部子命令已删除，不再提供；`SCIWORK_DATA_DIR` 等旧 init 变量不再读取。`SCIWORK_API_TOKEN` 不再是旧“向导自动持久化 env”语义：它是运行时覆盖变量，也可在 `init-config` 新建/补写/`--force` 时指定新 token（写入 0600 配置；运行时 env 仍覆盖）。

## 3. 完整参考（含默认值）

```yaml
version: 1

# 数据目录：SQLite（sciwork.db）、repos/ 检出副本；运行时必需可写
dataDir: ~/.sciwork

docs:
  ignore: ['.git', '.obsidian', '.trash', 'node_modules', 'dist', 'coverage']
  maxFileBytes: 2097152 # 2 MiB；1024 .. 52428800（50 MiB）

server:
  host: 127.0.0.1 # 控制 API/Web/MCP；仅本机
  port: 3001
  gatewayHost: 0.0.0.0 # 新配置默认；已有配置显式值保留；只想本机改 127.0.0.1
  gatewayPort: 80 # 新配置默认；旧 8080 等保留
  workbenchPath: /sciwork # 非根、无尾斜杠、无 . / ..、URL 安全字符；不能与 /mcp 冲突
  corsOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173']
  # apiToken: "<16–256 字符>" # init-config 首次自动生成（32 字符）；配置后所有管理 API 与 /mcp 需要
  # tls:
  #   certFile: /etc/sciwork/tls/fullchain.pem
  #   keyFile: /etc/sciwork/tls/privkey.pem
  logLevel: info # fatal | error | warn | info | debug | trace | silent

gateway:
  upstreamTimeoutMs: 30000 # 100 .. 600000
  maxBodyBytes: 10485760 # 10 MiB；1024 .. 1 GiB

security:
  allowedUpstreamHosts: [] # 额外 SSRF 白名单；最多 100 条
```

> `init-config` 首次会写入更完整的实际值（含 `apiToken`、`dataDir` 绝对路径、`workbenchPath`、`corsOrigins` 等）；上面的注释不是 YAML 可选项本身。迁移后的配置若未写 `workbenchPath` 使用默认 `/sciwork`；若显式写了旧默认值须改 `/sciwork`；显式 `gatewayHost`/`gatewayPort` 等字段语义不变。

### 3.1 字段说明

- **`dataDir`**：相对配置文件目录解析（`init-config --data-dir` 相对 cwd 并写绝对）。内容：`sciwork.db`（WAL/SHM）、`repos/<name>/<folder>/`（稀疏检出副本）、可选 `logs/`（仅 `SCIWORK_LOG_FILE`）。**没有 `sciwork.pid`**（CLI 删除）；文件锁/进程管理由 systemd/supervisor 负责。
- **`docs.ignore` / `maxFileBytes`**：在**仓库检出文件夹内**按路径段忽略；以 `.` 开头的段总跳过；最多 100 项；超过大小的文件不解析并记入 `index_errors`。修改后重启并重建索引（`POST /api/v1/docs/reindex` 或 Web `/index`）。
- **`server.host`/`port`**：控制 API/Web/MCP 监听；默认仅回环。非回环必须配 `apiToken`（校验强制；`init-config` 自动生成）。
- **`server.gatewayHost`/`gatewayPort`**：网关（门户 `/`、工作台 `/sciwork/`、MCP `/mcp`、用户路由）；默认 `0.0.0.0:80`（新配置）；**已有配置显式值保留**；必须与 `server.port` 不同。80 需 root/`CAP_NET_BIND_SERVICE`；被占用/无权限用 `--gateway-port 18480` 或 env 覆盖。
- **`server.workbenchPath`**：默认 `/sciwork`；非根、`/` 开头、无尾斜杠、无 `.`/`..`、仅 ASCII URL 安全字符（`A-Za-z0-9._~-`，允许多段如 `/console/ui`）；`SCIWORK_WORKBENCH_PATH` 可覆盖；自定义后 `/console` 子树保留；`/sciwork` 可作普通路由。与 `/mcp` 冲突的自定义路径（如 `/mcp`）应避免；`/mcp` 永远为内置 MCP 保留。
- **`server.corsOrigins`**：仅这些 Origin 收到 CORS 允许头；最多 50；`pnpm dev:web` 默认 5173 已含。
- **`server.apiToken`**：16–256 字符；由 `init-config` 生成 32 字符 base64url；设置后除 `GET /api/v1/health` 外的管理 API（含 assets、`/sciwork/api/*`）与 MCP `/mcp` 都要 `x-api-token` 或 `Authorization: Bearer`（**回环也一样**；缺失 401、错误 403）；未设置时控制端仅回环可用，经网关的 `/sciwork/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`（health 豁免），`/mcp` 仅回环；日志/错误不输出 token。
- **`server.tls`**：手工 `{certFile,keyFile}`（相对配置目录解析；读取失败启动失败）；控制 API 与网关都 HTTPS，WS→`wss`；无 ACME/自动续期/热加载，续期后重启；不替代 token；HSTS 仅在 TLS 时发送；HTTPS 下客户端 URL 用 `https://`（`init-config` 不写 URL）。
- **`server.logLevel`**：pino 级别；默认 `info`；systemd 下 stdout→journald。
- **`gateway.*` / `security.*`**：详见 [proxy.md](./proxy.md)（SSRF/健康检查/请求体/超时）。
- **移除的旧字段**：`docs.roots`/`docs.watch`（v0.4 起忽略并移除）；旧 v0.2 的 Gitea 编排字段（v0.3 起忽略并移除）。其它未知键报错。

**校验要点**：`server.port !== server.gatewayPort`；非回环 `server.host` 必须 `apiToken`；`workbenchPath` 合法且非根；`/sciwork`、`/mcp` 保留给内置端点（路由创建时校验，`ROUTE_PREFIX_RESERVED`；`/sciwork-extra`、`/mcp-extra` 可用）；`docs`/`gateway`/`security` 数组/数值范围；`apiToken` 16–256；未知字段拒绝。环境变量/配置非法时启动失败（中文错误，不打印 token）。

## 4. 环境变量（服务端）

`src/server/config/env.ts` 只读取以下变量；空字符串按未设置；未知 `SCIWORK_*` 忽略；覆盖 config 后重新整体校验：

| 变量                                            | 作用                                                                                                                                                              |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCIWORK_CONFIG`                                | 配置文件路径（等价于 `init-config --config`，但 `--config` 优先于 env）                                                                                           |
| `SCIWORK_HOST` / `SCIWORK_PORT`                 | 覆盖 `server.host` / `server.port`                                                                                                                                |
| `SCIWORK_GATEWAY_HOST` / `SCIWORK_GATEWAY_PORT` | 覆盖 `server.gatewayHost` / `server.gatewayPort`（默认 0.0.0.0/80；旧配置显式值保留）                                                                             |
| `SCIWORK_WORKBENCH_PATH`                        | 覆盖 `server.workbenchPath`（如 `/console`；非根/无尾斜杠/URL 安全；非法中文报错）                                                                                |
| `SCIWORK_LOG_LEVEL`                             | 覆盖 `server.logLevel`（fatal…silent）                                                                                                                            |
| `SCIWORK_API_TOKEN`                             | 运行时覆盖 `server.apiToken`（16–256；日志/错误不输出）；**`init-config` 在新建/补写/`--force` 时也读取它作为新 token（不回显）**；已有 token 未 `--force` 不覆盖 |
| `SCIWORK_WEB_DIST_DIR`                          | Web 构建产物目录；默认 `dist/public`（按入口/ cwd 解析）                                                                                                          |
| `SCIWORK_LOG_FILE`                              | pino 写文件（父目录自动创建）；设置后不再写 stdout；systemd 可用 journald 而不设                                                                                  |
| `NODE_ENV`                                      | 标准 Node 环境标识（生产可设 `production`）                                                                                                                       |

- **优先级**：`SCIWORK_*`（进程环境）> `config.yaml` > 默认值；`SCIWORK_CONFIG` 只是选文件，不覆盖字段。systemd 用 `Environment=`/`EnvironmentFile=` 传；`.env` 不会自动加载。
- **不再读取**（旧 CLI/旧部署）：`SCIWORK_DATA_DIR`、`SCIWORK_SKIP_WEB_BUILD`、`SCIWORK_SERVE_TIMEOUT_MS`、`SCIWORK_NO_OPEN`、`SCIWORK_DEBUG`、`SCIWORK_SERVER_MODE`、`SCIWORK_GITEA_*` 等旧部署变量。`SCIWORK_API_TOKEN` 同时用于服务端覆盖与 `init-config` 指定新 token（见 §2/§6）。
- 示例：

  ```bash
  # 临时覆盖网关端口/令牌（不写配置；systemd 可用 EnvironmentFile）
  SCIWORK_GATEWAY_HOST=127.0.0.1 SCIWORK_GATEWAY_PORT=18480 \
  SCIWORK_CONFIG=/etc/sciwork/config.yaml node dist/server/index.js

  # init-config 临时配置（--config/SCIWORK_CONFIG 选路径；SCIWORK_API_TOKEN 仅在新建/补写/--force 时作为新 token）
  SCIWORK_CONFIG=/tmp/sciwork/config.yaml node scripts/init-config.mjs --data-dir /tmp/sciwork/data
  ```

> 环境变量覆盖不会写回配置；`init-config` 读取 `SCIWORK_CONFIG` 但不读取 `SCIWORK_HOST/PORT/...`（这些是 server 运行时覆盖；要持久化端口请用 `init-config` 参数或编辑配置）。`SCIWORK_CONFIG` 在两端都生效。

## 5. TLS（非 ACME）

```yaml
server:
  host: 0.0.0.0
  port: 3443
  gatewayHost: 0.0.0.0
  gatewayPort: 8443
  workbenchPath: /sciwork
  apiToken: '<至少 16 字符的随机字符串>'
  tls:
    certFile: /etc/sciwork/tls/fullchain.pem
    keyFile: /etc/sciwork/tls/privkey.pem
```

- 配置 `server.tls` 后控制端（3443）与网关（8443）都 HTTPS，WebSocket 用 `wss://`；`server.host` 非回环时必须有 `apiToken`（`init-config` 会生成）。证书路径相对配置文件目录/建议绝对路径。
- 证书手工签发（Let's Encrypt/certbot、内部 CA 等）；无 ACME/自动续期/热加载；续期后重启。证书需覆盖访问主机名；自签需信任。
- TLS 只加密传输，不替代 token/CORS/防火墙；网关→upstream 默认 HTTP（除非 upstream 是 https）。
- 常见生产用法：Caddy/Nginx 在 443 终止 TLS → 网关 `127.0.0.1:80`（此时可不在 sciwork 配 TLS）；或直接 `server.tls`。`init-config`/server 不打印 URL；客户端用 `https://`。详见 [README 反向代理](../../README.md#反向代理域名与-https)。

## 6. apiToken、MCP 与多客户端

- **生成**：`node scripts/init-config.mjs` 首次生成 24 随机字节 base64url（32 字符），写入 0600 配置 `server.apiToken`；只打印一次。也可用 `SCIWORK_API_TOKEN`（16–256）指定新 token（新建/补写/`--force`；不回显）。已有 token 不覆盖/不重印；`--force` 轮换（旧 token 失效）。`SCIWORK_API_TOKEN` 同时可临时覆盖运行时（不写回）。
- **HTTP 管理 API**：配置 token 后除 `GET /api/v1/health` 外的全部 `/api/v1/*`（含 `/api/v1/assets/*`、`/api/v1/docs/repos*`、经网关 `/sciwork/api/*`）需 `x-api-token: <token>` 或 `Authorization: Bearer <token>`；**本机直连也一样**；缺失 401、错误 403。`/api/docs` Swagger 页面可打开但调用 API 仍需 token。
- **未配置 token**：控制端管理 API 仅回环来源可用（远程 403）；经网关 `/sciwork/api/*` 被网关直接 403 `WORKBENCH_TOKEN_REQUIRED`（仅 `/sciwork/api/v1/health` 豁免；本机直连仍可用）；MCP `/mcp` 仅回环，远程拒绝。`/api/v1/health` 始终免 token。
- **MCP**：`http://<host>/mcp`（**仅网关**；控制端 3001 没有 `/mcp`；无状态 JSON 响应的 Streamable HTTP）；复用同一 `server.apiToken`，支持 `Authorization: Bearer` 与 `x-api-token`；配置 token 时缺失/错误 → 401（回环也一样）；未配置时仅回环（远程 403）；常量时间比较；**31 工具**（10 文档/搜索 + 14 仓库分类/标签 + 6 代理 + 1 系统）；与 HTTP 共用 feature services。详见 [README MCP](../../README.md#mcp-服务) 与 [security.md](./security.md)。
- **Web**：右上角「API 令牌」输入一次，存浏览器 `localStorage['sciwork.apiToken']`；图片用带 token 的 fetch→blob；本机直连与网关工作台都要填。共享浏览器用完清除。
- **轮换/失效**：`node scripts/init-config.mjs --force`（默认随机；或同时设 `SCIWORK_API_TOKEN` 指定新值；或直接编辑 `server.apiToken`，或运行时 env 临时覆盖）→ 重启服务 → 所有 Web/MCP/curl 客户端更新 token；旧 token 立即失效。旧 CLI 没有、也不需要。
- 不要把 token 写进 URL/日志/仓库；MCP 客户端配置含 token，妥善保管；`config.yaml` 0600。

## 7. 从旧版升级到 v0.10.0

### 7.1 从 v0.9.x 升级到 v0.10.0（破坏性标识统一）

**v0.10.0 是破坏性标识统一**：默认配置/数据路径、DB 文件名、环境变量前缀、默认工作台路径、HTTP 头、localStorage 键、日志 service 全部改为 sciwork；**旧前缀/旧默认路径/旧文件名不再读取、不自动迁移**；该标识迁移本身数据 schema 与配置字段结构未变（仓库分类/标签改造另执行 schema v3 迁移，见 [§7.1.1](#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移)）。具体旧→新名称/路径映射以发布说明（lead 给用户的回复）为准；本页只写新值，避免误用旧值。

| 类别              | 新值（v0.10.0）                                                                                                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 默认配置          | `~/.config/sciwork/config.yaml`（`SCIWORK_CONFIG` 覆盖；`--config` 优先于 env）                                                                                                                                  |
| 默认数据 / DB     | `~/.sciwork/` / `<dataDir>/sciwork.db`（WAL/SHM 同名前缀）                                                                                                                                                       |
| 默认工作台        | `server.workbenchPath: /sciwork`；保留前缀 `/sciwork`                                                                                                                                                            |
| 环境变量          | `SCIWORK_CONFIG`、`SCIWORK_HOST`、`SCIWORK_PORT`、`SCIWORK_GATEWAY_HOST`、`SCIWORK_GATEWAY_PORT`、`SCIWORK_WORKBENCH_PATH`、`SCIWORK_LOG_LEVEL`、`SCIWORK_API_TOKEN`、`SCIWORK_WEB_DIST_DIR`、`SCIWORK_LOG_FILE` |
| 请求头 / 浏览器键 | `x-sciwork-workbench-path`；`sciwork.apiToken`、`sciwork.theme`                                                                                                                                                  |
| 日志 service      | `sciwork-server`                                                                                                                                                                                                 |

**迁移步骤**（完整版见 [README v0.10.0 迁移](../../README.md#从-v09x-升级到-v0100破坏性标识统一)）：

1. **停服务**（systemd/前台/Docker）并确认 3001/80 空闲。
2. **备份**旧配置、旧 dataDir（DB + WAL/SHM + `repos/`）、systemd/env/Docker 配置。
3. **迁移配置**：移到 `~/.config/sciwork/config.yaml`（或新 `--config`/`SCIWORK_CONFIG` 路径）；显式 `dataDir` 改为新的 `~/.sciwork`（或实际新目录）；若 `server.workbenchPath` 仍是旧默认值，改为 `/sciwork`；`gatewayHost`/`gatewayPort` 等字段语义不变；旧配置无 token 可在迁移后运行 `node scripts/init-config.mjs` 补写。
4. **迁移数据**：旧 dataDir 内容移到 `~/.sciwork`（或新目录）；DB 改名为 `sciwork.db`，WAL/SHM 一并迁移/改名；保留 `repos/`；该标识迁移本身 data schema 不变，无需重建；若随后首次启动含仓库分类/标签改造的 0.10.0 构建，会自动执行 schema v3 迁移（不可回滚，见 [§7.1.1](#711-同版本内升级仓库分类与标签改造破坏性-api数据迁移)）。若旧库有路由占用新的 `/sciwork` 保留前缀，请改前缀（`/sciwork-extra` 等可用）。
5. **更新部署**：环境变量改 `SCIWORK_*`（旧前缀不再读取）；systemd/env 文件里的 `SCIWORK_CONFIG` 等同步；日志 service 改 `sciwork-server` 并更新采集规则；Docker 用户更新宿主 `<config-dir>/sciwork.yaml`、`dataDir: /data`、env、挂载与启动命令。
6. **重启并验证**：health 应为 `version: 0.10.0`；打开 `http://localhost/sciwork/` 工作台与 `/` 门户、`/mcp`；验证 `/sciwork/api/v1/health` 免 token、管理 API 401/200、手动 `/gitea` 与根门户。
7. **Web 重新填写**：旧 `localStorage` 键不再读取，打开右上角「API 令牌」填入新 token，重新选主题（`sciwork.theme`）；MCP/脚本中的 token、URL、env 同步更新。
8. **Docker**：容器内仍是 `/config/sciwork.yaml`、`/data`；宿主机 `init-config --config <宿主机>/sciwork.yaml --data-dir /data ...` 生成/更新后挂载；把 DB 改名 `sciwork.db` 再放数据目录；`docker rm -f` 重建；旧 env/旧默认文件名不再被容器读取。
9. **回滚**：保留迁移前完整备份；回滚需旧版本 + 旧配置/旧数据（含原文件名/路径）。

### 7.1.1 同版本内升级：仓库分类与标签改造（破坏性 API/数据迁移）

**版本号仍为 0.10.0，但本改造改变数据 schema（v3）与 HTTP/MCP/前端行为**。配置字段（`config.yaml` 的 `docs`/`server`/`gateway`/`security`）不需要改；仓库分类与标签不在 `config.yaml`，存于 DB 的 `repo_categories`/`repo_tags`/`taxonomy_events`。升级前停服务并备份 `sciwork.db`（含 WAL/SHM）、`repos/` 与 `config.yaml`；启动时自动迁移，**提交后不可回滚**（回滚需恢复旧 DB 与旧代码）。

- **自动迁移内容**：新增 `repo_categories`/`repo_tags`/`taxonomy_events` 表；`doc_repos` 新增 `category_id`、`auto_register_tags`（默认 `1`）；`docs` 移除 `category`、新增 `raw_tags`（旧 `tags` 复制到 `raw_tags`）、frontmatter JSON 移除 `$.category` 并重建 FTS；旧 `docs.tags` 全部转为各仓库 active `repo_tags`；旧文档分类分布写入 `taxonomy_events` 的 `legacy_doc_categories` 事件（**不会自动映射为仓库分类**）；种子分类 `research`/`software`/`course`。
- **破坏性变化**：`GET /api/v1/docs` 与 `/api/v1/search` 移除 `category` 查询（严格校验，传入返回 400 `VALIDATION_ERROR`），改用 `tag`/`tags`（多标签 AND）；文档对象/frontmatter 不再含 `category`；`DocStats` 移除 `categories`；`GET /api/v1/docs/repos?category=` 改为仓库分类 slug（未知/已删返回空列表）；`POST /docs/repos` 新增 `categoryId`/`autoRegisterTags`，`PATCH /docs/repos/:name` 接受 `{categoryId}`；新增 `/docs/repo-categories*`、`/docs/taxonomy/history`、`/docs/repos/:name/tags*` 端点；MCP 17→31 工具，`search_docs`/`list_docs` 用 `tags` 无 `category`，`list_doc_repos` 支持 `category`，`add_doc_repo` 支持 `categoryId`/`autoRegisterTags`；Web 文档分类徽标/首页旧分类分布移除，新增仓库分类筛选/分类管理、添加仓库分类与自动登记开关、仓库详情分类切换/标签管理/多选标签筛选（`?tags=a,b`）。
- **行为限制**：仓库分类是全局字典、每仓库单选可空（默认种子 `research`/`software`/`course`；最多 100 个活跃项；删除分类清空仓库引用且恢复分类不自动回填）；文档标签只来自 frontmatter `tags`，按仓库标签字典解析；未定义标签默认忽略（`autoRegisterTags=true` 时索引/sync 自动登记，仅导入时选择、之后不可修改）；每仓库最多 500 个活跃标签；手动删除标签为软删墓碑，sync/reindex 不自动复活，需显式恢复；无修改文档标签归属的 API；完整端点/限制见 [search.md §4–§6](./search.md#4-仓库分类字典全局) 与 [README 迁移](../../README.md#从-v0100仓库分类标签改造前升级)。

### 7.2 从 v0.8.x 升级到 v0.9.x（历史）

- **v0.9.0 → v0.9.1（仅 Docker 变化）**：Node/systemd 方式与配置字段/数据 schema 不变；Docker 从多容器部署改为**根 `Dockerfile` 单应用**（`docker build -t sciwork:local .`；容器 `/config/sciwork.yaml`、`/data`）；旧 Docker 用户停止旧部署、备份 config/data 后按 [安装与部署 §7](./installation.md#7-docker-部署可选v091) 迁移；Gitea 改为外部自行运行并手动加 `/gitea`。**v0.10.0 起还需按 §7.1 迁移标识/路径**。
- **单应用/无 CLI**：代码合并根单 package（`src/server`、`src/client`、`src/shared`、`tests`）；没有 `apps/`、`packages/`、`apps/cli`、`pnpm-workspace.yaml`；旧 CLI 命令（v0.8 及更早）全部不再提供；改用 `node scripts/init-config.mjs` + `pnpm build` + `node dist/server/index.js` + Web/API/MCP/systemd。
- **配置字段语义**：`gatewayHost`/`gatewayPort` 等显式字段在 v0.9.x 保持原语义；v0.9.0/0.9.1 到 v0.10.0 的默认路径/DB 文件名/前缀统一需按 §7.1 手工迁移（该标识迁移本身数据 schema 未变；仓库分类/标签改造另见 §7.1.1）。
- **MCP 新增（v0.9.0）**：`/mcp`；`/mcp` 保留前缀；无 token 仅回环；当时 17 工具（当前 31 工具）见 README。
- **Docker**：v0.9.1 根 `Dockerfile` 单应用镜像；v0.10.0 沿用 Docker 结构，但宿主 config/data/DB/env 需按 §7.1 更新标识与文件名。
- **验证**：v0.10.0 全量 gates（typecheck 30s、lint 82s 0 error/0 warning、build 12s、`pnpm test` 228s/54 files/643 tests）与方式一 smoke 20/20 为**仓库分类/标签改造前历史基线**，见 [README 验证表](../../README.md#验证方法与结果)；v0.9.1 根 Dockerfile 405 MB 真实构建/短测与 v0.9.0 基线保留为历史；**Docker v0.10.0 未重跑镜像构建（仅标识同步）**；改造后的全量测试计数/smoke 以 Lead 合并前复跑为准。

### 7.3 从 v0.6.x 升级到 v0.7.0

- 网关默认 `127.0.0.1:3001` / `0.0.0.0:80`、`server.workbenchPath=/sciwork`；当时已有配置的显式 `gatewayHost`/`gatewayPort` 保留。`SCIWORK_WORKBENCH_PATH` 覆盖；`/sciwork` 保留前缀；根 `/` 在无根路由时为门户；手动 `/gitea`（不自动）。
- API 令牌：v0.6 配置可能无 token；`init-config` 可补写/生成 32 字符 token；已有 token 不覆盖（`--force` 才轮换）；`SCIWORK_API_TOKEN` 可在新建/补写/`--force` 时指定新 token 或运行时覆盖；配置后本机与网关工作台都需 token；未配置时工作台 API 403 `WORKBENCH_TOKEN_REQUIRED`，本机直连仍可用。
- 旧 CLI 在 v0.9 已删除；v0.7 版本时的 CLI 行为仅历史。`/gitea` 手动添加用 Web/curl。
- **v0.10.0 起标识/默认路径见 §7.1**；v0.7 无 DB 迁移；v0.8 的 Docker 变更仅历史。

### 7.4 从 v0.4/0.5/0.6 的历史变更（配置侧）

- v0.4.0：文档来源仅 GitHub/Gitea 仓库；`docs.roots`/`docs.watch` 忽略并保存后移除；旧本地 roots 索引不迁移、旧 sidecar 不自动注册，需重新添加仓库；DB migration v2 新增 `doc_repos`；无本地文件 watcher。
- v0.5.0：KaTeX 数学公式无需新配置。
- v0.6.0：One Light/Dark、界面/右树/主题文案无需新配置；v0.6.1：仅手动刷新无需新配置；v0.7.0：网关/工作台/令牌默认见 §7.3。

### 7.5 从 v0.2.x 升级到 v0.3.0

- 旧版 Gitea 编排配置段忽略、保存后移除；旧管理员密码/凭据/Postgres 密码不残留；旧 Docker 容器/卷/数据不自动删除（自行评估）；`up/down/restart/logs`、`open gitea`、旧 Gitea 编排配置与自动 `gitea` 路由自 v0.3.0 移除；Gitea 自行部署；Docker 仅根 Dockerfile 单应用（v0.9.1 起），不自动建路由、不含其它服务容器。`SCIWORK_GITEA_*` 等旧部署变量不再生效。

## 8. 修改/轮换的标准流程

```bash
# 编辑配置（权限 0600、属主=运行用户）或使用 init-config（--force 会轮换 token）
# systemd 示例：
sudo systemctl restart sciwork
curl -s http://127.0.0.1:3001/api/v1/health
journalctl -u sciwork -n 50 --no-pager

# 前台：Ctrl+C 后重新 node dist/server/index.js
```

- 改 `server.*`/`gateway.*`/`security.*`/`docs.*` 后重启；`docs.ignore`/`maxFileBytes` 修改后还需 `POST /api/v1/docs/reindex`（或 Web `/index` 重建）；`apiToken` 改动后所有 Web/MCP/API 客户端更新；
- 路由不写在 `config.yaml`（`proxy_routes` 表），通过 Web `/routes` 或 `POST/PUT/DELETE /api/v1/proxy/routes` / MCP 工具管理，热生效、无需重启；工作台/门户/MCP 不在路由表；
- 文档仓库登记（`doc_repos`）、仓库分类（`repo_categories`）、仓库标签（`repo_tags`）与审计历史（`taxonomy_events`）不在 `config.yaml`，通过 Web/HTTP/MCP 管理；不要直接改 DB（服务会覆盖/不触发 refresh）；需要离线改路由时用 API 写入（服务必须运行）；不要裸改 SQLite；
- 修改配置/重启前备份 `dataDir` 与配置；`config.yaml` 0600；**升级前备份 DB（仓库分类/标签 schema v3 迁移不可回滚）**。

## 9. 相关阅读

- [安装与快速部署](./installation.md)（方式一、systemd、Docker 可选）
- [反向代理与网关](./proxy.md)（`/gitea` 手动路由、`/sciwork` 与 `/mcp` 保留前缀、SSRF）
- [文档库、索引与搜索](./search.md)
- [GitHub / Gitea 文档仓库导入](./docs-import.md)
- [故障排查](./troubleshooting.md)
- [安全边界](./security.md)
- [README](../../README.md)
