import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import {
  CONFIG_VERSION,
  DEFAULT_DOCKER_IMAGES,
  DEFAULT_PORTS,
  DEFAULT_RUNNER_LABELS,
  FALLBACK_RUNNER_HOST_LABELS,
  devdockConfigSchema,
  proxyRouteCreateSchema,
  type DevdockConfig,
  type DevdockConfigInput,
  type GiteaDatabaseConfig,
  type ProxyRouteCreate,
} from '@devdock/shared';
import { homeDirFromEnv } from '../lib/home.js';

export { homeDirFromEnv };

/**
 * Pure init-wizard logic: answers -> config, port suggestions, password/token
 * handling, root-name slugging and Gitea proxy-route derivation. No prompt
 * library or I/O is imported here so every function is unit-testable.
 */

export const PORT_KEYS = ['control', 'gateway', 'giteaWeb', 'giteaSsh'] as const;
export type PortKey = (typeof PORT_KEYS)[number];
export type PortMap = Record<PortKey, number>;

export const PORT_LABELS: Readonly<Record<PortKey, string>> = {
  control: '控制台 / API',
  gateway: '网关',
  giteaWeb: 'Gitea Web',
  giteaSsh: 'Gitea SSH',
};

export const GITEA_ROUTE_NAME = 'gitea';

export const DOCKER_JOBS_WARNING =
  'Docker 作业会把 /var/run/docker.sock 挂载进 runner 容器（等价于宿主机 root 权限）。仅在你信任仓库中的工作流时启用。';

export type GiteaExposureMode = 'direct' | 'path' | 'subdomain';
export type TokenMode = 'auto' | 'paste';
export type PasswordMode = 'existing' | 'random' | 'manual';

export interface DocsRootAnswer {
  name: string;
  path: string;
}

export interface AdminAnswers {
  username: string;
  email: string;
  password: string;
  passwordMode: PasswordMode;
}

export interface GiteaAnswers {
  deploy: boolean;
  webPort: number;
  sshPort: number;
  bindHost: string;
  domain: string;
  exposureMode: GiteaExposureMode;
  pathPrefix: string;
  admin: AdminAnswers;
  /**
   * Advanced setting carried through the wizard without prompting. Existing
   * configs keep their database (SQLite or Postgres); new installs default to
   * SQLite. Postgres is configured by editing the config file directly.
   */
  database?: GiteaDatabaseConfig;
}

export interface RunnerAnswers {
  deploy: boolean;
  name: string;
  labels: string[];
  dockerJobs: boolean;
  tokenMode: TokenMode;
  registrationToken?: string;
}

export interface ServerAnswers {
  host: string;
  port: number;
  gatewayHost: string;
  gatewayPort: number;
}

export interface WizardAnswers {
  cwd: string;
  homeDir: string;
  dataDir: string;
  docsRoots: DocsRootAnswer[];
  docsWatch: boolean;
  server: ServerAnswers;
  gitea: GiteaAnswers;
  runner: RunnerAnswers;
  /** When Docker is unavailable the interactive wizard may pick docs-only mode. */
  skipDocker: boolean;
  start: boolean;
  existingConfig: boolean;
}

/* ------------------------------------------------------------------ */
/* Randomness / password                                               */
/* ------------------------------------------------------------------ */

export interface RandomSource {
  /** Uniform integer in [0, maxExclusive). */
  int(maxExclusive: number): number;
}

export const defaultRandomSource: RandomSource = {
  int(maxExclusive: number): number {
    return randomInt(maxExclusive);
  },
};

const PASSWORD_GROUPS: readonly string[] = [
  'abcdefghijkmnpqrstuvwxyz',
  'ABCDEFGHJKLMNPQRSTUVWXYZ',
  '23456789',
  '!@#$%^&*-_=+?',
];
const PASSWORD_ALPHABET = PASSWORD_GROUPS.join('');

function pickCharacter(items: string, index: number): string {
  const character = items[index];
  if (character === undefined) {
    throw new Error('随机字符集为空');
  }
  return character;
}

