import { describe, expect, it } from 'vitest';
import { docRepoViewSchema } from '@shared/index.js';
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
  addedAt: 10,
  updatedAt: 20,
  lastSyncedAt: 30,
  lastCommit: 'abcdef1234567890',
  syncError: null,
};

const docs: RepoDocSummary[] = [
  { relPath: 'root.md', tags: ['shared', 'root'], category: 'research' },
  { relPath: 'a/1.md', tags: ['shared', 'a'], category: 'course' },
  { relPath: 'a/2.md', tags: ['a'], category: 'course' },
  { relPath: 'a/b/3.md', tags: ['b'], category: 'literature' },
  { relPath: 'a/b/c/4.md', tags: ['c', 'shared'], category: 'book' },
  { relPath: 'x/5.md', tags: [], category: 'other' },
  { relPath: 'x/6.md', tags: ['x'], category: 'other' },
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
      { relPath: 'deep/only/file.md', tags: [], category: 'other' },
      { relPath: 'deep/only/other.markdown', tags: [], category: 'other' },
      { relPath: 'top.md', tags: [], category: 'other' },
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
  it('aggregates metadata, counts, categories, unique tags, folders and rootDocs', () => {
    const view = buildDocRepoView(row, docs);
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
      rootDocs: 1,
    });
    expect(view.counts).toEqual({
      docs: 7,
      folders: 4,
      tags: 6,
      categories: { research: 1, course: 2, literature: 1, book: 1, other: 2 },
    });
    expect(view.folders).toEqual(buildRepoFolderTree(docs).folders);
    // FTS docs, missing folder prefixes and duplicates must not leak into the view.
    expect(view.counts.folders).toBe(view.folders.length);
  });

  it('returns zeroed counts for a repository that has not been indexed yet', () => {
    const view = buildDocRepoView(
      { ...row, lastSyncedAt: null, lastCommit: null, syncError: 'boom' },
      [],
    );
    expect(view).toMatchObject({
      name: 'handbook',
      lastSyncedAt: null,
      lastCommit: null,
      syncError: 'boom',
      folders: [],
      rootDocs: 0,
    });
    expect(view.counts).toEqual({
      docs: 0,
      folders: 0,
      tags: 0,
      categories: { research: 0, course: 0, literature: 0, book: 0, other: 0 },
    });
  });

  it('counts unique tags case-sensitively and tolerates leading ./ in relPath', () => {
    const view = buildDocRepoView(row, [
      { relPath: './a.md', tags: ['Tag', 'tag', 'shared'], category: 'research' },
      { relPath: 'dir/b.md', tags: ['tag', 'shared'], category: 'research' },
    ]);
    // './a.md' is normalized to a root doc; 'dir/b.md' lives in folder dir.
    expect(view.rootDocs).toBe(1);
    expect(view.folders.map((folder) => [folder.path, folder.name, folder.parent])).toEqual([
      ['dir', 'dir', null],
    ]);
    expect(view.counts.tags).toBe(3);
    expect(view.counts.categories.research).toBe(2);
  });
});
