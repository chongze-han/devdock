# syntax=docker/dockerfile:1
#
# sciwork 推荐部署镜像（多阶段构建）。
# 构建上下文 = 仓库根目录；通常由 dockers/compose.yaml 或 pnpm run deploy-docker.mjs 调用：
#   docker compose -f dockers/compose.yaml --env-file dockers/.env up -d --build
#
# 基础镜像：默认 node:22-alpine（本环境无法拉取 node:22-bookworm-slim 时的可用方案）。
# 若你的网络可拉取 bookworm-slim，可在 dockers/.env 设置 SCIWORK_NODE_IMAGE=node:22-bookworm-slim
# （或 `docker build --build-arg NODE_IMAGE=node:22-bookworm-slim ...`）；下方 builder 已按
# Alpine 安装 musl 下的原生编译工具（python3/make/g++/git/ca-certificates），
# 运行阶段仅保留 git、ca-certificates、openssh-client。
ARG NODE_IMAGE=node:22-alpine

# ---------------------------------------------------------------------------
# builder：安装全部 workspace 依赖 → 全量构建 → pnpm deploy 生成 /app 产物
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS builder
ARG NODE_IMAGE
ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH

# Alpine/musl 下 better-sqlite3 可能没有预编译二进制，需要源码编译工具链；
# git/ca-certificates 供依赖与 docs 仓库相关工具使用。
RUN apk add --no-cache python3 make g++ git ca-certificates \
    && corepack enable \
    && corepack prepare pnpm@12.30.1 --activate \
    && pnpm --version

WORKDIR /src

# 只拷贝构建所需内容（node_modules/dist/.git/dockers 运行数据等由
# dockers/Dockerfile.dockerignore 排除；lockfile 必须保留，用 --frozen-lockfile）。
COPY . .

RUN pnpm install --frozen-lockfile \
    && pnpm -r build \
    && pnpm --filter @devdock/server deploy --prod /app

# ---------------------------------------------------------------------------
# runtime：仅运行产物 + Web 静态资源 + git；非 root 运行不需要（控制端配置 0600）
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ARG NODE_IMAGE
LABEL org.opencontainers.image.title="sciwork" \
      org.opencontainers.image.description="sciwork local developer dock: docs, search, workbench and reverse-proxy gateway"

# docs 仓库导入需要 git（HTTPS / SSH URL）；ca-certificates 供 HTTPS 校验；
# openssh-client 供 git+ssh 形式的文档仓库地址使用。
RUN apk add --no-cache git ca-certificates openssh-client \
    && rm -rf /var/cache/apk/*

ENV NODE_ENV=production \
    DEVDOCK_CONFIG=/config/sciwork.yaml \
    DEVDOCK_WEB_DIST_DIR=/app/web

WORKDIR /app

# pnpm deploy 产物：dist/server.js + 生产 node_modules（含 @devdock/core/shared、katex、
# better-sqlite3 原生模块等），不包含 devDependencies 与仓库源码的构建工具。
COPY --from=builder /app /app

# Vite 相对 base 构建产物（index.html + assets/ + theme-boot.js 等）。
COPY --from=builder /src/apps/web/dist /app/web

# 宿主机通常通过 bind mount 提供 /config 与 /data；这里创建默认挂载点。
RUN mkdir -p /config /data && chmod 755 /config /data

# 80 = 网关（门户 / 工作台 / 代理路由）；3001 = 控制 API（compose 仅绑定 127.0.0.1）。
# 控制端口以 config 的 server.port 与 compose 的 SCIWORK_CONTROL_PORT 为准（默认 3001）。
EXPOSE 80 3001

CMD ["node", "dist/server.js"]
