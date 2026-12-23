// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { DocRepoFolder } from '@shared/index.js';
import {
  buildAddRepoRequest,
  extractRepoCandidates,
  formatCommit,
  parseRepoPage,
  pickDefaultCandidate,
  providerLabel,
  repoLocationFromDoc,
  repoNameFromDocId,
  repoPath,
  repoQueryParams,
  validateRepoUrl,
} from '@client/lib/repos';
import {
  buildRepoFolderTree,
  findRepoFolder,
  getChildFolders,
  getFolderAncestors,
  getFolderBreadcrumb,
  isFolderAncestor,
} from '@client/lib/repo-tree';

const folders: DocRepoFolder[] = [
  { path: '00-研究看板', name: '00-研究看板', parent: null, docCount: 3, directDocs: 1 },
  { path: '01-文献', name: '01-文献', parent: null, docCount: 12, directDocs: 2 },
  { path: '02-理论与方法', name: '02-理论与方法', parent: null, docCount: 9, directDocs: 1 },
  {
    path: '02-理论与方法/Niu2022',
    name: 'Niu2022',
    parent: '02-理论与方法',
    docCount: 4,
    directDocs: 4,
  },
  {
    path: '02-理论与方法/Niu2022/附录',
    name: '附录',
    parent: '02-理论与方法/Niu2022',
    docCount: 2,
    directDocs: 2,
  },
  { path: 'orphan', name: 'orphan', parent: 'missing-parent', docCount: 1, directDocs: 1 },
];

describe('repository folder tree helpers', () => {
  it('builds a sorted nested tree from flat folders, preserving arbitrary depth and orphan roots', () => {
    const tree = buildRepoFolderTree(folders);
    expect(tree.map((node) => node.folder.name)).toEqual([
      '00-研究看板',
      '01-文献',
      '02-理论与方法',
      'orphan',
    ]);
    const theory = tree.find((node) => node.folder.name === '02-理论与方法');
    expect(theory?.children.map((node) => node.folder.name)).toEqual(['Niu2022']);
    expect(theory?.children[0]?.children.map((node) => node.folder.name)).toEqual(['附录']);
    expect(theory?.children[0]?.children[0]?.children).toEqual([]);
  });

  it('computes ancestors and detects ancestors without confusing a folder with itself', () => {
    expect(getFolderAncestors('')).toEqual([]);
    expect(getFolderAncestors('00-研究看板')).toEqual([]);
    expect(getFolderAncestors('02-理论与方法/Niu2022/附录')).toEqual([
      '02-理论与方法',
      '02-理论与方法/Niu2022',
    ]);
    expect(isFolderAncestor('02-理论与方法', '02-理论与方法/Niu2022')).toBe(true);
    expect(isFolderAncestor('Niu2022', '02-理论与方法/Niu2022')).toBe(false);
    expect(isFolderAncestor('02-理论与方法', '02-理论与方法')).toBe(false);
  });

  it('returns direct children of a folder (or root) and breadcrumb metadata', () => {
    expect(getChildFolders(folders, null).map((folder) => folder.path)).toEqual([
      '00-研究看板',
      '01-文献',
      '02-理论与方法',
    ]);
    expect(getChildFolders(folders, '02-理论与方法').map((folder) => folder.path)).toEqual([
      '02-理论与方法/Niu2022',
    ]);
    expect(getChildFolders(folders, 'Niu2022')).toEqual([]);
    expect(findRepoFolder(folders, '01-文献')?.docCount).toBe(12);
    expect(getFolderBreadcrumb(folders, '02-理论与方法/Niu2022/附录')).toEqual([
      { path: '02-理论与方法', name: '02-理论与方法', exists: true },
      { path: '02-理论与方法/Niu2022', name: 'Niu2022', exists: true },
      { path: '02-理论与方法/Niu2022/附录', name: '附录', exists: true },
    ]);
    expect(getFolderBreadcrumb(folders, 'missing/deep')).toEqual([
      { path: 'missing', name: 'missing', exists: false },
      { path: 'missing/deep', name: 'deep', exists: false },
    ]);
  });
});

