import { describe, expect, it } from 'vitest';
import {
  allocateRepoName,
  allocateRepoNameFromTitle,
  applyRepoOverrides,
  assertValidRepoName,
  buildRepoSourceUrl,
  computeFolderCandidates,
  getRepoDir,
  getRepoDocsPath,
  getReposDir,
  parseRepoUrl,
  slugifyRepoName,
  sparseCheckoutPattern,
  titleForFolder,
  validateRepoFolder,
  validateRepoRef,
} from '@server/core/repos/index.js';
import { AppError } from '@server/core/errors/index.js';

function capturedError(fn: () => unknown): AppError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('expected an AppError');
}

describe('parseRepoUrl: GitHub links', () => {
  it('parses plain, .git and trailing-slash repository URLs without a path hint', () => {
    for (const input of [
      'https://github.com/Acme/Handbook',
      'https://github.com/Acme/Handbook/',
      'https://github.com/Acme/Handbook.git',
      '  https://github.com/Acme/Handbook.git  ',
      'https://www.github.com/Acme/Handbook',
      'https://github.com:443/Acme/Handbook',
    ]) {
      expect(parseRepoUrl(input), input).toMatchObject({
        provider: 'github',
        protocol: 'https:',
        host: 'github.com',
        owner: 'Acme',
        repo: 'Handbook',
        prefix: '',
        ref: null,
        refKind: null,
        pathHint: null,
        cloneUrl: 'https://github.com/Acme/Handbook.git',
        sourceUrl: 'https://github.com/Acme/Handbook',
      });
    }
  });

  it('parses /tree/<ref> links with optional folder hints (no implicit docs default)', () => {
    expect(parseRepoUrl('https://github.com/Acme/Handbook/tree/main')).toMatchObject({
      ref: 'main',
      refKind: 'tree',
      pathHint: null,
      cloneUrl: 'https://github.com/Acme/Handbook.git',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/main',
    });
    expect(parseRepoUrl('https://github.com/Acme/Handbook/tree/v1.2/docs/guide/')).toMatchObject({
      ref: 'v1.2',
      refKind: 'tree',
      pathHint: 'docs/guide',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/v1.2/docs/guide',
    });
    expect(parseRepoUrl('https://github.com/Acme/Handbook/tree/feature%2Fx')).toMatchObject({
      ref: 'feature/x',
      pathHint: null,
      sourceUrl: 'https://github.com/Acme/Handbook/tree/feature%2Fx',
    });
    expect(
      parseRepoUrl('https://github.com/Acme/Handbook/tree/feature%2Fx/CR-2026-001/docs'),
    ).toMatchObject({
      ref: 'feature/x',
      pathHint: 'CR-2026-001/docs',
    });
  });

  it('applies folder/ref overrides and rebuilds sourceUrl', () => {
    const parsed = parseRepoUrl('https://github.com/Acme/Handbook/tree/main/docs');
    expect(applyRepoOverrides(parsed, { folder: 'docs/guide' })).toMatchObject({
      ref: 'main',
      pathHint: 'docs/guide',
      cloneUrl: 'https://github.com/Acme/Handbook.git',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/main/docs/guide',
    });
    expect(applyRepoOverrides(parsed, { ref: 'release/2.0', folder: 'notes' })).toMatchObject({
      ref: 'release/2.0',
      refKind: 'tree',
      pathHint: 'notes',
      cloneUrl: 'https://github.com/Acme/Handbook.git',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/release%2F2.0/notes',
    });
    const plain = parseRepoUrl('https://github.com/Acme/Handbook');
    expect(applyRepoOverrides(plain, { ref: 'v1', folder: 'docs' })).toMatchObject({
      ref: 'v1',
      refKind: 'tree',
      pathHint: 'docs',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/v1/docs',
    });
  });

  it('rejects unknown or incomplete GitHub paths with REPO_INVALID_URL', () => {
    const blob = capturedError(() =>
      parseRepoUrl('https://github.com/acme/handbook/blob/main/docs/a.md'),
    );
    expect(blob.status).toBe(400);
    expect(blob.code).toBe('REPO_INVALID_URL');
    expect(blob.message).toMatch(/无法识别的 GitHub 链接/);
    expect(
      capturedError(() => parseRepoUrl('https://github.com/acme/handbook/tree')).message,
    ).toMatch(/缺少 ref/);
    expect(
      capturedError(() => parseRepoUrl('https://github.com/acme/handbook/tree/main/%2e%2e/secret'))
        .message,
    ).toMatch(/非法路径段/);
    expect(
      capturedError(() => parseRepoUrl('https://github.com/acme/handbook/tree/a..b/docs')).message,
    ).toMatch(/ref 无效/);
  });
});

