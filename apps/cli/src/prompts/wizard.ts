import { existsSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import {
  CONFIG_VERSION,
  DEFAULT_PORTS,
  devdockConfigSchema,
  type DevdockConfig,
  type DevdockConfigInput,
} from '@devdock/shared';
import { homeDirFromEnv } from '../lib/home.js';

export { homeDirFromEnv };

/**
 * Pure init-wizard logic (v0.3.0, no Docker/Gitea):
 * answers -> config, port suggestions, root-name slugging and default
 * answers. No prompt library or I/O is imported here so every function is
 * unit-testable.
 */

export const PORT_KEYS = ['control', 'gateway'] as const;
export type PortKey = (typeof PORT_KEYS)[number];
export type PortMap = Record<PortKey, number>;

export const PORT_LABELS: Readonly<Record<PortKey, string>> = {
  control: '控制台 / API',
  gateway: '网关',
};

export interface DocsRootAnswer {
  name: string;
  path: string;
}

export interface ServerAnswers {
  host: string;
  port: number;
  gatewayHost: string;
  gatewayPort: number;
}

/**
 * Answers collected by the init wizard. v0.3.0 has no Docker/Gitea/runner
 * deployment: only the data dir, docs roots, two listen ports and whether to
 * start the server after writing the config.
 */
export interface WizardAnswers {
  cwd: string;
  homeDir: string;
  dataDir: string;
  docsRoots: DocsRootAnswer[];
  docsWatch: boolean;
  server: ServerAnswers;
  start: boolean;
  existingConfig: boolean;
}

/* ------------------------------------------------------------------ */
/* Names / validation                                                  */
/* ------------------------------------------------------------------ */

const ROOT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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
}

/** `--yes` answers (and interactive defaults), optionally seeded from an existing config. */
export function createDefaultAnswers(options: CreateDefaultAnswersOptions): WizardAnswers {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homeDirFromEnv(env);
  const existing = options.existing ?? null;
  const exists = options.exists ?? existsSync;
  const envServer = serverEnvOverrides(env);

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
      : [defaultDocsRoot(options.cwd, exists)];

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
    start: true,
    existingConfig: existing !== null,
  };
}

/* ------------------------------------------------------------------ */
/* Answers -> config                                                   */
/* ------------------------------------------------------------------ */

export interface BuildConfigOptions {
  homeDir?: string;
  /** Existing config whose advanced fields (tls, apiToken, gateway limits, ignore...) are preserved. */
  base?: DevdockConfig | null;
}

/** Build a validated DevdockConfig from wizard answers. Throws on invalid input. */
export function buildConfigFromAnswers(
  answers: WizardAnswers,
  options: BuildConfigOptions = {},
): DevdockConfig {
  const homeDir = options.homeDir ?? answers.homeDir;
  const base = options.base ?? null;
  const dataDir = resolveUserPath(answers.dataDir, answers.cwd, homeDir);
  const roots = answers.docsRoots.map((root) => ({
    name: root.name.trim(),
    path: resolveUserPath(root.path, answers.cwd, homeDir),
  }));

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
  };

  return devdockConfigSchema.parse(input);
}

/* ------------------------------------------------------------------ */
/* Derived endpoints                                                   */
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
}

/** Derive the two user-facing addresses (control console / gateway). */
export function deriveEndpoints(config: DevdockConfig): DerivedEndpoints {
  return {
    controlUrl: buildHttpUrl(config.server.host, config.server.port, '/'),
    gatewayUrl: buildHttpUrl(config.server.gatewayHost, config.server.gatewayPort, '/'),
  };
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
  /** Only these ports are checked/remapped (default: both). */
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

export function portsFromAnswers(answers: Pick<WizardAnswers, 'server'>): PortMap {
  return {
    control: answers.server.port,
    gateway: answers.server.gatewayPort,
  };
}

/** v0.3.0 only has the control and gateway ports. */
export function activePortKeys(): PortKey[] {
  return [...PORT_KEYS];
}

export function portHosts(answers: Pick<WizardAnswers, 'server'>): Record<PortKey, string> {
  return {
    control: answers.server.host,
    gateway: answers.server.gatewayHost,
  };
}

export function applyPorts(answers: WizardAnswers, ports: PortMap): WizardAnswers {
  return {
    ...answers,
    server: { ...answers.server, port: ports.control, gatewayPort: ports.gateway },
  };
}
