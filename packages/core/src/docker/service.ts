import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Dockerode from 'dockerode';
import type {
  ContainerStatus,
  DevdockConfig,
  DockerEnvironment,
  DockerStatus,
} from '@devdock/shared';
import { DockerError } from '../errors/index.js';
import { renderComposeFile } from './compose.js';
import {
  composeProjectName,
  getComposeFilePath,
  getDockerEndpoints,
  getRunnerConfigPath,
  type DockerEndpoints,
} from './paths.js';
import { checkPortAvailable } from './ports.js';
import { renderRunnerConfig } from './runner-config.js';

export interface DockerExecOptions {
  env?: NodeJS.ProcessEnv;
}

export interface DockerExecResult {
  stdout: string;
  stderr: string;
}

export type DockerExec = (
  cmd: string,
  args: string[],
  opts?: DockerExecOptions,
) => Promise<DockerExecResult>;

export interface DockerServiceOptions {
  config: DevdockConfig;
  /** Injectable dockerode-compatible engine (only `listContainers` + `getContainer().inspect()` are used). */
  docker?: unknown;
  exec?: DockerExec;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface DockerUpResult {
  status: DockerStatus;
  notes: string[];
}

export type DockerServiceName = 'gitea' | 'runner';

interface DockerEngineContainerSummary {
  Id?: string;
  State?: string;
  Status?: string;
  Image?: string;
  Labels?: Record<string, string>;
}

interface DockerEngineInspectState {
  Status?: string;
  Health?: { Status?: string };
  StartedAt?: string;
  ExitCode?: number;
}

interface DockerEngineContainerInspect {
  Id?: string;
  State?: DockerEngineInspectState;
  Config?: { Image?: string };
}

interface DockerEngineContainer {
  inspect(): Promise<DockerEngineContainerInspect>;
}

interface DockerEngine {
  listContainers(options?: {
    all?: boolean;
    filters?: Record<string, string[] | string>;
  }): Promise<DockerEngineContainerSummary[]>;
  getContainer(id: string): DockerEngineContainer;
}

interface ProjectContainer {
  service: DockerServiceName;
  summary: DockerEngineContainerSummary;
}

interface ClientDetection {
  installed: boolean;
  version: string | null;
}

interface DaemonDetection {
  running: boolean;
  permissionDenied: boolean;
  version: string | null;
}

interface ComposeDetection {
  available: boolean;
  version: string | null;
}

class DockerExecError extends Error {
  readonly code: string | undefined;
  readonly exitCode: number | undefined;
  readonly stdout: string;
  readonly stderr: string;

  constructor(
    message: string,
    info: { code?: string; exitCode?: number; stdout?: string; stderr?: string },
  ) {
    super(message);
    this.name = 'DockerExecError';
    this.code = info.code;
    this.exitCode = info.exitCode;
    this.stdout = info.stdout ?? '';
    this.stderr = info.stderr ?? '';
  }
}

const defaultExec: DockerExec = (command, args, opts) =>
  new Promise<DockerExecResult>((resolve, reject) => {
    const env = opts?.env === undefined ? process.env : { ...process.env, ...opts.env };
    execFile(
      command,
      args,
      { env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const out = typeof stdout === 'string' ? stdout : '';
        const err = typeof stderr === 'string' ? stderr : '';
        if (error === null) {
          resolve({ stdout: out, stderr: err });
          return;
        }
        const rawCode = (error as { code?: unknown }).code;
        const stringCode = typeof rawCode === 'string' ? rawCode : undefined;
        const numericCode = typeof rawCode === 'number' ? rawCode : undefined;
        const message =
          stringCode === 'ENOENT'
            ? `未找到命令：${command}`
            : numericCode !== undefined
              ? `命令 ${command} 执行失败（退出码 ${numericCode}）`
              : `命令 ${command} 执行失败`;
        const info: { code?: string; exitCode?: number; stdout: string; stderr: string } = {
          stdout: out,
          stderr: err,
        };
        if (stringCode !== undefined) {
          info.code = stringCode;
        }
        if (numericCode !== undefined) {
          info.exitCode = numericCode;
        }
        reject(new DockerExecError(message, info));
      },
    );
  });

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const MANUAL_RUNNER_TOKEN_HINT =
  '请登录 Gitea 管理后台 → 站点管理 → Actions → Runners 创建一个 Runner，复制注册令牌并写入配置 runner.registrationToken（或检查 gitea.admin 凭据与 Gitea 状态）后重试。';

function errorText(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }
  if (!(error instanceof Error)) {
    return '';
  }
  const parts: string[] = [error.message];
  const record = error as { stdout?: unknown; stderr?: unknown; code?: unknown };
  if (typeof record.stderr === 'string' && record.stderr.length > 0) {
    parts.push(record.stderr);
  }
  if (typeof record.stdout === 'string' && record.stdout.length > 0) {
    parts.push(record.stdout);
  }
  if (typeof record.code === 'string') {
    parts.push(record.code);
  }
  return parts.join('\n');
}

function errorExitCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const record = error as { exitCode?: unknown; code?: unknown };
  if (typeof record.exitCode === 'number') {
    return record.exitCode;
  }
  if (typeof record.code === 'number') {
    return record.code;
  }
  return undefined;
}

function isMissingDockerCommand(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (code === 'ENOENT') {
      return true;
    }
  }
  const text = errorText(error).toLowerCase();
  return (
    text.includes('command not found') ||
    text.includes('docker: not found') ||
    (text.includes('no such file or directory') &&
      text.includes('docker') &&
      !text.includes('docker.sock')) ||
    text.includes('未安装') ||
    text.includes('未找到命令：docker')
  );
}

function parseVersion(text: string): string | null {
  const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(text);
  if (match !== null) {
    return match[1] ?? null;
  }
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine === undefined ? null : firstLine.slice(0, 80);
}

function isDockerEngine(value: unknown): value is DockerEngine {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { listContainers?: unknown; getContainer?: unknown };
  return (
    typeof candidate.listContainers === 'function' && typeof candidate.getContainer === 'function'
  );
}

function resolveEngine(docker: unknown): DockerEngine | null {
  if (docker !== undefined) {
    return isDockerEngine(docker) ? docker : null;
  }
  try {
    return new Dockerode() as unknown as DockerEngine;
  } catch {
    return null;
  }
}

const KNOWN_CONTAINER_STATES: ReadonlySet<string> = new Set([
  'running',
  'exited',
  'paused',
  'restarting',
  'created',
  'removing',
  'dead',
]);

const KNOWN_CONTAINER_HEALTH: ReadonlySet<string> = new Set([
  'healthy',
  'unhealthy',
  'starting',
  'none',
  'unknown',
]);

function normalizeContainerState(raw: string | undefined): ContainerStatus['state'] {
  if (raw === undefined) {
    return 'unknown';
  }
  const value = raw.trim().toLowerCase();
  if (KNOWN_CONTAINER_STATES.has(value)) {
    return value as ContainerStatus['state'];
  }
  return 'unknown';
}

function normalizeContainerHealth(
  raw: string | undefined,
  inspectAvailable: boolean,
): ContainerStatus['health'] {
  if (raw !== undefined) {
    const value = raw.trim().toLowerCase();
    if (KNOWN_CONTAINER_HEALTH.has(value)) {
      return value as ContainerStatus['health'];
    }
  }
  return inspectAvailable ? 'none' : 'unknown';
}

function missingContainerStatus(
  service: DockerServiceName,
  expectedImage: string,
): ContainerStatus {
  return {
    service,
    state: 'missing',
    health: 'none',
    statusText: '未创建',
    image: expectedImage,
    containerId: null,
    startedAt: null,
    exitCode: null,
  };
}

function tryUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Best-effort cleanup of a temp file.
  }
}

