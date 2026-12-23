import {
  docRepoViewSchema,
  type DocRepoFolder,
  type DocRepoView,
  type RepoCategoryView,
} from '@shared/index.js';
import type { DocRepoRow } from '../db/index.js';

/** Minimal per-document fields needed to aggregate a repository view. */
export interface RepoDocSummary {
  id?: string;
  relPath: string;
  title?: string;
  tags: readonly string[];
}

export interface RepoFolderTree {
  folders: DocRepoFolder[];
  rootDocs: number;
}

export interface BuildDocRepoViewOptions {
  /** Active category view (with repoCount) or null when unassigned. */
  category?: RepoCategoryView | null;
  /** Number of active `repo_tags` definitions for this repository. */
  activeTagCount?: number;
  /** Include the full Markdown file list (detail view; omitted from list cards). */
  includeFiles?: boolean;
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Build the folder tree for one repository from its indexed docs.
 * Every ancestor folder of a nested doc is included; `docCount` counts the
 * whole subtree while `directDocs` only counts files directly inside it.
 */
export function buildRepoFolderTree(docs: readonly RepoDocSummary[]): RepoFolderTree {
  const directDocs = new Map<string, number>();
  const totalDocs = new Map<string, number>();
  let rootDocs = 0;

  for (const doc of docs) {
    const relPath = doc.relPath.replace(/^\.\//, '');
    const slash = relPath.lastIndexOf('/');
    if (slash <= 0) {
      rootDocs += 1;
      continue;
    }
    const directory = relPath.slice(0, slash);
    directDocs.set(directory, (directDocs.get(directory) ?? 0) + 1);
    let cursor = directory;
    while (cursor.length > 0) {
      totalDocs.set(cursor, (totalDocs.get(cursor) ?? 0) + 1);
      const parentSlash = cursor.lastIndexOf('/');
      if (parentSlash <= 0) {
        break;
      }
      cursor = cursor.slice(0, parentSlash);
    }
  }

  const folders: DocRepoFolder[] = [];
  for (const [path, docCount] of totalDocs) {
    const slash = path.lastIndexOf('/');
    folders.push({
      path,
      name: slash >= 0 ? path.slice(slash + 1) : path,
      parent: slash >= 0 ? path.slice(0, slash) : null,
      docCount,
      directDocs: directDocs.get(path) ?? 0,
    });
  }
  folders.sort((a, b) => comparePaths(a.path, b.path));
  return { folders, rootDocs };
}

/**
 * Aggregate a `doc_repos` row and its indexed docs into the shared
 * `docRepoViewSchema` shape (counts, folder tree, category, tag definitions).
 */
export function buildDocRepoView(
  row: DocRepoRow,
  docs: readonly RepoDocSummary[],
  options: BuildDocRepoViewOptions = {},
): DocRepoView {
  const normalizedDocs = docs.map((doc) => ({
    ...doc,
    relPath: doc.relPath.replace(/^\.\//, ''),
  }));
  const { folders, rootDocs } = buildRepoFolderTree(normalizedDocs);
  const limitedFolders = folders.slice(0, 5000);
  const files = options.includeFiles
    ? normalizedDocs
        .map((doc) => {
          const fallbackTitle = doc.relPath.split('/').pop() ?? doc.relPath;
          return {
            id: doc.id ?? `${row.name}/${doc.relPath}`,
            path: doc.relPath,
            title: doc.title ?? fallbackTitle,
          };
        })
        .sort((a, b) => comparePaths(a.path, b.path))
    : undefined;
  return docRepoViewSchema.parse({
    name: row.name,
    title: row.title,
    description: row.description,
    provider: row.provider,
    host: row.host,
    owner: row.owner,
    repo: row.repo,
    folder: row.folder,
    sourceUrl: row.sourceUrl,
    ref: row.ref,
    addedAt: row.addedAt,
    updatedAt: row.updatedAt,
    lastSyncedAt: row.lastSyncedAt,
    lastCommit: row.lastCommit,
    syncError: row.syncError,
    category: options.category ?? null,
    autoRegisterTags: row.autoRegisterTags,
    counts: {
      docs: docs.length,
      folders: limitedFolders.length,
      tags: options.activeTagCount ?? 0,
    },
    folders: limitedFolders,
    rootDocs,
    ...(files === undefined ? {} : { files }),
  });
}
