import { DockerError, isAppError } from '@devdock/core/errors';

export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;
export const EXIT_CANCELLED = 130;

export interface CliErrorOptions {
  exitCode?: number;
  hint?: string;
  cause?: unknown;
}

/** An expected, user-facing CLI failure (never a stack trace unless debugging). */
export class CliError extends Error {
  readonly exitCode: number;
  readonly hint: string | undefined;

  constructor(message: string, options: CliErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.exitCode = options.exitCode ?? EXIT_FAILURE;
    this.hint = options.hint;
  }
}

/** Bad flags/arguments supplied by the user: exit code 2. */
export class UsageError extends CliError {
  constructor(message: string, options: Omit<CliErrorOptions, 'exitCode'> = {}) {
    super(message, { ...options, exitCode: EXIT_USAGE });
  }
}

/** User aborted an interactive wizard (Ctrl+C / Esc): exit code 130. */
export class CancelledError extends CliError {
  constructor(message = '操作已取消。') {
    super(message, { exitCode: EXIT_CANCELLED });
  }
}

/** Exit with the given code without printing anything else. */
export class SilentExit extends CliError {
  constructor(exitCode: number) {
    super('', { exitCode });
  }
}

export interface ErrorDescription {
  message: string;
  hint?: string;
  code?: string;
  stack?: string;
}

const CODE_HINTS: Readonly<Record<string, string>> = {
  CONFIG_NOT_FOUND:
    '尚未初始化：运行 `devdock init`（或 `devdock init --yes`）生成配置，或通过 `--config <path>` / `DEVDOCK_CONFIG` 指定配置文件。',
  CONFIG_INVALID:
    '配置校验失败：请修正配置文件，或重新运行 `devdock init --yes`（会重新生成配置）。',
  UPSTREAM_NOT_ALLOWED:
    'SSRF 防护拒绝：upstream 仅允许回环/私有网段、localhost 或 security.allowedUpstreamHosts 白名单中的主机。',
  NO_ROUTE: '网关没有匹配的路由：运行 `devdock routes list` 检查 host/prefix，或添加路由后重试。',
  NO_HEALTHY_UPSTREAM:
    '所有 upstream 均不健康：运行 `devdock routes list` 查看健康状态，或检查上游服务是否启动。',
  DOCKER_NOT_INSTALLED:
    '请安装 Docker Engine 或 Docker Desktop（WSL 中启用 Docker Desktop 集成），然后重新运行。',
  DOCKER_DAEMON_NOT_RUNNING:
    '请启动 Docker daemon（如 `sudo systemctl start docker`，或启动 Docker Desktop），然后重新运行。',
  DOCKER_PERMISSION_DENIED:
    '当前用户无权访问 Docker socket：把用户加入 docker 组（`sudo usermod -aG docker "$USER"`）后重新登录，或调整 socket 权限；也可用 sudo 运行。',
  DOCKER_COMPOSE_MISSING:
    '请安装 Docker Compose v2 插件（用 `docker compose version` 验证），然后重新运行。',
  DOCKER_PORT_CONFLICT:
    '端口被占用：释放端口或修改配置端口后重试（`devdock init --yes` 会自动选择空闲端口）。',
  DOCKER_ERROR:
    'Docker 操作失败：运行 `devdock status` 查看环境与容器状态，`devdock logs gitea` 查看日志。',
  VALIDATION_ERROR: '请检查输入参数后重试。',
};

function hintFromDetails(details: unknown): string | undefined {
  if (typeof details !== 'object' || details === null) {
    return undefined;
  }
  const hint = (details as { hint?: unknown }).hint;
  return typeof hint === 'string' && hint.trim().length > 0 ? hint : undefined;
}

function stackOf(error: unknown): string | undefined {
  if (error instanceof Error && typeof error.stack === 'string') {
    return error.stack;
  }
  return undefined;
}

/**
 * Turn any thrown value into a concise Chinese description. Stacks are only
 * attached when `DEVDOCK_DEBUG=1` (the caller passes `debug`).
 */
export function describeError(error: unknown, options: { debug?: boolean } = {}): ErrorDescription {
  const debug = options.debug === true;
  if (error instanceof CliError) {
    return {
      message: error.message.length > 0 ? error.message : '操作失败',
      ...(error.hint ? { hint: error.hint } : {}),
      ...(debug ? { stack: stackOf(error) } : {}),
    };
  }
  if (isAppError(error)) {
    const hint =
      (error instanceof DockerError ? error.hint : undefined) ?? hintFromDetails(error.details);
    const message = error.message.trim().length > 0 ? error.message : '操作失败';
    return {
      message,
      ...(hint !== undefined
        ? { hint }
        : CODE_HINTS[error.code] !== undefined
          ? { hint: CODE_HINTS[error.code] }
          : {}),
      code: error.code,
      ...(debug ? { stack: stackOf(error) } : {}),
    };
  }
  if (error instanceof Error) {
    const codeValue = (error as unknown as { code?: unknown }).code;
    const code = typeof codeValue === 'string' ? codeValue : undefined;
    const hint =
      code === 'EACCES' || code === 'EPERM'
        ? '权限不足：请检查文件/目录权限后重试。'
        : code === 'ENOENT'
          ? '找不到所需的文件或命令：请检查路径是否正确、依赖是否已安装。'
          : code === 'ECONNREFUSED'
            ? '无法连接到目标服务：请确认服务已启动、端口正确。'
            : code === 'ETIMEDOUT'
              ? '连接超时：请检查网络/代理或目标服务状态。'
              : undefined;
    return {
      message: error.message.trim().length > 0 ? error.message : '操作失败',
      ...(hint !== undefined ? { hint } : {}),
      ...(code !== undefined ? { code } : {}),
      ...(debug ? { stack: stackOf(error) } : {}),
    };
  }
  return {
    message: typeof error === 'string' && error.trim().length > 0 ? error : '发生未知错误。',
    ...(debug ? {} : { hint: '如需排查，请设置 DEVDOCK_DEBUG=1 后重试以查看详细堆栈。' }),
  };
}

/** True when an error is a plain `CliError` whose message has already been shown. */
export function isSilentError(error: unknown): error is SilentExit {
  return error instanceof SilentExit;
}
