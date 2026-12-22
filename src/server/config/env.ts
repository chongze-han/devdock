import { resolve } from 'node:path';
import { ConfigError } from '@server/core/errors/index.js';
import { sciworkConfigSchema, type SciworkConfig } from '@shared/index.js';
import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export const envSchema = z.preprocess(
  (input) => {
    if (typeof input !== 'object' || input === null) {
      return input;
    }
    // Treat empty strings as unset so `.env` files / shells can pass
    // `SCIWORK_API_TOKEN=` without tripping validation. Unknown variables are
    // stripped by the object schema below.
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined || value === '') {
        continue;
      }
      cleaned[key] = value;
    }
    return cleaned;
  },
  z.object({
    SCIWORK_CONFIG: z.string().trim().min(1).max(4096).optional(),
    SCIWORK_HOST: z.string().trim().min(1).max(255).optional(),
    SCIWORK_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    SCIWORK_GATEWAY_HOST: z.string().trim().min(1).max(255).optional(),
    SCIWORK_GATEWAY_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    /** Built-in workbench path on the gateway (default /sciwork); fully validated by the shared config schema on override. */
    SCIWORK_WORKBENCH_PATH: z.string().trim().min(1).max(120).optional(),
    SCIWORK_LOG_LEVEL: z.enum(LOG_LEVELS).optional(),
    SCIWORK_API_TOKEN: z.string().trim().min(16).max(256).optional(),
    SCIWORK_WEB_DIST_DIR: z.string().trim().min(1).max(4096).optional(),
    SCIWORK_LOG_FILE: z.string().trim().min(1).max(4096).optional(),
    NODE_ENV: z.string().trim().min(1).max(32).optional(),
  }),
);

export type ServerEnv = z.infer<typeof envSchema>;

function envIssues(error: z.ZodError): Array<{ variable: string; message: string }> {
  return error.issues.slice(0, 30).map((issue) => ({
    variable: issue.path.map((part) => String(part)).join('.') || '(env)',
    message: issue.message,
  }));
}

/**
 * Validate process environment variables. Invalid values throw ConfigError so
 * the server entry point exits non-zero without ever logging the value itself
 * (tokens/passwords must not leak through validation errors).
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new ConfigError('环境变量校验失败，请检查 SCIWORK_* 配置', {
      details: { issues: envIssues(result.error) },
    });
  }
  return result.data;
}

/**
 * Apply supported env overrides on top of the file config and re-run the full
 * shared config schema so derived rules (port conflicts, "non-loopback needs a
 * token") are enforced again after overriding.
 */
export function applyEnvOverrides(base: SciworkConfig, env: ServerEnv): SciworkConfig {
  const server = {
    ...base.server,
    ...(env.SCIWORK_HOST === undefined ? {} : { host: env.SCIWORK_HOST }),
    ...(env.SCIWORK_PORT === undefined ? {} : { port: env.SCIWORK_PORT }),
    ...(env.SCIWORK_GATEWAY_HOST === undefined ? {} : { gatewayHost: env.SCIWORK_GATEWAY_HOST }),
    ...(env.SCIWORK_GATEWAY_PORT === undefined ? {} : { gatewayPort: env.SCIWORK_GATEWAY_PORT }),
    ...(env.SCIWORK_WORKBENCH_PATH === undefined
      ? {}
      : { workbenchPath: env.SCIWORK_WORKBENCH_PATH }),
    ...(env.SCIWORK_LOG_LEVEL === undefined ? {} : { logLevel: env.SCIWORK_LOG_LEVEL }),
    ...(env.SCIWORK_API_TOKEN === undefined ? {} : { apiToken: env.SCIWORK_API_TOKEN }),
  };

  const merged: SciworkConfig = { ...base, server };
  const result = sciworkConfigSchema.safeParse(merged);
  if (!result.success) {
    throw new ConfigError(
      '环境变量覆盖后配置无效，请检查 SCIWORK_HOST/PORT/GATEWAY_*/WORKBENCH_PATH/API_TOKEN',
      {
        details: { issues: envIssues(result.error) },
      },
    );
  }
  return result.data;
}

/** Resolve SCIWORK_WEB_DIST_DIR to an absolute path (undefined when unset). */
export function resolveWebDistDir(env: ServerEnv): string | undefined {
  return env.SCIWORK_WEB_DIST_DIR === undefined ? undefined : resolve(env.SCIWORK_WEB_DIST_DIR);
}

/** Resolve SCIWORK_LOG_FILE to an absolute path (undefined when unset). */
export function resolveLogFile(env: ServerEnv): string | undefined {
  return env.SCIWORK_LOG_FILE === undefined ? undefined : resolve(env.SCIWORK_LOG_FILE);
}
