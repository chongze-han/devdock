import { spawn, type ChildProcess } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleep } from './helpers.js';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const SERVER_SRC = fileURLToPath(new URL('../../src/server/index.ts', import.meta.url));
export const SERVER_DIST = fileURLToPath(new URL('../../dist/server/index.js', import.meta.url));
export const TSX_BIN = join(
  REPO_ROOT,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsx.cmd' : 'tsx',
);

export interface ExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface ChildHandle {
  child: ChildProcess;
  getStdout: () => string;
  getStderr: () => string;
  exit: Promise<ExitInfo>;
  exitInfo: () => ExitInfo | undefined;
  kill: (signal?: NodeJS.Signals) => void;
}

/** Build an env for a spawned server with all inherited SCIWORK_* variables removed. */
export function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith('SCIWORK_')) {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
}

export function spawnProcess(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
): ChildHandle {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let info: ExitInfo | undefined;
  const exit = new Promise<ExitInfo>((resolve) => {
    child.once('exit', (code, signal) => {
      info = { code, signal };
      resolve(info);
    });
    child.once('error', (error) => {
      stderr += `\n[spawn error] ${error.message}`;
      info = { code: -1, signal: null };
      resolve(info);
    });
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  return {
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
    exit,
    exitInfo: () => info,
    kill: (signal: NodeJS.Signals = 'SIGTERM') => {
      if (info === undefined) {
        child.kill(signal);
      }
    },
  };
}

export function formatChild(handle: ChildHandle): string {
  return `stdout:\n${handle.getStdout()}\nstderr:\n${handle.getStderr()}`;
}

/** Poll a URL until it answers 2xx, failing fast if the child exits. */
export async function waitForHealth(
  url: string,
  handle: ChildHandle,
  timeoutMs = 120_000,
): Promise<Record<string, unknown>> {
  const started = Date.now();
  for (;;) {
    const info = handle.exitInfo();
    if (info !== undefined) {
      throw new Error(
        `server exited before becoming healthy (code=${String(info.code)}, signal=${String(info.signal)})\n${formatChild(handle)}`,
      );
    }
    try {
      const response = await fetch(url);
      if (response.ok) {
        const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        // Under heavy parallel test load another temporary server may briefly
        // answer on a port that was just released; only accept our health
        // contract so a foreign 200 response cannot turn into a flaky `{}`.
        if (body !== null && body.status === 'ok' && typeof body.name === 'string') {
          return body;
        }
      }
    } catch {
      // not listening yet
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${url}\n${formatChild(handle)}`);
    }
    await sleep(100);
  }
}

export async function waitForExit(handle: ChildHandle, timeoutMs = 90_000): Promise<ExitInfo> {
  const timeout = Symbol('timeout');
  const result = await Promise.race([handle.exit, sleep(timeoutMs).then(() => timeout)]);
  if (typeof result === 'symbol') {
    handle.kill('SIGKILL');
    await handle.exit;
    throw new Error(`timed out waiting for server exit\n${formatChild(handle)}`);
  }
  return result;
}

/** Send a signal and wait for exit (escalating to SIGKILL on timeout). */
export async function stopChild(
  handle: ChildHandle,
  signal: NodeJS.Signals = 'SIGTERM',
  timeoutMs = 30_000,
): Promise<ExitInfo> {
  if (handle.exitInfo() !== undefined) {
    return handle.exitInfo() as ExitInfo;
  }
  handle.kill(signal);
  try {
    return await waitForExit(handle, timeoutMs);
  } catch (error) {
    handle.kill('SIGKILL');
    await handle.exit;
    throw error;
  }
}

export async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 8000,
  label = 'condition',
): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (predicate()) {
      return;
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await sleep(50);
  }
}

export async function getFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}
