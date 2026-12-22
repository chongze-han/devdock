import { FTS_MIN_MATCH_LENGTH } from '@shared/index.js';

export type SearchMode = 'fts' | 'like' | 'empty';

export interface SearchAnalysis {
  /** Whitespace-collapsed, trimmed query text used for matching/highlighting. */
  query: string;
  tokens: string[];
  mode: SearchMode;
  /** Safe FTS5 MATCH expression (only set in `fts` mode). */
  ftsQuery: string | null;
}

// C0 controls (except tab/newline/CR which are treated as whitespace) and DEL
// are replaced by spaces. Besides keeping SQLite text tidy this prevents
// document text from colliding with the snippet markers (\u0001 / \u0002).
// eslint-disable-next-line no-control-regex -- intentionally matching C0 control characters
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu;

/** Quote a token as an FTS5 string literal: `"` becomes `""`. */
export function quoteFtsToken(token: string): string {
  return `"${token.replace(/"/gu, '""')}"`;
}

/** Escape a literal fragment for use inside a SQL LIKE pattern with ESCAPE '\'. */
export function escapeLikeToken(token: string): string {
  return token.replace(/\\/gu, '\\\\').replace(/%/gu, '\\%').replace(/_/gu, '\\_');
}

/** Build a `%token%` LIKE pattern with `%`, `_` and `\` escaped. */
export function buildLikePattern(token: string): string {
  return `%${escapeLikeToken(token)}%`;
}

/**
 * Decide between FTS5 trigram and the LIKE fallback. FTS is used only when
 * every whitespace-separated token has at least `FTS_MIN_MATCH_LENGTH` Unicode
 * code points; otherwise the whole query falls back to LIKE.
 */
export function analyzeSearchQuery(raw: string): SearchAnalysis {
  const normalized = raw.replace(CONTROL_CHARS, ' ').replace(/\s+/gu, ' ').trim();
  if (normalized === '') {
    return { query: '', tokens: [], mode: 'empty', ftsQuery: null };
  }
  const tokens = normalized.split(' ').filter((token) => token !== '');
  const allLongEnough = tokens.every((token) => Array.from(token).length >= FTS_MIN_MATCH_LENGTH);
  if (!allLongEnough) {
    return { query: normalized, tokens, mode: 'like', ftsQuery: null };
  }
  return {
    query: normalized,
    tokens,
    mode: 'fts',
    ftsQuery: tokens.map((token) => quoteFtsToken(token)).join(' '),
  };
}
