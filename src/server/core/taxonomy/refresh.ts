import type BetterSqlite3 from 'better-sqlite3';
import { createRepoTagResolver } from './resolve.js';

export interface RefreshRepoDocsTagsResult {
  scanned: number;
  updated: number;
  autoRegistered: string[];
}

interface DocTagRow {
  id?: unknown;
  raw_tags?: unknown;
  tags?: unknown;
  frontmatter?: unknown;
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // Corrupt JSON: treat as empty.
  }
  return [];
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Re-resolve every indexed document in `repoName` from its preserved
 * `raw_tags` against the current active tag dictionary and update `docs.tags` /
 * `docs.frontmatter.tags` only when they change (FTS triggers follow the
 * updates). Auto-registration is disabled here so refreshes after rename/delete
 * never resurrect stale names; only indexing/sync creates new tags.
 */
export function refreshRepoDocsTags(
  sqlite: BetterSqlite3.Database,
  repoName: string,
  now: number,
): RefreshRepoDocsTagsResult {
  const resolver = createRepoTagResolver(sqlite, repoName, now, { autoRegister: false });
  const rows = sqlite
    .prepare('SELECT id, raw_tags, tags, frontmatter FROM docs WHERE root_name = ? ORDER BY id ASC')
    .all(repoName) as DocTagRow[];
  const update = sqlite.prepare('UPDATE docs SET tags = ?, frontmatter = ? WHERE id = ?');
  let scanned = 0;
  let updated = 0;
  const autoRegistered = new Set<string>();
  sqlite.transaction(() => {
    for (const row of rows) {
      if (typeof row.id !== 'string') {
        continue;
      }
      scanned += 1;
      const currentTags = parseStringArray(row.tags);
      const rawTags = parseStringArray(row.raw_tags);
      const resolved = resolver.resolve(rawTags);
      for (const name of resolved.autoRegistered) {
        autoRegistered.add(name);
      }

      let frontmatter: Record<string, unknown> = {};
      if (typeof row.frontmatter === 'string') {
        try {
          const parsed: unknown = JSON.parse(row.frontmatter);
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            frontmatter = { ...(parsed as Record<string, unknown>) };
          }
        } catch {
          frontmatter = {};
        }
      }
      const currentFmTags = Array.isArray(frontmatter.tags)
        ? frontmatter.tags.filter((item): item is string => typeof item === 'string')
        : [];
      const nextFrontmatter = { ...frontmatter, tags: resolved.tags };
      const tagsChanged = !sameStringArray(currentTags, resolved.tags);
      const frontmatterChanged =
        !sameStringArray(currentFmTags, resolved.tags) ||
        JSON.stringify(frontmatter) !== JSON.stringify(nextFrontmatter);
      if (!tagsChanged && !frontmatterChanged) {
        continue;
      }
      update.run(JSON.stringify(resolved.tags), JSON.stringify(nextFrontmatter), row.id);
      updated += 1;
    }
  })();
  return { scanned, updated, autoRegistered: [...autoRegistered] };
}
