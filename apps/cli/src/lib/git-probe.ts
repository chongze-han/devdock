import { execFile } from 'node:child_process';
import type { CliRuntime } from './context.js';

export interface GitCommandResult {
  stdout: string;
  stderr: string;
}

/** Minimal injectable git runner used only for the `git --version` probe. */
export type GitExec = (
  args: readonly string[],
  options?: { timeoutMs?: number; env?: NodeJS.ProcessEnv; cwd?: string },
) => Promise<GitCommandResult>;

export interface GitProbeResult {
  available: boolean;
  version: string | null;
}

function runGitVersion(env: NodeJS.ProcessEnv | undefined): Promise<GitCommandResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      'git',
      ['--version'],
      {
        env: { ...process.env, ...(env ?? {}), GIT_TERMINAL_PROMPT: '0' },
        timeout: 5000,
        encoding: 'utf8',
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          rejectPromise(error instanceof Error ? error : new Error('git --version 执行失败'));
          return;
        }
        resolvePromise({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/**
 * Non-blocking git availability probe. Only the server-side repository docs
 * import needs git; missing git is reported as a warning by init/doctor and
 * never blocks the CLI. The `ctx.deps.git` hook exists only for tests.
 */
export async function probeGitAvailability(ctx: CliRuntime): Promise<GitProbeResult> {
  try {
    const result =
      ctx.deps.git !== undefined
        ? await ctx.deps.git(['--version'], {
            timeoutMs: 5000,
            ...(ctx.env !== undefined ? { env: ctx.env } : {}),
          })
        : await runGitVersion(ctx.env);
    const raw = result.stdout.trim();
    const version = raw.replace(/^git version\s+/i, '').trim();
    return { available: true, version: version.length > 0 ? version : null };
  } catch {
    return { available: false, version: null };
  }
}
