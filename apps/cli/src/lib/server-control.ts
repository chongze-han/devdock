import { spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { constants as osConstants } from 'node:os';
import { dirname } from 'node:path';
import type { DevdockConfig } from '@devdock/shared';
import { connectHost, deriveEndpoints } from '../prompts/wizard.js';
import { isDevdockRunning } from './api-client.js';
import { CliError, UsageError } from './errors.js';
import { checkPortAvailableLocal, type PortCheck, type RunningProbe } from './ports.js';
import {
  getDevdockPaths,
  locateRepoRoot,
  resolveServerLaunch,
  serverModePreference,
  type ServerMode,
} from './runtime.js';

export interface SpawnInspection {
  exit: { code: number | null; signal: NodeJS.Signals | null } | null;
}

/** Default wait for the daemon health check. Generous because the server can
 * take a long time to load on /mnt/c (WSL 9p) under concurrent builds. */
export const DEFAULT_SERVER_START_TIMEOUT_MS = 120_000;

/**
 * Resolve the daemon startup timeout: explicit option > DEVDOCK_SERVE_TIMEOUT_MS
 * (1000..600000 ms) > 120s default.
 */
export function serverStartTimeoutMs(env: NodeJS.ProcessEnv, explicit?: number): number {
  if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  const raw = env.DEVDOCK_SERVE_TIMEOUT_MS?.trim();
  if (raw !== undefined && raw.length > 0) {
    if (!/^\d+$/.test(raw)) {
      throw new UsageError(
        `DEVDOCK_SERVE_TIMEOUT_MS 必须是 1000-600000 之间的整数（毫秒），收到：${raw}`,
        {
          hint: '例如 `DEVDOCK_SERVE_TIMEOUT_MS=180000 sciwork serve --daemon`。',
        },
      );
    }
    const parsed = Number.parseInt(raw, 10);
    if (parsed < 1000 || parsed > 600_000) {
      throw new UsageError(
        `DEVDOCK_SERVE_TIMEOUT_MS 超出范围：必须在 1000-600000 毫秒之间，收到 ${parsed}。`,
        {
          hint: '默认等待 120000ms（120 秒）。',
        },
      );
    }
    return parsed;
  }
  return DEFAULT_SERVER_START_TIMEOUT_MS;
}

/* ------------------------------------------------------------------ */
/* Pid helpers                                                         */
/* ------------------------------------------------------------------ */

export function readPidFile(pidFile: string): number | null {
  try {
    const raw = readFileSync(pidFile, 'utf8').trim();
    if (!/^\d+$/.test(raw)) {
      return null;
    }
    const pid = Number.parseInt(raw, 10);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function writePidFile(pidFile: string, pid: number): void {
  mkdirSync(dirname(pidFile), { recursive: true });
  writeFileSync(pidFile, `${pid}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(pidFile, 0o600);
  } catch {
    // best effort on platforms without POSIX modes
  }
}

export function removePidFile(pidFile: string, expectedPid?: number): boolean {
  try {
    const current = readPidFile(pidFile);
    if (expectedPid !== undefined && current !== null && current !== expectedPid) {
      return false;
    }
    rmSync(pidFile, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Guard against killing an unrelated process after PID reuse: on Linux read
 * /proc/<pid>/cmdline and require something devdock/server-like. When /proc is
 * unavailable we assume the pid is ours (best effort, matching the pid file).
 */
export function isDevdockServerProcess(pid: number): boolean {
  try {
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    if (cmdline.trim().length === 0) {
      return false;
    }
    return /apps[\\/]server|server\.(?:ts|js)|devdock/i.test(cmdline);
  } catch {
    return true;
  }
}

/* ------------------------------------------------------------------ */
/* Log tail (redacted)                                                 */
/* ------------------------------------------------------------------ */

function redactLogLine(line: string): string {
  return line.replace(
    /("?(?:password|passwd|token|apiToken|registrationToken|authorization|secret)"?\s*[:=]\s*)"?[^",}\s]+"?/gi,
    '$1"***"',
  );
}

export function readLogTail(logFile: string, maxLines = 15): string {
  try {
    const raw = readFileSync(logFile, 'utf8');
    return raw
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .slice(-maxLines)
      .map((line) => redactLogLine(line.length > 600 ? `${line.slice(0, 600)}…` : line))
      .join('\n');
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ */
/* Presence detection                                                  */
/* ------------------------------------------------------------------ */

export type ServerPresence = 'none' | 'running' | 'unresponsive';

export interface DetectServerOptions {
  config: DevdockConfig;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  running?: RunningProbe;
  /** Grace polls for a starting process before calling it unresponsive (default 8 → ~2s). */
  graceAttempts?: number;
}

export interface ServerPresenceResult {
  presence: ServerPresence;
  pid: number | null;
  pidFile: string;
  stalePidCleaned: boolean;
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function defaultRunning(fetchImpl: typeof fetch | undefined): RunningProbe {
  return (host: string, port: number): Promise<boolean> =>
    isDevdockRunning(host, port, { fetch: fetchImpl });
}

export async function detectServerPresence(
  options: DetectServerOptions,
): Promise<ServerPresenceResult> {
  const paths = getDevdockPaths(options.config);
  const running = options.running ?? defaultRunning(options.fetch);
  const sleep = options.sleep ?? sleepDefault;
  const host = connectHost(options.config.server.host);
  const port = options.config.server.port;

  const pid = readPidFile(paths.pidFile);
  let alivePid: number | null = null;
  let stalePidCleaned = false;
  if (pid !== null) {
    if (isProcessAlive(pid) && isDevdockServerProcess(pid)) {
      alivePid = pid;
    } else {
      try {
        rmSync(paths.pidFile, { force: true });
        stalePidCleaned = true;
      } catch {
        // ignore
      }
    }
  } else if (existsSync(paths.pidFile)) {
    try {
      rmSync(paths.pidFile, { force: true });
      stalePidCleaned = true;
    } catch {
      // ignore
    }
  }

  if (await running(host, port)) {
    return { presence: 'running', pid: alivePid, pidFile: paths.pidFile, stalePidCleaned };
  }
  if (alivePid !== null) {
    const attempts = Math.max(0, options.graceAttempts ?? 8);
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await sleep(250);
      if (await running(host, port)) {
        return { presence: 'running', pid: alivePid, pidFile: paths.pidFile, stalePidCleaned };
      }
    }
    return { presence: 'unresponsive', pid: alivePid, pidFile: paths.pidFile, stalePidCleaned };
  }
  return { presence: 'none', pid: null, pidFile: paths.pidFile, stalePidCleaned };
}

/* ------------------------------------------------------------------ */
/* Spawn helpers                                                       */
/* ------------------------------------------------------------------ */

function waitForSpawn(child: ChildProcess): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const cleanup = (): void => {
      child.off('spawn', onSpawn);
      child.off('error', onError);
    };
    const onSpawn = (): void => {
      cleanup();
      resolvePromise();
    };
    const onError = (error: Error): void => {
      cleanup();
      rejectPromise(error);
    };
    child.once('spawn', onSpawn);
    child.once('error', onError);
  });
}

async function waitForExit(
  getExit: () => { code: number | null; signal: NodeJS.Signals | null } | null,
  attempts: number,
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (getExit() !== null) {
      return true;
    }
    await sleep(100);
  }
  return getExit() !== null;
}

function killChild(child: ChildProcess, pid: number, signal: NodeJS.Signals): void {
  try {
    child.kill(signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  }
}

function resolveLaunchFor(
  options: Pick<
    BackgroundServerOptions,
    'mode' | 'env' | 'cwd' | 'repoRoot' | 'exists' | 'tsxCli' | 'execPath'
  >,
) {
  const repoRoot = options.repoRoot ?? locateRepoRoot({ cwd: options.cwd ?? process.cwd() });
  const prefer =
    options.mode === 'source' || options.mode === 'dist'
      ? options.mode
      : serverModePreference(options.env);
  return resolveServerLaunch({
    repoRoot,
    prefer,
    ...(options.exists !== undefined ? { exists: options.exists } : {}),
    ...(options.tsxCli !== undefined ? { tsxCli: options.tsxCli } : {}),
    ...(options.execPath !== undefined ? { execPath: options.execPath } : {}),
  });
}

function checkServerPorts(config: DevdockConfig, checkPort: PortCheck): Promise<void> {
  return (async (): Promise<void> => {
    const entries: ReadonlyArray<readonly [string, string, number]> = [
      ['控制台 / API', config.server.host, config.server.port],
      ['网关', config.server.gatewayHost, config.server.gatewayPort],
    ];
    for (const [label, host, port] of entries) {
      let free = false;
      try {
        free = await checkPort(port, host);
      } catch {
        free = false;
      }
      if (!free) {
        throw new CliError(`端口 ${port} 已被占用，无法启动${label}。`, {
          hint: `运行 \`ss -ltnp | grep ${port}\` 排查占用进程；或修改配置端口（重新运行 \`sciwork init --yes\` 会自动选择空闲端口）。`,
        });
      }
    }
  })();
}