describe('parseRepoUrl: Gitea links', () => {
  it('parses plain/.git URLs with and without a deployment prefix', () => {
    expect(parseRepoUrl('https://gitea.example.com/acme/handbook')).toMatchObject({
      provider: 'gitea',
      protocol: 'https:',
      host: 'gitea.example.com',
      owner: 'acme',
      repo: 'handbook',
      prefix: '',
      ref: null,
      refKind: null,
      pathHint: null,
      cloneUrl: 'https://gitea.example.com/acme/handbook.git',
      sourceUrl: 'https://gitea.example.com/acme/handbook',
    });
    expect(parseRepoUrl('https://gitea.example.com/acme/handbook.git')).toMatchObject({
      repo: 'handbook',
      cloneUrl: 'https://gitea.example.com/acme/handbook.git',
    });
    expect(parseRepoUrl('http://localhost:8080/gitea/acme/handbook')).toMatchObject({
      provider: 'gitea',
      protocol: 'http:',
      host: 'localhost:8080',
      owner: 'acme',
      repo: 'handbook',
      prefix: 'gitea',
      ref: null,
      pathHint: null,
      cloneUrl: 'http://localhost:8080/gitea/acme/handbook.git',
      sourceUrl: 'http://localhost:8080/gitea/acme/handbook',
    });
    expect(parseRepoUrl('http://localhost:8080/gitea/acme/handbook.git')).toMatchObject({
      prefix: 'gitea',
      cloneUrl: 'http://localhost:8080/gitea/acme/handbook.git',
    });
  });

  it('parses /src/branch/<ref> and /src/tag/<ref> links with prefix and folder hints', () => {
    expect(parseRepoUrl('http://localhost:8080/gitea/acme/handbook/src/branch/main')).toMatchObject(
      {
        provider: 'gitea',
        host: 'localhost:8080',
        owner: 'acme',
        repo: 'handbook',
        prefix: 'gitea',
        ref: 'main',
        refKind: 'branch',
        pathHint: null,
        cloneUrl: 'http://localhost:8080/gitea/acme/handbook.git',
        sourceUrl: 'http://localhost:8080/gitea/acme/handbook/src/branch/main',
      },
    );
    expect(
      parseRepoUrl('http://localhost:8080/gitea/acme/handbook/src/branch/main/docs/guide/'),
    ).toMatchObject({
      prefix: 'gitea',
      ref: 'main',
      pathHint: 'docs/guide',
      sourceUrl: 'http://localhost:8080/gitea/acme/handbook/src/branch/main/docs/guide',
    });
    expect(parseRepoUrl('https://gitea.example.com/acme/handbook/src/tag/v1.0/docs')).toMatchObject(
      {
        prefix: '',
        ref: 'v1.0',
        refKind: 'tag',
        pathHint: 'docs',
        cloneUrl: 'https://gitea.example.com/acme/handbook.git',
        sourceUrl: 'https://gitea.example.com/acme/handbook/src/tag/v1.0/docs',
      },
    );
    expect(
      parseRepoUrl('https://gitea.example.com/team/handbook/src/branch/release%2F1.0/docs'),
    ).toMatchObject({
      owner: 'team',
      repo: 'handbook',
      ref: 'release/1.0',
      refKind: 'branch',
      pathHint: 'docs',
      sourceUrl: 'https://gitea.example.com/team/handbook/src/branch/release%2F1.0/docs',
    });
  });

  it('applies folder/ref overrides to Gitea sources', () => {
    const plain = parseRepoUrl('http://localhost:8080/gitea/acme/handbook');
    expect(applyRepoOverrides(plain, { folder: 'notes', ref: 'dev' })).toMatchObject({
      prefix: 'gitea',
      ref: 'dev',
      refKind: 'branch',
      pathHint: 'notes',
      cloneUrl: 'http://localhost:8080/gitea/acme/handbook.git',
      sourceUrl: 'http://localhost:8080/gitea/acme/handbook/src/branch/dev/notes',
    });
    const tag = parseRepoUrl('https://gitea.example.com/acme/handbook/src/tag/v1.0/docs');
    expect(applyRepoOverrides(tag, { ref: 'v2.0' })).toMatchObject({
      ref: 'v2.0',
      refKind: 'tag',
      pathHint: 'docs',
      sourceUrl: 'https://gitea.example.com/acme/handbook/src/tag/v2.0/docs',
    });
    expect(applyRepoOverrides(tag, { folder: 'docs/guide' })).toMatchObject({
      ref: 'v1.0',
      refKind: 'tag',
      pathHint: 'docs/guide',
    });
  });

  it('rejects incomplete Gitea browser URLs', () => {
    expect(
      capturedError(() => parseRepoUrl('https://gitea.example.com/acme/handbook/src/branch'))
        .message,
    ).toMatch(/缺少 ref/);
    expect(
      capturedError(() => parseRepoUrl('https://gitea.example.com/acme/handbook/src/tag')).message,
    ).toMatch(/缺少 ref/);
  });
});

