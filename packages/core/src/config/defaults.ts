import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { devdockConfigSchema, type DevdockConfig } from '@devdock/shared';
import { resolveHomeDir } from './paths.js';

export interface CreateDefaultConfigOptions {
  cwd?: string;
  homeDir?: string;
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Build a fully-defaulted config for a fresh installation: data lives in
 * `~/.devdock`, Docker deployments are disabled, and the docs root prefers
 * `<cwd>/docs/sample` when present (falling back to `<cwd>/docs`).
 */
export function createDefaultConfig(options: CreateDefaultConfigOptions = {}): DevdockConfig {
  const cwd = resolve(options.cwd ?? process.cwd());
  const homeDir = resolve(options.homeDir ?? resolveHomeDir());
  const sampleDir = join(cwd, 'docs', 'sample');
  const docsDir = join(cwd, 'docs');
  const roots = isDirectory(sampleDir)
    ? [{ name: 'sample', path: sampleDir }]
    : [{ name: 'docs', path: docsDir }];
  return devdockConfigSchema.parse({
    dataDir: join(homeDir, '.devdock'),
    docs: { roots },
  });
}
