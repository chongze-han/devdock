import type { DocFrontmatter, ProxyHealthCheck, TocItem } from '@shared/index.js';
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
    category: text('category').notNull(),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull(),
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
    index('docs_category_idx').on(table.category),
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
  addedAt: integer('added_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastSyncedAt: integer('last_synced_at'),
  lastCommit: text('last_commit'),
  syncError: text('sync_error'),
});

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
export type ProxyRouteRow = typeof proxyRoutes.$inferSelect;
