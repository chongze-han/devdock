#!/usr/bin/env node
/**
 * sciwork 配置初始化脚本（方式一：服务器直接运行 Node 进程）。
 *
 * 只做一件事：生成/更新 config.yaml（默认 ~/.config/sciwork/config.yaml），
 * 生成 server.apiToken（至少 32 字符随机），写入 0600 权限，并打印配置路径；
 * token 只在本次新生成时打印一次。不实现 serve/status/docs/routes 等 CLI 功能。
 *
 * 用法：
 *   node scripts/init-config.mjs
 *   node scripts/init-config.mjs --config /etc/sciwork/config.yaml --data-dir /var/lib/sciwork
 *   node scripts/init-config.mjs --host 127.0.0.1 --port 3001 --gateway-host 0.0.0.0 --gateway-port 80
 *   node scripts/init-config.mjs --force       # 重新生成 apiToken 并覆盖配置
 *
 * 也支持 `SCIWORK_CONFIG`（与 `--config` 等价，`--config` 优先）。
 * 需要新建/补写 apiToken 时可用 `SCIWORK_API_TOKEN`（16–256 字符）指定；此时不回显。
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

const DEFAULT_CONFIG_DIR = '.config/sciwork';
const DEFAULT_CONFIG_NAME = 'config.yaml';
const DEFAULT_IGNORED_DIRS = ['.git', '.obsidian', '.trash', 'node_modules', 'dist', 'coverage'];
const DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

const HELP = `sciwork 配置初始化（scripts/init-config.mjs）

用法：
  node scripts/init-config.mjs [选项]

选项：
  --config <path>        配置文件路径（默认 ~/.config/sciwork/config.yaml；也支持 SCIWORK_CONFIG）
  --data-dir <path>      数据目录（默认 ~/.sciwork；相对路径按当前目录解析）
  --host <host>          控制 API/Web 监听地址（默认 127.0.0.1）
  --port <port>          控制 API/Web 端口（默认 3001）
  --gateway-host <host>  网关监听地址（默认 0.0.0.0）
  --gateway-port <port>  网关端口（默认 80）
  --workbench-path <p>   网关工作台路径（默认 /sciwork，不能为 / 或带尾斜杠）
  --force / force        重新生成 apiToken 并覆盖已有配置（会保留已有配置里的其它字段）
  -h, --help             显示本帮助

行为：
  - 首次运行：生成完整配置与至少 32 字符的随机 apiToken（0600），打印配置路径与 token（仅此一次）。
  - 已有配置且已有 apiToken：默认**不覆盖**，不重新打印 token；需要重写时加 --force。
  - 已有配置但没有 apiToken：补写随机 token 并保存（保留其它字段）。
  - 写入使用临时文件 + rename，文件权限 0600；配置字段符合 src/shared/config.ts 的校验规则。
  - 可用 SCIWORK_API_TOKEN（16–256 字符）指定新 token（仅在建配置/补 token/--force 时使用，不回显）；
    即使已有 token 不覆盖，非法参数仍会先报错（不会写文件）。
`;

function fail(message) {
  process.stderr.write(`[init-config] 错误: ${message}\n`);
  process.exitCode = 1;
}

function expandHome(value, homeDir) {
  if (value === '~') return homeDir;
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homeDir, value.slice(2));
  return value;
}

function resolveFromCwd(value) {
  const homeDir = resolve(process.env.HOME?.trim() || process.env.USERPROFILE?.trim() || homedir());
  const expanded = expandHome(String(value), homeDir);
  return isAbsolute(expanded) ? resolve(expanded) : resolve(process.cwd(), expanded);
}

function defaultConfigPath() {
  const homeDir = resolve(process.env.HOME?.trim() || process.env.USERPROFILE?.trim() || homedir());
  return join(homeDir, DEFAULT_CONFIG_DIR, DEFAULT_CONFIG_NAME);
}

function parseArgs(argv) {
  const options = { force: false };
  const valueFlags = new Map([
    ['--config', 'config'],
    ['--data-dir', 'dataDir'],
    ['--host', 'host'],
    ['--port', 'port'],
    ['--gateway-host', 'gatewayHost'],
    ['--gateway-port', 'gatewayPort'],
    ['--workbench-path', 'workbenchPath'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === '--help' || raw === '-h') {
      options.help = true;
      continue;
    }
    if (raw === '--force' || raw === 'force') {
      options.force = true;
      continue;
    }
    const eq = raw.indexOf('=');
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    const key = valueFlags.get(flag);
    if (key === undefined) {
      throw new Error(`未知参数：${raw}（使用 --help 查看可用选项）`);
    }
    let value;
    if (eq >= 0) {
      value = raw.slice(eq + 1);
    } else {
      value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`参数 ${flag} 缺少值`);
      }
      i += 1;
    }
    if (value === undefined || value.trim() === '') {
      throw new Error(`参数 ${flag} 的值不能为空`);
    }
    options[key] = value.trim();
  }
  return options;
}

function parsePort(value, name) {
  if (!/^\d+$/.test(value)) throw new Error(`${name} 必须是 1–65535 的整数（当前: ${value}）`);
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} 超出端口范围（当前: ${value}）`);
  }
  return port;
}

function validateWorkbenchPath(value) {
  const valid = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)$/u.test(value);
  if (!valid || value === '/' || value.split('/').some((s) => s === '.' || s === '..')) {
    throw new Error(
      `workbenchPath 必须是非根路径（如 /sciwork），以 / 开头且无尾斜杠、无 . / ..（当前: ${value}）`,
    );
  }
  return value;
}

/** Build a complete schema-valid config. Any extra keys in `existing` (e.g. tls) are preserved. */
function buildConfig(existing, options, token) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const baseServer =
    base.server && typeof base.server === 'object' && !Array.isArray(base.server)
      ? base.server
      : {};
  const baseDocs =
    base.docs && typeof base.docs === 'object' && !Array.isArray(base.docs)
      ? base.docs
      : {
          ignore: [...DEFAULT_IGNORED_DIRS],
          maxFileBytes: 2 * 1024 * 1024,
        };
  const baseGateway =
    base.gateway && typeof base.gateway === 'object' && !Array.isArray(base.gateway)
      ? base.gateway
      : {
          upstreamTimeoutMs: 30000,
          maxBodyBytes: 10 * 1024 * 1024,
        };
  const baseSecurity =
    base.security && typeof base.security === 'object' && !Array.isArray(base.security)
      ? base.security
      : { allowedUpstreamHosts: [] };

  const controlPort =
    options.port !== undefined
      ? parsePort(options.port, '--port')
      : typeof baseServer.port === 'number'
        ? baseServer.port
        : 3001;
  const gatewayPort =
    options.gatewayPort !== undefined
      ? parsePort(options.gatewayPort, '--gateway-port')
      : typeof baseServer.gatewayPort === 'number'
        ? baseServer.gatewayPort
        : 80;
  if (controlPort === gatewayPort) {
    throw new Error(`控制端口与网关端口不能相同（${controlPort}）`);
  }
  const dataDir =
    options.dataDir !== undefined
      ? resolveFromCwd(options.dataDir)
      : typeof base.dataDir === 'string' && base.dataDir.trim() !== ''
        ? base.dataDir
        : resolveFromCwd(
            join(
              expandHome('~', process.env.HOME || process.env.USERPROFILE || homedir()),
              '.sciwork',
            ),
          );
  const workbenchPath = validateWorkbenchPath(
    options.workbenchPath !== undefined
      ? options.workbenchPath
      : typeof baseServer.workbenchPath === 'string'
        ? baseServer.workbenchPath
        : '/sciwork',
  );
  const host =
    options.host !== undefined
      ? options.host
      : typeof baseServer.host === 'string'
        ? baseServer.host
        : '127.0.0.1';
  const gatewayHost =
    options.gatewayHost !== undefined
      ? options.gatewayHost
      : typeof baseServer.gatewayHost === 'string'
        ? baseServer.gatewayHost
        : '0.0.0.0';

  return {
    version: 1,
    dataDir,
    docs: {
      ignore: Array.isArray(baseDocs.ignore) ? baseDocs.ignore : [...DEFAULT_IGNORED_DIRS],
      maxFileBytes:
        typeof baseDocs.maxFileBytes === 'number' ? baseDocs.maxFileBytes : 2 * 1024 * 1024,
    },
    server: {
      ...baseServer,
      host,
      port: controlPort,
      gatewayHost,
      gatewayPort,
      workbenchPath,
      corsOrigins: Array.isArray(baseServer.corsOrigins)
        ? baseServer.corsOrigins
        : [...DEFAULT_CORS_ORIGINS],
      apiToken: token,
      logLevel: typeof baseServer.logLevel === 'string' ? baseServer.logLevel : 'info',
    },
    gateway: {
      upstreamTimeoutMs:
        typeof baseGateway.upstreamTimeoutMs === 'number' ? baseGateway.upstreamTimeoutMs : 30000,
      maxBodyBytes:
        typeof baseGateway.maxBodyBytes === 'number' ? baseGateway.maxBodyBytes : 10 * 1024 * 1024,
    },
    security: {
      allowedUpstreamHosts: Array.isArray(baseSecurity.allowedUpstreamHosts)
        ? baseSecurity.allowedUpstreamHosts
        : [],
    },
  };
}