describe('parseRepoUrl: rejection cases', () => {
  const rejected: Array<[string, RegExp]> = [
    ['', /请提供/],
    ['not a url', /格式无效/],
    ['ftp://github.com/acme/handbook', /仅支持 http\/https/],
    ['file:///tmp/upstream', /仅支持 http\/https/],
    ['ssh://git@github.com/acme/handbook.git', /仅支持 http\/https/],
    ['git@github.com:acme/handbook.git', /格式无效|仅支持/],
    ['https://user:pass@github.com/acme/handbook', /用户名或密码/],
    ['https://ghp_secretToken@github.com/acme/handbook', /用户名或密码/],
    ['http://localhost:8080/gitea/acme/handbook?token=supersecret', /查询串/],
    ['https://github.com/acme/handbook#readme', /查询串|片段/],
    ['https://github.com/', /无法从链接中解析 owner\/repo/],
    ['https://github.com/onlyowner', /无法从链接中解析 owner\/repo/],
    ['https://github.com/acme/../handbook', /无法从链接中解析 owner\/repo|非法路径段/],
    ['https://github.com/acme/handbook/extra/path', /无法识别的 GitHub 链接/],
    ['https://github.com/a b/handbook', /owner 无效/],
    ['https://github.com/acme/hand%2Fbook', /repo 无效|非法路径段/],
    ['https://github.com/acme/handbook/tree/main/docs%00x', /非法路径段|控制字符/],
    ['https://github.com/acme/handbook/tree/main/%2e%2e/x', /非法路径段/],
    ['https://github.com/acme/handbook/tree/main/docs/..%2Fsecret', /非法路径段/],
    ['https://github.com/acme/handbook/tree/main/docs%5Csecret', /非法路径段|反斜杠/],
    ['https://gitea.example.com/onlyowner', /无法从链接中解析 owner\/repo/],
    ['https://gitea.example.com/acme/handbook/src/branch/main/%2e%2e/x', /非法路径段/],
  ];
  for (const [input, pattern] of rejected) {
    it(`rejects ${JSON.stringify(input)}`, () => {
      const error = capturedError(() => parseRepoUrl(input));
      expect(error.status).toBe(400);
      expect(error.code).toBe('REPO_INVALID_URL');
      expect(error.message).toMatch(pattern);
    });
  }

  it('does not echo embedded credentials in error messages', () => {
    const error = capturedError(() =>
      parseRepoUrl('https://user:super-secret-password@github.com/acme/handbook'),
    );
    expect(error.message).toMatch(/用户名或密码/);
    expect(error.message).not.toContain('super-secret-password');
    expect(JSON.stringify(error.details)).not.toContain('super-secret-password');
  });
});