/**
 * Generate a strong random password. Guaranteed to contain lowercase, upper-
 * case, digit and symbol characters; ambiguous glyphs (0/O, 1/l/I) are omitted.
 */
export function generatePassword(length = 24, source: RandomSource = defaultRandomSource): string {
  const target = Math.max(12, Math.min(128, Math.trunc(length)));
  const characters: string[] = [];
  for (const group of PASSWORD_GROUPS) {
    characters.push(pickCharacter(group, source.int(group.length)));
  }
  while (characters.length < target) {
    characters.push(pickCharacter(PASSWORD_ALPHABET, source.int(PASSWORD_ALPHABET.length)));
  }
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swapIndex = source.int(index + 1);
    const current = characters[index];
    const other = characters[swapIndex];
    if (current === undefined || other === undefined) {
      throw new Error('密码生成失败');
    }
    characters[index] = other;
    characters[swapIndex] = current;
  }
  return characters.join('');
}

/* ------------------------------------------------------------------ */
/* Names / validation                                                  */
/* ------------------------------------------------------------------ */

const ROOT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ADMIN_USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RUNNER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HOST_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function slugifyRootName(input: string): string {
  const normalized = input.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const slug = normalized
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-._]+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 40);
  return slug.length > 0 ? slug : 'docs';
}

export function validateRootName(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return '文档根名称不能为空';
  }
  if (trimmed.length > 40) {
    return '文档根名称最长 40 个字符';
  }
  if (!ROOT_NAME_PATTERN.test(trimmed)) {
    return '文档根名称只能包含字母、数字、点、下划线和连字符，且必须以字母或数字开头';
  }
  return undefined;
}

export function validateAdminUsername(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return '管理员用户名不能为空';
  }
  if (trimmed.length > 39) {
    return '管理员用户名最长 39 个字符';
  }
  if (!ADMIN_USERNAME_PATTERN.test(trimmed)) {
    return '管理员用户名只能包含字母、数字、点、下划线和连字符，且必须以字母或数字开头';
  }
  return undefined;
}

export function validateAdminEmail(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return '管理员邮箱不能为空';
  }
  if (trimmed.length > 254 || !EMAIL_PATTERN.test(trimmed)) {
    return '请输入合法的邮箱地址（例如 devdock@devdock.local）';
  }
  return undefined;
}

export function validateAdminPassword(value: string): string | undefined {
  if (value.length < 8) {
    return '管理员密码至少 8 个字符';
  }
  if (value.length > 128) {
    return '管理员密码最长 128 个字符';
  }
  return undefined;
}

export function validateRunnerName(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return 'runner 名称不能为空';
  }
  if (trimmed.length > 60) {
    return 'runner 名称最长 60 个字符';
  }
  if (!RUNNER_NAME_PATTERN.test(trimmed)) {
    return 'runner 名称只能包含字母、数字、点、下划线和连字符，且必须以字母或数字开头';
  }
  return undefined;
}

export function validateDomain(value: string): string | undefined {
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) {
    return '域名不能为空';
  }
  if (trimmed.length > 253 || !HOST_PATTERN.test(trimmed)) {
    return '请输入合法的主机名（不含协议、端口或路径），例如 localhost 或 dev.example.com';
  }
  return undefined;
}

export function normalizePathPrefix(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 1) {
    return trimmed === '' ? '/' : '/';
  }
  return trimmed.replace(/\/+$/, '');
}

export function validatePathPrefix(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return '路径前缀不能为空';
  }
  if (trimmed.length > 200) {
    return '路径前缀最长 200 个字符';
  }
  if (!trimmed.startsWith('/')) {
    return '路径前缀必须以 / 开头（例如 /gitea）';
  }
  if (/[\s?#\\]/.test(trimmed)) {
    return '路径前缀不能包含空白、?、# 或反斜杠';
  }
  if (trimmed.includes('//')) {
    return '路径前缀不能包含连续斜杠';
  }
  if (trimmed.split('/').some((segment) => segment === '.' || segment === '..')) {
    return '路径前缀不能包含 . 或 .. 路径段';
  }
  if (!/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(trimmed)) {
    return '路径前缀包含不支持的字符';
  }
  if (normalizePathPrefix(trimmed) === '/') {
    return '路径前缀不能是根路径 /（请使用子域或直连模式，或改用 /gitea 之类的前缀）';
  }
  return undefined;
}

