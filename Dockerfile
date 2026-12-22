# syntax=docker/dockerfile:1
#
# devdock server 镜像：控制 API + Web 管理台 + 反向代理网关。
#
# 构建：
#   docker build -t devdock:local .
#
# 运行（先准备一份容器内路径的 config.yaml；示例见 README「Dockerfile：容器化运行 server」）：
#   docker run --rm -p 3001:3001 -p 8080:8080 \
#     -v "$PWD/devdock.container.yaml:/home/node/.config/devdock/config.yaml:ro" \
#     -v devdock-data:/home/node/.devdock \
#     -v "$PWD/docs/sample:/docs/sample:ro" \
#     devdock:local
#
# 重要边界：
#   - 镜像内不安装 Docker CLI / Compose 插件，也不包含 docker.sock；
#     因此镜像内的 devdock 不能执行 Gitea/Runner 容器编排（up/down/restart/logs）。
#     Gitea/Runner 编排推荐在宿主机（WSL/Linux）用 `pnpm devdock up` 完成。
#     如确需在容器内发起编排，请自行安装 docker + compose 插件并挂载
#     /var/run/docker.sock（高风险），同时调整 upstream 地址与配置。
#   - 镜像需要一份显式挂载的 config.yaml（默认 /home/node/.config/devdock/config.yaml）。
#   - 内置 HEALTHCHECK 假定控制 API 使用 HTTP 且端口为 DEVDOCK_PORT（默认 3001）；
#     若启用 TLS 或改写端口，请覆盖 healthcheck 或禁用它。

# ---------- 构建阶段：Node 22 + pnpm + better-sqlite3 编译依赖 ----------
FROM node:22-bookworm-slim AS build

ENV CI=true \
    NPM_CONFIG_UPDATE_NOTIFIER=false

# pnpm 版本与根 package.json 的 packageManager 保持一致。
# 用 npm 全局安装而不是 corepack，避免不同 Node 镜像里 corepack 签名校验差异。
RUN npm install -g pnpm@12.30.1 \
    && pnpm --version

# better-sqlite3 优先使用预编译二进制；没有匹配预编译时回退到 node-gyp，
# 因此需要 python3 / make / g++（以及 ca-certificates 供下载使用）。
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 先整仓拷贝：即使构建上下文里带有宿主机的 node_modules / dist（例如 WSL 工作区），
# 下面也会删掉后重新安装，避免把宿主机产物带进镜像。若仓库根提供 .dockerignore，
# 把 node_modules、dist、coverage、.git、*.log 排除掉可以显著加快构建上下文传输。
COPY . .

# 清理宿主机构建产物后，以锁文件为准安装并构建 Web + Server（以及 CLI 产物）。
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules \
           apps/*/dist packages/*/dist apps/*/coverage packages/*/coverage \
    && pnpm install --frozen-lockfile \
    && pnpm build \
    && test -f apps/server/dist/server.js \
    && test -f apps/web/dist/index.html

# ---------- 运行阶段 ----------
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    HOME=/home/node \
    NPM_CONFIG_UPDATE_NOTIFIER=false

# curl 仅用于 HEALTHCHECK；ca-certificates 供向 HTTPS 上游/API 发起请求。
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 复制完整的 /app（含 pnpm 的 node_modules 符号链接布局、server/web 构建产物与 CLI）。
# pnpm 的 node_modules 依赖相对符号链接，必须整体复制，不能只复制 dist。
COPY --from=build --chown=node:node /app /app

# 默认配置目录、数据目录与文档挂载点（配置里 docs.roots 可指向 /docs/...）。
RUN mkdir -p /home/node/.config/devdock /home/node/.devdock /docs \
    && chown -R node:node /home/node/.config /home/node/.devdock /docs

USER node

VOLUME ["/home/node/.devdock"]
EXPOSE 3001 8080

# 控制 API 的 /api/v1/health 免 token；若启用 TLS 或改端口请覆盖/禁用本健康检查。
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${DEVDOCK_PORT:-3001}/api/v1/health" || exit 1

CMD ["node", "apps/server/dist/server.js"]