function writeConfig(configPath, config) {
  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${configPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(tmpPath, stringifyYaml(config), { encoding: 'utf8', mode: 0o600 });
  chmodSync(tmpPath, 0o600);
  renameSync(tmpPath, configPath);
  chmodSync(configPath, 0o600);
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return;
  }
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }

  const configPath =
    options.config !== undefined
      ? resolveFromCwd(options.config)
      : process.env.SCIWORK_CONFIG?.trim()
        ? resolveFromCwd(process.env.SCIWORK_CONFIG.trim())
        : defaultConfigPath();

  let existing = null;
  if (existsSync(configPath)) {
    try {
      existing = parseYaml(readFileSync(configPath, 'utf8'));
    } catch {
      fail(
        `已有配置文件无法解析为 YAML：${configPath}；请先修复，或备份并移走该文件后重新运行（--force 无法解析损坏的 YAML）；不会写入任何改动`,
      );
      return;
    }
    if (existing !== null && (typeof existing !== 'object' || Array.isArray(existing))) {
      fail(`已有配置文件格式不是映射对象：${configPath}`);
      return;
    }
  }

  const existingToken =
    existing && existing.server && typeof existing.server === 'object'
      ? existing.server.apiToken
      : undefined;
  const hasExistingToken =
    typeof existingToken === 'string' &&
    existingToken.trim().length >= 16 &&
    existingToken.trim().length <= 256;

  // Validate every option (and the merged config) before any early return, so
  // e.g. `--port abc` fails even when an existing config/token means nothing
  // would be written. A placeholder token is only used for this dry build.
  try {
    buildConfig(
      existing,
      options,
      hasExistingToken && typeof existingToken === 'string'
        ? existingToken
        : 'validation-token-0123456789abcdef',
    );
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return;
  }

  // Existing token + no force: do not overwrite and never print the old token.
  if (existing !== null && hasExistingToken && !options.force) {
    process.stdout.write(`配置已存在：${configPath}\n`);
    process.stdout.write('检测到已有 server.apiToken，默认不覆盖（未重新生成/未打印 token）。\n');
    process.stdout.write('如需重新生成 token 并覆盖配置，请重新运行并加 --force。\n');
    return;
  }

  const envTokenRaw = process.env.SCIWORK_API_TOKEN?.trim() ?? '';
  let token;
  let generated;
  if (envTokenRaw !== '') {
    if (envTokenRaw.length < 16 || envTokenRaw.length > 256) {
      fail(
        `环境变量 SCIWORK_API_TOKEN 长度必须在 16–256 字符之间（当前 ${envTokenRaw.length} 字符；不会写入配置）`,
      );
      return;
    }
    if (/[\r\n]/.test(envTokenRaw)) {
      fail('环境变量 SCIWORK_API_TOKEN 不能包含换行（不会写入配置）');
      return;
    }
    token = envTokenRaw;
    generated = false;
  } else {
    token = randomBytes(24).toString('base64url');
    generated = true;
  }

  let config;
  try {
    config = buildConfig(existing, options, token);
    writeConfig(configPath, config);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return;
  }

  process.stdout.write(`配置文件：${configPath}\n`);
  process.stdout.write(`数据目录：${config.dataDir}\n`);
  process.stdout.write(
    `控制端口：${config.server.host}:${config.server.port}；网关：${config.server.gatewayHost}:${config.server.gatewayPort}；工作台：${config.server.workbenchPath}/\n`,
  );
  if (generated) {
    process.stdout.write(`API 令牌（server.apiToken，仅本次显示，请立即保存）：${token}\n`);
  } else if (envTokenRaw !== '') {
    process.stdout.write('使用环境变量 SCIWORK_API_TOKEN 作为 API 令牌（不回显，请妥善保存）。\n');
  }
  let actualMode;
  try {
    actualMode = (statSync(configPath).mode & 0o777).toString(8).padStart(3, '0');
  } catch {
    actualMode = undefined;
  }
  if (process.platform === 'win32') {
    process.stdout.write('配置已写入（Windows 下文件权限由 ACL 管理）。\n');
  } else if (actualMode === '600') {
    process.stdout.write('配置权限已设置为 0600。\n');
  } else if (actualMode !== undefined) {
    process.stderr.write(
      `[init-config] 警告: 当前文件系统未保留 0600 权限（实际 ${actualMode}；常见于 WSL DrvFs/Windows 挂载）。在 Linux 原生文件系统上应为 600。\n`,
    );
  }
}

main();
