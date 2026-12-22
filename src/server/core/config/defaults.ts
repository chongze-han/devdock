import { join, resolve } from 'node:path';
import { devdockConfigSchema, type DevdockConfig } from '@shared/index.js';
import { resolveHomeDir } from './paths.js';

export interface CreateDefaultConfigOptions {
  cwd?: string;
  homeDir?: string;
}

/**
 * Build a fully-defaulted config for a fresh installation: data lives in
 * `~/.devdock`; `docs` only carries indexing preferences (ignore/maxFileBytes).
 * Document sources are repositories added through `DocRepoManager`, so no
 * local docs roots or watcher settings are generated here.
 */
export function createDefaultConfig(options: CreateDefaultConfigOptions = {}): DevdockConfig {
  const homeDir = resolve(options.homeDir ?? resolveHomeDir());
  return devdockConfigSchema.parse({
    dataDir: join(homeDir, '.devdock'),
  });
}
