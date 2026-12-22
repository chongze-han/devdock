#!/usr/bin/env node
// sciwork Docker Compose 部署脚本（Node >= 20 ESM；无需 bash）。
//
// 所有持久化数据/配置都落在仓库 dockers/ 目录内：
//   dockers/.env                    环境变量（由 .env.example 复制；不含令牌）
//   dockers/config/sciwork.yaml     服务端配置（含 API 令牌，0600；挂载到容器 /config）
//   dockers/data/sciwork/           sciwork 数据（SQLite devdock.db、repos/ 等；挂载到 /data）
//   dockers/data/gitea/             Gitea 数据（sqlite、仓库、附件、app.ini 等；挂载到 /data）
//
// 用法：
//   pnpm run deploy-docker.mjs [init|up|down|restart|logs [service]|ps|help]
//   node scripts/deploy-docker.mjs [ ...同上... ]
// 默认命令：up
//
// 不会自动创建任何代理路由（/gitea 也需要手动添加；up 输出与 dockers/README.md 给出 Web 与 curl API 两种方式）。

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  chownSync,
  copyFileSync,
  existsSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DOCKERS_DIR = join(REPO_ROOT, 'dockers');
const COMPOSE_FILE = join(DOCKERS_DIR, 'compose.yaml');
const ENV_EXAMPLE = join(DOCKERS_DIR, '.env.example');
const ENV_FILE = join(DOCKERS_DIR, '.env');
const CONFIG_DIR = join(DOCKERS_DIR, 'config');
const CONFIG_FILE = join(CONFIG_DIR, 'sciwork.yaml');
const DATA_DIR = join(DOCKERS_DIR, 'data');
const DATA_SCIWORK = join(DATA_DIR, 'sciwork');
const DATA_GITEA = join(DATA_DIR, 'gitea');

const DEFAULT_PUBLIC_URL = 'http://47.95.1.184';
const DEFAULT_PUBLIC_HOST = '47.95.1.184';
const DEFAULT_HTTP_PORT = '80';
const DEFAULT_CONTROL_PORT = '3001';
const DEFAULT_GITEA_HTTP_PORT = '3000';
const DEFAULT_GITEA_SSH_PORT = '2223';

class DeployError extends Error {}

function log(message) {
  console.log(`[sciwork] ${message}`);
}

function warn(message) {
  console.error(`[sciwork] 警告: ${message}`);
}

function die(message) {
  throw new DeployError(message);
}

const USAGE = `sciwork Docker 一键部署脚本（Node ESM）

说明：Docker 部署是可选方式（方式二，sciwork + Gitea 自包含）；方式一（单应用 Node 进程）见仓库根
README 与 dockers/README.md（node scripts/init-config.mjs → pnpm build → node dist/server/index.js）。

用法:
  pnpm run deploy-docker.mjs [命令]
  node scripts/deploy-docker.mjs [命令]        # 等价；可从任意 cwd 调用

命令:
  init             幂等初始化：复制 dockers/.env.example → dockers/.env（若缺）、创建
                   dockers/config、dockers/data/{sciwork,gitea}、生成完整 config（0600，
                   32 字符 API 令牌，仅首次显示一次）、root 时 chown Gitea 数据目录 1000:1000
  up               缺少配置时先 init；然后 docker compose up -d --build，等待 sciwork /
                   网关健康检查通过；打印门户、工作台、令牌提示与手动添加 /gitea 路由的
                   Web / curl API 示例。
                   不会自动创建任何代理路由。（默认命令）
  down             停止并移除容器（docker compose down，不加 -v；保留所有数据与配置）
  restart          重启容器并等待健康检查
  logs [service]   跟随日志；service 可选 sciwork 或 gitea
  ps               查看容器状态与健康检查
  help             显示本帮助

环境变量（可写在 dockers/.env，也可临时用 shell 环境变量覆盖；shell 优先）:
  SCIWORK_PUBLIC_URL / SCIWORK_PUBLIC_HOST   对外访问地址/主机名（如 http://47.95.1.184）
  SCIWORK_HTTP_PORT / SCIWORK_CONTROL_PORT  网关/控制端口（默认 80 / 3001；控制口仅绑定 127.0.0.1）
  GITEA_HTTP_PORT / GITEA_SSH_PORT / GITEA_SSH_BIND  Gitea 端口与 SSH 绑定地址
  DEVDOCK_API_TOKEN                          可选：首次 init 指定的 API 令牌（16–256 字符）；
                                             不设则自动生成 32 字符随机令牌

示例:
  pnpm run deploy-docker.mjs init
  pnpm run deploy-docker.mjs up
  pnpm run deploy-docker.mjs logs gitea
  pnpm run deploy-docker.mjs down
`;

