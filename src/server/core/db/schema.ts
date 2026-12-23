import type { DocFrontmatter, ProxyHealthCheck, TocItem } from '@shared/index.js';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * The docs table is the source of truth. The FTS5 table (`docs_fts`) is kept in
 * sync by SQLite triggers created in the programmatic migration.
 */
export const docs = sqliteTable(
  'docs',
  {
    id: text('id').primaryKey(),
    rootName: text('root_name').notNull(),
    relPath: text('rel_path').notNull(),
    directory: text('directory').notNull(),
    title: text('title').notNull(),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull(),
    rawTags: text('raw_tags', { mode: 'json' }).$type<string[]>().notNull(),
    date: text('date'),
    description: text('description'),
    frontmatter: text('frontmatter', { mode: 'json' }).$type<DocFrontmatter>().notNull(),
    html: text('html').notNull(),
    toc: text('toc', { mode: 'json' }).$type<TocItem[]>().notNull(),
    excerpt: text('excerpt').notNull(),
    bodyText: text('body_text').notNull(),
    contentHash: text('content_hash').notNull(),
    mtimeMs: integer('mtime_ms').notNull(),
    size: integer('size').notNull(),
    indexedAt: integer('indexed_at').notNull(),
  },
  (table) => [
    index('docs_directory_idx').on(table.directory),
    index('docs_root_idx').on(table.rootName),
  ],
);

export const indexErrors = sqliteTable('index_errors', {
  id: text('id').primaryKey(),
  rootName: text('root_name').notNull(),
  relPath: text('rel_path').notNull(),
  error: text('error').notNull(),
  failedAt: integer('failed_at').notNull(),
});

/**
 * Documentation repositories. Only GitHub/Gitea repositories imported through
 * the repository docs feature can be document sources; there is no local
 * filesystem root configuration. `name` is the unique slug used as the doc-id
 * namespace (`<name>/<relative path>`); the checkout lives at
 * `<dataDir>/repos/<name>` and the selected docs folder at
 * `<dataDir>/repos/<name>/<folder>`.
 */
export const docRepos = sqliteTable('doc_repos', {
  name: text('name').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  provider: text('provider').notNull(),
  host: text('host').notNull(),
  owner: text('owner').notNull(),
  repo: text('repo').notNull(),
  prefix: text('prefix').notNull(),
  cloneUrl: text('clone_url').notNull(),
  sourceUrl: text('source_url').notNull(),
  ref: text('ref'),
  folder: text('folder').notNull(),
  categoryId: text('category_id'),
  autoRegisterTags: integer('auto_register_tags', { mode: 'boolean' }).notNull().default(true),
  addedAt: integer('added_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastSyncedAt: integer('last_synced_at'),
  lastCommit: text('last_commit'),
  syncError: text('sync_error'),
});

/** Global repository category dictionary. */
export const repoCategories = sqliteTable('repo_categories', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  color: text('color'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

/** Per-repository tag definitions. Soft-deleted rows are tombstones. */
export const repoTags = sqliteTable(
  'repo_tags',
  {
    id: text('id').primaryKey(),
    repoName: text('repo_name').notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    color: text('color'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => [
    uniqueIndex('repo_tags_repo_slug_unique').on(table.repoName, table.slug),
    index('repo_tags_repo_idx').on(table.repoName),
  ],
);

/** Append-only audit history for taxonomy and repository lifecycle changes. */
export const taxonomyEvents = sqliteTable(
  'taxonomy_events',
  {
    id: text('id').primaryKey(),
    repoName: text('repo_name'),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    action: text('action').notNull(),
    summary: text('summary').notNull(),
    details: text('details', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('taxonomy_events_created_at_idx').on(table.createdAt),
    index('taxonomy_events_repo_idx').on(table.repoName),
  ],
);

export const proxyRoutes = sqliteTable('proxy_routes', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  host: text('host'),
  prefix: text('prefix').notNull(),
  upstreams: text('upstreams', { mode: 'json' }).$type<string[]>().notNull(),
  stripPrefix: integer('strip_prefix', { mode: 'boolean' }).notNull().default(false),
  headers: text('headers', { mode: 'json' }).$type<Record<string, string>>().notNull(),
  healthCheck: text('health_check', { mode: 'json' }).$type<ProxyHealthCheck>().notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const meta = sqliteTable('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export type DocsRow = typeof docs.$inferSelect;
export type DocsInsert = typeof docs.$inferInsert;
export type IndexErrorRow = typeof indexErrors.$inferSelect;
export type DocRepoRow = typeof docRepos.$inferSelect;
export type DocRepoInsert = typeof docRepos.$inferInsert;
export type RepoCategoryRow = typeof repoCategories.$inferSelect;
export type RepoCategoryInsert = typeof repoCategories.$inferInsert;
export type RepoTagRow = typeof repoTags.$inferSelect;
export type RepoTagInsert = typeof repoTags.$inferInsert;
export type TaxonomyEventRow = typeof taxonomyEvents.$inferSelect;
export type ProxyRouteRow = typeof proxyRoutes.$inferSelect;
