import { homedir } from 'node:os';
import { isAbsolute, join, normalize, resolve } from 'node:path';
import { CONFIG_FILE_NAME, type DevdockConfig } from '@devdock/shared';

/** Directory (relative to the user's home) used for the default config file. */
const DEFAULT_CONFIG_DIR = '.config/devdock';

/**
 * Resolve the user's home directory, preferring an explicitly supplied
 * environment (tests and CLI wrappers) over the process environment.
 */
export function resolveHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.HOME?.trim() || env.USERPROFILE?.trim();
  return resolve(fromEnv && fromEnv.length > 0 ? fromEnv : homedir());
}

/** Expand a leading `~` (only `~` and `~/...`; `~user` is left untouched). */
export function expandTilde(input: string, homeDir: string = resolveHomeDir()): string {
  if (input === '~') {
    return homeDir;
  }
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return join(homeDir, input.slice(2));
  }
  return input;
}

/**
 * Turn a possibly relative path from the config file into an absolute path.
 * `~` is expanded first, then relative paths are resolved against `baseDir`.
 */
export function toAbsolutePath(
  input: string,
  baseDir: string,
  homeDir: string = resolveHomeDir(),
): string {
  const expanded = expandTilde(input, homeDir);
  if (isAbsolute(expanded)) {
    return normalize(expanded);
  }
  return resolve(baseDir, expanded);
}

export function getDefaultConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveHomeDir(env), DEFAULT_CONFIG_DIR, CONFIG_FILE_NAME);
}

/**
 * Path precedence: explicit argument > `DEVDOCK_CONFIG` > `~/.config/devdock/config.yaml`.
 * Every input is expanded (`~`) and made absolute against the current directory.
 */
export function resolveConfigPath(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.DEVDOCK_CONFIG?.trim();
  const chosen =
    explicit !== undefined && explicit.trim().length > 0
      ? explicit.trim()
      : fromEnv !== undefined && fromEnv.length > 0
        ? fromEnv
        : undefined;
  if (chosen === undefined) {
    return getDefaultConfigPath(env);
  }
  return resolve(process.cwd(), expandTilde(chosen, resolveHomeDir(env)));
}

/**
 * Resolve every filesystem path in a parsed config (dataDir, docs roots and
 * TLS files) against the directory that contains the config file. Paths are
 * already absolute when loaded via `loadConfig`; keeping absolute paths here
 * makes `parseConfig` and `saveConfig` safe to use standalone.
 */
export function absolutizeConfigPaths(
  config: DevdockConfig,
  baseDir: string,
  env: NodeJS.ProcessEnv = process.env,
): DevdockConfig {
  const resolvedBase = resolve(baseDir);
  const homeDir = resolveHomeDir(env);
  return {
    ...config,
    dataDir: toAbsolutePath(config.dataDir, resolvedBase, homeDir),
    docs: {
      ...config.docs,
      roots: config.docs.roots.map((root) => ({
        ...root,
        path: toAbsolutePath(root.path, resolvedBase, homeDir),
      })),
    },
    server:
      config.server.tls === undefined
        ? config.server
        : {
            ...config.server,
            tls: {
              certFile: toAbsolutePath(config.server.tls.certFile, resolvedBase, homeDir),
              keyFile: toAbsolutePath(config.server.tls.keyFile, resolvedBase, homeDir),
            },
          },
  };
}
