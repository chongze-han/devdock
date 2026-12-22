import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CliRuntime } from './context.js';

export interface WebBuildState {
  /** True when `index.html` exists and the Web UI can be served. */
  ready: boolean;
  /** True when this call attempted to build the Web app. */
  attempted: boolean;
  /** Short human-readable status used by init output. */
  message: string;
  distDir: string;
}

function isTruthyFlag(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function collectTail(chunks: string[], chunk: string, maxLines = 40): void {
  for (const line of chunk.split(/\r?\n/)) {
    const trimmed = line.trimEnd();
    if (trimmed.length > 0) {
      chunks.push(trimmed);
    }
  }
  if (chunks.length > maxLines) {
    chunks.splice(0, chunks.length - maxLines);
  }
}

/**
 * Make sure the built Web UI exists before `init` starts the server. A clean
 * checkout has no `apps/web/dist`; we run `pnpm --filter @devdock/web build`
 * automatically (skippable via DEVDOCK_SKIP_WEB_BUILD=1). Build failure is
 * reported but does not abort init: the API/gateway still work.
 */
export async function ensureWebAssetsBuilt(
  ctx: CliRuntime,
  repoRoot: string | null,
): Promise<WebBuildState> {
  if (repoRoot === null) {
    return {
      ready: false,
      attempted: false,
      message:
        '未找到仓库根目录，无法检查 Web 静态资源（可稍后运行 pnpm --filter @devdock/web build）。',
      distDir: '',
    };
  }
  const customDist = ctx.env.DEVDOCK_WEB_DIST_DIR?.trim();
  const distDir =
    customDist !== undefined && customDist.length > 0
      ? customDist
      : join(repoRoot, 'apps', 'web', 'dist');
  const indexFile = join(distDir, 'index.html');
  if (existsSync(indexFile)) {
    return { ready: true, attempted: false, message: 'Web 静态资源已就绪。', distDir };
  }
  if (customDist !== undefined && customDist.length > 0) {
    return {
      ready: false,
      attempted: false,
      message: `DEVDOCK_WEB_DIST_DIR 指向的目录缺少 index.html：${customDist}（请先构建 Web，或取消该环境变量以自动构建）。`,
      distDir,
    };
  }
  if (isTruthyFlag(ctx.env.DEVDOCK_SKIP_WEB_BUILD)) {
    return {
      ready: false,
      attempted: false,
      message:
        '已跳过 Web 构建（DEVDOCK_SKIP_WEB_BUILD）；控制台页面可能 404。可手动运行 pnpm --filter @devdock/web build。',
      distDir,
    };
  }
  if (!existsSync(join(repoRoot, 'apps', 'web'))) {
    return {
      ready: false,
      attempted: false,
      message: '未找到 apps/web，跳过 Web 构建；控制台页面可能 404。',
      distDir,
    };
  }

  const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const output: string[] = [];
  const exit = await new Promise<{ code: number | null; error?: Error }>((resolvePromise) => {
    let settled = false;
    const finish = (result: { code: number | null; error?: Error }): void => {
      if (!settled) {
        settled = true;
        resolvePromise(result);
      }
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(pnpmBin, ['--filter', '@devdock/web', 'build'], {
        cwd: repoRoot,
        env: ctx.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      finish({ code: null, error: error instanceof Error ? error : new Error(String(error)) });
      return;
    }
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => collectTail(output, chunk));
    child.stderr?.on('data', (chunk: string) => collectTail(output, chunk));
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      finish({ code: null, error: new Error('构建超时（180s）') });
    }, 180_000);
    timer.unref?.();
    child.once('error', (error) => {
      clearTimeout(timer);
      finish({ code: null, error });
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      finish({ code });
    });
  });

  if (exit.code === 0 && existsSync(indexFile)) {
    return { ready: true, attempted: true, message: 'Web 界面已构建（apps/web/dist）。', distDir };
  }
  const detail = exit.error !== undefined ? exit.error.message : `退出码 ${exit.code ?? '未知'}`;
  const tail = output.slice(-8).join('\n');
  return {
    ready: existsSync(indexFile),
    attempted: true,
    message: `Web 界面构建失败（${detail}）。API 与网关仍可用，但控制台页面可能 404；请手动运行 pnpm --filter @devdock/web build${tail.length > 0 ? `\n最近输出:\n${tail}` : ''}`,
    distDir,
  };
}