/* ------------------------------------------------------------------ */
/* Background (`serve --daemon`)                                       */
/* ------------------------------------------------------------------ */

export interface BackgroundServerOptions {
  config: DevdockConfig;
  configPath: string;
  env: NodeJS.ProcessEnv;
  cwd?: string;
  repoRoot?: string;
  mode?: ServerMode;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  healthIntervalMs?: number;
  graceAttempts?: number;
  exists?: (path: string) => boolean;
  tsxCli?: string | null;
  execPath?: string;
  checkPort?: PortCheck;
  running?: RunningProbe;
}

export interface BackgroundServerResult {
  status: 'started' | 'already-running';
  pid: number | null;
  controlUrl: string;
  gatewayUrl: string;
  logFile: string;
  pidFile: string;
  /** True when a healthy server was already running and was not spawned by this call. */
  reused: boolean;
}

/**
 * Start the server as a detached background process, redirecting its stdout /
 * stderr to `<dataDir>/logs/server.log` and recording `<dataDir>/devdock.pid`.
 * Polls `/api/v1/health` until ready. If a healthy sciwork is already running,
 * returns `already-running` without spawning a second process.
 */
export async function ensureBackgroundServer(
  options: BackgroundServerOptions,
): Promise<BackgroundServerResult> {
  const { config, configPath } = options;
  const paths = getDevdockPaths(config);
  const endpoints = deriveEndpoints(config);
  const logFile = paths.serverLogFile;
  const pidFile = paths.pidFile;
  const running = options.running ?? defaultRunning(options.fetch);
  const sleep = options.sleep ?? sleepDefault;
  const checkPort = options.checkPort ?? checkPortAvailableLocal;

  const presence = await detectServerPresence({
    config,
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
    running,
    ...(options.graceAttempts !== undefined ? { graceAttempts: options.graceAttempts } : {}),
  });
  const baseResult = {
    controlUrl: endpoints.controlUrl,
    gatewayUrl: endpoints.gatewayUrl,
    logFile,
    pidFile,
  };
  if (presence.presence === 'running') {
    return { ...baseResult, status: 'already-running', pid: presence.pid, reused: true };
  }
  if (presence.presence === 'unresponsive') {
    throw new CliError(
      `检测到 sciwork 进程${presence.pid !== null ? `（pid ${presence.pid}）` : ''}，但健康检查未通过。`,
      {
        hint: `查看日志 ${logFile}；可运行 \`sciwork serve --stop\` 停止该进程后重试。`,
      },
    );
  }

  await checkServerPorts(config, checkPort);

  const launch = resolveLaunchFor(options);
  mkdirSync(paths.logsDir, { recursive: true });
  let fd: number;
  try {
    fd = openSync(logFile, 'a', 0o600);
  } catch (error) {
    throw new CliError(`无法打开日志文件：${logFile}`, {
      hint: `请检查数据目录权限：${paths.logsDir}`,
      cause: error,
    });
  }

  const childEnv: NodeJS.ProcessEnv = { ...options.env, DEVDOCK_CONFIG: configPath };
  const child = spawn(launch.command, launch.args, {
    cwd: launch.repoRoot,
    env: childEnv,
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  child.once('exit', (code, signal) => {
    exitInfo = { code, signal };
  });
  const getExit = (): { code: number | null; signal: NodeJS.Signals | null } | null => exitInfo;
  let spawnError: Error | null = null;
  try {
    await waitForSpawn(child);
  } catch (error) {
    spawnError = error instanceof Error ? error : new Error(String(error));
  } finally {
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
  }
  if (spawnError !== null) {
    throw new CliError(`无法启动 server 进程：${spawnError.message}`, {
      hint: `检查 server 入口 ${launch.entry} 是否可用，或查看日志 ${logFile}。`,
      cause: spawnError,
    });
  }
  const pid = child.pid;
  if (pid === undefined) {
    throw new CliError('server 进程启动失败（未返回 pid）。', { hint: `查看日志 ${logFile}。` });
  }
  child.on('error', () => undefined);
  child.unref();
  writePidFile(pidFile, pid);

  const timeoutMs = serverStartTimeoutMs(options.env, options.timeoutMs);
  const intervalMs = options.healthIntervalMs ?? 250;
  const attempts = Math.max(1, Math.ceil(timeoutMs / intervalMs));
  const host = connectHost(config.server.host);
  const port = config.server.port;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await running(host, port)) {
      return { ...baseResult, status: 'started', pid, reused: false };
    }
    const exited = getExit();
    if (exited !== null) {
      await sleep(120);
      removePidFile(pidFile, pid);
      const tail = readLogTail(logFile);
      const description =
        exited.code !== null ? `退出码 ${exited.code}` : `信号 ${exited.signal ?? '未知'}`;
      throw new CliError(`server 进程启动后退出（${description}），健康检查未通过。`, {
        hint: `查看日志 ${logFile}${tail.length > 0 ? `\n最近日志:\n${tail}` : ''}`,
      });
    }
    await sleep(intervalMs);
  }

  const tail = readLogTail(logFile);
  killChild(child, pid, 'SIGTERM');
  const exitedAfterTerm = await waitForExit(getExit, 20, sleep);
  if (!exitedAfterTerm) {
    killChild(child, pid, 'SIGKILL');
    await waitForExit(getExit, 10, sleep);
  }
  removePidFile(pidFile, pid);
  throw new CliError(
    `等待 server 健康检查超时（${timeoutMs}ms），已终止启动中的进程（pid ${pid}）。`,
    {
      hint: `查看日志 ${logFile}${tail.length > 0 ? `\n最近日志:\n${tail}` : ''}\n修复后可重新运行 \`sciwork serve --daemon\`。`,
    },
  );
}

