import { ZodError } from 'zod';
import { devdockConfigSchema, type DevdockConfig } from '@devdock/shared';
import { ConfigError } from '../errors/index.js';
import { absolutizeConfigPaths } from './paths.js';
import { stringify as stringifyYaml } from 'yaml';

export interface ParseConfigOptions {
  /** Directory relative paths are resolved against (usually the config file's directory). */
  baseDir?: string;
  /** Environment used for `~` expansion (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
}

interface ConfigIssue {
  path: string;
  message: string;
}

function zodIssuesToSafeDetails(error: ZodError): ConfigIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path
      .map((part) => (typeof part === 'symbol' ? part.toString() : String(part)))
      .join('.'),
    message: issue.message,
  }));
}

/**
 * Validate raw configuration input with the shared schema and resolve all
 * relative filesystem paths against `baseDir` (defaults to the cwd).
 * Invalid input raises a sanitized `ConfigError` (never echoing values, so
 * passwords/tokens cannot leak through validation messages).
 */
export function parseConfig(raw: unknown, options: ParseConfigOptions = {}): DevdockConfig {
  let parsed: DevdockConfig;
  try {
    parsed = devdockConfigSchema.parse(raw);
  } catch (error) {
    if (error instanceof ZodError) {
      const issues = zodIssuesToSafeDetails(error);
      throw new ConfigError(`配置校验失败（${issues.length} 项不符合要求）`, {
        code: 'CONFIG_INVALID',
        details: { issues },
      });
    }
    throw new ConfigError('配置校验失败', { code: 'CONFIG_INVALID' });
  }
  return absolutizeConfigPaths(parsed, options.baseDir ?? process.cwd(), options.env);
}

/**
 * Serialize a validated config as YAML. All fields (including optional
 * secrets, which are intentionally persisted) round-trip without loss.
 */
export function serializeConfig(config: DevdockConfig): string {
  return stringifyYaml(config, {
    lineWidth: 0,
    minContentWidth: 0,
    sortMapEntries: false,
  });
}
