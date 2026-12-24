import { describe, expect, it } from 'vitest';
import { docRepoViewSchema, type RepoCategoryView } from '@shared/index.js';
import type { DocRepoRow } from '@server/core/db/index.js';
import {
  buildDocRepoView,
  buildRepoFolderTree,
  type RepoDocSummary,
} from '@server/core/repos/index.js';

const row: DocRepoRow = {
  name: 'handbook',
  title: 'Handbook',
  description: 'Team handbook',
  provider: 'github',
  host: 'github.com',
  owner: 'acme',
  repo: 'handbook',
  prefix: '',
  cloneUrl: 'https://github.com/acme/handbook.git',
  sourceUrl: 'https://github.com/acme/handbook',
  ref: null,
  folder: 'docs',
  categoryId: 'repo-cat-research',
  autoRegisterTags: true,
  addedAt: 10,
  updatedAt: 20,
  lastSyncedAt: 30,
  lastCommit: 'abcdef1234567890',
  syncError: null,
};

const category: RepoCategoryView = {
  id: 'repo-cat-research',
  slug: 'research',
  name: '科研仓库',
  color: '#0969da',
  sortOrder: 0,
  createdAt: 1,
  updatedAt: 2,
  deletedAt: null,
  repoCount: 2,
};

const docs: RepoDocSummary[] = [
  { relPath: 'root.md', tags: ['shared', 'root'] },
  { relPath: 'a/1.md', tags: ['shared', 'a'] },
  { relPath: 'a/2.md', tags: ['a'] },
  { relPath: 'a/b/3.md', tags: ['b'] },
  { relPath: 'a/b/c/4.md', tags: ['c', 'shared'] },
  { relPath: 'x/5.md', tags: [] },
  { relPath: 'x/6.md', tags: ['x'] },
];

describe('buildRepoFolderTree', () => {
  it('builds folders for every ancestor, with subtree docCount and directDocs sorted by path', () => {
    const tree = buildRepoFolderTree(docs);
    expect(tree.rootDocs).toBe(1);
    expect(tree.folders).toEqual([
      { path: 'a', name: 'a', parent: null, docCount: 4, directDocs: 2 },
      { path: 'a/b', name: 'b', parent: 'a', docCount: 2, directDocs: 1 },
      { path: 'a/b/c', name: 'c', parent: 'a/b', docCount: 1, directDocs: 1 },
      { path: 'x', name: 'x', parent: null, docCount: 2, directDocs: 2 },
    ]);
  });

  it('includes intermediate folders that only contain deeper documents', () => {
    const tree = buildRepoFolderTree([
      { relPath: 'deep/only/file.md', tags: [] },
      { relPath: 'deep/only/other.markdown', tags: [] },
      { relPath: 'top.md', tags: [] },
    ]);
    expect(tree.rootDocs).toBe(1);
    expect(tree.folders).toEqual([
      { path: 'deep', name: 'deep', parent: null, docCount: 2, directDocs: 0 },
      { path: 'deep/only', name: 'only', parent: 'deep', docCount: 2, directDocs: 2 },
    ]);
  });

  it('returns an empty tree for no documents', () => {
    expect(buildRepoFolderTree([])).toEqual({ folders: [], rootDocs: 0 });
  });
});

describe('buildDocRepoView', () => {
  it('aggregates metadata, counts, category, tag definition count, folders and rootDocs', () => {
    const view = buildDocRepoView(row, docs, { category, activeTagCount: 5 });
    expect(docRepoViewSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({
      name: 'handbook',
      title: 'Handbook',
      description: 'Team handbook',
      provider: 'github',
      host: 'github.com',
      owner: 'acme',
      repo: 'handbook',
      folder: 'docs',
      sourceUrl: 'https://github.com/acme/handbook',
      ref: null,
      addedAt: 10,
      updatedAt: 20,
      lastSyncedAt: 30,
      lastCommit: 'abcdef1234567890',
      syncError: null,
      category,
      autoRegisterTags: true,
      rootDocs: 1,
    });
    expect(view.counts).toEqual({
      docs: 7,
      folders: 4,
      tags: 5,
    });
    expect(view).not.toHaveProperty('categoryId');
    expect(view.folders).toEqual(buildRepoFolderTree(docs).folders);
    // FTS docs, missing folder prefixes and duplicates must not leak into the view.
    expect(view.counts.folders).toBe(view.folders.length);
  });

  it('returns zeroed counts for a repository that has not been indexed yet', () => {
    const view = buildDocRepoView(
      {
        ...row,
        categoryId: null,
        autoRegisterTags: false,
        lastSyncedAt: null,
        lastCommit: null,
        syncError: 'boom',
      },
      [],
      { category: null, activeTagCount: 0 },
    );
    expect(view).toMatchObject({
      name: 'handbook',
      lastSyncedAt: null,
      lastCommit: null,
      syncError: 'boom',
      category: null,
      autoRegisterTags: false,
      folders: [],
      rootDocs: 0,
    });
    expect(view.counts).toEqual({
      docs: 0,
      folders: 0,
      tags: 0,
    });
  });

  it('includes a sorted Markdown file list only for detail views', () => {
    const detail = buildDocRepoView(
      row,
      [
        { id: 'handbook/x/6.md', relPath: './x/6.md', title: 'Six', tags: [] },
        { relPath: 'root.md', tags: [] },
      ],
      { includeFiles: true },
    );
    expect(detail.files).toEqual([
      { id: 'handbook/root.md', path: 'root.md', title: 'root.md' },
      { id: 'handbook/x/6.md', path: 'x/6.md', title: 'Six' },
    ]);

    const card = buildDocRepoView(row, docs);
    expect(card.files).toBeUndefined();
    expect('files' in card).toBe(false);
  });

  it('uses the caller-provided active tag definition count and tolerates ./ relPath', () => {
    const view = buildDocRepoView(
      row,
      [
        { relPath: './a.md', tags: ['Tag', 'tag', 'shared'] },
        { relPath: 'dir/b.md', tags: ['tag', 'shared'] },
      ],
      { category: null, activeTagCount: 3 },
    );
    // './a.md' is normalized to a root doc; 'dir/b.md' lives in folder dir.
    expect(view.rootDocs).toBe(1);
    expect(view.folders.map((folder) => [folder.path, folder.name, folder.parent])).toEqual([
      ['dir', 'dir', null],
    ]);
    expect(view.counts.tags).toBe(3);
    expect(view.counts).not.toHaveProperty('categories');
  });
});
