import type { DocRepoFile, DocRepoFolder } from '@shared/index.js';

export interface RepoFolderNode {
  folder: DocRepoFolder;
  children: RepoFolderNode[];
}

export interface RepoFileEntry {
  id: string;
  path: string;
  /** File name relative to its folder (e.g. `project-alpha.md`). */
  name: string;
  /** Folder path relative to the docs root; empty string for root-level files. */
  folder: string;
  title: string;
}

export interface FolderCrumb {
  path: string;
  name: string;
  exists: boolean;
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' });
}

function sortNodes(nodes: RepoFolderNode[]): void {
  nodes.sort((a, b) => naturalCompare(a.folder.name, b.folder.name));
  for (const node of nodes) {
    sortNodes(node.children);
  }
}

/**
 * Convert the flat `repo.folders` array into a nested tree. Folders whose
 * parent is missing are treated as roots so a malformed edge never disappears.
 */
export function buildRepoFolderTree(folders: readonly DocRepoFolder[]): RepoFolderNode[] {
  const nodes = new Map<string, RepoFolderNode>();
  for (const folder of folders) {
    nodes.set(folder.path, { folder, children: [] });
  }
  const roots: RepoFolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.folder.parent;
    if (parent && parent !== node.folder.path && nodes.has(parent)) {
      nodes.get(parent)?.children.push(node);
    } else {
      roots.push(node);
    }
  }
  sortNodes(roots);
  return roots;
}

/**
 * Group indexed Markdown files by their direct parent folder. Root-level files
 * use the empty string as key so they line up with the tree's root row.
 */
export function groupRepoFilesByFolder(
  files: readonly DocRepoFile[],
): Map<string, RepoFileEntry[]> {
  const grouped = new Map<string, RepoFileEntry[]>();
  for (const file of files) {
    const normalized = file.path.replace(/^\.\//, '');
    if (normalized === '') {
      continue;
    }
    const slash = normalized.lastIndexOf('/');
    const folder = slash > 0 ? normalized.slice(0, slash) : '';
    const name = slash > 0 ? normalized.slice(slash + 1) : normalized;
    if (name === '') {
      continue;
    }
    let bucket = grouped.get(folder);
    if (bucket === undefined) {
      bucket = [];
      grouped.set(folder, bucket);
    }
    bucket.push({ id: file.id, path: normalized, name, folder, title: file.title });
  }
  for (const bucket of grouped.values()) {
    bucket.sort((a, b) => naturalCompare(a.name, b.name));
  }
  return grouped;
}

/** Ancestor folder paths from the top-level down to (but excluding) `path`. */
export function getFolderAncestors(path: string): string[] {
  const segments = path.split('/').filter(Boolean);
  const ancestors: string[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    ancestors.push(segments.slice(0, index).join('/'));
  }
  return ancestors;
}

export function isFolderAncestor(candidate: string, path: string): boolean {
  return candidate !== path && getFolderAncestors(path).includes(candidate);
}

export function sortFolders(folders: readonly DocRepoFolder[]): DocRepoFolder[] {
  return [...folders].sort((a, b) => naturalCompare(a.name, b.name));
}

/** Direct subfolders of `parent` (`null`/'' means root). */
export function getChildFolders(
  folders: readonly DocRepoFolder[],
  parent: string | null,
): DocRepoFolder[] {
  const target = parent || null;
  return sortFolders(folders.filter((folder) => folder.parent === target));
}

export function findRepoFolder(
  folders: readonly DocRepoFolder[],
  path: string,
): DocRepoFolder | undefined {
  return folders.find((folder) => folder.path === path);
}

/** Breadcrumb segments for a folder path, with names looked up from the repo metadata. */
export function getFolderBreadcrumb(
  folders: readonly DocRepoFolder[],
  folder: string,
): FolderCrumb[] {
  const segments = folder.split('/').filter(Boolean);
  const crumbs: FolderCrumb[] = [];
  let current = '';
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    const match = findRepoFolder(folders, current);
    crumbs.push({ path: current, name: match?.name ?? segment, exists: Boolean(match) });
  }
  return crumbs;
}
