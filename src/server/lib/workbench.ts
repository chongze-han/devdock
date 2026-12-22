import type { SciworkConfig } from '@shared/index.js';

/** Header the gateway sets on every built-in workbench request forwarded to the control service. */
export const WORKBENCH_PATH_HEADER = 'x-sciwork-workbench-path';

export const WORKBENCH_TOKEN_REQUIRED_MESSAGE =
  '通过网关访问工作台需要配置 server.apiToken，请运行 node scripts/init-config.mjs 生成或编辑配置；本机仍可直接访问控制台端口';

/** Escape text for safe interpolation into HTML text nodes and quoted attributes. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Return the configured workbench path when the header carries exactly that
 * value (never an arbitrary client string), otherwise `null`. Used for both the
 * HTML `<base>` and docs-link rewriting.
 */
export function resolveWorkbenchBase(
  headerValue: string | string[] | undefined,
  workbenchPath: string,
): string | null {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  return raw === workbenchPath ? workbenchPath : null;
}

/**
 * Insert `<base href="...">` as the first child of `<head>` so a relative-base
 * Vite build (`base: './'`) resolves assets/theme boot correctly whether the
 * SPA is served from `/` (direct control port) or `${workbenchPath}/` (gateway).
 */
export function injectIndexBase(html: string, baseHref: string): string {
  const tag = `<base href="${escapeHtml(baseHref)}">`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (open) => `${open}\n    ${tag}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (open) => `${open}\n<head>${tag}</head>`);
  }
  return `${tag}\n${html}`;
}

/** Base href for an index.html response: `/` direct, `${workbenchPath}/` via gateway. */
export function indexBaseHref(
  headerValue: string | string[] | undefined,
  workbenchPath: string,
): string {
  const base = resolveWorkbenchBase(headerValue, workbenchPath);
  return base === null ? '/' : `${base}/`;
}

/**
 * Prefix in-document links in rendered doc HTML when served through the
 * built-in workbench. Only HTML tags are rewritten, so code blocks / text that
 * merely contain `href="/docs/...` are left untouched; external URLs and
 * anchors are never changed and the stored DB HTML stays untouched.
 */
export function rewriteDocHtmlForBase(html: string, base: string): string {
  const prefix = base.replace(/\/+$/u, '');
  if (prefix === '') {
    return html;
  }
  return html.replace(/<[^>]*>/gu, (tag) =>
    tag
      .replaceAll('href="/docs/', `href="${prefix}/docs/`)
      .replaceAll("href='/docs/", `href='${prefix}/docs/`)
      .replaceAll('src="/api/v1/assets/', `src="${prefix}/api/v1/assets/`)
      .replaceAll("src='/api/v1/assets/", `src='${prefix}/api/v1/assets/`)
      .replaceAll('href="/api/v1/assets/', `href="${prefix}/api/v1/assets/`)
      .replaceAll("href='/api/v1/assets/", `href='${prefix}/api/v1/assets/`),
  );
}

/**
 * Host the gateway uses to reach the control service on loopback. Wildcard
 * binds (`0.0.0.0` / `::`) and `localhost` resolve to the local loopback
 * interface; concrete addresses (LAN IP etc.) are used as configured.
 */
export function controlTargetHost(host: string): string {
  const trimmed = host.trim();
  const lower = trimmed.toLowerCase();
  if (lower === '0.0.0.0' || lower === '::' || lower === '[::]') {
    return '127.0.0.1';
  }
  if (lower === '::1' || lower === '[::1]') {
    return '[::1]';
  }
  if (trimmed.includes(':') && !trimmed.startsWith('[')) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

/** Origin of the control service as reached by the gateway's built-in workbench proxy. */
export function controlOrigin(config: Pick<SciworkConfig, 'server'>): string {
  const scheme = config.server.tls === undefined ? 'http' : 'https';
  return `${scheme}://${controlTargetHost(config.server.host)}:${config.server.port}`;
}

/** True for paths under the control API namespace (`/api` or `/api/...`). */
export function isWorkbenchApiPath(strippedPathname: string): boolean {
  return strippedPathname === '/api' || strippedPathname.startsWith('/api/');
}

/** `/api/v1/health` (and its trailing-slash form) is always reachable without a token. */
export function isWorkbenchHealthPath(strippedPathname: string): boolean {
  return strippedPathname === '/api/v1/health' || strippedPathname === '/api/v1/health/';
}

/**
 * When `server.apiToken` is not configured, the gateway itself blocks every
 * `/sciwork/api/*` request except the health probe. Without this, the control
 * service would see the gateway as a loopback client and allow the API.
 */
export function isWorkbenchApiBlocked(strippedPathname: string): boolean {
  return isWorkbenchApiPath(strippedPathname) && !isWorkbenchHealthPath(strippedPathname);
}

/** Build the control-service target URL after stripping the workbench prefix. */
export function buildWorkbenchTargetUrl(
  config: Pick<SciworkConfig, 'server'>,
  strippedPathname: string,
  search: string,
): string {
  const path = strippedPathname.length > 0 ? strippedPathname : '/';
  return `${controlOrigin(config)}${path}${search}`;
}

/** Extract the `:port` suffix from a Host header (used for host-limited portal links). */
export function hostPortSuffix(hostHeader: string | undefined): string {
  if (hostHeader === undefined) {
    return '';
  }
  const match = /:(\d+)$/u.exec(hostHeader.trim());
  return match?.[0] ?? '';
}
