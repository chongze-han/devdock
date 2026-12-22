import { ZodError } from 'zod';
import { devdockConfigSchema, type DevdockConfig } from '@shared/index.js';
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/**
 * v0.2.x configurations contained `gitea` and `runner` deployment sections.
 * Both features were removed in v0.3.0; for a smooth upgrade, strip only these
 * two known top-level keys from a shallow copy before strict validation.
 * Callers' objects are never mutated and any other unknown key still fails.
 */
function stripLegacyDeploymentKeys(raw: unknown): unknown {
  if (!isPlainRecord(raw)) {
    return raw;
  }
  if (!('gitea' in raw) && !('runner' in raw)) {
    return raw;
  }
  const copy: Record<string, unknown> = { ...raw };
  delete copy.gitea;
  delete copy.runner;
  return copy;
}

/**
 * v0.3.x configurations described local document sources with `docs.roots`
 * and a file watcher flag `docs.watch`. v0.4.0 replaces local roots with
 * repository sources, so strip only these two legacy keys from a shallow copy
 * of `docs`. `docs.ignore` / `docs.maxFileBytes` are kept; an empty docs
 * object receives the new schema defaults. Other unknown docs keys still fail.
 */
function stripLegacyDocsKeys(raw: unknown): unknown {
  if (!isPlainRecord(raw)) {
    return raw;
  }
  const docs = raw['docs'];
  if (!isPlainRecord(docs)) {
    return raw;
  }
  if (!('roots' in docs) && !('watch' in docs)) {
    return raw;
  }
  const docsCopy: Record<string, unknown> = { ...docs };
  delete docsCopy.roots;
  delete docsCopy.watch;
  return { ...raw, docs: docsCopy };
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
 * Legacy top-level `gitea`/`runner` sections from v0.2.x are ignored (the
 * returned config no longer has them, so saving drops them from disk); all
 * other unknown keys remain validation errors. The v0.3.x local-source keys
 * `docs.roots` and `docs.watch` are likewise ignored; `docs.ignore` and
 * `docs.maxFileBytes` are preserved.
 * Invalid input raises a sanitized `ConfigError` (never echoing values, so
 * passwords/tokens cannot leak through validation messages).
 */
export function parseConfig(raw: unknown, options: ParseConfigOptions = {}): DevdockConfig {
  let parsed: DevdockConfig;
  try {
    parsed = devdockConfigSchema.parse(stripLegacyDeploymentKeys(stripLegacyDocsKeys(raw)));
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
