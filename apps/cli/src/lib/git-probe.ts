import type { CliRuntime } from './context.js';
import { createGitExec } from './docs-import.js';

export interface GitProbeResult {
  available: boolean;
  version: string | null;
}

/**
 * Non-blocking git availability probe. Only `docs add/sync` requires git;
 * missing git is reported as a warning by init/doctor, never a hard failure.
 */
export async function probeGitAvailability(ctx: CliRuntime): Promise<GitProbeResult> {
  try {
    const git = ctx.deps.git ?? createGitExec({ baseEnv: ctx.env });
    const result = await git(['--version'], {
      timeoutMs: 5000,
      ...(ctx.env !== undefined ? { env: ctx.env } : {}),
    });
    const raw = result.stdout.trim();
    const version = raw.replace(/^git version\s+/i, '').trim();
    return { available: true, version: version.length > 0 ? version : null };
  } catch {
    return { available: false, version: null };
  }
}