/* ------------------------------------------------------------------ */
/* Foreground (`serve`)                                                */
/* ------------------------------------------------------------------ */

export interface ForegroundServerOptions {
  config: DevdockConfig;
  configPath: string;
  env: NodeJS.ProcessEnv;
  cwd?: string;
  repoRoot?: string;
  mode?: ServerMode;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  graceAttempts?: number;
  exists?: (path: string) => boolean;
  tsxCli?: string | null;
  execPath?: string;
  checkPort?: PortCheck;
  running?: RunningProbe;
}

export type ForegroundServerResult =
  { status: 'already-running'; pid: number | null } | { status: 'exited'; exitCode: number };

export function exitCodeForExit(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) {
    return code;
  }
  if (signal !== null) {
    const signals = osConstants.signals as Record<string, number | undefined>;
    return 128 + (signals[signal] ?? 0);
  }
  return 1;
}

/**
 * Run the server in the foreground with inherited stdio. SIGINT/SIGTERM are
 * forwarded to the child and its exit code is returned.
 */
export async function runForegroundServer(
  options: ForegroundServerOptions,
): Promise<ForegroundServerResult> {
  const { config, configPath } = options;
  const paths = getDevdockPaths(config);
  const running = options.running ?? defaultRunning(options.fetch);
  const sleep = options.sleep ?? sleepDefault;
  const checkPort = options.checkPort ?? checkPortAvailableLocal;

  const presence = await detectServerPresence({
    config,
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
    running,
    ...(options.graceAttempts !== undefined ? { graceAttempts: options.graceAttempts } : {}),
  });
  if (presence.presence === 'running') {
    return { status: 'already-running', pid: presence.pid };
  }
  if (presence.presence === 'unresponsive') {
    throw new CliError(
      `检测到 sciwork 进程${presence.pid !== null ? `（pid ${presence.pid}）` : ''}，但健康检查未通过。`,
      {
        hint: `查看日志 ${paths.serverLogFile}；可运行 \`sciwork serve --stop\` 停止该进程后重试。`,
      },
    );
  }

  await checkServerPorts(config, checkPort);
  const launch = resolveLaunchFor(options);
  const childEnv: NodeJS.ProcessEnv = { ...options.env, DEVDOCK_CONFIG: configPath };
  const child = spawn(launch.command, launch.args, {
    cwd: launch.repoRoot,
    env: childEnv,
    stdio: 'inherit',
    windowsHide: false,
  });
  let spawnError: Error | null = null;
  try {
    await waitForSpawn(child);
  } catch (error) {
    spawnError = error instanceof Error ? error : new Error(String(error));
  }
  if (spawnError !== null) {
    throw new CliError(`无法启动 server 进程：${spawnError.message}`, {
      hint: `检查 server 入口 ${launch.entry} 是否可用。`,
      cause: spawnError,
    });
  }
  const pid = child.pid;
  if (pid !== undefined) {
    writePidFile(paths.pidFile, pid);
  }
  let stoppingSignal: NodeJS.Signals | null = null;
  const forward = (signal: NodeJS.Signals): void => {
    if (stoppingSignal !== null) {
      return;
    }
    stoppingSignal = signal;
    try {
      child.kill(signal);
    } catch {
      // child already gone
    }
  };
  const onSigint = (): void => {
    forward('SIGINT');
  };
  const onSigterm = (): void => {
    forward('SIGTERM');
  };
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  try {
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolvePromise) => {
        child.once('exit', (code, signal) => resolvePromise({ code, signal }));
      },
    );
    return { status: 'exited', exitCode: exitCodeForExit(exit.code, exit.signal) };
  } finally {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    if (pid !== undefined) {
      removePidFile(paths.pidFile, pid);
    }
    // Give the event loop a tick to release child handles before returning.
    await sleep(1);
  }
}

