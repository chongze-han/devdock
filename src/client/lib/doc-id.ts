/**
 * Document id helpers.
 *
 * These mirror `encodeDocId` / `decodeDocId` / `docDirectoryFromId` from
 * `@shared/index.js` (the exact same rules the server uses when rewriting
 * Markdown links), but are implemented locally so the SPA bundle does not pull
 * in the shared barrel and its zod schema dependencies. The parity test in
 * `tests/shared-parity.test.ts` keeps both implementations in lockstep.
 */

export const DOC_ROUTE_PREFIX = '/docs/';

export const DOC_ID_MAX_LENGTH = 1024;

/** Encode a public doc id (`rootName/relative/path.md`) segment by segment. */
export function encodeDocId(id: string): string {
  return id
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** Decode an already percent-encoded doc id. Throws `URIError` on malformed escapes. */
export function decodeDocId(encoded: string): string {
  return encoded
    .split('/')
    .map((segment) => decodeURIComponent(segment))
    .join('/');
}

/** Directory part of a public doc id (`sample/research` for `sample/research/a.md`). */
export function docDirectoryFromId(id: string): string {
  const index = id.lastIndexOf('/');
  return index <= 0 ? id : id.slice(0, index);
}

/**
 * Build the in-app URL for a document id. Each `/` separated segment is
 * percent-encoded with the same rule as the server (`encodeDocId`).
 */
export function docPath(docId: string): string {
  return `${DOC_ROUTE_PREFIX}${encodeDocId(docId)}`;
}

/** API path (relative to `/api/v1`) for fetching one document. */
export function docApiPath(docId: string): string {
  return `/docs/${encodeDocId(docId)}`;
}

/** Mirror of the shared `docIdSchema` rules for client-side link validation. */
export function isValidDocId(docId: string): boolean {
  if (docId.length < 3 || docId.length > DOC_ID_MAX_LENGTH) {
    return false;
  }
  if (
    docId.startsWith('/') ||
    docId.endsWith('/') ||
    docId.includes('\\') ||
    docId.includes('\0')
  ) {
    return false;
  }
  const segments = docId.split('/');
  return (
    segments.length >= 2 &&
    segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  );
}

/**
 * Extract a canonical (decoded) document id from a raw router pathname such as
 * `/docs/sample/%E7%A0%94%E7%A9%B6/%E7%AC%94%E8%AE%B0.md`.
 *
 * Segments are decoded individually so that an encoded slash (`%2F`) inside a
 * segment can never smuggle an extra path segment past validation. Returns
 * `null` for malformed, unsafe or incomplete ids.
 */
export function docIdFromPathname(
  pathname: string,
  prefix: string = DOC_ROUTE_PREFIX,
): string | null {
  if (!pathname.startsWith(prefix)) {
    return null;
  }
  const rawRest = pathname.slice(prefix.length);
  if (!rawRest || rawRest.endsWith('/')) {
    return null;
  }
  const rawSegments = rawRest.split('/');
  const decodedSegments: string[] = [];
  for (const rawSegment of rawSegments) {
    if (!rawSegment) {
      return null;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    if (
      decoded === '' ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0')
    ) {
      return null;
    }
    decodedSegments.push(decoded);
  }
  const docId = decodedSegments.join('/');
  return isValidDocId(docId) ? docId : null;
}
