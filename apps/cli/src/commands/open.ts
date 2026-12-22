import type { DevdockConfig } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { CliError, UsageError } from '../lib/errors.js';
import { isOpenDisabled, openInBrowser } from '../lib/open-url.js';
import { deriveEndpoints } from '../prompts/wizard.js';

export type OpenTarget = 'web';

/** Parse the optional `open [target]` argument: only `web` (default) is supported. */
export function parseOpenTarget(value: string | undefined): OpenTarget {
  const raw = (value ?? 'web').trim().toLowerCase();
  if (raw.length === 0 || raw === 'web') {
    return 'web';
  }
  throw new UsageError(`无效的打开目标：${value ?? ''}（v0.3.0 起仅支持 web）`, {
    hint: '`devdock open` 或 `devdock open web` 打开控制台；Gitea 部署已移除，请用浏览器直接访问你的反向代理路由。',
  });
}

/** Resolve the console URL from config alone (works without a running server). */
export function resolveOpenUrl(config: DevdockConfig): string {
  return deriveEndpoints(config).controlUrl;
}

/**
 * `devdock open [web]`: open the console in the default browser. With
 * DEVDOCK_NO_OPEN=1 the URL is printed to stdout instead (no browser).
 */
export async function runOpen(ctx: CliRuntime, targetArg?: string): Promise<number> {
  parseOpenTarget(targetArg);
  const { config } = loadCliConfig(ctx);
  const url = resolveOpenUrl(config);
  if (isOpenDisabled(ctx.env)) {
    ctx.io.writeOut(`${url}\n`);
    return 0;
  }
  ctx.ui.info(`正在打开控制台：${url}`);
  try {
    if (ctx.deps.open !== undefined) {
      await ctx.deps.open(url, ctx.platform);
    } else {
      await openInBrowser(url, { platform: ctx.platform });
    }
  } catch (error) {
    if (error instanceof CliError) {
      throw error;
    }
    throw new CliError(
      `无法打开浏览器：${error instanceof Error ? error.message : String(error)}`,
      {
        hint: `请手动在浏览器中打开：${url}`,
        cause: error,
      },
    );
  }
  ctx.ui.success(`已请求浏览器打开 ${url}（若未弹出，请手动访问该地址）。`);
  return 0;
}