describe('validateRepoFolder / validateRepoRef', () => {
  it('normalizes valid POSIX relative folders', () => {
    expect(validateRepoFolder('docs')).toBe('docs');
    expect(validateRepoFolder(' docs ')).toBe('docs');
    expect(validateRepoFolder('docs/')).toBe('docs');
    expect(validateRepoFolder('docs/guide/')).toBe('docs/guide');
    expect(validateRepoFolder('docs//guide')).toBe('docs/guide');
    expect(validateRepoFolder('CR-2026-001/docs')).toBe('CR-2026-001/docs');
    expect(validateRepoFolder('文档/指南')).toBe('文档/指南');
  });

  it('rejects invalid folders with REPO_INVALID_FOLDER', () => {
    const badFolders: Array<[string, RegExp]> = [
      ['', /不能为空/],
      ['   ', /不能为空/],
      ['/docs', /不能以 \/ 开头/],
      ['/etc/passwd', /不能以 \/ 开头/],
      ['C:/docs', /盘符/],
      ['..', /\.\./],
      ['docs/../secret', /\.\./],
      ['docs/./guide', /\. 或 \.\./],
      ['docs/a..b', /\.\./],
      ['docs\\guide', /反斜杠/],
      ['docs\0x', /控制字符/],
      ['.git', /\.git/],
      ['docs/*', /通配符/],
      ['docs/[a]', /通配符/],
      ['docs?x', /通配符/],
      [`docs/${'a'.repeat(300)}`, /路径段过长/],
    ];
    for (const [input, pattern] of badFolders) {
      const error = capturedError(() => validateRepoFolder(input));
      expect(error.status).toBe(400);
      expect(error.code).toBe('REPO_INVALID_FOLDER');
      expect(error.message).toMatch(pattern);
      expect(error.details).toMatchObject({ hint: expect.any(String), reason: expect.any(String) });
    }
  });

  it('accepts valid refs (branches, tags, slashes, hashes)', () => {
    for (const ref of [
      'main',
      'v1.0.0',
      'feature/x',
      'release/1.0',
      'abc1234',
      'refs/heads/main',
    ]) {
      expect(validateRepoRef(ref), ref).toBe(ref);
    }
  });

  it('rejects invalid refs with REPO_INVALID_REF', () => {
    const badRefs: Array<[string, RegExp]> = [
      ['', /不能为空/],
      ['   ', /不能为空/],
      ['a..b', /ref 无效/],
      ['/main', /ref 无效/],
      ['main/', /ref 无效/],
      ['a\\b', /ref 无效/],
      ['a b', /ref 无效/],
      ['x\0y', /ref 无效/],
      ['-main', /ref 无效/],
      ['main.lock', /ref 无效/],
      ['a//b', /ref 无效/],
      ['a@{b', /ref 无效/],
      ['@', /ref 无效/],
      ['a~1', /ref 无效/],
      ['a:b', /ref 无效/],
      ['a?b', /ref 无效/],
      ['a*b', /ref 无效/],
      ['a[b', /ref 无效/],
      ['a^b', /ref 无效/],
      ['main./x', /ref 无效/],
      ['a/.hidden', /ref 无效/],
    ];
    for (const [input, pattern] of badRefs) {
      const error = capturedError(() => validateRepoRef(input));
      expect(error.status).toBe(400);
      expect(error.code).toBe('REPO_INVALID_REF');
      expect(error.message).toMatch(pattern);
    }
  });
});

describe('titleForFolder and repository names', () => {
  it('derives default titles from the folder shape', () => {
    expect(titleForFolder('docs', 'handbook')).toBe('handbook');
    expect(titleForFolder('Docs', 'handbook')).toBe('handbook');
    expect(titleForFolder('CR-2026-001/docs', 'handbook')).toBe('CR-2026-001');
    expect(titleForFolder('a/b/docs', 'handbook')).toBe('b');
    expect(titleForFolder('docs/sample', 'handbook')).toBe('sample');
    expect(titleForFolder('notes/guide', 'handbook')).toBe('guide');
  });

  it('slugifies names into valid lowercase slugs with repo as fallback', () => {
    expect(slugifyRepoName('Handbook')).toBe('handbook');
    expect(slugifyRepoName('My Docs!!')).toBe('my-docs');
    expect(slugifyRepoName('docs.v2')).toBe('docs.v2');
    expect(slugifyRepoName('A.B_c-d')).toBe('a.b_c-d');
    expect(slugifyRepoName('___')).toBe('repo');
    expect(slugifyRepoName('你好')).toBe('repo');
    expect(slugifyRepoName('-Leading')).toBe('leading');
    expect(slugifyRepoName('')).toBe('repo');
    expect(slugifyRepoName('a'.repeat(80))).toBe('a'.repeat(40));
    for (const base of ['Handbook', 'A.B_c-d', 'x y z', '...', '123']) {
      const name = allocateRepoName(base, []);
      expect(name, base).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
      expect(name.length).toBeLessThanOrEqual(40);
    }
  });

  it('adds -2 / -3 on conflicts (case-insensitive) and keeps names <= 40 chars', () => {
    expect(allocateRepoName('handbook', ['handbook'])).toBe('handbook-2');
    expect(allocateRepoName('handbook', ['handbook', 'handbook-2'])).toBe('handbook-3');
    expect(allocateRepoName('Handbook', ['HANDBOOK', 'Handbook-2'])).toBe('handbook-3');
    expect(allocateRepoName('a'.repeat(60), ['a'.repeat(40)])).toBe(`${'a'.repeat(38)}-2`);
    expect(allocateRepoName('a'.repeat(60), ['a'.repeat(40), `${'a'.repeat(38)}-2`])).toBe(
      `${'a'.repeat(38)}-3`,
    );
    expect(allocateRepoName('x y z', ['x-y-z', 'x-y-z-2', 'x-y-z-3'])).toBe('x-y-z-4');
    // Chinese/empty slugs fall back to repo / repo-2 (not docs).
    expect(allocateRepoName('你好', [])).toBe('repo');
    expect(allocateRepoName('你好', ['repo'])).toBe('repo-2');
    expect(allocateRepoName('你好', ['repo', 'repo-2'])).toBe('repo-3');
  });

  it('allocates from title first, then repo, then repo fallback', () => {
    expect(allocateRepoNameFromTitle('My Handbook', 'acme-repo', [])).toBe('my-handbook');
    expect(allocateRepoNameFromTitle('CR-2026-001', 'handbook', [])).toBe('cr-2026-001');
    expect(allocateRepoNameFromTitle('我的手册', 'handbook', [])).toBe('handbook');
    expect(allocateRepoNameFromTitle('我的手册', '我的仓库', [])).toBe('repo');
    expect(allocateRepoNameFromTitle('我的手册', '我的仓库', ['repo'])).toBe('repo-2');
    expect(allocateRepoNameFromTitle('Handbook', 'handbook', ['handbook'])).toBe('handbook-2');
  });
});