export function validatePortNumber(value: number | string): string | undefined {
  const text = typeof value === 'number' ? String(value) : value.trim();
  if (!/^\d+$/.test(text)) {
    return '端口必须是 1-65535 的整数';
  }
  const port = Number.parseInt(text, 10);
  if (port < 1 || port > 65535) {
    return '端口必须在 1-65535 之间';
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/* Token choice                                                        */
/* ------------------------------------------------------------------ */

export interface TokenChoice {
  autoGenerateToken: boolean;
  registrationToken?: string;
}

export function validateRegistrationToken(token: string): string | undefined {
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    return 'runner registration token 不能为空';
  }
  if (trimmed.length < 8 || trimmed.length > 500) {
    return 'runner registration token 长度必须在 8-500 个字符之间';
  }
  if (/[\r\n\0]/.test(trimmed)) {
    return 'runner registration token 不能包含换行或控制字符';
  }
  return undefined;
}

export interface TokenChoiceInput {
  mode?: string;
  token?: string;
}

/**
 * Normalise token answers. `auto` leaves `registrationToken` unset so the
 * Docker service obtains a short-lived token from Gitea; `paste` requires a
 * token. For convenience a bare token string is also accepted.
 */
export function parseTokenChoice(
  choice: TokenChoiceInput | string | undefined = 'auto',
  token?: string,
): TokenChoice {
  const explicit = (modeRaw: string, rawToken: string | undefined): TokenChoice | null => {
    const mode = modeRaw.trim().toLowerCase();
    if (mode === 'auto' || mode === 'automatic' || mode === '自动') {
      return { autoGenerateToken: true };
    }
    if (mode === 'paste' || mode === 'manual' || mode === '粘贴') {
      const candidate = (rawToken ?? '').trim();
      const error = validateRegistrationToken(candidate);
      if (error !== undefined) {
        throw new Error(`粘贴的 runner token 无效：${error}`);
      }
      return { autoGenerateToken: false, registrationToken: candidate };
    }
    return null;
  };
  if (typeof choice === 'object' && choice !== null) {
    const resolved = explicit(choice.mode ?? 'auto', choice.token);
    if (resolved !== null) {
      return resolved;
    }
    throw new Error('无效的 runner token 方式：请选择自动生成（auto）或粘贴（paste）');
  }
  const raw = (choice ?? 'auto').trim();
  const resolved = explicit(raw, token);
  if (resolved !== null) {
    return resolved;
  }
  if (token === undefined && raw.length >= 8) {
    const bareError = validateRegistrationToken(raw);
    if (bareError !== undefined) {
      throw new Error(`runner token 无效：${bareError}`);
    }
    return { autoGenerateToken: false, registrationToken: raw };
  }
  throw new Error('无效的 runner token 方式：请选择自动生成（auto）或粘贴（paste）');
}

/* ------------------------------------------------------------------ */
/* Paths / env                                                         */
/* ------------------------------------------------------------------ */

export function expandHomePath(input: string, homeDir: string): string {
  const trimmed = input.trim();
  if (trimmed === '~') {
    return homeDir;
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

export function resolveUserPath(input: string, cwd: string, homeDir: string): string {
  const expanded = expandHomePath(input, homeDir);
  return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
}

export interface ServerEnvOverrides {
  host?: string;
  port?: number;
  gatewayHost?: string;
  gatewayPort?: number;
}

/** Parse the server-related environment overrides (invalid values throw). */
export function serverEnvOverrides(env: NodeJS.ProcessEnv = process.env): ServerEnvOverrides {
  const overrides: ServerEnvOverrides = {};
  const host = env.DEVDOCK_HOST?.trim();
  if (host !== undefined && host.length > 0) {
    overrides.host = host;
  }
  const gatewayHost = env.DEVDOCK_GATEWAY_HOST?.trim();
  if (gatewayHost !== undefined && gatewayHost.length > 0) {
    overrides.gatewayHost = gatewayHost;
  }
  for (const [name, key] of [
    ['DEVDOCK_PORT', 'port'],
    ['DEVDOCK_GATEWAY_PORT', 'gatewayPort'],
  ] as const) {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') {
      continue;
    }
    const error = validatePortNumber(raw);
    if (error !== undefined) {
      throw new Error(`环境变量 ${name} 无效：${error}`);
    }
    overrides[key] = Number.parseInt(raw.trim(), 10);
  }
  return overrides;
}

export interface GiteaEnvOverrides {
  webPort?: number;
  sshPort?: number;
}

/**
 * Optional env presets for the Gitea host ports (used by `init` so an
 * isolated e2e can avoid 3000/2222 without hand-editing config).
 */
export function giteaEnvOverrides(env: NodeJS.ProcessEnv = process.env): GiteaEnvOverrides {
  const overrides: GiteaEnvOverrides = {};
  for (const [name, key] of [
    ['DEVDOCK_GITEA_WEB_PORT', 'webPort'],
    ['DEVDOCK_GITEA_SSH_PORT', 'sshPort'],
  ] as const) {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') {
      continue;
    }
    const error = validatePortNumber(raw);
    if (error !== undefined) {
      throw new Error(`环境变量 ${name} 无效：${error}`);
    }
    overrides[key] = Number.parseInt(raw.trim(), 10);
  }
  return overrides;
}

/* ------------------------------------------------------------------ */
/* Defaults                                                            */
/* ------------------------------------------------------------------ */

export function defaultDocsRoot(
  cwd: string,
  exists: (path: string) => boolean = existsSync,
): DocsRootAnswer {
  const sampleDir = join(cwd, 'docs', 'sample');
  const docsDir = join(cwd, 'docs');
  const chosen = exists(sampleDir) ? sampleDir : docsDir;
  return { name: slugifyRootName(basename(chosen)), path: chosen };
}

export interface CreateDefaultAnswersOptions {
  cwd: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  existing?: DevdockConfig | null;
  exists?: (path: string) => boolean;
  randomSource?: RandomSource;
}

/** `--yes` answers (and interactive defaults), optionally seeded from an existing config. */
export function createDefaultAnswers(options: CreateDefaultAnswersOptions): WizardAnswers {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homeDirFromEnv(env);
  const existing = options.existing ?? null;
  const exists = options.exists ?? existsSync;
  const randomSource = options.randomSource ?? defaultRandomSource;
  const envServer = serverEnvOverrides(env);
  const envGitea = giteaEnvOverrides(env);

  const envDataDir = env.DEVDOCK_DATA_DIR?.trim();
  const dataDir =
    envDataDir !== undefined && envDataDir.length > 0
      ? envDataDir
      : existing !== null
        ? existing.dataDir
        : join(homeDir, '.devdock');

  const docsRoots: DocsRootAnswer[] =
    existing !== null
      ? existing.docs.roots.map((root) => ({ name: root.name, path: root.path }))
      : [
          {
            name: defaultDocsRoot(options.cwd, exists).name,
            path: defaultDocsRoot(options.cwd, exists).path,
          },
        ];

  const existingAdmin = existing?.gitea.admin;
  const passwordMode: PasswordMode = existingAdmin !== undefined ? 'existing' : 'random';
  const admin: AdminAnswers = {
    username: existingAdmin?.username ?? 'devdock',
    email: existingAdmin?.email ?? 'devdock@devdock.local',
    password: existingAdmin?.password ?? generatePassword(24, randomSource),
    passwordMode,
  };

  const giteaDeploy = existing !== null ? existing.gitea.deploy : true;
  const runnerDeploy = existing !== null ? existing.runner.deploy : giteaDeploy;
  const tokenMode: TokenMode = existing?.runner.registrationToken !== undefined ? 'paste' : 'auto';
  const dockerJobs = existing !== null ? existing.runner.dockerJobs : false;
  const labels = existing !== null ? [...existing.runner.labels] : [...FALLBACK_RUNNER_HOST_LABELS];
  const existingDatabase = existing?.gitea.database;

  return {
    cwd: options.cwd,
    homeDir,
    dataDir,
    docsRoots,
    docsWatch: existing?.docs.watch ?? true,
    server: {
      host: envServer.host ?? existing?.server.host ?? '127.0.0.1',
      port: envServer.port ?? existing?.server.port ?? DEFAULT_PORTS.control,
      gatewayHost: envServer.gatewayHost ?? existing?.server.gatewayHost ?? '127.0.0.1',
      gatewayPort: envServer.gatewayPort ?? existing?.server.gatewayPort ?? DEFAULT_PORTS.gateway,
    },
    gitea: {
      deploy: giteaDeploy,
      webPort: envGitea.webPort ?? existing?.gitea.webPort ?? DEFAULT_PORTS.giteaWeb,
      sshPort: envGitea.sshPort ?? existing?.gitea.sshPort ?? DEFAULT_PORTS.giteaSsh,
      bindHost: existing?.gitea.bindHost ?? '127.0.0.1',
      domain: existing?.gitea.domain ?? 'localhost',
      exposureMode: existing?.gitea.exposure.mode ?? 'path',
      pathPrefix: existing?.gitea.exposure.pathPrefix ?? '/gitea',
      admin,
      database: existingDatabase === undefined ? { type: 'sqlite' } : { ...existingDatabase },
    },
    runner: {
      deploy: runnerDeploy,
      name: existing?.runner.name ?? 'devdock-runner',
      labels: labels.length > 0 ? labels : [...FALLBACK_RUNNER_HOST_LABELS],
      dockerJobs,
      tokenMode,
      ...(existing?.runner.registrationToken !== undefined
        ? { registrationToken: existing.runner.registrationToken }
        : {}),
    },
    skipDocker: false,
    start: true,
    existingConfig: existing !== null,
  };
}

/* ------------------------------------------------------------------ */
/* Answers -> config                                                   */
/* ------------------------------------------------------------------ */

export interface BuildConfigOptions {
  homeDir?: string;
  /** Existing config whose advanced fields (tls, images, gateway limits...) are preserved. */
  base?: DevdockConfig | null;
}

/** Build a validated DevdockConfig from wizard answers. Throws on invalid input. */
export function buildConfigFromAnswers(
  answers: WizardAnswers,
  options: BuildConfigOptions = {},
): DevdockConfig {
  const homeDir = options.homeDir ?? answers.homeDir;
  const base = options.base ?? null;
  // `database` is an advanced option (no interactive prompt): keep the existing
  // Postgres/SQLite choice when rebuilding from an existing config, and fall
  // back to SQLite for a fresh install or when answers carry no database.
  const database = base?.gitea.database ?? answers.gitea.database ?? { type: 'sqlite' };
  const dataDir = resolveUserPath(answers.dataDir, answers.cwd, homeDir);
  const roots = answers.docsRoots.map((root) => ({
    name: root.name.trim(),
    path: resolveUserPath(root.path, answers.cwd, homeDir),
  }));

  const giteaDeploy = answers.gitea.deploy;
  if (answers.runner.deploy && !giteaDeploy) {
    throw new Error('启用 runner 前必须启用 Gitea 部署');
  }

  let tokenChoice: TokenChoice;
  if (answers.runner.deploy) {
    if (answers.runner.tokenMode === 'paste') {
      tokenChoice = parseTokenChoice('paste', answers.runner.registrationToken);
    } else {
      tokenChoice = parseTokenChoice('auto');
    }
  } else {
    tokenChoice = { autoGenerateToken: true };
  }

  const exposureMode: GiteaExposureMode =
    answers.gitea.exposureMode === 'subdomain' || answers.gitea.exposureMode === 'direct'
      ? answers.gitea.exposureMode
      : 'path';
  const pathPrefix = normalizePathPrefix(answers.gitea.pathPrefix);
  const admin = giteaDeploy
    ? {
        username: answers.gitea.admin.username.trim(),
        email: answers.gitea.admin.email.trim(),
        password: answers.gitea.admin.password,
      }
    : undefined;

  const dockerJobs = answers.runner.deploy ? answers.runner.dockerJobs : false;
  const trimmedLabels = answers.runner.labels
    .map((label) => label.trim())
    .filter((label) => label.length > 0);
  const runnerLabels =
    trimmedLabels.length > 0
      ? trimmedLabels
      : [...(dockerJobs ? DEFAULT_RUNNER_LABELS : FALLBACK_RUNNER_HOST_LABELS)];

  const input: DevdockConfigInput = {
    version: CONFIG_VERSION,
    dataDir,
    docs: {
      roots,
      watch: answers.docsWatch,
      ...(base !== null ? { ignore: base.docs.ignore, maxFileBytes: base.docs.maxFileBytes } : {}),
    },
    server: {
      host: answers.server.host.trim(),
      port: answers.server.port,
      gatewayHost: answers.server.gatewayHost.trim(),
      gatewayPort: answers.server.gatewayPort,
      ...(base !== null
        ? {
            corsOrigins: base.server.corsOrigins,
            logLevel: base.server.logLevel,
            ...(base.server.apiToken !== undefined ? { apiToken: base.server.apiToken } : {}),
            ...(base.server.tls !== undefined ? { tls: base.server.tls } : {}),
          }
        : {}),
    },
    ...(base !== null ? { gateway: base.gateway, security: base.security } : {}),
    gitea: {
      deploy: giteaDeploy,
      image: base?.gitea.image ?? DEFAULT_DOCKER_IMAGES.gitea,
      webPort: answers.gitea.webPort,
      sshPort: answers.gitea.sshPort,
      bindHost: answers.gitea.bindHost.trim(),
      domain: answers.gitea.domain.trim().toLowerCase(),
      exposure: { mode: exposureMode, pathPrefix: pathPrefix.length > 0 ? pathPrefix : '/gitea' },
      ...(admin !== undefined ? { admin } : {}),
      database,
    },
    runner: {
      deploy: answers.runner.deploy,
      image: base?.runner.image ?? DEFAULT_DOCKER_IMAGES.runner,
      name: answers.runner.name.trim(),
      labels: runnerLabels,
      dockerJobs,
      autoGenerateToken: tokenChoice.autoGenerateToken,
      ...(tokenChoice.registrationToken !== undefined
        ? { registrationToken: tokenChoice.registrationToken }
        : {}),
    },
  };

  return devdockConfigSchema.parse(input);
}

/* ------------------------------------------------------------------ */
/* Derived endpoints & routes                                          */
/* ------------------------------------------------------------------ */

export function publicHost(host: string): string {
  if (host === '0.0.0.0' || host === '::' || host === '[::]') {
    return 'localhost';
  }
  return host;
}

export function connectHost(host: string): string {
  if (host === '0.0.0.0') {
    return '127.0.0.1';
  }
  if (host === '::' || host === '[::]') {
    return '::1';
  }
  return host;
}

export function formatHostForUrl(host: string): string {
  if (host.includes(':') && !host.startsWith('[')) {
    return `[${host}]`;
  }
  return host;
}

export function buildHttpUrl(host: string, port: number, pathname = '/'): string {
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `http://${formatHostForUrl(publicHost(host))}:${port}${normalizedPath}`;
}

export interface DerivedEndpoints {
  controlUrl: string;
  gatewayUrl: string;
  giteaUrl: string | null;
  giteaSsh: { host: string; port: number } | null;
  proxyMode: GiteaExposureMode;
  /** Gitea health check URL reachable directly (bypassing the gateway). */
  giteaHealthUrl: string;
}

export function deriveEndpoints(config: DevdockConfig): DerivedEndpoints {
  const controlUrl = buildHttpUrl(config.server.host, config.server.port, '/');
  const gatewayUrl = buildHttpUrl(config.server.gatewayHost, config.server.gatewayPort, '/');
  const mode = config.gitea.exposure.mode;
  let giteaUrl: string | null = null;
  if (config.gitea.deploy) {
    const domain = config.gitea.domain;
    if (mode === 'direct') {
      giteaUrl = `http://${formatHostForUrl(domain)}:${config.gitea.webPort}/`;
    } else if (mode === 'subdomain') {
      giteaUrl = `http://gitea.${domain}:${config.server.gatewayPort}/`;
    } else {
      const prefix = normalizePathPrefix(config.gitea.exposure.pathPrefix);
      giteaUrl = `http://${formatHostForUrl(domain)}:${config.server.gatewayPort}${prefix === '/' ? '' : prefix}/`;
    }
  }
  const upstreamHost = connectHost(config.gitea.bindHost);
  const giteaHealthUrl = `http://${formatHostForUrl(upstreamHost)}:${config.gitea.webPort}/api/healthz`;
  return {
    controlUrl,
    gatewayUrl,
    giteaUrl,
    giteaSsh: config.gitea.deploy
      ? { host: config.gitea.domain, port: config.gitea.sshPort }
      : null,
    proxyMode: mode,
    giteaHealthUrl,
  };
}

const giteaHealthCheck = {
  enabled: true,
  path: '/api/healthz',
  intervalMs: 15000,
  timeoutMs: 3000,
  failThreshold: 3,
  recoverThreshold: 2,
  removeUnhealthy: true,
} as const;

/**
 * Derive the automatic Gitea proxy route from wizard answers.
 * - path mode: prefix /gitea, stripPrefix=true (Gitea 1.26 serves from its own root)
 * - subdomain mode: host gitea.<domain>, prefix /, stripPrefix=false
 * - direct / deploy=false: no route
 */
export function deriveGiteaRoute(answers: Pick<WizardAnswers, 'gitea'>): ProxyRouteCreate | null {
  const gitea = answers.gitea;
  if (!gitea.deploy || gitea.exposureMode === 'direct') {
    return null;
  }
  const upstreamHost = connectHost(gitea.bindHost);
  const upstream = `http://${formatHostForUrl(upstreamHost)}:${gitea.webPort}`;
  const healthCheck = { ...giteaHealthCheck };
  if (gitea.exposureMode === 'subdomain') {
    return proxyRouteCreateSchema.parse({
      name: GITEA_ROUTE_NAME,
      host: `gitea.${gitea.domain.trim().toLowerCase()}`,
      prefix: '/',
      upstreams: [upstream],
      stripPrefix: false,
      healthCheck,
      enabled: true,
    });
  }
  const prefix = normalizePathPrefix(gitea.pathPrefix);
  return proxyRouteCreateSchema.parse({
    name: GITEA_ROUTE_NAME,
    host: null,
    prefix: prefix.length > 0 ? prefix : '/gitea',
    upstreams: [upstream],
    stripPrefix: true,
    healthCheck,
    enabled: true,
  });
}

/* ------------------------------------------------------------------ */
/* Port suggestions                                                    */
/* ------------------------------------------------------------------ */

export type PortConflictReason = 'in-use' | 'duplicate';

export interface PortSuggestion {
  key: PortKey;
  label: string;
  from: number;
  to: number;
  reason: PortConflictReason;
}

export interface PortPlan {
  ports: PortMap;
  conflicts: PortSuggestion[];
}

export interface SuggestPortsOptions {
  /** Only these ports are checked/remapped (default: all four). */
  keys?: readonly PortKey[];
  maxPort?: number;
}

/**
 * Pure port suggestion: keeps available desired ports and, for busy (or
 * duplicate) ones, picks the next free port that does not collide with any
 * other desired/busy port. Actual socket probing is the caller's job.
 */
export function suggestPorts(
  desired: PortMap,
  busyPorts: Iterable<number>,
  options: SuggestPortsOptions = {},
): PortPlan {
  const active = new Set<PortKey>(options.keys ?? PORT_KEYS);
  const maxPort = options.maxPort ?? 65535;
  const busy = new Set<number>();
  for (const port of busyPorts) {
    if (Number.isInteger(port)) {
      busy.add(port);
    }
  }
  const reserved = new Set<number>([...PORT_KEYS.map((key) => desired[key]), ...busy]);
  const assigned = new Set<number>();
  const finalPorts: PortMap = { ...desired };
  const conflicts: PortSuggestion[] = [];

  for (const key of PORT_KEYS) {
    if (!active.has(key)) {
      continue;
    }
    const original = desired[key];
    const duplicate = assigned.has(original);
    if (busy.has(original) || duplicate) {
      let candidate = original + 1;
      while (
        candidate <= maxPort &&
        (reserved.has(candidate) || assigned.has(candidate) || busy.has(candidate))
      ) {
        candidate += 1;
      }
      if (candidate > maxPort) {
        throw new Error(`无法为「${PORT_LABELS[key]}」找到空闲端口（从 ${original} 起）`);
      }
      conflicts.push({
        key,
        label: PORT_LABELS[key],
        from: original,
        to: candidate,
        reason: duplicate ? 'duplicate' : 'in-use',
      });
      finalPorts[key] = candidate;
      reserved.delete(original);
      reserved.add(candidate);
      assigned.add(candidate);
    } else {
      assigned.add(original);
    }
  }
  return { ports: finalPorts, conflicts };
}

export function portsFromAnswers(answers: Pick<WizardAnswers, 'server' | 'gitea'>): PortMap {
  return {
    control: answers.server.port,
    gateway: answers.server.gatewayPort,
    giteaWeb: answers.gitea.webPort,
    giteaSsh: answers.gitea.sshPort,
  };
}

/** Which ports need to be free/unique for these answers? */
export function activePortKeys(answers: Pick<WizardAnswers, 'gitea' | 'runner'>): PortKey[] {
  if (answers.gitea.deploy) {
    return ['control', 'gateway', 'giteaWeb', 'giteaSsh'];
  }
  return ['control', 'gateway'];
}

export function portHosts(
  answers: Pick<WizardAnswers, 'server' | 'gitea'>,
): Record<PortKey, string> {
  return {
    control: answers.server.host,
    gateway: answers.server.gatewayHost,
    giteaWeb: answers.gitea.bindHost,
    giteaSsh: answers.gitea.bindHost,
  };
}

export function applyPorts(answers: WizardAnswers, ports: PortMap): WizardAnswers {
  return {
    ...answers,
    server: { ...answers.server, port: ports.control, gatewayPort: ports.gateway },
    gitea: { ...answers.gitea, webPort: ports.giteaWeb, sshPort: ports.giteaSsh },
  };
}

/* ------------------------------------------------------------------ */
/* Helpers used by the interactive wizard                              */
/* ------------------------------------------------------------------ */

function sameLabels(current: readonly string[], expected: readonly string[]): boolean {
  return (
    current.length === expected.length && current.every((label, index) => label === expected[index])
  );
}

/**
 * Pick sensible runner labels when the "Docker 作业" switch changes. Custom
 * labels are preserved; only the built-in defaults are swapped.
 */
export function labelsForDockerJobs(dockerJobs: boolean, current?: readonly string[]): string[] {
  const labels = current ?? [];
  if (
    labels.length === 0 ||
    sameLabels(labels, FALLBACK_RUNNER_HOST_LABELS) ||
    sameLabels(labels, DEFAULT_RUNNER_LABELS)
  ) {
    return [...(dockerJobs ? DEFAULT_RUNNER_LABELS : FALLBACK_RUNNER_HOST_LABELS)];
  }
  return [...labels];
}
