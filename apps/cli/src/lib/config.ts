import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { ZodError } from 'zod';
import { parse as parseYaml } from 'yaml';
import { loadConfig, resolveConfigPath, saveConfig } from '@devdock/core/config';
import { isAppError } from '@devdock/core/errors';
import { devdockConfigSchema, type DevdockConfig } from '@devdock/shared';
import { CliError } from './errors.js';
import { formatZodError } from './validation.js';
import { serverEnvOverrides } from '../prompts/wizard.js';
import type { CliRuntime } from './context.js';

/** Resolve which config file this invocation targets (`--config` > DEVDOCK_CONFIG > default). */
export function resolveCliConfigPath(
  configOption: string | undefined,
  cwd: string,
  env: NodeJS.ProcessEnv,
): string {
  const explicit =
    configOption !== undefined && configOption.trim().length > 0
      ? resolvePath(cwd, configOption.trim())
      : undefined;
  return resolveConfigPath(explicit, env);
}

/**
 * Apply server-related environment overrides (DEVDOCK_HOST/PORT/GATEWAY_* /
 * DEVDOCK_WORKBENCH_PATH / DEVDOCK_API_TOKEN) on top of a loaded config. The
 * spawned server applies the same overrides, so CLI health checks/URLs stay in
 * sync with it.
 */
export function applyRuntimeOverrides(
  config: DevdockConfig,
  env: NodeJS.ProcessEnv,
): DevdockConfig {
  let overrides: ReturnType<typeof serverEnvOverrides>;
  try {
    overrides = serverEnvOverrides(env);
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : '服务环境变量无效', {
      hint: '检查 DEVDOCK_HOST / DEVDOCK_PORT / DEVDOCK_GATEWAY_HOST / DEVDOCK_GATEWAY_PORT / DEVDOCK_WORKBENCH_PATH 的取值。',
      cause: error,
    });
  }
  const token = env.DEVDOCK_API_TOKEN?.trim();
  const hasToken = token !== undefined && token.length > 0;
  const hasOverride =
    overrides.host !== undefined ||
    overrides.port !== undefined ||
    overrides.gatewayHost !== undefined ||
    overrides.gatewayPort !== undefined ||
    overrides.workbenchPath !== undefined ||
    hasToken;
  if (!hasOverride) {
    return config;
  }
  try {
    return devdockConfigSchema.parse({
      ...config,
      server: {
        ...config.server,
        ...overrides,
        ...(hasToken ? { apiToken: token } : {}),
      },
    });
  } catch (error) {
    const message = error instanceof ZodError ? formatZodError(error) : String(error);
    throw new CliError(`环境变量覆盖后的配置无效：${message}`, {
      hint: '检查 DEVDOCK_HOST / DEVDOCK_PORT / DEVDOCK_GATEWAY_HOST / DEVDOCK_GATEWAY_PORT / DEVDOCK_WORKBENCH_PATH / DEVDOCK_API_TOKEN。',
      cause: error,
    });
  }
}

/** Map core config errors to actionable Chinese CLI errors. */
export function toCliConfigError(error: unknown, configPath: string): CliError {
  if (error instanceof CliError) {
    return error;
  }
  if (isAppError(error)) {
    if (error.code === 'CONFIG_NOT_FOUND') {
      return new CliError(`找不到配置文件：${configPath}`, {
        hint: '运行 `devdock init`（或 `devdock init --yes`）生成配置，或通过 `--config <path>` / `DEVDOCK_CONFIG` 指定配置文件。',
        cause: error,
      });
    }
    if (error.code === 'CONFIG_INVALID') {
      return new CliError(`配置文件无效：${error.message}`, {
        hint: '请修正配置文件，或重新运行 `devdock init --yes` 生成新配置；也可用 `--config <path>` 指定其他配置文件。',
        cause: error,
      });
    }
    return new CliError(`读取配置文件失败：${error.message}`, { cause: error });
  }
  return new CliError(error instanceof Error ? error.message : '读取配置失败', { cause: error });
}

export interface LoadedCliConfig {
  /** Effective config (server env overrides applied). */
  config: DevdockConfig;
  /** Config exactly as persisted. */
  raw: DevdockConfig;
  configPath: string;
}

/** Load the effective config for a command; missing/invalid config becomes a CliError. */
export function loadCliConfig(ctx: CliRuntime): LoadedCliConfig {
  const configPath = resolveCliConfigPath(ctx.configPath, ctx.cwd, ctx.env);
  try {
    const raw = loadConfig({ configPath, env: ctx.env });
    return { config: applyRuntimeOverrides(raw, ctx.env), raw, configPath };
  } catch (error) {
    throw toCliConfigError(error, configPath);
  }
}

export interface ExistingConfigResult {
  config: DevdockConfig | null;
  error: unknown;
  configPath: string;
}

/**
 * Detect legacy keys that the core config loader strips for v0.4.0:
 * - top-level `gitea` / `runner` (v0.2.x Docker deployment sections)
 * - `docs.roots` / `docs.watch` (v0.3.x local docs sources; documents now come
 *   only from GitHub/Gitea repositories registered through the control API).
 * Used by `init` for a migration notice only; returns [] when unreadable.
 */
export function detectLegacyConfigKeys(configPath: string): string[] {
  try {
    const raw: unknown = parseYaml(readFileSync(configPath, 'utf8'), {
      uniqueKeys: true,
      maxAliasCount: 100,
      prettyErrors: false,
    });
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return [];
    }
    const record = raw as Record<string, unknown>;
    const keys = ['gitea', 'runner'].filter((key) => key in record);
    const docs = record.docs;
    if (typeof docs === 'object' && docs !== null && !Array.isArray(docs)) {
      const docsRecord = docs as Record<string, unknown>;
      for (const key of ['roots', 'watch']) {
        if (key in docsRecord) {
          keys.push(`docs.${key}`);
        }
      }
    }
    return keys;
  } catch {
    return [];
  }
}

/** Like loadCliConfig, but a missing config is not an error (used by init). */
export function tryLoadExistingConfig(
  ctx: Pick<CliRuntime, 'configPath' | 'cwd' | 'env'>,
): ExistingConfigResult {
  const configPath = resolveCliConfigPath(ctx.configPath, ctx.cwd, ctx.env);
  try {
    return { config: loadConfig({ configPath, env: ctx.env }), error: null, configPath };
  } catch (error) {
    if (isAppError(error) && error.code === 'CONFIG_NOT_FOUND') {
      return { config: null, error: null, configPath };
    }
    return { config: null, error, configPath };
  }
}

/** Persist config atomically with 0600 permissions; wraps failures in CliError. */
export function saveCliConfig(
  config: DevdockConfig,
  configPath: string,
  env: NodeJS.ProcessEnv,
): string {
  try {
    return saveConfig(config, configPath, { env });
  } catch (error) {
    throw new CliError(error instanceof Error ? `写入配置失败：${error.message}` : '写入配置失败', {
      hint: `请检查目录权限与磁盘空间：${configPath}`,
      cause: error,
    });
  }
}
