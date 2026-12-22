import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse as parseYaml, YAMLParseError } from 'yaml';
import type { SciworkConfig } from '@shared/index.js';
import { ConfigError } from '../errors/index.js';
import { parseConfig } from './parse.js';
import { resolveConfigPath } from './paths.js';

export interface LoadConfigOptions {
  configPath?: string;
  env?: NodeJS.ProcessEnv;
}

interface YamlErrorLocation {
  line?: number;
  column?: number;
}

/**
 * Extract only the line/column of a YAML syntax error. The raw parser message
 * can contain snippets of the file (including secrets), so it is never exposed.
 */
function yamlErrorLocation(error: unknown, text: string): YamlErrorLocation {
  if (!(error instanceof YAMLParseError)) {
    return {};
  }
  const pos = error.linePos?.[0];
  if (pos !== undefined) {
    return { line: pos.line, column: pos.col };
  }
  // `prettyErrors: false` drops linePos; derive the position from the offset
  // without ever copying the parser message (which may include file content).
  const offset = error.pos?.[0];
  if (offset === undefined || offset < 0) {
    return {};
  }
  const before = text.slice(0, Math.min(offset, text.length));
  const lines = before.split('\n');
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

/**
 * Load and validate the config file. Missing files raise
 * `ConfigError(code: CONFIG_NOT_FOUND)`; unreadable, malformed or invalid
 * files raise `ConfigError(code: CONFIG_INVALID)`. Relative paths inside the
 * file are resolved against the config file's directory.
 */
export function loadConfig(options: LoadConfigOptions = {}): SciworkConfig {
  const env = options.env ?? process.env;
  const configPath = resolveConfigPath(options.configPath, env);
  let text: string;
  try {
    text = readFileSync(configPath, 'utf8');
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      throw new ConfigError(`配置文件不存在：${configPath}`, {
        code: 'CONFIG_NOT_FOUND',
        details: { configPath },
      });
    }
    throw new ConfigError(`无法读取配置文件：${configPath}`, {
      code: 'CONFIG_INVALID',
      details: { configPath },
    });
  }

  let raw: unknown;
  try {
    raw = parseYaml(text, {
      uniqueKeys: true,
      maxAliasCount: 100,
      prettyErrors: false,
    });
  } catch (error) {
    const location = yamlErrorLocation(error, text);
    const where =
      location.line === undefined
        ? ''
        : `（第 ${location.line} 行${location.column === undefined ? '' : `第 ${location.column} 列`}）`;
    throw new ConfigError(`配置文件 YAML 语法错误${where}：${configPath}`, {
      code: 'CONFIG_INVALID',
      details: { configPath, ...location },
    });
  }

  if (raw === null || raw === undefined) {
    throw new ConfigError(`配置文件内容为空：${configPath}`, {
      code: 'CONFIG_INVALID',
      details: { configPath },
    });
  }

  try {
    return parseConfig(raw, { baseDir: dirname(configPath), env });
  } catch (error) {
    if (error instanceof ConfigError) {
      const details =
        typeof error.details === 'object' && error.details !== null && !Array.isArray(error.details)
          ? { ...(error.details as Record<string, unknown>), configPath }
          : { configPath, cause: error.details };
      throw new ConfigError(`${error.message}（${configPath}）`, {
        code: 'CONFIG_INVALID',
        details,
        cause: error,
      });
    }
    throw error;
  }
}
