import { posix } from 'node:path';
import { encodeDocId } from '@shared/index.js';
import type { DocUrlContext } from './types.js';

const SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/u;
const MARKDOWN_EXTENSION_PATTERN = /\.(?:md|markdown)$/iu;

type TargetKind = 'doc' | 'asset';

interface ResolvedTarget {
  kind: TargetKind;
  targetId: string;
  suffix: string;
}

/**
 * Only site-relative hrefs are rewritten. Absolute paths, fragments, queries,
 * protocol-relative and scheme URLs are left for the sanitizer to validate.
 */
export function isRelativeUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') {
    return false;
  }
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('?') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\')
  ) {
    return false;
  }
  return !SCHEME_PATTERN.test(trimmed);
}

function splitSuffix(value: string): { path: string; suffix: string } {
  const hashIndex = value.indexOf('#');
  const queryIndex = value.indexOf('?');
  let cut = -1;
  if (hashIndex >= 0 && queryIndex >= 0) {
    cut = Math.min(hashIndex, queryIndex);
  } else if (hashIndex >= 0) {
    cut = hashIndex;
  } else if (queryIndex >= 0) {
    cut = queryIndex;
  }
  if (cut < 0) {
    return { path: value, suffix: '' };
  }
  return { path: value.slice(0, cut), suffix: value.slice(cut) };
}

function resolveRelativeTarget(
  rawHref: string,
  context: DocUrlContext,
  kind: TargetKind,
): ResolvedTarget | 'out-of-root' | null {
  if (!isRelativeUrl(rawHref)) {
    return null;
  }
  const trimmed = rawHref.trim();
  const { path: encodedPath, suffix } = splitSuffix(trimmed);
  if (encodedPath === '') {
    return null;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(encodedPath);
  } catch {
    // A literal '%' that is not a valid escape: keep the raw path.
    decodedPath = encodedPath;
  }
  if (decodedPath.includes('\0')) {
    return 'out-of-root';
  }
  decodedPath = decodedPath.replace(/\\/gu, '/');
  if (decodedPath.startsWith('/')) {
    return 'out-of-root';
  }

  const relDir = posix.dirname(context.relPath.replace(/\\/gu, '/'));
  let joined = posix.normalize(posix.join(relDir === '.' ? '' : relDir, decodedPath));
  if (joined === '.' || joined === './') {
    joined = '';
  }
  if (joined === '..' || joined.startsWith('../') || posix.isAbsolute(joined)) {
    return 'out-of-root';
  }

  const targetId = joined === '' ? context.rootName : `${context.rootName}/${joined}`;
  const resolvedKind: TargetKind =
    kind === 'doc' && MARKDOWN_EXTENSION_PATTERN.test(joined) ? 'doc' : 'asset';
  return { kind: resolvedKind, targetId, suffix };
}

/**
 * Rewrite a relative Markdown link. `.md`/`.markdown` targets become
 * `/docs/<encoded doc id>`, other relative targets become asset URLs. Links
 * that escape the document root collapse to `#` (never a traversal URL).
 */
export function rewriteDocUrl(href: string, input: DocUrlContext): string {
  const resolved = resolveRelativeTarget(href, input, 'doc');
  if (resolved === null) {
    return href;
  }
  if (resolved === 'out-of-root') {
    return '#';
  }
  const base = resolved.kind === 'doc' ? '/docs/' : '/api/v1/assets/';
  return `${base}${encodeDocId(resolved.targetId)}${resolved.suffix}`;
}

/**
 * Rewrite a relative image/resource URL to `/api/v1/assets/<encoded doc id>`.
 * Returns an empty string when the target escapes the root so callers can drop
 * the attribute (or the node).
 */
export function rewriteAssetUrl(src: string, input: DocUrlContext): string {
  const resolved = resolveRelativeTarget(src, input, 'asset');
  if (resolved === null) {
    return src;
  }
  if (resolved === 'out-of-root') {
    return '';
  }
  return `/api/v1/assets/${encodeDocId(resolved.targetId)}${resolved.suffix}`;
}
