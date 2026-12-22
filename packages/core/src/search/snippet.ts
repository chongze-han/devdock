export const FTS_MARK_START = '\u0001';
export const FTS_MARK_END = '\u0002';
export const FTS_SNIPPET_ELLIPSIS = '…';
export const DEFAULT_TEXT_SNIPPET_LENGTH = 180;

// eslint-disable-next-line no-control-regex -- intentionally matching C0 control characters
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function buildTokenPattern(tokens: readonly string[]): RegExp | null {
  const unique = [...new Set(tokens.filter((token) => token !== ''))].sort(
    (a, b) => b.length - a.length,
  );
  if (unique.length === 0) {
    return null;
  }
  try {
    return new RegExp(unique.map((token) => escapeRegExp(token)).join('|'), 'gi');
  } catch {
    return null;
  }
}

/**
 * Escape `raw` as HTML, wrapping every occurrence of any token in `<mark>`.
 * Text is escaped before the tags are inserted, so content can never inject
 * markup; only `<mark>`/`</mark>` are produced.
 */
export function highlightText(raw: string, tokens: readonly string[]): string {
  const pattern = buildTokenPattern(tokens);
  if (pattern === null) {
    return escapeHtml(raw);
  }
  let out = '';
  let lastIndex = 0;
  let match = pattern.exec(raw);
  while (match !== null) {
    const matched = match[0];
    if (matched === '') {
      pattern.lastIndex += 1;
      match = pattern.exec(raw);
      continue;
    }
    const start = match.index;
    out += escapeHtml(raw.slice(lastIndex, start));
    out += `<mark>${escapeHtml(matched)}</mark>`;
    lastIndex = start + matched.length;
    match = pattern.exec(raw);
  }
  out += escapeHtml(raw.slice(lastIndex));
  return out;
}

function safeWindowStart(text: string, start: number): number {
  if (start <= 0) {
    return 0;
  }
  const code = text.charCodeAt(start);
  // Don't start in the middle of a surrogate pair.
  return code >= 0xdc00 && code <= 0xdfff ? start + 1 : start;
}

function safeWindowEnd(text: string, end: number): number {
  if (end >= text.length) {
    return text.length;
  }
  const code = text.charCodeAt(end - 1);
  return code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}

/**
 * Build a plain-text snippet (HTML-escaped, tokens wrapped in `<mark>`) around
 * the first token occurrence. Used for LIKE results and as the fallback when
 * an FTS hit is in the title/tags/path rather than the body.
 */
export function buildTextSnippet(
  text: string,
  tokens: readonly string[],
  maxLength: number = DEFAULT_TEXT_SNIPPET_LENGTH,
): string {
  const cleaned = text.replace(CONTROL_CHARS, ' ').replace(/\s+/gu, ' ').trim();
  if (cleaned === '') {
    return '';
  }
  const pattern = buildTokenPattern(tokens);
  let firstIndex = -1;
  let firstLength = 0;
  if (pattern !== null) {
    const match = pattern.exec(cleaned);
    if (match !== null && match[0] !== '') {
      firstIndex = match.index;
      firstLength = match[0].length;
    }
  }

  let start = 0;
  if (firstIndex > 48) {
    start = firstIndex - 40;
  }
  start = safeWindowStart(cleaned, start);
  let end = start + Math.max(1, maxLength);
  if (firstIndex >= 0) {
    end = Math.max(end, firstIndex + firstLength + 16);
  }
  end = Math.min(cleaned.length, safeWindowEnd(cleaned, Math.min(cleaned.length, end)));
  if (end <= start) {
    end = Math.min(cleaned.length, start + 1);
  }
  const windowText = cleaned.slice(start, end);
  const highlighted = highlightText(windowText, tokens);
  const prefix = start > 0 ? FTS_SNIPPET_ELLIPSIS : '';
  const suffix = end < cleaned.length ? FTS_SNIPPET_ELLIPSIS : '';
  return `${prefix}${highlighted}${suffix}`;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/**
 * Convert an FTS5 snippet (text with \u0001/\u0002 markers) into safe HTML:
 * escape everything first, then swap the control markers for `<mark>` tags.
 * Falls back to a JS-built/highlighted body snippet when no markers exist
 * (e.g. a hit in title/tags/path only) or the markers are malformed.
 */
export function sanitizeFtsSnippet(
  rawSnippet: string | null | undefined,
  tokens: readonly string[],
  bodyText: string,
): string {
  if (rawSnippet === null || rawSnippet === undefined || rawSnippet === '') {
    return buildTextSnippet(bodyText, tokens);
  }
  const cleaned = rawSnippet.replace(CONTROL_CHARS, (ch) =>
    ch === FTS_MARK_START || ch === FTS_MARK_END ? ch : ' ',
  );
  const starts = countOccurrences(cleaned, FTS_MARK_START);
  const ends = countOccurrences(cleaned, FTS_MARK_END);
  if (starts === 0 || starts !== ends) {
    return buildTextSnippet(bodyText, tokens);
  }
  return escapeHtml(cleaned)
    .split(FTS_MARK_START)
    .join('<mark>')
    .split(FTS_MARK_END)
    .join('</mark>');
}

/** Count token occurrences across a set of raw fields (used for LIKE scores). */
export function countTokenHits(fields: readonly string[], tokens: readonly string[]): number {
  let hits = 0;
  for (const token of tokens) {
    const needle = token.toLowerCase();
    if (needle === '') {
      continue;
    }
    for (const field of fields) {
      hits += countOccurrences(field.toLowerCase(), needle);
    }
  }
  return hits;
}
