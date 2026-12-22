/**
 * Runtime base-path helpers.
 *
 * The same built bundle is served both at the control API root (`/`) and
 * behind the gateway under a configurable single-segment prefix (default
 * `/sciwork/`, e.g. `/console/`). The server injects `<base href="/sciwork/">`
 * (or `<base href="/">` for a direct connection) into index.html, so the Web
 * app reads the base from the DOM at call time instead of baking it at build
 * time.
 *
 * Base rules:
 * - only a single safe path segment is accepted (`/sciwork`); anything else
 *   (multi-segment paths, `..`, encoded slashes, spaces, ...) falls back to ''
 * - values are returned without a trailing slash: '' (root) or '/sciwork'
 * - reading is not cached, so tests/runtime can swap the `<base>` element
 */

const SAFE_BASE_SEGMENT = /^[A-Za-z0-9._~-]+$/;

function normalizeBaseHref(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  let pathname: string;
  try {
    // URL also handles absolute (`https://host/sciwork/`) and relative
    // (`sciwork/`) base hrefs; the origin is irrelevant for the path prefix.
    pathname = new URL(trimmed, 'http://localhost/').pathname;
  } catch {
    return null;
  }
  const withoutTrailingSlashes = pathname.replace(/\/+$/, '');
  if (!withoutTrailingSlashes) {
    return '';
  }
  if (!withoutTrailingSlashes.startsWith('/')) {
    return null;
  }
  const segments = withoutTrailingSlashes.slice(1).split('/');
  if (segments.length !== 1) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(segments[0] ?? '');
  } catch {
    return null;
  }
  if (!decoded || decoded === '.' || decoded === '..' || !SAFE_BASE_SEGMENT.test(decoded)) {
    return null;
  }
  return `/${decoded}`;
}

function basePathFromDocument(doc: Document): string {
  const baseElement = doc.querySelector('base');
  const baseHref = baseElement?.getAttribute('href');
  if (baseHref !== null && baseHref !== undefined) {
    const normalized = normalizeBaseHref(baseHref);
    if (normalized !== null) {
      return normalized;
    }
    // An invalid explicit <base> is a hard fallback to the root; never derive
    // an unexpected prefix from the current page URL.
    return '';
  }
  // No <base> tag: only an actual directory-style document URL (`/sciwork/`)
  // may act as the base. A deep route such as `/sciwork/repos/foo` or `/routes`
  // must not be mistaken for a prefix; the server always injects <base> when a
  // prefix is in use.
  try {
    const pathname = new URL(doc.baseURI).pathname;
    if (pathname === '/') {
      return '';
    }
    if (!pathname.endsWith('/')) {
      return '';
    }
    return normalizeBaseHref(pathname) ?? '';
  } catch {
    return '';
  }
}

/** Read the normalized runtime base path: `''` (root) or `'/sciwork'`. */
export function getBasePath(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): string {
  if (!doc) {
    return '';
  }
  try {
    return basePathFromDocument(doc);
  } catch {
    return '';
  }
}

/**
 * Prefix a same-origin path with the runtime base. Absolute URLs, protocol-
 * relative URLs, hash/query-only strings and paths that already start with the
 * base are returned unchanged. `withBasePath('/')` yields `/sciwork/`.
 */
export function withBasePath(path: string): string {
  const base = getBasePath();
  if (!base) {
    return path;
  }
  if (!path) {
    return `${base}/`;
  }
  if (
    path.startsWith('#') ||
    path.startsWith('?') ||
    path.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(path)
  ) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (normalized === base || normalized.startsWith(`${base}/`)) {
    return normalized;
  }
  return `${base}${normalized}`;
}

/**
 * Remove the runtime base prefix from a pathname (or pathname + search/hash).
 * Root-form paths pass through untouched. `/sciwork` maps to `/`, and
 * `/sciwork/docs/x?q=1#h` maps to `/docs/x?q=1#h`.
 */
export function stripBasePath(pathname: string): string {
  const base = getBasePath();
  if (!base) {
    return pathname;
  }
  if (pathname === base) {
    return '/';
  }
  if (pathname.startsWith(`${base}/`)) {
    return pathname.slice(base.length);
  }
  if (pathname.startsWith(`${base}?`) || pathname.startsWith(`${base}#`)) {
    return `/${pathname.slice(base.length)}`;
  }
  return pathname;
}