/* ------------------------------------------------------------------ */
/* Stop (`serve --stop`)                                               */
/* ------------------------------------------------------------------ */

export interface StopServerOptions {
  config: DevdockConfig;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  running?: RunningProbe;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  isAlive?: (pid: number) => boolean;
  isDevdockProcess?: (pid: number) => boolean;
  /** Number of 100ms polls after SIGTERM before escalating to SIGKILL (default 60). */
  graceAttempts?: number;
  killAttempts?: number;
}

export interface StopServerResult {
  status: 'stopped' | 'not-running' | 'stale-cleaned' | 'unmanaged-online';
  pid: number | null;
}

/**
 * Stop the pid-file managed daemon. Escalates SIGTERM → SIGKILL, removes the
 * pid file and reports whether a server was found that is not pid-managed.
 */
export async function stopServer(options: StopServerOptions): Promise<StopServerResult> {
  const { config } = options;
  const paths = getDevdockPaths(config);
  const sleep = options.sleep ?? sleepDefault;
  const running = options.running ?? defaultRunning(options.fetch);
  const kill =
    options.kill ??
    ((pid: number, signal: NodeJS.Signals): void => {
      process.kill(pid, signal);
    });
  const isAlive = options.isAlive ?? isProcessAlive;
  const isDevdockProcess = options.isDevdockProcess ?? isDevdockServerProcess;
  const pid = readPidFile(paths.pidFile);

  if (pid === null) {
    if (existsSync(paths.pidFile)) {
      try {
        rmSync(paths.pidFile, { force: true });
      } catch {
        // ignore
      }
    }
    if (await running(connectHost(config.server.host), config.server.port)) {
      return { status: 'unmanaged-online', pid: null };
    }
    return { status: 'not-running', pid: null };
  }
  if (!isAlive(pid) || !isDevdockProcess(pid)) {
    removePidFile(paths.pidFile, pid);
    return { status: 'stale-cleaned', pid };
  }

  try {
    kill(pid, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      removePidFile(paths.pidFile, pid);
      return { status: 'stale-cleaned', pid };
    }
    throw new CliError(
      `无法停止 sciwork 进程（pid ${pid}）：${error instanceof Error ? error.message : String(error)}`,
      {
        hint: `可手动执行 \`kill ${pid}\` 后重试；若仍无法停止请执行 \`kill -9 ${pid}\`。`,
        cause: error,
      },
    );
  }
  let stopped = false;
  const graceAttempts = options.graceAttempts ?? 60;
  for (let attempt = 0; attempt < graceAttempts; attempt += 1) {
    if (!isAlive(pid)) {
      stopped = true;
      break;
    }
    await sleep(100);
  }
  if (!stopped) {
    try {
      kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
    const killAttempts = options.killAttempts ?? 20;
    for (let attempt = 0; attempt < killAttempts; attempt += 1) {
      if (!isAlive(pid)) {
        stopped = true;
        break;
      }
      await sleep(100);
    }
  }
  if (!stopped) {
    throw new CliError(`无法停止 sciwork 进程（pid ${pid}）。`, {
      hint: `请手动执行 \`kill -9 ${pid}\` 后重试。`,
    });
  }
  removePidFile(paths.pidFile, pid);
  return { status: 'stopped', pid };
}
