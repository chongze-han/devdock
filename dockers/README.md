# sciwork 部署指南：方式一（主推，单应用 Node 进程）+ 方式二（可选 Docker Compose）

sciwork 现在是**单应用**（一个 package、`src/{server,client,shared}`、构建产物 `dist/server/index.js` + `dist/public/`，不再有旧的多包布局或独立命令行程序）。

- **方式一（主推，不需要 Docker）**：`node scripts/init-config.mjs` 生成配置 → `pnpm build` → `node dist/server/index.js`。见 [§0](#0-方式一主推直接运行单应用-node-进程不需要-docker)。适合大多数单机/服务器部署；文档来源是 GitHub / Gitea 仓库，Gitea 可自行托管或只用 GitHub。
- **方式二（可选，Docker Compose）**：`dockers/` + `scripts/deploy-docker.mjs`，一条命令在服务器上同时运行 **sciwork + Gitea**；本文件 §1–§11 主要说明这一方式。**Docker 不是必需的**，不用 Docker 可跳过 §1–§11。

本目录的 Docker 部署是**自包含、可一键构建**的 Compose 方案：把 sciwork 网关/工作台（含 `/mcp`）与 Gitea 统一管理，所有镜像内的配置、数据、SQLite 数据库、Git 仓库都落在仓库的 `dockers/` 目录下（`dockers/config`、`dockers/data`），不依赖宿主机其它路径，也不依赖已有的 `/root/.config/devdock`、`/root/.devdock` 或旧容器。

> 只做部署基础设施：不修改业务源码，不自动创建任何代理路由，不部署 runner。`/gitea` 等所有服务都需要你手动添加（Web 或 curl API，见 §3.2）。

---

## 0. 方式一（主推）：直接运行单应用 Node 进程（不需要 Docker）

适合只想运行 sciwork 本身（文档库/搜索/工作台/通用代理/MCP）的场景，**不需要 Docker、不需要安装 Gitea 容器**；Gitea 可由你自行托管或完全不使用（只用 GitHub 仓库）。要求：Node.js ≥ 20、系统 `git`（导入/同步文档仓库需要）、pnpm 10.18.0（`packageManager` 已固定；可 `corepack enable && corepack prepare pnpm@10.18.0 --activate`）。

```bash
cd /path/to/sciwork
# 1) 安装依赖（单 package；pnpm 10.18.0）
pnpm install --frozen-lockfile
# 2) 构建：tsup → dist/server/index.js；vite → dist/public/
pnpm build
# 3) 生成/更新配置与 API 令牌（默认 ~/.config/devdock/config.yaml，0600）
node scripts/init-config.mjs
# 4) 启动（单进程：控制 API/Web 127.0.0.1:3001 + 网关 0.0.0.0:80 + 工作台 /devdock + MCP /mcp）
node dist/server/index.js
```

`scripts/init-config.mjs` 的常用选项（`--help` 查看全部）：

```bash
node scripts/init-config.mjs \
  --config /etc/sciwork/config.yaml --data-dir /var/lib/sciwork \
  --host 127.0.0.1 --port 3001 \
  --gateway-host 0.0.0.0 --gateway-port 80 \
  --workbench-path /devdock
```

- 默认：配置 `~/.config/devdock/config.yaml`、数据目录 `~/.devdock`、控制 `127.0.0.1:3001`、网关 `0.0.0.0:80`、工作台 `/devdock`、`dataDir` 默认 `~/.devdock`。
- 首次/无 token 时生成 **32 字符随机 `server.apiToken`** 并只在本次输出打印一次；已有 token 默认**不覆盖、不打印**；`--force` 重新生成；已有配置但没有 token 时补写 token 并保留其它字段（`--config` 优先于 `DEVDOCK_CONFIG`）。
- 新建/补写 token 时可用环境变量 `DEVDOCK_API_TOKEN`（16–256 字符）指定（不回显）；即使已有 token 不覆盖，非法参数也会先报错且不写文件。
- 写入使用临时文件 + rename，Linux 原生文件系统上权限 0600。**WSL 的 `/mnt/c`（DrvFs）可能显示实际 777**：脚本会按实际权限给出警告；生产建议放 Linux 原生文件系统（如 `/etc/sciwork`、`/var/lib/sciwork`）后核对 `stat -c '%a'`。
- 启动时还可用环境变量覆盖：`DEVDOCK_CONFIG`、`DEVDOCK_HOST`、`DEVDOCK_PORT`、`DEVDOCK_GATEWAY_HOST`、`DEVDOCK_GATEWAY_PORT`、`DEVDOCK_WORKBENCH_PATH`、`DEVDOCK_API_TOKEN`、`DEVDOCK_LOG_LEVEL`、`DEVDOCK_LOG_FILE`、`DEVDOCK_WEB_DIST_DIR`（默认自动取 `dist/public`，一般无需设置）。
- 不使用 Docker 时，Gitea 可自行部署（或只用 GitHub 仓库）；需要把自托管 Gitea 挂到 `/gitea` 时，按 §3.2 用 **Web 工作台** 或 **curl 控制 API** 创建路由即可（方式一与方式二通用，只是 upstream 地址按你实际部署，例如 `http://127.0.0.1:3000`）。
- 反向代理/HTTPS、安全、配置字段与故障排查见仓库根 `README.md` 与 `docs/guide/`。

> 以下 §1–§11 为**可选方式二（Docker Compose）**的说明；不使用 Docker 时可以直接跳过。两种方式生成的配置结构相同（`server.workbenchPath`、`server.apiToken` 等），差别只在数据/配置路径与 Gitea 由谁运行。

---

## 1. 目录与结构

```text
dockers/
├── Dockerfile                 # 多阶段构建 sciwork:local（上下文 = 仓库根；默认 node:22-alpine）
├── Dockerfile.dockerignore    # 构建专用 .dockerignore（排除 node_modules/dist/.git/dockers 数据等）
├── compose.yaml               # Compose 项目（默认名 sciwork）：sciwork + gitea
├── .env.example               # 环境变量模板（复制为 dockers/.env，不含令牌）
├── README.md                  # 本文件
├── config/
│   ├── .gitkeep
│   └── sciwork.yaml           # init 生成（0600，含 API 令牌；已 gitignore）→ 容器 /config
└── data/
    ├── .gitkeep
    ├── sciwork/               # sciwork 数据（SQLite devdock.db、repos/ 等）→ 容器 /data
    └── gitea/                 # Gitea 数据（sqlite、仓库、附件、app.ini）→ 容器 /data
scripts/init-config.mjs          # 方式一（主推）配置初始化（§0）；也可单独用于生成 config/API token
scripts/deploy-docker.mjs        # 方式二（可选 Docker）一键脚本：init / up / down / restart / logs / ps / help
```

| 项目           | 说明                                                                                                                                                                                                                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 镜像           | `sciwork:local`（本地构建，`build.context: ..`、`build.dockerfile: dockers/Dockerfile`）；`gitea/gitea:1.26`                                                                                                                                                                             |
| Compose 项目名 | 默认 `sciwork`（可用 `COMPOSE_PROJECT_NAME` 覆盖，便于隔离测试）                                                                                                                                                                                                                         |
| 运行容器       | `sciwork`（root，网关 80 + 控制 3001）、`gitea`（uid/gid 1000）                                                                                                                                                                                                                          |
| 数据位置       | 全部 bind mount 到仓库内：`dockers/config → /config`、`dockers/data/sciwork → /data`、`dockers/data/gitea → /data`                                                                                                                                                                       |
| 镜像基础       | 默认 `node:22-alpine`（本环境拉取 `node:22-bookworm-slim` 超时失败，Alpine 已本地可用并验证）。如需 glibc 可在 `dockers/.env` 设 `SCIWORK_NODE_IMAGE=node:22-bookworm-slim` 重新 `up`；builder 已安装 `python3 make g++ git ca-certificates` 以编译 `better-sqlite3`                     |
| 对外端口       | sciwork 网关 `${SCIWORK_HTTP_PORT:-80}`（对公网）；控制 API `${SCIWORK_CONTROL_PORT:-3001}` **仅 127.0.0.1**                                                                                                                                                                             |
| 内部服务       | Gitea Web 仅 `127.0.0.1:${GITEA_HTTP_PORT:-3000}`、SSH 仅 `127.0.0.1:${GITEA_SSH_PORT:-2223}`（`GITEA_SSH_BIND=0.0.0.0` 才对外）；`sciwork` 容器内可用 `http://gitea:3000` 访问 Gitea（同一 compose network）                                                                            |
| 管理脚本       | `scripts/deploy-docker.mjs`（**Node ≥ 20 ESM**，无 bash 依赖；按 `import.meta.url` 定位仓库根，可从任意 cwd 调用）。用 `pnpm run deploy-docker.mjs <命令>`（根 `package.json` 的 `deploy-docker.mjs` 脚本 = `node scripts/deploy-docker.mjs`）或 `node scripts/deploy-docker.mjs <命令>` |

镜像内容（单 package；pnpm 10.18.0）：builder 中 `corepack prepare pnpm@10.18.0 --activate` → `pnpm install --frozen-lockfile` → `pnpm build`（`dist/server/index.js` + `dist/public/`）→ `rm -rf node_modules && pnpm install --prod --frozen-lockfile` 只保留生产依赖；runtime 仅拷贝 `dist/`、生产 `node_modules/`（含 `better-sqlite3` 原生模块、Fastify、MCP SDK 等）与 `package.json`，并安装 `git`/`ca-certificates`/`openssh-client`/`libstdc++`。`DEVDOCK_CONFIG=/config/sciwork.yaml`、`NODE_ENV=production`、`CMD ["node","dist/server/index.js"]`、`EXPOSE 80 3001`；`dist/public` 由入口按相对位置自动发现（无需 `DEVDOCK_WEB_DIST_DIR`）。旧的多包构建布局与独立命令行程序均已移除。

---

## 2. 前置条件

- **Node.js ≥ 20**（部署脚本 `scripts/deploy-docker.mjs` 为 Node ESM，使用内置 `fetch` 轮询健康检查；不需要 bash/openssl/curl）。根目录 `pnpm run deploy-docker.mjs` 还需要 pnpm；若暂时没有 pnpm，可直接 `node scripts/deploy-docker.mjs <命令>`。构建镜像所需的 Node 22 在容器内，不依赖宿主机 Node 版本。
- Docker Engine + Docker Compose v2（`docker compose version` 可用）。
- `docker` 命令及 daemon 可用；`git` 用于获取仓库（构建容器内自带 `git`/`ca-certificates`/`openssh-client`）。
- 仓库已在服务器上；建议在仓库根目录执行本 README 的命令（Node 脚本本身可从任意 cwd 调用）。
- 端口 `80`、`3001`、`3000`、`2223` 空闲（或按第 6 节改端口）。**旧 Gitea 容器（此前 `docker run` 部署的）必须先停掉释放 3000/2223**；本仓库自带的参考容器 `devdock-gitea-1` / `devdock-runner-1` **不要动**（如果你当前服务器上正跑着它们，先用 `docker ps` 核对名字再决定是否迁移）。
- 建议先备份旧数据（见第 5 节）。

---

## 3. 快速开始

```bash
cd /path/to/sciwork          # 仓库根目录
pnpm run deploy-docker.mjs init   # 生成 dockers/.env、dockers/config/sciwork.yaml（0600）、数据目录
# 按需编辑 dockers/.env：至少确认 SCIWORK_PUBLIC_URL / SCIWORK_PUBLIC_HOST 与实际访问地址一致
pnpm run deploy-docker.mjs up     # 构建 sciwork:local → 启动 sciwork + gitea → 等待健康检查
```

也可以直接 `pnpm run deploy-docker.mjs up`：缺少 `dockers/.env` / `dockers/config/sciwork.yaml` 时会先自动 `init`（新令牌只在这一次 `up` 输出里显示）。

> 命令中的 `pnpm run deploy-docker.mjs` 等价于 `node scripts/deploy-docker.mjs`（二者都从**仓库根** `package.json`/脚本自身定位，任意 cwd 可调用）。本文统一写 `pnpm run deploy-docker.mjs ...`；如果宿主机没有 pnpm，把前缀换成 `node scripts/deploy-docker.mjs` 即可。不要使用任何 bash 版本脚本（已移除）。

`up` 完成后会打印：

- 门户首页：`${SCIWORK_PUBLIC_URL}/`（默认 `http://47.95.1.184/`）
- 工作台：`${SCIWORK_PUBLIC_URL}/devdock/`
- 控制 API：`http://127.0.0.1:${SCIWORK_CONTROL_PORT}/`（只绑本机；健康检查 `/api/v1/health`）
- API 令牌位置、手动添加 `/gitea` 路由的 Web 步骤与 curl API 示例
- 首次使用 Gitea 的提示

> 首次 `up` 会构建镜像：Alpine 下安装依赖 + 编译 `better-sqlite3` 原生模块，可能需要数分钟，请耐心等待。后续 `up` 复用 Docker 层缓存。

### 3.1 令牌（API Token）在哪里、怎么用

- `init` 首次生成 `dockers/config/sciwork.yaml` 时会生成 **32 字符随机令牌**，只在该次 `init`（或自动 init 的那次 `up`）输出里**打印一次**，同时写入 `dockers/config/sciwork.yaml` 的 `server.apiToken`（权限 0600，已加入 `.gitignore`）。
- 之后不会再次打印；忘记时在服务器上查看：

  ```bash
  grep apiToken dockers/config/sciwork.yaml
  ```

- Web：打开 `${SCIWORK_PUBLIC_URL}/devdock/`，在工作台的设置/登录处粘贴令牌（浏览器只在本机保存）。
- HTTP API（控制台直连 `http://127.0.0.1:${SCIWORK_CONTROL_PORT}/api/v1/*` 或经网关 `${SCIWORK_PUBLIC_URL}/devdock/api/v1/*`）：`x-api-token: <token>` 或 `Authorization: Bearer <token>`（`/api/v1/health` 不需要令牌）。
- 换令牌：编辑 `dockers/config/sciwork.yaml` 的 `server.apiToken`（16–256 字符）→ `pnpm run deploy-docker.mjs restart`；所有客户端需重新输入。不要提交 `dockers/config/sciwork.yaml`、`dockers/.env`、`dockers/data/`。
- 如果配置已存在，`init` 不会覆盖它，也不会重印旧令牌。想重新生成：确认旧令牌不再需要后删除 `dockers/config/sciwork.yaml` 再 `init`（会生成新令牌）。

### 3.2 手动添加 `/gitea` 路由（必须手动，脚本不会自动创建）

`sciwork` 启动后只内置工作台 `/devdock`、根导航门户 `/` 与 MCP 端点 `/mcp`，**不会**自动为 Gitea 创建代理路由。没有独立命令行程序，也没有 routes 子命令；请用 **Web 工作台** 或 **curl 调控制 API** 二选一（方式一的 Node 部署同理，只是 upstream 改为你实际托管的 Gitea 地址）。两种方式都是热更新，不需要重启。

**方式 A：Web 工作台（推荐）**

打开 `${SCIWORK_PUBLIC_URL}/devdock/` → 右上角「API 令牌」填入 `dockers/config/sciwork.yaml` 的 `server.apiToken` → 左侧 **代理路由**（`/devdock/routes`）→ 新增：

- 名称：`gitea`
- 前缀：`/gitea`
- 上游：`http://gitea:3000`（Docker 方式用 compose 服务名；方式一请用你实际托管的 Gitea 地址，如 `http://127.0.0.1:3000`）
- 勾选 **去掉前缀（stripPrefix）**
- 健康检查路径：`/api/healthz`

**方式 B：curl 调控制 API（`/api/v1/proxy/routes`）**

控制 API 只绑定本机回环 `127.0.0.1:${SCIWORK_CONTROL_PORT:-3001}`。令牌从 `dockers/config/sciwork.yaml` 的 `server.apiToken` 读取（不要提交到仓库/日志；下面用 shell 变量 `TOKEN`）：

```bash
TOKEN='<dockers/config/sciwork.yaml 中的 server.apiToken>'
curl -fsS -X POST "http://127.0.0.1:${SCIWORK_CONTROL_PORT:-3001}/api/v1/proxy/routes" \
  -H 'content-type: application/json' \
  -H "x-api-token: $TOKEN" \
  -d '{
    "name": "gitea",
    "prefix": "/gitea",
    "stripPrefix": true,
    "upstreams": ["http://gitea:3000"],
    "healthCheck": { "path": "/api/healthz" }
  }'
```

- 请求体与当前 API 一致（`proxyRouteCreateSchema`）：`name`、`prefix`、`stripPrefix`、`upstreams`（数组）、`healthCheck`（可只给 `path`，其余用默认值）；可选 `host`、`headers`、`enabled` 等。成功返回 201 与路由视图。
- `upstreams` 用 `http://gitea:3000`：`gitea` 是 compose network 内的服务名，sciwork 容器里可直接解析；**不要**写成宿主 `127.0.0.1:3000`（方式一没有 compose network，按实际地址写）。
- `stripPrefix: true`：把 `/gitea/...` 去掉前缀后转发给 Gitea（Gitea 的 `ROOT_URL` 已配置成 `${SCIWORK_PUBLIC_URL}/gitea/`，`appSubUrl` 为 `/gitea`）。
- `healthCheck.path: "/api/healthz"`：Gitea 健康检查端点；其余阈值/间隔用默认值。
- `/devdock` 及其子路径、`/mcp` 是保留路径，会被拒绝；`/gitea` 可用。
- API 也支持 `Authorization: Bearer $TOKEN` 代替 `x-api-token`（`/api/v1/health` 免令牌）。

添加完成后：

```bash
curl -I http://127.0.0.1:${SCIWORK_HTTP_PORT:-80}/gitea/   # 应看到 Gitea 页面（或安装向导）
```

根导航门户 `${SCIWORK_PUBLIC_URL}/` 会立即出现 `gitea` 卡片（路由/健康状态从实时 registry 读取，不需要重启）。

> 路由器不自动添加任何其它默认路由（如 runner、Gitea 以外服务）；都需要按需手动添加。

---

## 4. Gitea 首次安装

1. **先添加 `/gitea` 路由**（见 3.2；否则 `/gitea/` 还是门户 404）。
2. 浏览器打开 `${SCIWORK_PUBLIC_URL}/gitea/`。首次会进入 Gitea 安装向导（`/gitea/install`）。
3. 关键配置已由 `compose.yaml` 通过环境变量提供（Gitea 会写入 `/data/gitea/conf/app.ini`）：
   - 数据库：SQLite3，路径 `/data/gitea/gitea.db`（数据落在 `dockers/data/gitea`）
   - `ROOT_URL`：`${SCIWORK_PUBLIC_URL}/gitea/`（**必须带 `/gitea/`**）
   - `PUBLIC_URL_DETECTION=never`：Gitea 1.26 默认 `legacy` 会用请求 `Host`/`X-Forwarded-Proto` 探测公共 URL；sciwork 网关按标准反向代理语义把 `Host` 改写为上游 `gitea:3000`，若不设此项 Gitea 安装页/页面的 `appUrl` 会变成 `http://gitea:3000/gitea/`。设为 `never` 后 Gitea 始终使用 `ROOT_URL`（含 `/gitea/`），安装页与安装后 `appUrl` 都是 `${SCIWORK_PUBLIC_URL}/gitea/`，HTTPS/域名场景也一致。
   - `DOMAIN` / `SSH_DOMAIN`：`${SCIWORK_PUBLIC_HOST}`；`SSH_PORT`：`${GITEA_SSH_PORT:-2223}`；容器内 `SSH_LISTEN_PORT=22`、`HTTP_PORT=3000`
   - 默认关闭自助注册（`GITEA_DISABLE_REGISTRATION=true`）；管理员在安装向导中创建。
4. 在向导中设置管理员账号，点击安装。**不要**在 compose 里硬编码 `INSTALL_LOCK=true/false`：这样首次安装由向导完成，之后 Gitea 自己的安装状态保存在 `dockers/data/gitea/gitea/conf/app.ini`，重启/升级不会被环境变量覆盖。
5. 安装完成后访问 `${SCIWORK_PUBLIC_URL}/gitea/`。确认页面：
   - HTML 中 `appSubUrl` 为 `/gitea`、`appUrl` / `ROOT_URL` 以 `${SCIWORK_PUBLIC_URL}/gitea/` 开头；
   - CSS/JS 资源形如 `/gitea/assets/...` 且返回 200（经网关路由 strip-prefix 转发到 Gitea 的 `/assets/...`）。
6. 首次安装后如需开放注册：把 `dockers/.env` 的 `GITEA_DISABLE_REGISTRATION=false` 后 `pnpm run deploy-docker.mjs up`（会重建 gitea 容器）。

若页面样式丢失/跳转到 `/assets/...` 或登录后跳回 IP 根路径，优先检查：

- `dockers/.env` 的 `SCIWORK_PUBLIC_URL` / `SCIWORK_PUBLIC_HOST` 是否与浏览器实际地址一致（协议、域名、端口、末尾不要 `/`）；
- 代理路由是否是 `/gitea` + `stripPrefix: true` + upstream `http://gitea:3000`（并已健康）；
- `compose.yaml` 中 `GITEA__server__ROOT_URL` 是否带 `/gitea/`，以及 `GITEA__server__PUBLIC_URL_DETECTION` 是否为 `never`（本仓库默认已带/已设）；
- 旧迁移场景是否残留了错误的 `app.ini` `ROOT_URL`（本部署的 `GITEA__server__ROOT_URL` 环境变量会覆盖它，但请确认 `dockers/.env` 正确后重建容器）。

---

## 5. 从旧的 `docker run` Gitea 迁移数据

旧的 `docker run` 部署通常把数据卷挂在容器 `/data`（宿主机目录或 named volume），其中包含 `gitea/gitea.db`、`gitea/conf/app.ini`、`git/repositories`、附件等。目标是把这些内容放到 `dockers/data/gitea/`，让 compose 的 `/data` 指向它。

> 操作前先备份。不要删除/停止本仓库的参考容器 `devdock-gitea-1`、`devdock-runner-1`（除非你确认它们就是你要迁移的旧 Gitea 且不再需要）。旧容器名称/卷名按你服务器的实际 `docker ps -a` / `docker volume ls` 替换。

1. **备份旧数据**

   ```bash
   # 旧容器仍运行时（示例容器名 old-gitea，按实际替换）
   docker cp old-gitea:/data ./gitea-data-backup
   # 或旧 named volume（示例卷名 gitea_data）
   docker run --rm -v gitea_data:/from -v "$PWD/gitea-data-backup":/to alpine:3.20 \
     sh -c 'cp -a /from/. /to/'
   ```

2. **停止并移除旧容器，释放 3000 / 2223 端口**

   ```bash
   docker stop old-gitea
   docker rm old-gitea
   docker ps --format '{{.Names}} {{.Ports}}'      # 确认 3000/2223 已释放
   ```

   如果旧部署的宿主机端口就是 3000/2223，必须释放后再 `up`；不然本项目的 Gitea 端口映射会冲突。不要动无关的 `devdock-gitea-1` / `devdock-runner-1`。

3. **把旧 `/data` 内容复制到 `dockers/data/gitea/`**

   ```bash
   # 从备份目录复制（旧数据目录结构应为 gitea/、git/、ssh/ 等）
   mkdir -p dockers/data/gitea
   cp -a ./gitea-data-backup/. dockers/data/gitea/
   # 或直接从旧宿主机路径复制：cp -a /old/gitea/data/. dockers/data/gitea/
   ls dockers/data/gitea          # 应看到 gitea/gitea.db、gitea/conf/app.ini、git/repositories 等
   ```

   注意：`docker run` 与 Compose 里 `/data` 都是容器内根路径；不要把旧的 `/data` 父目录再套一层（应保证 `dockers/data/gitea/gitea/gitea.db` 存在）。

4. **修正属主（Gitea 以 uid/gid 1000 运行）**

   ```bash
   sudo chown -R 1000:1000 dockers/data/gitea
   ```

   `pnpm run deploy-docker.mjs init` 在 root 下也会自动执行该 chown；若你以非 root 用户运行脚本，请手动执行。

5. **确认 `.env` 与旧部署的差异**

   - 旧 `docker run` 的 `-e GITEA__server__ROOT_URL=...` 等环境变量**不会**随数据卷迁移；现在由 `dockers/.env` 的 `SCIWORK_PUBLIC_URL` / `SCIWORK_PUBLIC_HOST` 经 `compose.yaml` 统一提供。
   - `GITEA__server__ROOT_URL` 必须为 `${SCIWORK_PUBLIC_URL}/gitea/`（本仓库默认）；这修复了旧部署 `ROOT_URL` 配错导致的重定向/资源错位。
   - 旧 `app.ini` 里的 `[server] ROOT_URL` 可能仍是旧地址；compose 注入的 `GITEA__server__ROOT_URL` 环境变量优先于 `app.ini`，但**请勿删除复制来的 `app.ini`**（里面还有 `INSTALL_LOCK`、`SECRET_KEY`、`INTERNAL_TOKEN` 等）。
   - 如果旧数据库不是 `/data/gitea/gitea.db`，请把对应的 sqlite 文件放到该路径，或同步修改 compose 的 `GITEA__database__PATH` / 旧 `app.ini` 的 `[database] PATH`；默认旧部署与这里一致。
   - 旧容器的端口（发布 `-p 3000:3000 -p 2223:22`）由 `GITEA_HTTP_PORT` / `GITEA_SSH_PORT` 替代；若旧端口不同，按第 6 节改 `.env`。
   - 旧容器可能没有/不同 SSH 设置：本部署 `SSH_PORT=2223`（展示给 clone URL）与 `SSH_LISTEN_PORT=22`（容器内）固定由 compose 提供；确认旧数据里没有与之冲突的 ssh 配置。

6. **启动并验证**

   ```bash
   pnpm run deploy-docker.mjs init    # 幂等：保留已复制数据，仅确保配置/属主
   pnpm run deploy-docker.mjs up
   # 按 3.2 手动添加 /gitea 路由（只加一次；若数据库里已有同名路由可跳过）
   curl -I http://127.0.0.1:${SCIWORK_HTTP_PORT:-80}/gitea/
   ```

   若旧 `.env` 的 `SCIWORK_PUBLIC_URL` 还是 IP，而你要切到域名，请先完成第 7 节再访问；也可先用 IP 验证迁移成功再切换（切换后 Gitea 会按新的 ROOT_URL 生成链接）。

7. **回滚**：`pnpm run deploy-docker.mjs down`，把旧数据/旧容器恢复，重新 `docker run`；迁移期间保留第 1 步备份。

---

## 6. 端口冲突与修改

默认端口：`SCIWORK_HTTP_PORT=80`、`SCIWORK_CONTROL_PORT=3001`、`GITEA_HTTP_PORT=3000`、`GITEA_SSH_PORT=2223`。

先确认端口占用：

```bash
ss -ltnp | grep -E ':(80|3001|3000|2223)\b' || true
docker ps --format 'table {{.Names}}\t{{.Ports}}'
```

修改 `dockers/.env`（或临时用 shell 环境变量覆盖）：

| 变量                   | 默认      | 说明                                                                                                                                                                                        |
| ---------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCIWORK_HTTP_PORT`    | 80        | sciwork 网关宿主端口；改后**同步**改 `SCIWORK_PUBLIC_URL`（含端口，如 `http://47.95.1.184:8080`）                                                                                           |
| `SCIWORK_CONTROL_PORT` | 3001      | 控制 API 宿主端口（始终只绑 `127.0.0.1`）；**必须与 `dockers/config/sciwork.yaml` 的 `server.port` 一致**。改后编辑 config 或在未生成 config 时重新 init；脚本 `init`/`up` 会在不一致时警告 |
| `GITEA_HTTP_PORT`      | 3000      | Gitea Web 宿主端口（始终只绑 `127.0.0.1`；公网走 `/gitea` 路由）                                                                                                                            |
| `GITEA_SSH_PORT`       | 2223      | Gitea SSH 对外展示/映射端口；改后 clone URL 自动更新（`GITEA__server__SSH_PORT`）                                                                                                           |
| `GITEA_SSH_BIND`       | 127.0.0.1 | SSH 监听地址；需要外网直接 SSH clone 时改为 `0.0.0.0`（同时配置防火墙/安全组放行该端口）                                                                                                    |

修改后执行 `pnpm run deploy-docker.mjs up`（镜像无需重构建时会自动复用；改了配置/端口会重建受影响容器），或 `pnpm run deploy-docker.mjs restart`（端口/环境变化请用 `up`，`restart` 不重新读取 compose 变化）。

> 验证/临时环境可用 `COMPOSE_PROJECT_NAME=xxx` 与临时端口（例如 `SCIWORK_HTTP_PORT=18080 ...`）运行脚本，避免影响默认项目与现有容器；但脚本的 `--env-file dockers/.env` 仍会读取仓库的 `.env`，shell 环境变量优先于 `.env`。测试完务必 `down` 并清理临时 `.env` / `config/sciwork.yaml` / `data` 内容。

---

## 7. 域名 / HTTPS

`sciwork` 的 `GITEA__server__ROOT_URL`、Gitea 的资源/登录/Clone URL 都来自以下两个值，**必须与浏览器实际访问地址完全一致**：

```dotenv
# 用域名 + HTTPS（示例）
SCIWORK_PUBLIC_URL=https://henize.icu
SCIWORK_PUBLIC_HOST=henize.icu
```

- 用域名访问时，`SCIWORK_PUBLIC_HOST` 不带协议、路径、端口；`SCIWORK_PUBLIC_URL` 不带末尾 `/`、不带 `/gitea`（compose 自动拼 `/gitea/`）。
- 切到域名/HTTPS 后：`pnpm run deploy-docker.mjs up`（或至少 `restart gitea` / 重建 gitea 容器），让 Gitea 的 ROOT_URL / DOMAIN 环境变量生效；访问 `https://henize.icu/gitea/`。
- **HTTPS 终止**：本仓库 compose **不内置** Nginx/Caddy/Let's Encrypt 终止。如用域名 HTTPS，请让前置 Nginx/Caddy/云负载均衡终止 TLS 并转发到本机 `SCIWORK_HTTP_PORT`（默认 80），保留 `Host` 与 `X-Forwarded-*`；也可以直接用 `http://47.95.1.184`（默认 `.env`）。
- **域名 / ICP 注意**：`henize.icu` 根域名如存在 ICP 备案/接入限制或证书未就绪，请先确认 `https://henize.icu` 在公网可正常打开再整体切换；否则先用 `http://47.95.1.184`。不要只改一半（例如 `SCIWORK_PUBLIC_URL` 用域名而反向代理/证书还没生效），会导致 Gitea 页面样式、登录与 clone URL 错位。
- **直接 IP 访问**：保持 `.env.example` 默认值；若服务器公网 IP 变更，同步改 `SCIWORK_PUBLIC_URL` 与 `SCIWORK_PUBLIC_HOST` 后 `up`。
- 非 80 端口：`SCIWORK_PUBLIC_URL=http://47.95.1.184:8080`，`SCIWORK_HTTP_PORT=8080`；外部代理转发目标也要对应。
- SSH clone：`GITEA__server__SSH_DOMAIN` 使用 `SCIWORK_PUBLIC_HOST`，端口使用 `GITEA_SSH_PORT`；默认 SSH 只绑 `127.0.0.1`，外网 clone 需 `GITEA_SSH_BIND=0.0.0.0` 并放行端口。
- 若在外部反代上启用 HTTPS，Gitea 自身仍是 HTTP 监听（容器内 3000），sciwork 对外 HTTP（容器内 80）。Gitea 的 `GITEA__server__PUBLIC_URL_DETECTION=never`（本 compose 已设）保证其对外链接始终取 `ROOT_URL`，不会被网关改写后的 `Host` 或 `X-Forwarded-Proto` 带偏；外部反代只需把 HTTP 请求转发到 sciwork 的 `SCIWORK_HTTP_PORT`（建议仍保留 `Host`/`X-Forwarded-*` 供 sciwork/其它工具识别原始访问地址）。若你手动把 `PUBLIC_URL_DETECTION` 改回 `auto`/`legacy`，则必须让 Gitea 看到正确的公网 `Host`/`X-Forwarded-Proto`，否则 `appUrl` 会再次变成内部地址。

> `SCIWORK_PUBLIC_URL` 末尾带 `/` 或带 `/gitea` 时，脚本会直接报错并提示修正，避免拼出 `//gitea/`；改完 `.env` 后重新 `up`。

---

## 8. 数据、配置、备份、升级与安全

### 8.1 数据与配置（全部在仓库 `dockers/` 内）

- `dockers/config/sciwork.yaml`：服务端配置（`dataDir: /data`、`server.host: 0.0.0.0`、`server.port: ${SCIWORK_CONTROL_PORT}`、`gatewayHost: 0.0.0.0`、`gatewayPort: 80`、`workbenchPath: /devdock`、32 字符 `apiToken`、docs/gateway/security 默认）。权限 0600；已 gitignore。修改后 `restart`（或 `up`）。
- `dockers/data/sciwork/`：sciwork 数据目录（SQLite `devdock.db`，文档仓库克隆 `repos/` 等）。容器内 `/data`。
- `dockers/data/gitea/`：Gitea 数据（`gitea/gitea.db` sqlite、`gitea/conf/app.ini`、`git/repositories`、附件、LFS、SSH 等）。容器内 `/data`。
- `dockers/.env`：端口/域名/SSH 绑定等环境变量；不含 API 令牌；已 gitignore。`.env.example` 是模板，已纳入版本管理。

### 8.2 备份 / 恢复

```bash
pnpm run deploy-docker.mjs down          # 停容器（保留数据；不要手动删 dockers/data）
tar -czf "sciwork-backup-$(date +%Y%m%d-%H%M%S).tar.gz" \
  dockers/config dockers/data        # 备份配置 + 全部数据；含令牌，妥善保管
# 如需热备 SQLite，可先 down 再打包，保证一致性
pnpm run deploy-docker.mjs up
```

恢复时先 `down`，解压覆盖 `dockers/config` 与 `dockers/data`，root 下修正 `chown -R 1000:1000 dockers/data/gitea`，再 `up`。`down` 不加 `-v`，不会删除 bind mount 数据；但 `rm -rf dockers/data` 或手动删除宿主机目录会永久丢失数据。

### 8.3 升级

- sciwork：更新仓库代码/切分支 → `pnpm run deploy-docker.mjs up`（会重建 `sciwork:local`，数据/配置保留）；或 `down` + `up --build`。升级前建议备份。
- Gitea：改 `dockers/compose.yaml` 的 `gitea/gitea:1.26` 到目标 tag → 备份 → `up`（Gitea 启动时自行迁移数据库；大版本升级请读 Gitea 官方升级说明并先在测试环境验证）。
- 脚本不修改数据库 schema 以外的东西；不要把旧容器的数据目录直接覆盖到正在运行的新容器上。

### 8.4 安全要点

- **80 对公网**；控制 API `3001` 与 Gitea Web `3000` **仅绑定 `127.0.0.1`**（不要改成 `0.0.0.0:3001`，否则 API 会被公网直接访问；控制 API 的防护只有 `server.apiToken` 与网关门禁）。
- 未配置 `server.apiToken` 时，网关会阻断经 `/devdock/api/*` 的 API（只放行 `/api/v1/health`）；本部署 `init` 总会生成令牌。不要把令牌贴在日志/聊天/工单；换令牌后重启并更新客户端/Web。`dockers/config/sciwork.yaml` 与 `dockers/.env`、`dockers/data/` 已在 `.gitignore` 中，不要 `git add -f`。
- Gitea 默认关闭自助注册（`GITEA_DISABLE_REGISTRATION=true`）；首次安装向导中创建管理员；如需开放注册用 `.env` 改回 `false`。SSH 默认只监听回环，只有确实需要外网 SSH 克隆时才设置 `GITEA_SSH_BIND=0.0.0.0` 并限制防火墙/安全组。
- **不会自动创建代理路由**；根门户只读列出当前 registry 的启用路由与健康摘要，不暴露上游地址。**不包含** runner（`act_runner`）或其它服务；如需要请自行单独部署并手动添加路由。
- 容器以 root 运行（sciwork，为读取 0600 config 与 bind data），Gitea 以 uid/gid 1000 运行（`dockers/data/gitea` 需 1000:1000）。宿主机 Docker socket 权限等同 root，请限制服务器登录权限；公网建议启用 HTTPS。
- 不要修改本仓库参考容器 `devdock-gitea-1`、`devdock-runner-1`（若它们属于别的部署）；部署前 `docker ps -a` 核对名称，避免误停/误删/端口冲突。

### 8.5 停止 / 卸载

```bash
pnpm run deploy-docker.mjs down      # 停止并移除 sciwork/gitea 容器；数据保留在 dockers/data
pnpm run deploy-docker.mjs ps        # 查看状态（up 之后）
pnpm run deploy-docker.mjs logs gitea
docker rmi sciwork:local gitea/gitea:1.26   # 可选：删除镜像（不影响 dockers/data）
```

彻底清理数据（谨慎，不可恢复）：确认已备份后删除 `dockers/config/sciwork.yaml`、`dockers/.env`、`dockers/data/` 下运行时内容（保留 `.gitkeep`）。`docker compose down -v` 对 bind mount 不生效，但仍建议只使用脚本 `down`。

---

## 9. 部署脚本参考（Node ESM）

脚本：`scripts/deploy-docker.mjs`（**Node ≥ 20 ESM**，`#!/usr/bin/env node`，使用 `node:fs`/`node:path`/`node:crypto`/`node:child_process` 与内置 `fetch`，不依赖 bash / openssl / curl / shell 特性；按 `import.meta.url` 定位仓库根，可从任意 cwd 调用）。根 `package.json` 提供：

```json
"deploy-docker.mjs": "node scripts/deploy-docker.mjs"
```

同目录的 `scripts/init-config.mjs` 是**方式一（主推）**的配置初始化脚本（不依赖 Docker、不启动服务）：`--config`、`--data-dir`、`--host`、`--port`、`--gateway-host`、`--gateway-port`、`--workbench-path`、`--force`，支持 `DEVDOCK_CONFIG` / `DEVDOCK_API_TOKEN`；生成/补写 0600 config 与 32 字符 API token（仅首次打印一次，已有 token 不覆盖不打印，`--force` 重新生成）。详见 §0。Docker 方式的 `deploy-docker.mjs init` 生成/保留容器专用 `dockers/config/sciwork.yaml`（`dataDir: /data`、`host: 0.0.0.0`、`port: ${SCIWORK_CONTROL_PORT}`、`gatewayHost: 0.0.0.0`、`gatewayPort: 80`、`workbenchPath: /devdock`）。

```text
pnpm run deploy-docker.mjs [init|up|down|restart|logs [service]|ps|help]
node scripts/deploy-docker.mjs [ ...同上... ]        # 无 pnpm 时等价用法
```

| 子命令           | 行为                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init`（幂等）   | 缺 `dockers/.env` 时从 `.env.example` 复制；创建 `dockers/config`、`dockers/data/{sciwork,gitea}`；缺 config 时用 `crypto.randomBytes(24).toString('base64url')` 生成 32 字符令牌（仅首次打印一次；可用 `DEVDOCK_API_TOKEN` 指定，16–256 字符，不回显）；写 config 使用 `mode 0600` + `chmodSync`；root（POSIX）时递归 `chownSync` `dockers/data/gitea` 为 `1000:1000`（Windows 跳过，非 root 给出 sudo 提示）；已存在则保留（不重印令牌）并提示 `server.port` 与 `SCIWORK_CONTROL_PORT` 不一致 |
| `up`（默认）     | 缺配置先 `init`；`docker compose -f dockers/compose.yaml --env-file dockers/.env up -d --build`；用 `fetch` 等待控制端 `/api/v1/health`、网关 `/devdock/api/v1/health`（以及 Gitea `/api/healthz`，较慢时仅警告）；打印门户/工作台/令牌位置与手动添加 `/gitea` 路由的 **Web 操作 + curl 控制 API 示例**（`POST /api/v1/proxy/routes`，带 `x-api-token`）。**不自动创建路由**                                                                                                                    |
| `down`           | `docker compose ... down`（**不加 `-v`**），保留所有数据/配置                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `restart`        | `docker compose ... restart` 并等待健康检查；改了 `.env` 的端口/环境请用 `up`                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `logs [service]` | `docker compose ... logs -f --tail=200`；`service` 可省略或 `sciwork` / `gitea`（其它值会报错）                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ps`             | `docker compose ... ps`（含健康状态）                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `help`           | 帮助                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

环境变量优先级：**shell 环境变量 > `dockers/.env`**（与 Compose 一致）；`init` 在 `dockers/.env` 基础上读取。临时测试可在命令前设置 `SCIWORK_HTTP_PORT=18080 ...`、`COMPOSE_PROJECT_NAME=sciwork-e2e` 等（Node 脚本仅用 `process.env`，无需 `export` 之外的 bash 语法），但 `init` 会把当时的 `SCIWORK_CONTROL_PORT` 写进 config；测试完请清理生成文件。

直接使用 Compose（不走脚本）时，请显式指定 env 文件与项目目录（从仓库根执行）：

```bash
docker compose -f dockers/compose.yaml --env-file dockers/.env config    # 校验渲染结果（不启动）
docker compose -f dockers/compose.yaml --env-file dockers/.env up -d --build
docker compose -f dockers/compose.yaml --env-file dockers/.env ps
docker compose -f dockers/compose.yaml --env-file dockers/.env down
```

---

## 10. 故障排查

| 现象                                                   | 排查                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docker build` 拉 `node:22-bookworm-slim` 超时         | 默认已是 `node:22-alpine`（本环境可用）。不要改回无法拉取的镜像；或设 `SCIWORK_NODE_IMAGE` 为可用镜像并 `up`。检查 `docker info` / registry 网络                                                                                                                                                                                                                                                                                    |
| 构建时 `better-sqlite3` 编译失败                       | 确认 builder 的 `apk add python3 make g++ ...` 成功（容器需能访问 Alpine 镜像源）；确认默认 base 为 Alpine 并使用 `Dockerfile` 中的工具链。可重试 `pnpm run deploy-docker.mjs up`（清理 Docker build cache：`docker builder prune` 可选）                                                                                                                                                                                           |
| `up` 健康检查超时                                      | `pnpm run deploy-docker.mjs logs sciwork`；`pnpm run deploy-docker.mjs ps`；检查 `dockers/config/sciwork.yaml` 的 `server.port` 是否等于 `SCIWORK_CONTROL_PORT`；检查 80/3001 端口占用；确认 config 权限可读。常见原因：旧容器占端口/配置端口不一致/`docker compose` 未带上 `--env-file dockers/.env`                                                                                                                               |
| `bind: address already in use`                         | 第 6 节改端口或停旧服务；特别检查旧 Gitea（3000/2223）与已有 `devdock-gitea-1`/`devdock-runner-1`，不要动不属于本部署的容器                                                                                                                                                                                                                                                                                                         |
| Gitea 启动权限错误 / 500                               | `pnpm run deploy-docker.mjs logs gitea`；`sudo chown -R 1000:1000 dockers/data/gitea`；确认没有把旧数据复制成多套一层目录（应存在 `dockers/data/gitea/gitea/gitea.db`）；`GITEA_HTTP_PORT` 仅回环，检查用 `curl http://127.0.0.1:3000/api/healthz`                                                                                                                                                                                  |
| `/gitea/` 404 或 `/api/healthz` 404                    | 尚未手动添加 `/gitea` 路由（3.2）；确认前缀 `/gitea`、`stripPrefix: true`、upstream `http://gitea:3000`；或路由健康检查失败被剔除，`pnpm run deploy-docker.mjs logs gitea`                                                                                                                                                                                                                                                          |
| Gitea 页面样式丢失 / 图片/登录跳转错误 / `appUrl` 不对 | `dockers/.env` 的 `SCIWORK_PUBLIC_URL` / `SCIWORK_PUBLIC_HOST` 必须与浏览器地址完全一致（协议、域名、端口，末尾无 `/`）；`ROOT_URL` 应带 `/gitea/`；确认 `GITEA__server__PUBLIC_URL_DETECTION=never`（否则 `appUrl` 会取网关上游 Host `gitea:3000`）；改后 `up` 重建 gitea；确认代理路由 `stripPrefix: true`；清浏览器缓存/硬刷新；尝试直接 `curl -I http://127.0.0.1:3000/` 与 `http://127.0.0.1:${SCIWORK_HTTP_PORT}/gitea/` 对比 |
| 工作台能打开但 API 401/403                             | 未带/带错 API 令牌；令牌在 `dockers/config/sciwork.yaml` 的 `server.apiToken`。未配置令牌时经网关 `/devdock/api/*` 会得到 403 `WORKBENCH_TOKEN_REQUIRED`（health 除外）；带令牌后要确保 `x-api-token`/`Authorization` 传入                                                                                                                                                                                                          |
| 访问公网 IP 打不开                                     | 云服务器安全组/防火墙是否放行 `SCIWORK_HTTP_PORT`（默认 80）；`docker ps` 查看端口映射；`curl -v http://127.0.0.1:${SCIWORK_HTTP_PORT:-80}/` 确认容器正常；确认 `SCIWORK_PUBLIC_URL` 与访问地址一致                                                                                                                                                                                                                                 |
| 改了 `.env` 不生效                                     | 端口/环境变量变更需要 `pnpm run deploy-docker.mjs up`（重建受影响容器），不是 `restart`；确认 shell 中没有同名环境变量覆盖 `.env`（优先级 shell > `.env`）                                                                                                                                                                                                                                                                          |
| `init` 提示权限/0600 或 chown 未生效                   | 若仓库位于 Windows/WSL 的 `/mnt/c`（DrvFs），文件权限/属主可能显示 777/root（DrvFs 不保留 POSIX 权限）；Node 脚本已按 Linux 语义写入（`mode 0o600` + `chmodSync(..., 0o600)` + 递归 `chownSync(..., 1000, 1000)`），在真实 Linux 服务器（ext4）上生效；Windows 上 chown 自动跳过。若仍在 WSL 测试，目录 777 可让 Gitea 写入，但**生产请在 Linux 原生文件系统部署并核对 `stat -c '%a %u:%g'`**                                       |

---

## 11. 本地验证记录（2026-12，单应用 refactor/single-app）

在开发机用独立项目名 `sciwork-single-verify` 与非默认端口（18080 / 13001 / 13000 / 12223）做了真实镜像构建、Compose 启动与短测；未触碰现有 `devdock-gitea-1` / `devdock-runner-1`、80/3001/3000/2223、`/root/.config/devdock`、`/root/.devdock` 或旧服务。

- **镜像构建**（`docker build -f dockers/Dockerfile --build-arg NODE_IMAGE=node:22-alpine -t sciwork:local .`，单 package）：
  - builder：`corepack enable && corepack prepare pnpm@10.18.0 --activate` → pnpm 10.18.0；`pnpm install --frozen-lockfile` → `pnpm build`（tsup → `dist/server/index.js`；vite → `dist/public/`）→ `rm -rf node_modules && pnpm install --prod --frozen-lockfile`（`devDependencies: skipped`）；runtime：`git ca-certificates openssh-client libstdc++` + `dist/` + 生产 `node_modules/` + `package.json`，`CMD ["node","dist/server/index.js"]`。
  - 构建成功；`better-sqlite3@12.11.1` 在 musl 下安装成功，容器内 `require('better-sqlite3')` 查询通过；`node v22.24.0`、`git 2.56.1`；镜像内 `node_modules` 约 **109.9 MB / 17 个顶层项**，无 `vite`/`tsup`/`typescript`/`vitest`/`react` 等 devDependencies。
  - 最终镜像 `sciwork:local`：**404,806,107 B（约 405 MB）**（`docker image inspect --format '{{.Size}}'`）。
  - 备注：构建时 Alpine 镜像源出现过两次偶发 `apk ... I/O error`（git/gcc 下载中断），重试后成功；属网络抖动，非 Dockerfile 逻辑问题。
- `docker compose -f dockers/compose.yaml config` 通过（默认渲染 `ROOT_URL=http://47.95.1.184/gitea/`、暴露 80/3001、绑定 `dockers/config` 与 `dockers/data`）；测试覆盖 env 后 `ROOT_URL=http://127.0.0.1:18080/gitea/`。
- **部署脚本**（`node scripts/deploy-docker.mjs init|up|ps|down`，无独立命令行程序）：
  - `init`（隔离环境变量 `COMPOSE_PROJECT_NAME=sciwork-single-verify`、`SCIWORK_HTTP_PORT=18080`、`SCIWORK_CONTROL_PORT=13001`、`GITEA_HTTP_PORT=13000`、`GITEA_SSH_PORT=12223`、`SCIWORK_PUBLIC_URL=http://127.0.0.1:18080`）：生成 `dockers/.env`、`dockers/config/sciwork.yaml`（`dataDir: /data`、`server.host: 0.0.0.0`、`port: 13001`、`gatewayPort: 80`、`workbenchPath: /devdock`、`apiToken` 32 字符、仅首次打印一次）；WSL DrvFs 上实际权限 777/属主 0:0，脚本按实际 warn（真实 Linux ext4 应为 0600/1000:1000）。
  - `up`（真实重建单应用镜像并启动）：`sciwork` 与 `gitea` 均 **healthy**；`ps` 正常；`down` 移除容器与网络并保留数据；随后清理 `dockers/.env`、`dockers/config/sciwork.yaml`、`dockers/data` 下运行时内容（仅留 `.gitkeep`），测试端口全部释放，无残留测试容器/网络；现有 `devdock-gitea-1`/`devdock-runner-1` 与 80/3001/3000/2223 未受影响。
- **健康/鉴权**（`/devdock/api/v1/health` 与 `/api/v1/health` 返回 `{"status":"ok","name":"sciwork","version":"0.9.0",...}`）：
  - `/` 门户 200；`/devdock/` 200 且 `<base href="/devdock/">`；`/devdock/api/v1/health` 200；无令牌 `/devdock/api/v1/docs/stats` 与 `/api/v1/docs/stats` 均 401 `UNAUTHORIZED`；带 `x-api-token`（config 的 32 字符令牌）均 200；`/mcp` GET 返回 405 `MCP_METHOD_NOT_ALLOWED`（MCP 需 POST，端点存在）。
  - **手动 `/gitea` 路由（curl 控制 API）**：`POST http://127.0.0.1:13001/api/v1/proxy/routes`（`x-api-token`）body `{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://gitea:3000"],"healthCheck":{"path":"/api/healthz"}}` → **201**；随后 `GET /gitea/` 200（Gitea 页面）、`/gitea/api/healthz` 200、路由健康 `healthy`、门户 `/` 200。未自动创建任何路由。
- **init-config 实测**（`scripts/init-config.mjs`，WSL；`tests/server/init-config.test.ts` 8 项全部通过）：
  - `node --check` 通过；默认运行在 `/tmp` 生成 `~/.config/devdock/config.yaml`（0600、527 B；`token_len=32`、仅打印 1 次、stderr 空）；`server` 默认 `127.0.0.1:3001`、gateway `0.0.0.0:80`、`workbenchPath=/devdock`、docs/gateway/security 默认；shared schema 校验通过。
  - 显式 `--config/--data-dir/--host/--port/--gateway-host/--gateway-port/--workbench-path` 生效；`DEVDOCK_CONFIG` 回退生效；重复执行不改文件、不打印旧 token；`--force` 生成新 token（新 token 打印 1 次、旧 token 不出现）；已有配置无 token 时补写并保留 dataDir/server port/gateway/security/docs 等字段；非法参数（端口 0/70000、控制=网关、workbench `/` 或尾斜杠、未知参数、缺值、已有 token 时 `--port abc`）均 exit 1 且不写/不改文件；损坏 YAML/非映射对象 exit 1 且原文件不变。
  - 新增 `DEVDOCK_API_TOKEN`（16–256 字符）指定新 token（不回显；过短报错不写文件）；写入后检查实际权限：`/tmp`（Linux ext4）实际 **600**；WSL `/mnt/c` DrvFs 实际 **777**，脚本现在会明确警告并报告实际权限（不再声称已设置 0600）。
- 说明：本开发机仓库位于 WSL `/mnt/c`（DrvFs），`chmod 600`/`chown 1000:1000` 在该挂载上显示为 777/0:0；真实 Linux 服务器 ext4 部署后用 `stat -c '%a %u:%g' dockers/config/sciwork.yaml dockers/data/gitea` 核对。
