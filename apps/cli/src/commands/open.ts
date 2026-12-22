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
  throw new UsageError(`无效的打开目标：${value ?? ''}（仅支持 web）`, {
    hint: '`sciwork open` 或 `sciwork open web` 打开网关工作台（默认 http://<host>:<gatewayPort>/devdock/）；Gitea 等服务请手动 `sciwork routes add` 后直接访问对应前缀/域名。',
  });
}

/**
 * Resolve the URL `sciwork open` should open: the gateway workbench
 * (`http://<publicHost(gatewayHost)>[:gatewayPort]<workbenchPath>/`, port 80
 * omitted, 0.0.0.0 → localhost). The local direct console is no longer the
 * default target; it is only shown as a hint.
 */
export function resolveOpenUrl(config: DevdockConfig): string {
  return deriveEndpoints(config).workbenchUrl;
}

/**
 * `sciwork open [web]`: open the gateway workbench in the default browser.
 * With DEVDOCK_NO_OPEN=1 the URL is printed to stdout instead (no browser, no
 * extra stdout lines).
 */
export async function runOpen(ctx: CliRuntime, targetArg?: string): Promise<number> {
  parseOpenTarget(targetArg);
  const { config } = loadCliConfig(ctx);
  const endpoints = deriveEndpoints(config);
  const url = endpoints.workbenchUrl;
  if (isOpenDisabled(ctx.env)) {
    ctx.io.writeOut(`${url}\n`);
    return 0;
  }
  ctx.ui.info(`正在打开网关工作台：${url}`);
  ctx.ui.dim(
    `  本机控制台直连：${endpoints.controlUrl}；根路径 / 为网关导航门户（${endpoints.portalUrl}）。如 Web 要求令牌，请在右上角「API 令牌」填入配置的 server.apiToken（或 DEVDOCK_API_TOKEN）。`,
  );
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
        hint: `请手动在浏览器中打开网关工作台：${url}\n本机控制台直连：${endpoints.controlUrl}`,
        cause: error,
      },
    );
  }
  ctx.ui.success(`已请求浏览器打开网关工作台 ${url}（若未弹出，请手动访问该地址）。`);
  return 0;
}