/** Atomically write a 0600 file under the compose directory. */
function writePrivateFile(filePath: string, content: string): void {
  const directory = dirname(filePath);
  const tempPath = join(
    directory,
    `.${basename(filePath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );
  let fd: number | undefined;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    fd = openSync(tempPath, 'wx', 0o600);
    writeFileSync(fd, content, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    chmodSync(tempPath, 0o600);
    renameSync(tempPath, filePath);
    chmodSync(filePath, 0o600);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // The descriptor may already be closed.
      }
    }
    tryUnlink(tempPath);
    throw new DockerError(`写入 Docker 配置文件失败：${filePath}`, {
      code: 'DOCKER_CONFIG_WRITE_FAILED',
      hint: '请检查 dataDir 的写权限与磁盘空间后重试。',
      details: { path: filePath, reason: error instanceof Error ? error.name : 'unknown' },
    });
  }
}

/**
 * Manages the optional Gitea + act_runner Docker Compose deployment.
 *
 * The CLI is used for environment detection, image handling and compose
 * operations; dockerode is used only to inspect container status. Every
 * dependency can be injected for tests. Error messages and details are always
 * redacted so admin passwords, API tokens, runner tokens and the optional
 * Postgres password never leak.
 */
export class DockerService {
  private readonly config: DevdockConfig;
  private readonly exec: DockerExec;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly engine: DockerEngine | null;
  private cachedRunnerToken: string | undefined;

  constructor(options: DockerServiceOptions) {
    this.config = options.config;
    this.exec = options.exec ?? defaultExec;
    this.env = options.env;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
    this.engine = resolveEngine(options.docker);
    this.cachedRunnerToken = undefined;
  }

  /** Detect Docker, the daemon and Compose without throwing. */
  async environment(): Promise<DockerEnvironment> {
    const client = await this.detectClient();
    if (!client.installed) {
      return {
        dockerInstalled: false,
        daemonRunning: false,
        composeAvailable: false,
        permissionDenied: false,
        dockerVersion: null,
        composeVersion: null,
        message:
          '未检测到 Docker，请安装 Docker Desktop 或 Docker Engine，并确认 docker 命令在 PATH 中可用。',
      };
    }
    const [daemon, compose] = await Promise.all([this.detectDaemon(), this.detectCompose()]);
    let message: string | null = null;
    if (!daemon.running) {
      message = daemon.permissionDenied
        ? '当前用户无权访问 Docker socket，请将用户加入 docker 组（sudo usermod -aG docker $USER 后重新登录），或调整 socket 权限。'
        : 'Docker daemon 未运行，请启动 Docker Desktop 或执行 sudo systemctl start docker 后重试。';
    } else if (!compose.available) {
      message =
        '未找到 Docker Compose v2 插件，请安装 Docker Compose 后重试（确认 docker compose version 可用）。';
    }
    return {
      dockerInstalled: true,
      daemonRunning: daemon.running,
      composeAvailable: compose.available,
      permissionDenied: daemon.permissionDenied,
      dockerVersion: daemon.version ?? client.version,
      composeVersion: compose.version,
      message,
    };
  }

  /**
   * Inspect container state. Never throws because Docker is unavailable:
   * flags are reported in `environment` and containers degrade to `missing`.
   */
  async status(): Promise<DockerStatus> {
    const environment = await this.environment();
    let gitea = missingContainerStatus('gitea', this.config.gitea.image);
    let runner = missingContainerStatus('runner', this.config.runner.image);
    if (environment.dockerInstalled && environment.daemonRunning && !environment.permissionDenied) {
      try {
        const containers = await this.listProjectContainers();
        for (const entry of containers) {
          if (entry.service === 'gitea') {
            gitea = await this.inspectStatus('gitea', entry.summary, this.config.gitea.image);
          } else {
            runner = await this.inspectStatus('runner', entry.summary, this.config.runner.image);
          }
        }
      } catch {
        // Docker became unavailable between detection and inspection: report missing.
      }
    }
    return {
      environment,
      projectName: this.getProjectName(),
      gitea,
      runner,
      endpoints: this.getEndpoints(),
      dockerJobs: this.config.runner.dockerJobs,
    };
  }

  /**
   * Idempotently bring the deployment up:
   * write compose/runner config (0600) → ensure images → `compose up -d gitea`
   * → wait for Gitea health → ensure admin → obtain runner token → rewrite the
   * full compose → `compose up -d --remove-orphans`.
   *
   * In postgres mode the gitea service declares `depends_on: postgres:
   * service_healthy`, so the first `compose up -d gitea` (without `--no-deps`)
   * also creates/starts the private postgres service; the final full `up`
   * keeps all services.
   */
  async up(): Promise<DockerUpResult> {
    if (!this.config.gitea.deploy) {
      throw new DockerError('当前配置未启用 Gitea 部署（gitea.deploy=false）', {
        code: 'DOCKER_DEPLOY_DISABLED',
        hint: '请在配置中启用 gitea.deploy 并填写 gitea.admin 后重试（可运行 devdock init 重新生成配置）。',
      });
    }
    const notes: string[] = [];
    const environment = await this.environment();
    this.assertEnvironmentReady(environment);
    if (this.config.gitea.admin === undefined) {
      throw new DockerError('未配置 Gitea 管理员账号', {
        code: 'GITEA_ADMIN_MISSING',
        hint: '请在配置中设置 gitea.admin（username/email/password），或运行 devdock init。',
      });
    }

    const projectName = this.getProjectName();
    const existing = await this.hasRunningProjectContainers();
    if (existing) {
      notes.push('检测到本项目已有运行中的容器，跳过端口占用检查');
    } else {
      await this.assertPortsAvailable();
    }

    this.writeRunnerConfigFile();
    this.writeComposeFile(renderComposeFile(this.config, { projectName }));
    notes.push('已生成 compose 与 runner 配置（权限 0600）');

    await this.ensureImage(this.config.gitea.image);
    notes.push(`Gitea 镜像已就绪：${this.config.gitea.image}`);
    if (this.config.gitea.database.type === 'postgres') {
      const database = this.config.gitea.database;
      await this.ensureImage(database.image);
      notes.push(`Postgres 镜像已就绪：${database.image}`);
    }
    if (this.config.runner.deploy) {
      await this.ensureImage(this.config.runner.image);
      notes.push(`Runner 镜像已就绪：${this.config.runner.image}`);
    }

    await this.runCompose(['up', '-d', 'gitea'], '启动 Gitea 容器失败');
    notes.push('已启动 Gitea 容器');

    await this.waitForGitea();
    notes.push('Gitea 已就绪');
    if (this.config.gitea.database.type === 'postgres') {
      notes.push('Postgres 已就绪（仅项目内部网络，无宿主端口）');
    }

    await this.ensureAdmin();
    notes.push('Gitea 管理员账号已确保可用');

    let runnerToken: string | undefined;
    if (this.config.runner.deploy) {
      runnerToken = await this.ensureRunnerToken();
      notes.push('runner 注册令牌已写入 compose（不显示）');
    }

    this.writeComposeFile(renderComposeFile(this.config, { runnerToken, projectName }));
    await this.runCompose(['up', '-d', '--remove-orphans'], '启动完整服务失败');
    notes.push(
      this.config.runner.deploy ? '已启动 Gitea 与 Runner 服务' : 'Gitea 部署完成（未启用 Runner）',
    );

    const status = await this.status();
    return { status, notes };
  }

  /**
   * Stop and remove this project's containers. Named volumes are preserved
   * unless `removeVolumes` is true. Returns silently when no compose file was
   * generated yet (nothing managed by devdock exists).
   */
  async down(options: { removeVolumes?: boolean } = {}): Promise<void> {
    this.cachedRunnerToken = undefined;
    const composeFile = getComposeFilePath(this.config);
    if (!existsSync(composeFile)) {
      return;
    }
    const environment = await this.environment();
    this.assertEnvironmentReady(environment);
    const args = ['down', '--remove-orphans'];
    if (options.removeVolumes === true) {
      args.push('--volumes');
    }
    await this.runCompose(args, '停止 devdock 服务失败');
  }

  /** Restart the given services (or all compose services when omitted/empty). */
  async restart(services?: DockerServiceName[]): Promise<void> {
    this.assertComposeExists('重启服务');
    const requested = [...new Set(services ?? [])];
    const valid = requested.filter(
      (service): service is DockerServiceName => service === 'gitea' || service === 'runner',
    );
    if (valid.includes('runner') && !this.config.runner.deploy) {
      throw new DockerError('runner 未在配置中启用部署，无法重启', {
        code: 'DOCKER_SERVICE_DISABLED',
        hint: '请先在配置中启用 runner.deploy=true 并执行 devdock up。',
      });
    }
    await this.runCompose(
      ['restart', ...valid],
      valid.length > 0 ? `重启服务失败：${valid.join('、')}` : '重启全部服务失败',
    );
  }

  /** Return the tail of a service's container logs (plain text, no ANSI colors). */
  async logs(service: DockerServiceName, tail = 100): Promise<string> {
    this.assertComposeExists('读取日志');
    if (service === 'runner' && !this.config.runner.deploy) {
      throw new DockerError('runner 未在配置中启用部署，无法读取日志', {
        code: 'DOCKER_SERVICE_DISABLED',
        hint: '请先在配置中启用 runner.deploy=true 并执行 devdock up。',
      });
    }
    const safeTail = Number.isFinite(tail) ? Math.min(2000, Math.max(1, Math.trunc(tail))) : 100;
    const result = await this.runCompose(
      ['logs', '--no-color', '--tail', String(safeTail), service],
      `读取 ${service} 日志失败`,
    );
    // Container output may echo connection strings/env on startup failures;
    // apply the same redaction as errors before handing logs to the caller.
    return this.redact(result.stdout);
  }

  /**
   * Poll `http://127.0.0.1:<webPort>/api/healthz` until Gitea answers 2xx or
   * the timeout elapses. Timing comes from the injected `fetch`/`sleep`/`now`
   * so tests never wait on real timers.
   */
  async waitForGitea(timeoutMs = 120_000): Promise<void> {
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.trunc(timeoutMs) : 120_000;
    const url = `http://127.0.0.1:${this.config.gitea.webPort}/api/healthz`;
    const pollIntervalMs = Math.min(1000, Math.max(100, timeout));
    const maxAttempts = Math.max(1, Math.min(600, Math.ceil(timeout / pollIntervalMs)));
    const deadline = this.now() + timeout;
    let lastError = '';

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const response = await this.fetchWithTimeout(url, Math.min(3000, timeout), {
          method: 'GET',
          headers: { accept: 'application/json' },
        });
        const ok =
          response.ok === true ||
          (typeof response.status === 'number' && response.status >= 200 && response.status < 300);
        if (ok) {
          try {
            await response.arrayBuffer();
          } catch {
            // Draining the body is best-effort (injected mocks may not implement it).
          }
          return;
        }
        lastError = `HTTP ${response.status}`;
      } catch (error) {
        lastError = error instanceof Error ? error.message : '请求失败';
      }
      if (attempt === maxAttempts - 1) {
        break;
      }
      if (this.now() >= deadline) {
        break;
      }
      await this.sleep(pollIntervalMs);
    }

    throw new DockerError(`等待 Gitea 就绪超时（${timeout} ms）`, {
      status: 504,
      code: 'GITEA_NOT_READY',
      hint: `请确认 Gitea 容器已启动并查看日志（devdock logs gitea），或检查端口 ${this.config.gitea.webPort} 是否可访问。`,
      details: {
        url,
        timeoutMs: timeout,
        lastError: this.redactAndTrim(lastError, 300),
      },
    });
  }

  /**
   * Ensure the configured admin exists and the configured password is
   * authoritative: try `admin user create`; when Gitea reports the user
   * already exists, fall back to `admin user change-password`. Both commands
   * pass `--must-change-password=false` so API/basic usage works immediately.
   * Password values are never included in thrown errors.
   */
  async ensureAdmin(): Promise<void> {
    const admin = this.config.gitea.admin;
    if (admin === undefined) {
      throw new DockerError('未配置 Gitea 管理员账号', {
        code: 'GITEA_ADMIN_MISSING',
        hint: '请在配置中设置 gitea.admin（username/email/password），或运行 devdock init。',
      });
    }
    const base = [
      'compose',
      '-f',
      getComposeFilePath(this.config),
      '-p',
      this.getProjectName(),
      'exec',
      '-T',
      '-u',
      'git',
      'gitea',
      'gitea',
      'admin',
      'user',
    ];
    const createArgs = [
      ...base,
      'create',
      '--username',
      admin.username,
      '--password',
      admin.password,
      '--email',
      admin.email,
      '--admin',
      '--must-change-password=false',
    ];
    try {
      await this.runDocker(createArgs);
      return;
    } catch (error) {
      if (!this.isUserAlreadyExistsError(error)) {
        throw this.adminFailureError('创建', error);
      }
    }
    const changePasswordArgs = [
      ...base,
      'change-password',
      '--username',
      admin.username,
      '--password',
      admin.password,
      '--must-change-password=false',
    ];
    try {
      await this.runDocker(changePasswordArgs);
    } catch (error) {
      throw this.adminFailureError('更新', error);
    }
  }

  /**
   * Return the runner registration token: configured value first, then an
   * in-memory cached value, then a POST to Gitea's admin API using basic auth.
   * The token is never logged and never written back to the config file.
   */
  async ensureRunnerToken(): Promise<string> {
    if (this.config.runner.registrationToken !== undefined) {
      return this.config.runner.registrationToken;
    }
    if (this.cachedRunnerToken !== undefined) {
      return this.cachedRunnerToken;
    }
    if (!this.config.runner.autoGenerateToken) {
      throw new DockerError('未配置 runner 注册令牌，且 runner.autoGenerateToken 为 false', {
        code: 'RUNNER_TOKEN_MISSING',
        hint: MANUAL_RUNNER_TOKEN_HINT,
      });
    }
    const admin = this.config.gitea.admin;
    if (admin === undefined) {
      throw new DockerError('无法自动获取 runner 注册令牌：未配置 Gitea 管理员账号', {
        code: 'RUNNER_TOKEN_FAILED',
        hint: MANUAL_RUNNER_TOKEN_HINT,
      });
    }
    const url = `${this.directGiteaBaseUrl()}/api/v1/admin/actions/runners/registration-token`;
    const authorization = `Basic ${Buffer.from(`${admin.username}:${admin.password}`, 'utf8').toString('base64')}`;
    let response: Response;
    try {
      response = await this.fetchWithTimeout(url, 15_000, {
        method: 'POST',
        headers: {
          authorization,
          accept: 'application/json',
          'content-type': 'application/json',
        },
      });
    } catch {
      throw new DockerError('获取 runner 注册令牌失败：无法连接 Gitea 管理 API', {
        code: 'RUNNER_TOKEN_FAILED',
        hint: MANUAL_RUNNER_TOKEN_HINT,
        details: { url, reason: 'network-error' },
      });
    }
    if (response.ok !== true) {
      throw new DockerError(`获取 runner 注册令牌失败（HTTP ${response.status}）`, {
        code: 'RUNNER_TOKEN_FAILED',
        hint: MANUAL_RUNNER_TOKEN_HINT,
        details: { url, status: response.status },
      });
    }
    let payload: unknown;
    try {
      payload = (await response.json()) as unknown;
    } catch {
      throw new DockerError('获取 runner 注册令牌失败：Gitea 返回了无法解析的响应', {
        code: 'RUNNER_TOKEN_FAILED',
        hint: MANUAL_RUNNER_TOKEN_HINT,
        details: { url },
      });
    }
    const token =
      typeof payload === 'object' && payload !== null && 'token' in payload
        ? (payload as { token?: unknown }).token
        : undefined;
    if (typeof token !== 'string' || token.trim().length === 0) {
      throw new DockerError('获取 runner 注册令牌失败：Gitea 响应中缺少 token 字段', {
        code: 'RUNNER_TOKEN_FAILED',
        hint: MANUAL_RUNNER_TOKEN_HINT,
        details: { url },
      });
    }
    this.cachedRunnerToken = token;
    return token;
  }

  getEndpoints(): DockerEndpoints {
    return getDockerEndpoints(this.config);
  }

  getProjectName(): string {
    return composeProjectName(this.config, this.env);
  }

  private async runDocker(args: string[], opts?: DockerExecOptions): Promise<DockerExecResult> {
    const options = opts ?? (this.env === undefined ? undefined : { env: this.env });
    return this.exec('docker', args, options);
  }

  private async detectClient(): Promise<ClientDetection> {
    try {
      const { stdout } = await this.runDocker(['--version']);
      return { installed: true, version: parseVersion(stdout) };
    } catch (error) {
      if (isMissingDockerCommand(error)) {
        return { installed: false, version: null };
      }
      const text = errorText(error).toLowerCase();
      if (/cannot connect|daemon|permission denied|eacces|access denied/.test(text)) {
        return { installed: true, version: null };
      }
      return { installed: false, version: null };
    }
  }

  private async detectDaemon(): Promise<DaemonDetection> {
    try {
      const { stdout, stderr } = await this.runDocker(['info', '--format', '{{.ServerVersion}}']);
      return {
        running: true,
        permissionDenied: false,
        version: parseVersion(stdout) ?? parseVersion(stderr),
      };
    } catch (error) {
      const text = errorText(error).toLowerCase();
      const permissionDenied =
        /permission denied|access denied|eacces|operation not permitted/.test(text);
      return { running: false, permissionDenied, version: null };
    }
  }

  private async detectCompose(): Promise<ComposeDetection> {
    try {
      const { stdout } = await this.runDocker(['compose', 'version', '--short']);
      return { available: true, version: parseVersion(stdout) };
    } catch {
      return { available: false, version: null };
    }
  }

  private assertEnvironmentReady(environment: DockerEnvironment): void {
    if (!environment.dockerInstalled) {
      throw new DockerError('未检测到 Docker，请安装 Docker Desktop 或 Docker Engine。', {
        code: 'DOCKER_NOT_INSTALLED',
        hint: '安装后请确认 docker 命令在 PATH 中可用（docker --version），然后重试。',
      });
    }
    if (environment.permissionDenied) {
      throw new DockerError('当前用户无权访问 Docker socket（权限不足）。', {
        code: 'DOCKER_PERMISSION_DENIED',
        hint: '请将当前用户加入 docker 组（sudo usermod -aG docker $USER 后重新登录），或调整 /var/run/docker.sock 权限后重试。',
      });
    }
    if (!environment.daemonRunning) {
      throw new DockerError('Docker daemon 未运行。', {
        code: 'DOCKER_DAEMON_NOT_RUNNING',
        hint: '请启动 Docker Desktop，或在 Linux 上执行 sudo systemctl start docker 后重试。',
      });
    }
    if (!environment.composeAvailable) {
      throw new DockerError('未找到 Docker Compose v2 插件。', {
        code: 'DOCKER_COMPOSE_MISSING',
        hint: '请安装 Docker Compose 插件（确认 docker compose version 可用）后重试。',
      });
    }
  }

  private async assertPortsAvailable(): Promise<void> {
    const host = this.config.gitea.bindHost;
    const checks: Array<{ field: string; port: number; label: string }> = [
      { field: 'gitea.webPort', port: this.config.gitea.webPort, label: 'Gitea Web' },
      { field: 'gitea.sshPort', port: this.config.gitea.sshPort, label: 'Gitea SSH' },
    ];
    for (const check of checks) {
      const available = await checkPortAvailable(check.port, host);
      if (!available) {
        throw new DockerError(
          `${check.label} 端口 ${check.port} 已被占用（${host}），无法启动 Gitea`,
          {
            status: 409,
            code: 'DOCKER_PORT_CONFLICT',
            hint: `请修改配置 ${check.field} 为其他空闲端口，或停止占用 ${check.port} 端口的进程后重试。`,
            details: { port: check.port, host, field: check.field },
          },
        );
      }
    }
  }

  private async hasRunningProjectContainers(): Promise<boolean> {
    try {
      const containers = await this.listProjectContainers();
      return containers.some((entry) => normalizeContainerState(entry.summary.State) === 'running');
    } catch {
      return false;
    }
  }

  private async listProjectContainers(): Promise<ProjectContainer[]> {
    if (this.engine === null) {
      return [];
    }
    const project = this.getProjectName();
    const containers = await this.engine.listContainers({
      all: true,
      filters: { label: [`com.docker.compose.project=${project}`] },
    });
    const result: ProjectContainer[] = [];
    for (const summary of containers) {
      const labels = summary.Labels ?? {};
      const labeledProject = labels['com.docker.compose.project'];
      if (labeledProject !== undefined && labeledProject !== project) {
        continue;
      }
      const service = labels['com.docker.compose.service'];
      if (service === 'gitea' || service === 'runner') {
        result.push({ service, summary });
      }
    }
    return result;
  }

  private async ensureImage(image: string): Promise<void> {
    try {
      await this.runDocker(['image', 'inspect', image]);
      return;
    } catch {
      // Not present locally (or inspect failed): try to pull it.
    }
    try {
      await this.runDocker(['pull', image]);
    } catch (error) {
      throw new DockerError(`拉取镜像失败：${image}`, {
        code: 'DOCKER_IMAGE_PULL_FAILED',
        hint: `请检查网络连接与镜像名称，或手动执行 docker pull ${image} 后重试。`,
        details: {
          image,
          exitCode: errorExitCode(error) ?? null,
          stderr: this.redactAndTrim(errorText(error)),
        },
      });
    }
  }

  private async inspectStatus(
    service: DockerServiceName,
    summary: DockerEngineContainerSummary,
    fallbackImage: string,
  ): Promise<ContainerStatus> {
    let inspect: DockerEngineContainerInspect | undefined;
    if (this.engine !== null && typeof summary.Id === 'string' && summary.Id.length > 0) {
      try {
        inspect = await this.engine.getContainer(summary.Id).inspect();
      } catch {
        inspect = undefined;
      }
    }
    const inspectAvailable = inspect !== undefined;
    const state = normalizeContainerState(inspect?.State?.Status ?? summary.State);
    const health = normalizeContainerHealth(inspect?.State?.Health?.Status, inspectAvailable);
    const startedAtRaw = inspect?.State?.StartedAt;
    const startedAt =
      typeof startedAtRaw === 'string' &&
      startedAtRaw.length > 0 &&
      !startedAtRaw.startsWith('0001-')
        ? startedAtRaw
        : null;
    const exitCode =
      typeof inspect?.State?.ExitCode === 'number' && Number.isFinite(inspect.State.ExitCode)
        ? inspect.State.ExitCode
        : null;
    const image =
      typeof summary.Image === 'string' && summary.Image.length > 0
        ? summary.Image
        : (inspect?.Config?.Image ?? fallbackImage);
    const containerId =
      typeof summary.Id === 'string' && summary.Id.length > 0 ? summary.Id : (inspect?.Id ?? null);
    const statusText =
      typeof summary.Status === 'string' && summary.Status.length > 0 ? summary.Status : state;
    return { service, state, health, statusText, image, containerId, startedAt, exitCode };
  }

  private writeComposeFile(content: string): void {
    writePrivateFile(getComposeFilePath(this.config), content);
  }

  private writeRunnerConfigFile(): void {
    const content = renderRunnerConfig(this.config, {
      networkName: `${this.getProjectName()}_devdock`,
    });
    writePrivateFile(getRunnerConfigPath(this.config), content);
  }

  private assertComposeExists(action: string): void {
    if (!existsSync(getComposeFilePath(this.config))) {
      throw new DockerError(`尚未生成 Docker Compose 配置，无法${action}`, {
        code: 'DOCKER_NOT_DEPLOYED',
        hint: '请先运行 devdock up 启动 Gitea/Runner 服务。',
        details: { composeFile: getComposeFilePath(this.config) },
      });
    }
  }

  private async runCompose(args: string[], failureMessage: string): Promise<DockerExecResult> {
    const fullArgs = [
      'compose',
      '-f',
      getComposeFilePath(this.config),
      '-p',
      this.getProjectName(),
      ...args,
    ];
    try {
      return await this.runDocker(fullArgs);
    } catch (error) {
      throw new DockerError(failureMessage, {
        code: 'DOCKER_COMPOSE_FAILED',
        hint: this.composeHint(error),
        details: {
          command: `docker compose ${args[0] ?? ''}`.trim(),
          exitCode: errorExitCode(error) ?? null,
          stderr: this.redactAndTrim(errorText(error)),
        },
      });
    }
  }

  private composeHint(error: unknown): string {
    if (isMissingDockerCommand(error)) {
      return '未找到 docker 命令：请安装 Docker Desktop 或 Docker Engine，并确认 docker 在 PATH 中，然后重试。';
    }
    const text = errorText(error).toLowerCase();
    if (/permission denied|eacces|access denied|operation not permitted/.test(text)) {
      return '当前用户无权访问 Docker socket，请将用户加入 docker 组（sudo usermod -aG docker $USER 后重新登录）或调整权限后重试。';
    }
    if (
      /cannot connect to the docker daemon|is the docker daemon running|connection refused/.test(
        text,
      )
    ) {
      return 'Docker daemon 未运行，请启动 Docker Desktop 或执行 sudo systemctl start docker 后重试。';
    }
    return '请确认 Docker 已安装且 daemon 正在运行、compose 文件有效，然后重试；可查看 devdock logs 或 docker compose 输出。';
  }

  private isUserAlreadyExistsError(error: unknown): boolean {
    return /already\s+exist|already\s+taken|user.*exist|duplicate|已存在/i.test(errorText(error));
  }

  private adminFailureError(action: '创建' | '更新', error: unknown): DockerError {
    return new DockerError(`${action} Gitea 管理员账号失败`, {
      code: 'GITEA_ADMIN_FAILED',
      hint: '请确认 gitea 容器正在运行并可执行管理命令（可查看 devdock logs gitea），随后重试；若账号已存在，将自动改用 change-password。',
      details: {
        exitCode: errorExitCode(error) ?? null,
        stderr: this.redactAndTrim(errorText(error), 600),
      },
    });
  }

  private directGiteaBaseUrl(): string {
    const bindHost = this.config.gitea.bindHost.trim();
    let host = bindHost;
    if (host === '0.0.0.0') {
      host = '127.0.0.1';
    } else if (host === '::' || host === '[::]') {
      host = '[::1]';
    } else if (host.includes(':') && !host.startsWith('[')) {
      host = `[${host}]`;
    }
    return `http://${host}:${this.config.gitea.webPort}`;
  }

  private async fetchWithTimeout(
    url: string,
    timeoutMs: number,
    init: RequestInit = {},
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    timer.unref?.();
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  private secretValues(): string[] {
    const values: string[] = [];
    const push = (value: string | undefined): void => {
      if (value !== undefined && value.length >= 4) {
        values.push(value);
      }
    };
    const admin = this.config.gitea.admin;
    push(admin?.password);
    push(this.config.runner.registrationToken);
    push(this.cachedRunnerToken);
    push(this.config.server.apiToken);
    if (this.config.gitea.database.type === 'postgres') {
      push(this.config.gitea.database.password);
    }
    if (admin !== undefined) {
      push(Buffer.from(`${admin.username}:${admin.password}`, 'utf8').toString('base64'));
    }
    return values.sort((a, b) => b.length - a.length);
  }

  /** Replace every configured secret in a diagnostic string with `***`. */
  private redact(text: string): string {
    let output = text;
    for (const secret of this.secretValues()) {
      output = output.split(secret).join('***');
    }
    return output;
  }

  private redactAndTrim(text: string, maxLength = 800): string {
    const redacted = this.redact(text).replace(/\s+/g, ' ').trim();
    return redacted.slice(0, maxLength);
  }
}

/** Factory mirroring the constructor, kept for dependency-injection friendly call sites. */
export function createDockerService(options: DockerServiceOptions): DockerService {
  return new DockerService(options);
}
