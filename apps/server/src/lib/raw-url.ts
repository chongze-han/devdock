export interface RawUrlParts {
  /** Raw (still percent-encoded) pathname, always starting with `/`. */
  pathname: string;
  /** Raw query string including the leading `?`, or an empty string. */
  search: string;
}

/**
 * Split a raw request target without URL normalisation. This is important for
 * the gateway: WHATWG `new URL()` would collapse dot segments and re-encode the
 * path, which changes what the upstream sees and hides traversal attempts.
 */
export function splitRawUrl(rawUrl: string | undefined): RawUrlParts {
  const raw = rawUrl && rawUrl.length > 0 ? rawUrl : '/';
  const queryIndex = raw.indexOf('?');
  if (queryIndex < 0) {
    return { pathname: raw.startsWith('/') ? raw : `/${raw}`, search: '' };
  }
  const pathname = raw.slice(0, queryIndex);
  return {
    pathname: pathname.length > 0 ? pathname : '/',
    search: raw.slice(queryIndex),
  };
}

/**
 * Return the still-raw remainder of the path after `prefix`, or `undefined` when
 * the request path does not live under that prefix. Query strings are removed.
 */
export function extractRawTail(rawUrl: string | undefined, prefix: string): string | undefined {
  const { pathname } = splitRawUrl(rawUrl);
  if (!pathname.startsWith(prefix)) {
    return undefined;
  }
  return pathname.slice(prefix.length);
}
