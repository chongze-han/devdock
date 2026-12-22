import { BadRequestError } from '../errors/index.js';

const MAX_DECODE_PASSES = 4;

function invalidPath(reason: string): never {
  throw new BadRequestError('请求路径包含非法片段', {
    code: 'INVALID_PATH',
    details: { reason },
  });
}

/** Check one (possibly decoded) representation of a path for traversal forms. */
function assertSafePathForm(path: string): void {
  if (path.includes('\0')) {
    invalidPath('nul-byte');
  }
  if (path.includes('\\')) {
    invalidPath('backslash');
  }
  for (const segment of path.split('/')) {
    if (segment === '.' || segment === '..') {
      invalidPath('dot-segment');
    }
  }
}

/**
 * Validate a raw request path: must be absolute, and neither the raw form nor
 * any percent-decoded form may contain `.`/`..` segments, backslashes or NUL
 * bytes. Repeated encoding (`%252e%252e`, ...) is peeled up to four layers.
 * Invalid percent escapes stop decoding (a lone `%` is a literal character).
 */
export function validateRequestPath(rawPath: string): void {
  if (!rawPath.startsWith('/')) {
    invalidPath('not-absolute');
  }
  let current = rawPath;
  assertSafePathForm(current);
  for (let pass = 0; pass < MAX_DECODE_PASSES && current.includes('%'); pass += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      break;
    }
    if (decoded === current) {
      break;
    }
    current = decoded;
    assertSafePathForm(current);
  }
}

export interface RequestTarget {
  pathname: string;
  search: string;
}

function normalizeSearch(search: string): string {
  if (search.length === 0) {
    return '';
  }
  if (search.startsWith('?')) {
    return search;
  }
  if (search.startsWith('&')) {
    return `?${search.slice(1)}`;
  }
  return `?${search}`;
}

/**
 * Split an incoming path/query into a validated pathname and a raw query
 * string. A `?query` embedded in `rawPath` is supported for callers that did
 * not split the URL; an explicit `rawSearch` always wins.
 */
export function splitRequestTarget(rawPath: string, rawSearch?: string): RequestTarget {
  let pathname = rawPath;
  let embeddedSearch = '';
  const question = rawPath.indexOf('?');
  if (question >= 0) {
    pathname = rawPath.slice(0, question);
    embeddedSearch = rawPath.slice(question);
  }
  validateRequestPath(pathname);
  const search = rawSearch === undefined ? embeddedSearch : normalizeSearch(rawSearch);
  return { pathname, search };
}
