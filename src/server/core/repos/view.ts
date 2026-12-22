import {
  docRepoViewSchema,
  type DocCategory,
  type DocRepoFolder,
  type DocRepoView,
} from '@shared/index.js';
import type { DocRepoRow } from '../db/index.js';

/** Minimal per-document fields needed to aggregate a repository view. */
export interface RepoDocSummary {
  relPath: string;
  tags: readonly string[];
  category: string;
}

export interface RepoFolderTree {
  folders: DocRepoFolder[];
  rootDocs: number;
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
 * `docRepoViewSchema` shape (counts, folder tree, tags, categories).
 */
export function buildDocRepoView(row: DocRepoRow, docs: readonly RepoDocSummary[]): DocRepoView {
  const { folders, rootDocs } = buildRepoFolderTree(docs);
  const categoryCounts: Record<DocCategory, number> = {
    research: 0,
    course: 0,
    literature: 0,
    book: 0,
    other: 0,
  };
  const tags = new Set<string>();
  for (const doc of docs) {
    const category = doc.category as DocCategory;
    if (category in categoryCounts) {
      categoryCounts[category] += 1;
    } else {
      categoryCounts.other += 1;
    }
    for (const tag of doc.tags) {
      tags.add(tag);
    }
  }
  const limitedFolders = folders.slice(0, 5000);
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
    counts: {
      docs: docs.length,
      folders: limitedFolders.length,
      tags: tags.size,
      categories: categoryCounts,
    },
    folders: limitedFolders,
    rootDocs,
  });
}
