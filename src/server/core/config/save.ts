import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import type { SciworkConfig } from '@shared/index.js';
import { ConfigError } from '../errors/index.js';
import { parseConfig, serializeConfig } from './parse.js';
import { resolveConfigPath } from './paths.js';

export interface SaveConfigOptions {
  env?: NodeJS.ProcessEnv;
}

function tryUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Best-effort cleanup of the temporary file.
  }
}

/**
 * Persist a config as YAML. The target path follows the same precedence as
 * `resolveConfigPath` (argument > SCIWORK_CONFIG > default). Parent directories
 * are created recursively, every path is written as an absolute path relative
 * to the config file's directory, and the file is replaced atomically with
 * mode 0600 on POSIX (the config may contain API tokens or other secrets).
 *
 * @returns the absolute path that was written.
 */
export function saveConfig(
  config: SciworkConfig,
  configPath?: string,
  options: SaveConfigOptions = {},
): string {
  const env = options.env ?? process.env;
  const target = resolveConfigPath(configPath, env);
  const directory = dirname(target);
  let content: string;
  try {
    const absolute = parseConfig(config, { baseDir: directory, env });
    content = serializeConfig(absolute);
  } catch (error) {
    if (error instanceof ConfigError) {
      throw error;
    }
    throw new ConfigError('配置校验失败，未写入配置文件', {
      code: 'CONFIG_INVALID',
      details: { configPath: target },
      cause: error,
    });
  }

  const tempPath = join(
    directory,
    `.${basename(target)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );
  let fd: number | undefined;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    // `wx` refuses to follow/reuse a pre-existing temp path and creates it 0600.
    fd = openSync(tempPath, 'wx', 0o600);
    writeFileSync(fd, content, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    chmodSync(tempPath, 0o600);
    renameSync(tempPath, target);
    chmodSync(target, 0o600);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // The descriptor may already be closed.
      }
    }
    tryUnlink(tempPath);
    throw new ConfigError(`无法写入配置文件：${target}`, {
      code: 'CONFIG_WRITE_FAILED',
      details: { configPath: target, reason: error instanceof Error ? error.name : 'unknown' },
    });
  }
  return target;
}