describe('sparseCheckoutPattern / buildRepoSourceUrl / paths', () => {
  it('anchors sparse-checkout patterns at the repo root', () => {
    expect(sparseCheckoutPattern('docs')).toBe('/docs/**');
    expect(sparseCheckoutPattern('docs/guide')).toBe('/docs/guide/**');
    expect(sparseCheckoutPattern('CR-2026-001/docs')).toBe('/CR-2026-001/docs/**');
  });

  it('rebuilds normalized browser URLs', () => {
    expect(
      buildRepoSourceUrl({
        provider: 'github',
        protocol: 'https:',
        host: 'github.com',
        owner: 'acme',
        repo: 'handbook',
        prefix: '',
        ref: null,
        refKind: null,
        pathHint: 'docs',
      }),
    ).toBe('https://github.com/acme/handbook');
    expect(
      buildRepoSourceUrl({
        provider: 'gitea',
        protocol: 'http:',
        host: 'localhost:8080',
        owner: 'acme',
        repo: 'handbook',
        prefix: 'team/gitea',
        ref: 'v1',
        refKind: 'tag',
        pathHint: 'docs guide',
      }),
    ).toBe('http://localhost:8080/team/gitea/acme/handbook/src/tag/v1/docs%20guide');
    expect(
      buildRepoSourceUrl({
        provider: 'github',
        protocol: 'https:',
        host: 'github.com',
        owner: 'acme',
        repo: 'handbook',
        prefix: '',
        ref: 'main',
        refKind: 'tree',
        pathHint: 'CR-2026-001/docs',
      }),
    ).toBe('https://github.com/acme/handbook/tree/main/CR-2026-001/docs');
  });

  it('derives repo directories and validates names', () => {
    expect(getReposDir('/data/devdock')).toBe('/data/devdock/repos');
    expect(getRepoDir('/data/devdock', 'handbook')).toBe('/data/devdock/repos/handbook');
    expect(getRepoDocsPath('/data/devdock', 'handbook', 'CR-2026-001/docs')).toBe(
      '/data/devdock/repos/handbook/CR-2026-001/docs',
    );
    expect(assertValidRepoName('A.B_c-1')).toBe('A.B_c-1');
    expect(capturedError(() => assertValidRepoName('../evil')).code).toBe('REPO_INVALID_NAME');
    expect(capturedError(() => assertValidRepoName('a/b')).code).toBe('REPO_INVALID_NAME');
    expect(capturedError(() => assertValidRepoName('a'.repeat(41))).code).toBe('REPO_INVALID_NAME');
    expect(capturedError(() => getRepoDocsPath('/data', 'handbook', '../etc')).code).toBe(
      'REPO_INVALID_FOLDER',
    );
  });
});