/** Read a variable the same way bash `${NAME:-default}` does (empty → fallback). */
function envOr(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/** Load KEY=VALUE pairs from dockers/.env without overriding the shell environment. */
function loadEnvFile() {
  if (!existsSync(ENV_FILE)) {
    return;
  }
  const content = readFileSync(ENV_FILE, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmedStart = rawLine.trimStart();
    if (trimmedStart === '' || trimmedStart.startsWith('#')) {
      continue;
    }
    const equals = rawLine.indexOf('=');
    if (equals < 0) {
      continue;
    }
    const key = rawLine.slice(0, equals).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }
    let value = rawLine.slice(equals + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function ensureEnvExists() {
  if (existsSync(ENV_FILE)) {
    return;
  }
  if (!existsSync(ENV_EXAMPLE)) {
    die(`缺少 dockers/.env.example：${ENV_EXAMPLE}`);
  }
  copyFileSync(ENV_EXAMPLE, ENV_FILE);
  try {
    chmodSync(ENV_FILE, 0o600);
  } catch {
    // best-effort on filesystems without POSIX permissions (Windows)
  }
  log('已从 dockers/.env.example 创建 dockers/.env（请按需修改对外地址/端口）。');
}

function validatePort(name, value) {
  if (!/^[0-9]+$/.test(value)) {
    die(`${name} 必须是 1–65535 的整数（当前: '${value}'）`);
  }
  const port = Number(value);
  if (port < 1 || port > 65535) {
    die(`${name} 超出端口范围: ${value}`);
  }
}

function validateEnv() {
  const publicUrl = envOr('SCIWORK_PUBLIC_URL', DEFAULT_PUBLIC_URL);
  const publicHost = envOr('SCIWORK_PUBLIC_HOST', DEFAULT_PUBLIC_HOST);

  if (!/^https?:\/\/[^\s]+$/.test(publicUrl)) {
    die(`SCIWORK_PUBLIC_URL 必须是以 http:// 或 https:// 开头的完整地址（当前: '${publicUrl}'）`);
  }
  if (publicUrl.endsWith('/')) {
    die('SCIWORK_PUBLIC_URL 不能以 / 结尾（Gitea ROOT_URL 会自动追加 /gitea/）');
  }
  if (publicUrl.endsWith('/gitea')) {
    die('SCIWORK_PUBLIC_URL 不应包含 /gitea（Gitea ROOT_URL 会自动追加 /gitea/）');
  }
  if (publicHost === '' || publicHost.includes('/') || /\s/.test(publicHost)) {
    die(`SCIWORK_PUBLIC_HOST 非法（应为不含协议/路径/空格的主机名或 IP；当前: '${publicHost}'）`);
  }

  validatePort('SCIWORK_HTTP_PORT', envOr('SCIWORK_HTTP_PORT', DEFAULT_HTTP_PORT));
  validatePort('SCIWORK_CONTROL_PORT', envOr('SCIWORK_CONTROL_PORT', DEFAULT_CONTROL_PORT));
  validatePort('GITEA_HTTP_PORT', envOr('GITEA_HTTP_PORT', DEFAULT_GITEA_HTTP_PORT));
  validatePort('GITEA_SSH_PORT', envOr('GITEA_SSH_PORT', DEFAULT_GITEA_SSH_PORT));

  const httpPort = envOr('SCIWORK_HTTP_PORT', DEFAULT_HTTP_PORT);
  const controlPort = envOr('SCIWORK_CONTROL_PORT', DEFAULT_CONTROL_PORT);
  if (httpPort === controlPort) {
    die(`SCIWORK_HTTP_PORT 与 SCIWORK_CONTROL_PORT 不能相同（${httpPort}）`);
  }
}

function generateToken() {
  const token = randomBytes(24).toString('base64url');
  if (token.length !== 32) {
    die(`生成 32 字符随机令牌失败（实际长度 ${token.length}）`);
  }
  return token;
}

/** Build the full config for the container. dataDir is in-container /data. */
function writeConfig(controlPort, token) {
  const escapedToken = token.replaceAll("'", "''");
  const content = `# sciwork Docker 部署配置（由 scripts/deploy-docker.mjs init 生成；权限 0600）
# 容器内路径：/config/sciwork.yaml ←→ 宿主 dockers/config/sciwork.yaml
# dataDir 是容器内路径 /data ←→ 宿主 dockers/data/sciwork（SQLite：devdock.db、repos/ 等）
version: 1
dataDir: /data
docs:
  ignore:
    - .git
    - .obsidian
    - .trash
    - node_modules
    - dist
    - coverage
  maxFileBytes: 2097152
server:
  host: 0.0.0.0
  port: ${controlPort}
  gatewayHost: 0.0.0.0
  gatewayPort: 80
  workbenchPath: /devdock
  corsOrigins:
    - http://localhost:5173
    - http://127.0.0.1:5173
  apiToken: '${escapedToken}'
  logLevel: info
gateway:
  upstreamTimeoutMs: 30000
  maxBodyBytes: 10485760
security:
  allowedUpstreamHosts: []
`;
  mkdirSync(CONFIG_DIR, { recursive: true });
  const tmp = join(CONFIG_DIR, `.sciwork.yaml.tmp.${process.pid}`);
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // best-effort
    }
    renameSync(tmp, CONFIG_FILE);
    try {
      chmodSync(CONFIG_FILE, 0o600);
    } catch {
      // best-effort
    }
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

/** Parse server.port from the generated (or user-edited) YAML without adding a YAML dependency. */
function configServerPort() {
  if (!existsSync(CONFIG_FILE)) {
    return undefined;
  }
  let section = '';
  for (const line of readFileSync(CONFIG_FILE, 'utf8').split(/\r?\n/)) {
    const topLevel = /^([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (topLevel !== null) {
      section = topLevel[1];
      continue;
    }
    if (section === 'server') {
      const match = /^\s+port:\s*([0-9]+)\s*$/.exec(line);
      if (match !== null) {
        return match[1];
      }
    }
  }
  return undefined;
}

function warnConfigPortMismatch() {
  const envPort = envOr('SCIWORK_CONTROL_PORT', DEFAULT_CONTROL_PORT);
  const configuredPort = configServerPort();
  if (configuredPort !== undefined && configuredPort !== envPort) {
    warn(
      `dockers/config/sciwork.yaml 的 server.port=${configuredPort} 与 SCIWORK_CONTROL_PORT=${envPort} 不一致：请同步修改，否则控制端/健康检查/端口映射不匹配。`,
    );
  }
}

function chownBestEffort(target, uid, gid) {
  try {
    chownSync(target, uid, gid);
  } catch {
    // ignore (Windows / unsupported filesystem)
  }
}

function lchownBestEffort(target, uid, gid) {
  try {
    lchownSync(target, uid, gid);
  } catch {
    // ignore (Windows / unsupported filesystem)
  }
}

/** Recursively set ownership (used so the Gitea container's uid/gid 1000 can write bind-mounted data). */
function chownTree(target, uid, gid) {
  const stats = lstatSync(target);
  if (stats.isSymbolicLink()) {
    lchownBestEffort(target, uid, gid);
    return;
  }
  chownBestEffort(target, uid, gid);
  if (!stats.isDirectory()) {
    return;
  }
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const child = join(target, entry.name);
    if (entry.isSymbolicLink()) {
      lchownBestEffort(child, uid, gid);
    } else if (entry.isDirectory()) {
      chownTree(child, uid, gid);
    } else {
      chownBestEffort(child, uid, gid);
    }
  }
}

function chownGiteaData() {
  if (process.platform === 'win32') {
    log('Windows：跳过 chown（dockers/data/gitea 由 Docker Desktop 挂载处理）。');
    return;
  }
  const getuid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (getuid !== 0) {
    warn(
      '当前为非 root 用户：若 Gitea 无法写入 dockers/data/gitea，请执行：sudo chown -R 1000:1000 dockers/data/gitea',
    );
    return;
  }
  try {
    chownTree(DATA_GITEA, 1000, 1000);
    const stats = statSync(DATA_GITEA);
    if (stats.uid === 1000 && stats.gid === 1000) {
      log('已将 dockers/data/gitea 属主设为 1000:1000（供 Gitea 容器使用）。');
    } else {
      warn(
        `当前文件系统未保留属主（dockers/data/gitea 实际 ${stats.uid}:${stats.gid}；常见于 WSL DrvFs）。在 Linux 服务器上会正确设为 1000:1000；当前环境请确保目录对 Gitea（uid 1000）可写。`,
      );
    }
  } catch (error) {
    warn(
      `无法 chown dockers/data/gitea 为 1000:1000（${error instanceof Error ? error.message : String(error)}）；若 Gitea 报权限错误，请执行：sudo chown -R 1000:1000 dockers/data/gitea`,
    );
  }
}

function cmdInit() {
  ensureEnvExists();
  loadEnvFile();
  validateEnv();
  const controlPort = envOr('SCIWORK_CONTROL_PORT', DEFAULT_CONTROL_PORT);
  mkdirSync(CONFIG_DIR, { recursive: true });
  mkdirSync(DATA_SCIWORK, { recursive: true });
  mkdirSync(DATA_GITEA, { recursive: true });

  if (existsSync(CONFIG_FILE)) {
    try {
      chmodSync(CONFIG_FILE, 0o600);
    } catch {
      // best-effort
    }
    log('配置已存在：dockers/config/sciwork.yaml（保持不变；API 令牌不重印）。');
    warnConfigPortMismatch();
  } else {
    let token = process.env.DEVDOCK_API_TOKEN ?? '';
    let generated = false;
    if (token === '') {
      token = generateToken();
      generated = true;
    } else {
      if (token.length < 16 || token.length > 256) {
        die(`DEVDOCK_API_TOKEN 长度必须在 16–256 字符之间（当前 ${token.length} 字符）`);
      }
      if (/[\r\n]/.test(token)) {
        die('DEVDOCK_API_TOKEN 不能包含换行');
      }
      log('使用环境变量 DEVDOCK_API_TOKEN 作为 API 令牌（不回显）。');
    }
    writeConfig(controlPort, token);
    log(
      `已生成 dockers/config/sciwork.yaml（权限 0600；dataDir=/data；网关 :80；控制 :${controlPort}；workbench /devdock）。`,
    );
    if (process.platform !== 'win32') {
      let actualMode;
      try {
        actualMode = (statSync(CONFIG_FILE).mode & 0o777).toString(8).padStart(3, '0');
      } catch {
        actualMode = undefined;
      }
      if (actualMode !== undefined && actualMode !== '600') {
        warn(
          `当前文件系统未保留 0600 权限（dockers/config/sciwork.yaml 实际权限 ${actualMode}；常见于 Windows/WSL DrvFs 挂载）。在 Linux 服务器上脚本会正确设为 0600；当前环境请确保该文件不被其他用户读取。`,
        );
      }
    }
    if (generated) {
      process.stdout.write(
        `\n[sciwork] 已生成 32 字符 API 令牌（仅本次显示；已写入 dockers/config/sciwork.yaml 的 server.apiToken，请妥善保存）：\n\n    ${token}\n\n`,
      );
    }
  }

  chownGiteaData();
  log('下一步：按需修改 dockers/.env 后运行：pnpm run deploy-docker.mjs up');
}

/** Run docker compose with the deployment env file; inherits stdio. */
function compose(args, { check = true } = {}) {
  const result = spawnSync(
    'docker',
    ['compose', '-f', COMPOSE_FILE, '--env-file', ENV_FILE, ...args],
    { cwd: REPO_ROOT, env: process.env, stdio: 'inherit' },
  );
  if (result.error) {
    die(`执行 docker compose 失败：${result.error.message}`);
  }
  if (result.status !== 0 && check) {
    if (result.signal === 'SIGINT') {
      process.exit(130);
    }
    die(`docker compose ${args.join(' ')} 失败（exit ${result.status ?? 'unknown'}）`);
  }
  return result;
}

function requireDocker() {
  const version = spawnSync('docker', ['--version'], {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: 'ignore',
  });
  if (version.error || version.status !== 0) {
    die('未找到 docker 命令，请先安装 Docker Engine。');
  }
  const info = spawnSync('docker', ['info'], {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: 'ignore',
  });
  if (info.status !== 0) {
    die('无法连接 Docker daemon（请确认 Docker 已启动且当前用户有权限）。');
  }
  const composeVersion = spawnSync('docker', ['compose', 'version'], {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: 'ignore',
  });
  if (composeVersion.error || composeVersion.status !== 0) {
    die('未找到 Docker Compose v2 插件（docker compose version 失败）。');
  }
}

async function httpOk(url) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      // Drain small health/portal bodies so sockets are released promptly.
      await response.arrayBuffer();
      return response.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

async function waitForUrl(url, timeoutSeconds) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    if (await httpOk(url)) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await sleep(1000);
  }
}

function printSummary() {
  const publicUrl = envOr('SCIWORK_PUBLIC_URL', DEFAULT_PUBLIC_URL);
  const controlPort = envOr('SCIWORK_CONTROL_PORT', DEFAULT_CONTROL_PORT);
  const giteaPort = envOr('GITEA_HTTP_PORT', DEFAULT_GITEA_HTTP_PORT);
  console.log(`
[sciwork] 部署完成（容器运行中；不会自动创建任何代理路由）

  门户首页      ${publicUrl}/
  工作台        ${publicUrl}/devdock/
  控制 API      http://127.0.0.1:${controlPort}/   （仅本机回环；健康检查 /api/v1/health）
  Gitea 直连    http://127.0.0.1:${giteaPort}/      （仅本机；请通过 ${publicUrl}/gitea/ 使用）
  API 令牌      见 dockers/config/sciwork.yaml 的 server.apiToken（0600；仅 init 首次生成时显示一次）
  数据/配置     dockers/config/sciwork.yaml、dockers/data/sciwork、dockers/data/gitea

  手动添加 Gitea 路由（脚本不会自动创建；二选一；API 令牌见上面的 config 文件）：
    方式 A（Web 工作台）：
      打开 ${publicUrl}/devdock/ → 右上角「API 令牌」填入 server.apiToken →
      「代理路由」（${publicUrl}/devdock/routes）→ 新增：
      名称 gitea、前缀 /gitea、上游 http://gitea:3000、勾选「去掉前缀（stripPrefix）」、
      健康检查路径 /api/healthz。
    方式 B（curl，控制 API 仅本机回环 ${controlPort}）：
      TOKEN='<dockers/config/sciwork.yaml 中的 server.apiToken>'
      curl -fsS -X POST http://127.0.0.1:${controlPort}/api/v1/proxy/routes \\
        -H 'content-type: application/json' \\
        -H "x-api-token: $TOKEN" \\
        -d '{"name":"gitea","prefix":"/gitea","stripPrefix":true,"upstreams":["http://gitea:3000"],"healthCheck":{"path":"/api/healthz"}}'
    说明：upstream 用 compose 服务名 gitea:3000（不要写宿主 127.0.0.1:3000）；stripPrefix 去掉
    /gitea 前缀后转发（Gitea ROOT_URL 已设为 ${publicUrl}/gitea/）；/devdock 及其子路径是保留路径。

  首次使用 Gitea：先添加 /gitea 路由，再打开 ${publicUrl}/gitea/ 完成安装向导
  （ROOT_URL 已设为 ${publicUrl}/gitea/；管理员在向导中创建）。

  下一步：pnpm run deploy-docker.mjs ps | logs | down | restart
`);
}

async function cmdUp() {
  ensureEnvExists();
  loadEnvFile();
  validateEnv();
  if (!existsSync(CONFIG_FILE)) {
    log('未发现 dockers/config/sciwork.yaml，先执行 init 生成配置与令牌…');
    cmdInit();
  } else {
    warnConfigPortMismatch();
  }
  requireDocker();

  const controlPort = envOr('SCIWORK_CONTROL_PORT', DEFAULT_CONTROL_PORT);
  const httpPort = envOr('SCIWORK_HTTP_PORT', DEFAULT_HTTP_PORT);
  const giteaPort = envOr('GITEA_HTTP_PORT', DEFAULT_GITEA_HTTP_PORT);
  const upTimeout = Number(envOr('SCIWORK_UP_TIMEOUT', '300')) || 300;
  const giteaTimeout = Number(envOr('SCIWORK_GITEA_WAIT_TIMEOUT', '120')) || 120;

  log('构建镜像并启动 sciwork + gitea（首次构建需安装依赖/编译 better-sqlite3，可能需要几分钟）…');
  compose(['up', '-d', '--build']);

  log(`等待 sciwork 控制端健康检查：http://127.0.0.1:${controlPort}/api/v1/health …`);
  if (!(await waitForUrl(`http://127.0.0.1:${controlPort}/api/v1/health`, upTimeout))) {
    warn(`sciwork 在 ${upTimeout}s 内未通过健康检查，最近日志：`);
    compose(['logs', '--tail=80', 'sciwork'], { check: false });
    die('sciwork 启动超时；请检查日志与端口/配置（dockers/.env 与 dockers/config/sciwork.yaml）。');
  }

  log(`等待网关内置工作台健康检查：http://127.0.0.1:${httpPort}/devdock/api/v1/health …`);
  if (!(await waitForUrl(`http://127.0.0.1:${httpPort}/devdock/api/v1/health`, 60))) {
    warn('网关工作台在 60s 内未通过健康检查，最近日志：');
    compose(['logs', '--tail=80', 'sciwork'], { check: false });
    die('网关启动异常；请检查端口映射与 sciwork 日志。');
  }

  if (await waitForUrl(`http://127.0.0.1:${giteaPort}/api/healthz`, giteaTimeout)) {
    log(`Gitea 健康检查通过（仅本机回环 ${giteaPort}）。`);
  } else {
    warn(
      `Gitea 在 ${giteaTimeout}s 内尚未就绪（首次启动可能较慢）；可运行 pnpm run deploy-docker.mjs logs gitea 查看。`,
    );
  }

  printSummary();
}

function cmdDown() {
  ensureEnvExists();
  loadEnvFile();
  requireDocker();
  compose(['down']);
  log('已停止并移除容器；dockers/data 数据与 dockers/config 配置均已保留（未使用 -v）。');
}

async function cmdRestart() {
  ensureEnvExists();
  loadEnvFile();
  validateEnv();
  requireDocker();
  const controlPort = envOr('SCIWORK_CONTROL_PORT', DEFAULT_CONTROL_PORT);
  const httpPort = envOr('SCIWORK_HTTP_PORT', DEFAULT_HTTP_PORT);
  compose(['restart']);
  log('等待 sciwork 重启后恢复健康…');
  if (!(await waitForUrl(`http://127.0.0.1:${controlPort}/api/v1/health`, 120))) {
    compose(['logs', '--tail=80', 'sciwork'], { check: false });
    die('重启后 sciwork 健康检查超时。');
  }
  if (!(await waitForUrl(`http://127.0.0.1:${httpPort}/devdock/api/v1/health`, 60))) {
    compose(['logs', '--tail=80', 'sciwork'], { check: false });
    die('重启后网关工作台健康检查超时。');
  }
  log('重启完成，健康检查通过。');
}

function cmdLogs(service) {
  if (service !== undefined && service !== '' && service !== 'sciwork' && service !== 'gitea') {
    die(`未知 service：${service}（可选 sciwork 或 gitea）`);
  }
  ensureEnvExists();
  loadEnvFile();
  requireDocker();
  const tail = envOr('SCIWORK_LOG_TAIL', '200');
  const args = ['logs', '-f', `--tail=${tail}`];
  if (service) {
    args.push(service);
  }
  const result = compose(args, { check: false });
  if (result.error) {
    die(`执行 docker compose logs 失败：${result.error.message}`);
  }
  if (result.status !== 0 && result.signal === null) {
    die(`docker compose logs 失败（exit ${result.status ?? 'unknown'}）`);
  }
}

function cmdPs() {
  ensureEnvExists();
  loadEnvFile();
  requireDocker();
  compose(['ps']);
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] ?? 'up';
  switch (command) {
    case 'init':
      cmdInit();
      break;
    case 'up':
      await cmdUp();
      break;
    case 'down':
      cmdDown();
      break;
    case 'restart':
      await cmdRestart();
      break;
    case 'logs':
      cmdLogs(args[1]);
      break;
    case 'ps':
      cmdPs();
      break;
    case 'help':
    case '-h':
    case '--help':
      console.log(USAGE);
      break;
    default:
      warn(`未知命令：${command}`);
      console.error(USAGE);
      process.exitCode = 1;
  }
}

main().catch((error) => {
  if (error instanceof DeployError) {
    console.error(`[sciwork] 错误: ${error.message}`);
  } else {
    console.error(
      `[sciwork] 错误: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  }
  process.exitCode = 1;
});