describe('repository paths and document locations', () => {
  it('builds repo routes with encoded names/folders and parses page query values', () => {
    expect(repoPath('alpha')).toBe('/repos/alpha');
    expect(repoPath('alpha', '02-理论与方法/Niu2022')).toBe(
      `/repos/alpha?folder=${encodeURIComponent('02-理论与方法/Niu2022')}`,
    );
    expect(repoPath('a b', '')).toBe('/repos/a%20b');
    expect(repoQueryParams('docs', 1)).toEqual({ folder: 'docs' });
    expect(repoQueryParams('', 1)).toEqual({});
    expect(repoQueryParams('docs', 2)).toEqual({ folder: 'docs', page: '2' });
    expect(repoQueryParams('docs', 2, ['机器学习', '实验'])).toEqual({
      folder: 'docs',
      page: '2',
      tags: '机器学习,实验',
    });
    expect(repoQueryParams('', 1, [])).toEqual({});
    expect(parseRepoPage(null)).toBe(1);
    expect(parseRepoPage('3')).toBe(3);
    expect(parseRepoPage('0')).toBe(1);
    expect(parseRepoPage('abc')).toBe(1);
  });

  it('derives repo name and folder from document metadata for back links', () => {
    expect(repoNameFromDocId('alpha/research/project-alpha.md')).toBe('alpha');
    expect(
      repoLocationFromDoc({
        id: 'alpha/research/project-alpha.md',
        root: 'alpha',
        directory: 'alpha/research',
      }),
    ).toEqual({ repoName: 'alpha', folder: 'research' });
    expect(
      repoLocationFromDoc({ id: 'alpha/README.md', root: 'alpha', directory: 'alpha' }),
    ).toEqual({ repoName: 'alpha', folder: '' });
    // Tolerates a server that returns a repo-relative directory.
    expect(
      repoLocationFromDoc({
        id: 'alpha/00-研究看板/x.md',
        root: 'alpha',
        directory: '00-研究看板',
      }),
    ).toEqual({ repoName: 'alpha', folder: '00-研究看板' });
    // First public-id segment wins over a mismatched root field.
    expect(
      repoLocationFromDoc({ id: 'docs-repo/a.md', root: 'legacy', directory: 'docs-repo' }),
    ).toEqual({ repoName: 'docs-repo', folder: '' });
  });

  it('formats short commits and provider labels', () => {
    expect(formatCommit('a1b2c3d4e5f6a7b8')).toBe('a1b2c3d');
    expect(formatCommit('abc')).toBe('abc');
    expect(formatCommit(null)).toBeNull();
    expect(formatCommit('   ')).toBeNull();
    expect(providerLabel('github')).toBe('GitHub');
    expect(providerLabel('gitea')).toBe('Gitea');
  });
});

describe('add-repository form helpers', () => {
  it('validates GitHub/Gitea URLs and rejects empty or non-http values', () => {
    expect(validateRepoUrl('')).toBe('请填写仓库 URL');
    expect(validateRepoUrl('   ')).toBe('请填写仓库 URL');
    expect(validateRepoUrl('https://github.com/owner/repo')).toBeNull();
    expect(validateRepoUrl('http://gitea.example.com/owner/repo/src/branch/main/docs')).toBeNull();
    expect(validateRepoUrl('ftp://example.com/owner/repo')).toContain('http://');
    expect(validateRepoUrl('not a url')).toContain('有效的 GitHub/Gitea 仓库 URL');
  });

  it('extracts and normalises REPO_FOLDER_REQUIRED candidates from error details', () => {
    expect(extractRepoCandidates(null)).toEqual([]);
    expect(extractRepoCandidates({ candidates: 'nope' })).toEqual([]);
    expect(
      extractRepoCandidates({
        candidates: [
          {
            path: 'docs',
            title: 'Docs',
            markdownCount: 12,
            recommended: true,
          },
          { path: '  CR-2026-001/docs  ', markdownCount: 3 },
          { path: '' },
          null,
        ],
      }),
    ).toEqual([
      { path: 'docs', title: 'Docs', markdownCount: 12, recommended: true },
      { path: 'CR-2026-001/docs', title: 'docs', markdownCount: 3, recommended: false },
    ]);
    const candidates = extractRepoCandidates({
      candidates: [
        { path: 'a', title: 'A', markdownCount: 1, recommended: false },
        { path: 'b', title: 'B', markdownCount: 2, recommended: true },
      ],
    });
    expect(pickDefaultCandidate(candidates)?.path).toBe('b');
    expect(pickDefaultCandidate([])).toBeNull();
    expect(
      pickDefaultCandidate([{ path: 'a', title: 'A', markdownCount: 1, recommended: false }])?.path,
    ).toBe('a');
  });

  it('builds a strict POST /docs/repos request, omitting empty optional fields', () => {
    expect(buildAddRepoRequest({ url: ' https://github.com/acme/docs ' })).toEqual({
      url: 'https://github.com/acme/docs',
    });
    expect(
      buildAddRepoRequest({
        url: ' https://github.com/acme/docs ',
        ref: ' main ',
        title: ' Alpha ',
        description: ' 描述 ',
        folder: ' CR-2026-001/docs ',
      }),
    ).toEqual({
      url: 'https://github.com/acme/docs',
      ref: 'main',
      title: 'Alpha',
      description: '描述',
      folder: 'CR-2026-001/docs',
    });
    expect(
      buildAddRepoRequest({
        url: 'https://github.com/acme/docs',
        ref: '   ',
        title: '',
        folder: '   ',
      }),
    ).toEqual({ url: 'https://github.com/acme/docs' });
    expect(
      buildAddRepoRequest({
        url: 'https://github.com/acme/docs',
        categoryId: 'cat-course',
        autoRegisterTags: false,
      }),
    ).toEqual({
      url: 'https://github.com/acme/docs',
      categoryId: 'cat-course',
      autoRegisterTags: false,
    });
    expect(
      buildAddRepoRequest({
        url: 'https://github.com/acme/docs',
        categoryId: '   ',
        autoRegisterTags: true,
      }),
    ).toEqual({
      url: 'https://github.com/acme/docs',
      categoryId: null,
      autoRegisterTags: true,
    });
    expect(buildAddRepoRequest({ url: 'https://github.com/acme/docs', categoryId: null })).toEqual({
      url: 'https://github.com/acme/docs',
      categoryId: null,
    });
  });
});
