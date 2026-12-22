import { spawn } from 'node:child_process';
import { CliError } from './errors.js';

export interface OpenCommand {
  command: string;
  args: string[];
}

/** Return the platform opener command for a URL, or null on unsupported platforms. */
export function resolveOpenCommand(url: string, platform: NodeJS.Platform): OpenCommand | null {
  switch (platform) {
    case 'win32':
      return { command: 'cmd', args: ['/c', 'start', '', url] };
    case 'darwin':
      return { command: 'open', args: [url] };
    case 'linux':
      return { command: 'xdg-open', args: [url] };
    default:
      return null;
  }
}

/** DEVDOCK_NO_OPEN=1 (or true) prints the URL instead of launching a browser. */
export function isOpenDisabled(env: NodeJS.ProcessEnv): boolean {
  const raw = env.DEVDOCK_NO_OPEN?.trim().toLowerCase();
  return raw !== undefined && raw.length > 0 && raw !== '0' && raw !== 'false';
}

export interface OpenerChild {
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'exit', listener: (code: number | null) => void): unknown;
  unref?(): void;
}

export type OpenerSpawn = (command: string, args: string[]) => OpenerChild;

export interface OpenInBrowserOptions {
  platform?: NodeJS.Platform;
  spawn?: OpenerSpawn;
  /** How long to wait for the opener to exit before assuming success (default 1500ms). */
  timeoutMs?: number;
}

function defaultSpawn(command: string, args: string[]): OpenerChild {
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return child;
}

/**
 * Open a URL with the platform's default browser. Rejects with an actionable
 * CliError when the opener is missing or exits non-zero so `devdock open` can
 * print a manual fallback.
 */
export async function openInBrowser(
  url: string,
  options: OpenInBrowserOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const opener = resolveOpenCommand(url, platform);
  if (opener === null) {
    throw new CliError(`当前平台（${platform}）不支持自动打开浏览器。`, {
      hint: `请手动在浏览器中打开：${url}`,
    });
  }
  const spawnImpl = options.spawn ?? defaultSpawn;
  await new Promise<void>((resolvePromise, rejectPromise) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined = undefined;
    const finish = (error?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (error !== undefined) {
        rejectPromise(error);
      } else {
        resolvePromise();
      }
    };
    let child: OpenerChild;
    try {
      child = spawnImpl(opener.command, opener.args);
    } catch (error) {
      finish(
        new CliError(
          `无法调用系统打开命令（${opener.command}）：${error instanceof Error ? error.message : String(error)}`,
          {
            hint: `请手动在浏览器中打开：${url}（Linux 可安装 xdg-utils 后重试）`,
            cause: error,
          },
        ),
      );
      return;
    }
    child.on('error', (error) => {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      finish(
        new CliError(
          missing
            ? `未找到系统打开命令 ${opener.command}，无法自动打开浏览器。`
            : `调用 ${opener.command} 失败：${error.message}`,
          {
            hint: `请手动在浏览器中打开：${url}${platform === 'linux' ? '（可安装 xdg-utils 后重试）' : ''}`,
            cause: error,
          },
        ),
      );
    });
    child.on('exit', (code) => {
      if (code !== null && code !== 0) {
        finish(
          new CliError(`系统打开命令 ${opener.command} 失败（退出码 ${code}）。`, {
            hint: `请手动在浏览器中打开：${url}`,
          }),
        );
      } else {
        finish();
      }
    });
    timer = setTimeout(() => {
      finish();
    }, options.timeoutMs ?? 1500);
  });
}