describe('computeFolderCandidates', () => {
  const files = [
    'README.md',
    'docs/a.md',
    'docs/sub/b.md',
    'docs/sub/deep/c.md',
    'docs/sample/s.md',
    'docs/notes.txt',
    'CR-2026-001/docs/index.md',
    'CR-2026-001/docs/guide/overview.md',
    'CR-2026-001/src/code.ts',
    'empty-docs/docs/readme.txt',
    'notes/readme.md',
    'src/other.md',
  ];

  it('finds every docs folder with markdown (case-insensitive basename) and root docs is recommended by default', () => {
    const candidates = computeFolderCandidates(files, { repo: 'handbook' });
    expect(candidates).toEqual([
      {
        path: 'CR-2026-001/docs',
        title: 'CR-2026-001',
        markdownCount: 2,
        recommended: false,
      },
      { path: 'docs', title: 'handbook', markdownCount: 4, recommended: true },
    ]);
    // empty-docs/docs has no markdown and is not a candidate.
    expect(candidates.some((candidate) => candidate.path === 'empty-docs/docs')).toBe(false);
  });

  it('recommends a valid path hint over root docs and adds non-docs hint folders', () => {
    const cr = computeFolderCandidates(files, { repo: 'handbook', pathHint: 'CR-2026-001/docs' });
    expect(cr.map((c) => [c.path, c.title, c.markdownCount, c.recommended])).toEqual([
      ['CR-2026-001/docs', 'CR-2026-001', 2, true],
      ['docs', 'handbook', 4, false],
    ]);
    const notes = computeFolderCandidates(files, { repo: 'handbook', pathHint: 'notes' });
    expect(notes.map((c) => [c.path, c.title, c.recommended])).toEqual([
      ['CR-2026-001/docs', 'CR-2026-001', false],
      ['docs', 'handbook', false],
      ['notes', 'notes', true],
    ]);
    const nested = computeFolderCandidates(files, { repo: 'handbook', pathHint: 'docs/sub' });
    expect(nested.map((c) => [c.path, c.title, c.markdownCount, c.recommended])).toEqual([
      ['CR-2026-001/docs', 'CR-2026-001', 2, false],
      ['docs', 'handbook', 4, false],
      ['docs/sub', 'sub', 2, true],
    ]);
  });

  it('falls back to root docs or the only candidate when the path hint is not a candidate', () => {
    const badHint = computeFolderCandidates(files, {
      repo: 'handbook',
      pathHint: 'empty-docs/docs',
    });
    // The hint exists but contains no markdown → not a candidate; root docs wins.
    expect(badHint.map((c) => [c.path, c.recommended])).toEqual([
      ['CR-2026-001/docs', false],
      ['docs', true],
    ]);
    // Any folder hint containing markdown becomes a candidate and is recommended.
    const srcHint = computeFolderCandidates(files, { repo: 'handbook', pathHint: 'src' });
    expect(srcHint).toContainEqual({
      path: 'src',
      title: 'src',
      markdownCount: 1,
      recommended: true,
    });
    const onlyOne = computeFolderCandidates(
      ['CR-2026-001/docs/index.md', 'CR-2026-001/src/x.ts', 'README.md'],
      { repo: 'cr-repo' },
    );
    expect(onlyOne).toEqual([
      {
        path: 'CR-2026-001/docs',
        title: 'CR-2026-001',
        markdownCount: 1,
        recommended: true,
      },
    ]);
    const multipleNonRoot = computeFolderCandidates(['a/docs/x.md', 'b/docs/y.md'], {
      repo: 'repo',
    });
    expect(multipleNonRoot.map((c) => [c.path, c.recommended])).toEqual([
      ['a/docs', false],
      ['b/docs', false],
    ]);
    expect(computeFolderCandidates(['README.md', 'src/x.ts'], { repo: 'repo' })).toEqual([]);
    expect(computeFolderCandidates([], { repo: 'repo' })).toEqual([]);
  });

  it('handles case variants and .md/.markdown extensions', () => {
    const candidates = computeFolderCandidates(
      [
        'Docs/ONE.MD',
        'Docs/deep/two.markdown',
        'Docs/deep/ignored.txt',
        'docs2/not-a-candidate.md',
        'empty/docs/readme.txt',
      ],
      { repo: 'MyRepo' },
    );
    expect(candidates).toEqual([
      { path: 'Docs', title: 'MyRepo', markdownCount: 2, recommended: true },
    ]);
    const noRoot = computeFolderCandidates(['x/docs/k.md', 'y/docs/M.MARKDOWN'], {
      repo: 'repo',
    });
    expect(noRoot.map((c) => c.path)).toEqual(['x/docs', 'y/docs']);
  });
});
