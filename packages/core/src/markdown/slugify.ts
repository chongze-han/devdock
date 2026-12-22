const MAX_SLUG_LENGTH = 200;
const FALLBACK_SLUG = 'section';

/**
 * Unicode friendly heading slug: keeps letters/numbers (including CJK),
 * combining marks and underscores, folds everything else into single dashes.
 * Always returns a non-empty, URL-safe slug.
 */
export function slugifyHeading(text: string): string {
  const lower = text.normalize('NFKC').trim().toLowerCase();
  let out = '';
  let pendingSeparator = false;
  for (const ch of lower) {
    if (/[\p{L}\p{N}\p{M}]/u.test(ch) || ch === '_') {
      if (pendingSeparator && out.length > 0) {
        out += '-';
      }
      pendingSeparator = false;
      out += ch;
    } else {
      pendingSeparator = true;
    }
  }
  let slug = out.replace(/-+$/u, '');
  const chars = Array.from(slug);
  if (chars.length > MAX_SLUG_LENGTH) {
    slug = chars.slice(0, MAX_SLUG_LENGTH).join('').replace(/-+$/u, '');
  }
  return slug === '' ? FALLBACK_SLUG : slug;
}
