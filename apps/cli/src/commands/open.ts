import type { DevdockConfig } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { loadCliConfig } from '../lib/config.js';
import { CliError, UsageError } from '../lib/errors.js';
import { isOpenDisabled, openInBrowser } from '../lib/open-url.js';
import { deriveEndpoints } from '../prompts/wizard.js';

export type OpenTarget = 'web' | 'gitea';

/** Parse the optional `open [target]` argument (web default, or gitea). */
export function parseOpenTarget(value: string | undefined): OpenTarget {
  const raw = (value ?? 'web').trim().toLowerCase();
  if (raw.length === 0 || raw === 'web') {
    return 'web';
  }
  if (raw === 'gitea') {
    return 'gitea';
  }
  throw new UsageError(`无效的打开目标：${value ?? ''}`, {
    hint: '可选：web（默认，控制台）、gitea（Gitea 页面）。例如 `devdock open` 或 `devdock open gitea`。',
  });
}

/** Resolve the URL for an open target from config alone (works without a running server). */
export function resolveOpenUrl(config: DevdockConfig, target: OpenTarget): string {
  const endpoints = deriveEndpoints(config);
  if (target === 'web') {
    return endpoints.controlUrl;
  }
  if (!config.gitea.deploy) {
    throw new CliError('当前配置未部署 Gitea（gitea.deploy=false），无法打开 Gitea。', {
      hint: '运行 `devdock init` 并启用 Gitea 后重试；控制台可用 `devdock open`。',
    });
  }
  if (endpoints.giteaUrl === null) {
    throw new CliError('当前配置没有可用的 Gitea 地址。', {
      hint: '检查配置中的 gitea.deploy / gitea.exposure；或重新运行 `devdock init`。',
    });
  }
  return endpoints.giteaUrl;
}

/**
 * `devdock open [web|gitea]`: open the console or Gitea in the default browser.
 * With DEVDOCK_NO_OPEN=1 the URL is printed to stdout instead (no browser).
 */
export async function runOpen(ctx: CliRuntime, targetArg?: string): Promise<number> {
  const target = parseOpenTarget(targetArg);
  const { config } = loadCliConfig(ctx);
  const url = resolveOpenUrl(config, target);
  if (isOpenDisabled(ctx.env)) {
    ctx.io.writeOut(`${url}\n`);
    return 0;
  }
  ctx.ui.info(`正在打开${target === 'web' ? '控制台' : ' Gitea'}：${url}`);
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
