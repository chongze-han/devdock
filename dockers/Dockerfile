# syntax=docker/dockerfile:1
#
# sciwork 单应用镜像（多阶段构建）。
# 构建上下文 = 仓库根目录；通常由 dockers/compose.yaml 或 pnpm run deploy-docker.mjs 调用：
#   docker compose -f dockers/compose.yaml --env-file dockers/.env up -d --build
#
# 布局：单 package（package.json + pnpm-lock.yaml + src/{server,client,shared}）；
# 构建产物：dist/server/index.js（Node 入口）+ dist/public/（Vite 静态资源）。
#
# 基础镜像：默认 node:22-alpine（本环境无法拉取 node:22-bookworm-slim 时的可用方案）。
# 若你的网络可拉取 bookworm-slim，可在 dockers/.env 设置 SCIWORK_NODE_IMAGE=node:22-bookworm-slim
# （或 `docker build --build-arg NODE_IMAGE=node:22-bookworm-slim ...`）；Alpine/musl 下
# better-sqlite3 可能需要源码编译，builder 已安装 python3/make/g++。
ARG NODE_IMAGE=node:22-alpine

# ---------------------------------------------------------------------------
# builder：pnpm 10.18.0 安装依赖 → pnpm build → 只保留生产 node_modules
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS builder
ARG NODE_IMAGE
ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH

# Alpine/musl 下 better-sqlite3 可能没有预编译二进制，需要源码编译工具链；
# git/ca-certificates 供依赖与仓库文档相关工具使用。
RUN apk add --no-cache python3 make g++ git ca-certificates \
    && corepack enable \
    && corepack prepare pnpm@10.18.0 --activate \
    && pnpm --version

WORKDIR /src

# 先单独拷贝依赖清单以利用构建缓存；lockfile 必须保留，使用 --frozen-lockfile。
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# 拷贝源码与构建配置（node_modules/dist/.git/dockers 运行数据等由
# dockers/Dockerfile.dockerignore 排除）。
COPY . .

# 单 package 构建：tsup → dist/server/index.js；vite → dist/public/。
RUN pnpm build

# 移除 devDependencies（vite/tsup/typescript/vitest/react 等），只留下运行所需生产依赖；
# better-sqlite3 原生模块随 node_modules 保留，后面直接拷贝到 runtime。
RUN rm -rf node_modules \
    && pnpm install --prod --frozen-lockfile

# ---------------------------------------------------------------------------
# runtime：运行产物 + 精简的生产 node_modules + git；控制端配置 0600
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ARG NODE_IMAGE
LABEL org.opencontainers.image.title="sciwork" \
      org.opencontainers.image.description="sciwork single-app: docs, search, workbench, MCP and reverse-proxy gateway"

# 文档仓库导入需要 git（HTTPS / SSH URL）；ca-certificates 供 HTTPS 校验；
# openssh-client 供 git+ssh 形式的文档仓库地址使用；
# libstdc++ 供 better-sqlite3 原生模块使用（Alpine 上可能未随 node 镜像默认安装）。
RUN apk add --no-cache git ca-certificates openssh-client libstdc++ \
    && rm -rf /var/cache/apk/*

ENV NODE_ENV=production \
    DEVDOCK_CONFIG=/config/sciwork.yaml

WORKDIR /app

# 单包运行产物：node dist/server/index.js 会按入口位置自动加载 ../public（dist/public）。
COPY --from=builder /src/dist ./dist
COPY --from=builder /src/node_modules ./node_modules
COPY --from=builder /src/package.json ./package.json

# 宿主机通常通过 bind mount 提供 /config 与 /data；这里创建默认挂载点。
RUN mkdir -p /config /data && chmod 755 /config /data

# 80 = 网关（门户 / 工作台 / MCP / 代理路由）；3001 = 控制 API（compose 仅绑定 127.0.0.1）。
# 控制端口以 config 的 server.port 与 compose 的 SCIWORK_CONTROL_PORT 为准（默认 3001）。
EXPOSE 80 3001

CMD ["node", "dist/server/index.js"]
