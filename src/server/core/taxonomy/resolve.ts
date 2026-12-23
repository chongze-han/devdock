import { LIMITS, normalizeTaxonomySlug, taxonomyNameSchema } from '@shared/index.js';
import type BetterSqlite3 from 'better-sqlite3';
import { recordTaxonomyEvent } from './events.js';
import { createTaxonomyId } from './ids.js';
import { listTagRecords, type RepoTagRecord } from './records.js';

export interface ResolveDocTagsOptions {
  /**
   * Override the repository's `auto_register_tags` flag. `refreshRepoDocsTags`
   * uses `false` so a renamed/deleted tag definition is not immediately
   * recreated from stale raw tags during a taxonomy refresh.
   */
  autoRegister?: boolean;
}

export interface ResolveDocTagsResult {
  /** Defined display names resolved from the repository's active tag dictionary. */
  tags: string[];
  /** Raw tags that are undefined, tombstoned, invalid, or over the tag limit. */
  ignored: string[];
  /** Display names newly registered by this call (only when auto-register is on). */
  autoRegistered: string[];
}

export interface RepoTagResolver {
  resolve(rawTags: readonly string[]): ResolveDocTagsResult;
}

function readAutoRegister(sqlite: BetterSqlite3.Database, repoName: string): boolean {
  const row = sqlite
    .prepare('SELECT auto_register_tags AS auto FROM doc_repos WHERE name = ?')
    .get(repoName) as { auto?: unknown } | undefined;
  if (row === undefined) {
    return false;
  }
  return Number(row.auto) !== 0;
}

/**
 * Create a resolver bound to one repository's tag dictionary. The resolver
 * caches existing definitions and newly auto-registered tags so a full index or
 * refresh pass does not re-query per document.
 */
export function createRepoTagResolver(
  sqlite: BetterSqlite3.Database,
  repoName: string,
  now: number,
  options: ResolveDocTagsOptions = {},
): RepoTagResolver {
  const autoRegister =
    options.autoRegister !== undefined ? options.autoRegister : readAutoRegister(sqlite, repoName);
  const timestamp = Math.max(0, Math.trunc(now));
  const bySlug = new Map<string, RepoTagRecord>();
  let activeCount = 0;
  for (const record of listTagRecords(sqlite, repoName, true)) {
    bySlug.set(record.slug, record);
    if (record.deletedAt === null) {
      activeCount += 1;
    }
  }

  const insertTag = sqlite.prepare(
    `INSERT INTO repo_tags
      (id, repo_name, slug, name, color, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)`,
  );

  return {
    resolve(rawTags: readonly string[]): ResolveDocTagsResult {
      const tags: string[] = [];
      const ignored: string[] = [];
      const autoRegistered: string[] = [];
      const seenSlugs = new Set<string>();
      const resolvedNames = new Set<string>();
      const ignoredRaw = new Set<string>();

      const ignore = (raw: string): void => {
        if (!ignoredRaw.has(raw)) {
          ignoredRaw.add(raw);
          ignored.push(raw);
        }
      };

      for (const rawTag of rawTags) {
        if (typeof rawTag !== 'string') {
          continue;
        }
        const raw = rawTag.trim();
        if (raw === '') {
          continue;
        }
        const slug = normalizeTaxonomySlug(raw);
        if (slug === '' || seenSlugs.has(slug)) {
          continue;
        }
        seenSlugs.add(slug);
        const existing = bySlug.get(slug);
        if (existing !== undefined) {
          if (existing.deletedAt !== null) {
            ignore(raw);
            continue;
          }
          const key = existing.name.toLowerCase();
          if (!resolvedNames.has(key)) {
            resolvedNames.add(key);
            tags.push(existing.name);
          }
          continue;
        }
        if (
          !autoRegister ||
          activeCount >= LIMITS.repoTagsMax ||
          !taxonomyNameSchema.safeParse(raw).success
        ) {
          ignore(raw);
          continue;
        }
        const id = createTaxonomyId('repo-tag');
        insertTag.run(id, repoName, slug, raw, timestamp, timestamp);
        const record: RepoTagRecord = {
          id,
          repoName,
          slug,
          name: raw,
          color: null,
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null,
        };
        bySlug.set(slug, record);
        activeCount += 1;
        recordTaxonomyEvent(sqlite, {
          repoName,
          entityType: 'repo_tag',
          entityId: id,
          action: 'repo_tag_auto_registered',
          summary: `自动登记标签：${raw}`,
          details: { name: raw, slug, repoId: repoName },
          createdAt: timestamp,
        });
        autoRegistered.push(raw);
        const key = raw.toLowerCase();
        if (!resolvedNames.has(key)) {
          resolvedNames.add(key);
          tags.push(raw);
        }
      }
      return { tags, ignored, autoRegistered };
    },
  };
}

/** Resolve one document's raw tags against the repository's tag dictionary. */
export function resolveDocTags(
  sqlite: BetterSqlite3.Database,
  repoName: string,
  rawTags: readonly string[],
  now: number,
  options: ResolveDocTagsOptions = {},
): ResolveDocTagsResult {
  return createRepoTagResolver(sqlite, repoName, now, options).resolve(rawTags);
}
