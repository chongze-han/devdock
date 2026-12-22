import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '@devdock/core/config';
import { openDatabase } from '@devdock/core/db';
import type { DevdockConfig } from '@devdock/shared';
import {
  DOCS_DEFAULT_SUBDIR,
  GitExecError,
  addDocsRoot,
  allocateRootName,
  applyDocsSourceOverrides,
  buildDocsSourceUrl,
  cloneDocsRepo,
  createGitExec,
  getDocsMetadataPath,
  getDocsRepoDir,
  getDocsReposDir,
  parseDocsUrl,
  readDocsSourceMetadata,
  sparseCheckoutPattern,
  syncDocsRepo,
  syncDocsRoots,
  validateDocsRef,
  validateDocsSubdir,
  type GitExec,
  type ParsedDocsSource,
} from '../src/lib/docs-import.js';
import { CliError, UsageError } from '../src/lib/errors.js';
import { runCli } from '../src/lib/run-cli.js';
import { getDevdockPaths } from '../src/lib/runtime.js';
import { createMemoryIO } from '../src/ui/io.js';
import {
  cleanupDir,
  getFreePort,
  makeRuntime,
  makeTempDir,
  makeTestConfig,
  unreachableFetch,
  writeTestConfig,
} from './helpers.js';

const tempDirs: string[] = [];
function newDir(): string {
  const dir = makeTempDir('devdock-docs-test-');
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) {
    cleanupDir(dir);
  }
});

function argv(...args: string[]): string[] {
  return ['node', 'devdock', ...args];
}

/* -------------------------------------------------------------------------- */
/* Git helpers (real local repositories, file:// clones; no network)           */
/* -------------------------------------------------------------------------- */

function runGit(args: readonly string[], cwd: string): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function writeTree(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, ...relative.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
}

function commitAll(dir: string, message: string): string {
  runGit(['add', '-A'], dir);
  runGit(
    ['-c', 'user.name=Devdock Test', '-c', 'user.email=test@example.com', 'commit', '-qm', message],
    dir,
  );
  return runGit(['rev-parse', 'HEAD'], dir);
}

const UPSTREAM_FILES: Record<string, string> = {
  'README.md': '# Upstream root\n\nRoot file that must NOT be checked out.\n',
  'docs/a.md': '# A\n\noriginal a\n',
  'docs/sub/b.md': '# B\n\noriginal b\n',
  'src/other.md': '# Other\n\nsource file that must NOT be checked out.\n',
};

function makeUpstream(
  parent: string,
  name: string,
  files: Record<string, string> = UPSTREAM_FILES,
): string {
  const repo = join(parent, name);
  mkdirSync(repo, { recursive: true });
  runGit(['init', '-q', '-b', 'main'], repo);
  writeTree(repo, files);
  commitAll(repo, 'initial commit');
  return repo;
}

function fileUrl(path: string): string {
  return `file://${path}`;
}

/** Build a production-shaped source from a browser URL, then point cloneUrl at a local repo. */
function localSource(
  upstream: string,
  url = 'https://github.com/acme/handbook',
  overrides: { path?: string; ref?: string } = {},
): ParsedDocsSource {
  const parsed = applyDocsSourceOverrides(parseDocsUrl(url), overrides);
  return { ...parsed, cloneUrl: fileUrl(upstream) };
}

interface FakeGit {
  git: GitExec;
  calls: string[][];
}

/** Fake git that fabricates a docs tree on clone (used to test CLI flows without network). */
function createFakeCloneGit(
  options: { createSubdir?: string; failOnClone?: GitExecError } = {},
): FakeGit {
  const calls: string[][] = [];
  const subdir = options.createSubdir ?? 'docs';
  const git: GitExec = (args) => {
    calls.push([...args]);
    if (args[0] === 'clone') {
      if (options.failOnClone !== undefined) {
        return Promise.reject(options.failOnClone);
      }
      const repoDir = args[args.length - 1] ?? '';
      const target = join(repoDir, ...subdir.split('/'));
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, 'index.md'), '# Fake imported doc\n', 'utf8');
      writeFileSync(join(repoDir, '.fake-git-marker'), 'fake git repo\n', 'utf8');
      return Promise.resolve({ stdout: '', stderr: '' });
    }
    if (args.includes('sparse-checkout')) {
      return Promise.resolve({ stdout: '', stderr: '' });
    }
    if (args.includes('rev-parse')) {
      return Promise.resolve({ stdout: `${'a'.repeat(40)}\n`, stderr: '' });
    }
    return Promise.resolve({ stdout: '', stderr: '' });
  };
  return { git, calls };
}

async function captureCliError(action: () => Promise<unknown>): Promise<CliError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(CliError);
    return error as CliError;
  }
  throw new Error('expected the operation to reject with a CliError');
}

/* -------------------------------------------------------------------------- */
/* URL parsing                                                                 */
/* -------------------------------------------------------------------------- */

describe('parseDocsUrl: GitHub links', () => {
  it('parses plain, .git and trailing-slash repository URLs with defaults', () => {
    for (const input of [
      'https://github.com/Acme/Handbook',
      'https://github.com/Acme/Handbook/',
      'https://github.com/Acme/Handbook.git',
      '  https://github.com/Acme/Handbook.git  ',
      'https://www.github.com/Acme/Handbook',
      'https://github.com:443/Acme/Handbook',
    ]) {
      expect(parseDocsUrl(input), input).toMatchObject({
        provider: 'github',
        protocol: 'https:',
        host: 'github.com',
        owner: 'Acme',
        repo: 'Handbook',
        prefix: '',
        ref: null,
        refKind: null,
        subdir: DOCS_DEFAULT_SUBDIR,
        cloneUrl: 'https://github.com/Acme/Handbook.git',
        sourceUrl: 'https://github.com/Acme/Handbook',
      });
    }
  });

  it('parses /tree/<ref> links (default subdir docs, explicit subdir, trailing slash)', () => {
    expect(parseDocsUrl('https://github.com/Acme/Handbook/tree/main')).toMatchObject({
      ref: 'main',
      refKind: 'tree',
      subdir: 'docs',
      cloneUrl: 'https://github.com/Acme/Handbook.git',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/main/docs',
    });
    expect(parseDocsUrl('https://github.com/Acme/Handbook/tree/v1.2/docs/guide/')).toMatchObject({
      ref: 'v1.2',
      refKind: 'tree',
      subdir: 'docs/guide',
      cloneUrl: 'https://github.com/Acme/Handbook.git',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/v1.2/docs/guide',
    });
    expect(parseDocsUrl('https://github.com/Acme/Handbook/tree/feature%2Fx')).toMatchObject({
      ref: 'feature/x',
      subdir: 'docs',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/feature%2Fx/docs',
    });
  });

  it('applies --path / --ref overrides and rebuilds sourceUrl/cloneUrl', () => {
    const parsed = parseDocsUrl('https://github.com/Acme/Handbook/tree/main/docs');
    expect(applyDocsSourceOverrides(parsed, { path: 'docs/guide' })).toMatchObject({
      ref: 'main',
      subdir: 'docs/guide',
      cloneUrl: 'https://github.com/Acme/Handbook.git',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/main/docs/guide',
    });
    expect(applyDocsSourceOverrides(parsed, { ref: 'release/2.0', path: 'notes' })).toMatchObject({
      ref: 'release/2.0',
      refKind: 'tree',
      subdir: 'notes',
      cloneUrl: 'https://github.com/Acme/Handbook.git',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/release%2F2.0/notes',
    });
    const plain = parseDocsUrl('https://github.com/Acme/Handbook');
    expect(applyDocsSourceOverrides(plain, { ref: 'v1', path: 'docs' })).toMatchObject({
      ref: 'v1',
      refKind: 'tree',
      subdir: 'docs',
      cloneUrl: 'https://github.com/Acme/Handbook.git',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/v1/docs',
    });
  });

  it('rejects unknown or incomplete GitHub paths', () => {
    expect(() => parseDocsUrl('https://github.com/acme/handbook/blob/main/docs/a.md')).toThrow(
      /无法识别的 GitHub 链接/,
    );
    expect(() => parseDocsUrl('https://github.com/acme/handbook/tree')).toThrow(/缺少 ref/);
    expect(() => parseDocsUrl('https://github.com/acme/handbook/tree/main/%2e%2e/secret')).toThrow(
      /非法路径段/,
    );
    expect(() => parseDocsUrl('https://github.com/acme/handbook/tree/a..b/docs')).toThrow(
      /ref 无效/,
    );
  });
});

describe('parseDocsUrl: Gitea links', () => {
  it('parses plain / .git URLs with and without a deployment prefix, preserving the prefix in cloneUrl', () => {
    expect(parseDocsUrl('https://gitea.example.com/acme/handbook')).toMatchObject({
      provider: 'gitea',
      protocol: 'https:',
      host: 'gitea.example.com',
      owner: 'acme',
      repo: 'handbook',
      prefix: '',
      ref: null,
      refKind: null,
      subdir: 'docs',
      cloneUrl: 'https://gitea.example.com/acme/handbook.git',
      sourceUrl: 'https://gitea.example.com/acme/handbook',
    });
    expect(parseDocsUrl('https://gitea.example.com/acme/handbook.git')).toMatchObject({
      repo: 'handbook',
      cloneUrl: 'https://gitea.example.com/acme/handbook.git',
    });
    expect(parseDocsUrl('http://localhost:8080/gitea/acme/handbook')).toMatchObject({
      provider: 'gitea',
      protocol: 'http:',
      host: 'localhost:8080',
      owner: 'acme',
      repo: 'handbook',
      prefix: 'gitea',
      ref: null,
      subdir: 'docs',
      cloneUrl: 'http://localhost:8080/gitea/acme/handbook.git',
      sourceUrl: 'http://localhost:8080/gitea/acme/handbook',
    });
    expect(parseDocsUrl('http://localhost:8080/gitea/acme/handbook.git')).toMatchObject({
      prefix: 'gitea',
      cloneUrl: 'http://localhost:8080/gitea/acme/handbook.git',
    });
  });

  it('parses /src/branch/<ref> and /src/tag/<ref> browser URLs (with prefix and subdir)', () => {
    expect(parseDocsUrl('http://localhost:8080/gitea/acme/handbook/src/branch/main')).toMatchObject(
      {
        provider: 'gitea',
        host: 'localhost:8080',
        owner: 'acme',
        repo: 'handbook',
        prefix: 'gitea',
        ref: 'main',
        refKind: 'branch',
        subdir: 'docs',
        cloneUrl: 'http://localhost:8080/gitea/acme/handbook.git',
        sourceUrl: 'http://localhost:8080/gitea/acme/handbook/src/branch/main/docs',
      },
    );
    expect(
      parseDocsUrl('http://localhost:8080/gitea/acme/handbook/src/branch/main/docs/guide/'),
    ).toMatchObject({
      prefix: 'gitea',
      ref: 'main',
      refKind: 'branch',
      subdir: 'docs/guide',
      sourceUrl: 'http://localhost:8080/gitea/acme/handbook/src/branch/main/docs/guide',
    });
    expect(parseDocsUrl('https://gitea.example.com/acme/handbook/src/tag/v1.0/docs')).toMatchObject(
      {
        prefix: '',
        ref: 'v1.0',
        refKind: 'tag',
        subdir: 'docs',
        cloneUrl: 'https://gitea.example.com/acme/handbook.git',
        sourceUrl: 'https://gitea.example.com/acme/handbook/src/tag/v1.0/docs',
      },
    );
    expect(
      parseDocsUrl('https://gitea.example.com/team/handbook/src/branch/release%2F1.0/docs'),
    ).toMatchObject({
      owner: 'team',
      repo: 'handbook',
      ref: 'release/1.0',
      refKind: 'branch',
      subdir: 'docs',
      sourceUrl: 'https://gitea.example.com/team/handbook/src/branch/release%2F1.0/docs',
    });
  });

  it('applies --path / --ref overrides to Gitea sources', () => {
    const plain = parseDocsUrl('http://localhost:8080/gitea/acme/handbook');
    expect(applyDocsSourceOverrides(plain, { path: 'notes', ref: 'dev' })).toMatchObject({
      prefix: 'gitea',
      ref: 'dev',
      refKind: 'branch',
      subdir: 'notes',
      cloneUrl: 'http://localhost:8080/gitea/acme/handbook.git',
      sourceUrl: 'http://localhost:8080/gitea/acme/handbook/src/branch/dev/notes',
    });
    const tag = parseDocsUrl('https://gitea.example.com/acme/handbook/src/tag/v1.0/docs');
    expect(applyDocsSourceOverrides(tag, { ref: 'v2.0' })).toMatchObject({
      ref: 'v2.0',
      refKind: 'tag',
      subdir: 'docs',
      sourceUrl: 'https://gitea.example.com/acme/handbook/src/tag/v2.0/docs',
    });
    expect(applyDocsSourceOverrides(tag, { path: 'docs/guide' })).toMatchObject({
      ref: 'v1.0',
      refKind: 'tag',
      subdir: 'docs/guide',
    });
  });

  it('rejects incomplete Gitea browser URLs', () => {
    expect(() => parseDocsUrl('https://gitea.example.com/acme/handbook/src/branch')).toThrow(
      /缺少 ref/,
    );
    expect(() => parseDocsUrl('https://gitea.example.com/acme/handbook/src/tag')).toThrow(
      /缺少 ref/,
    );
  });
});

describe('parseDocsUrl: rejection cases', () => {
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
    ['https://github.com/acme/handbook/tree/main/docs%00x', /非法路径段/],
    ['https://github.com/acme/handbook/tree/main/%2e%2e/x', /非法路径段/],
    ['https://github.com/acme/handbook/tree/main/docs/..%2Fsecret', /非法路径段/],
    ['https://github.com/acme/handbook/tree/main/docs%5Csecret', /非法路径段|反斜杠/],
    ['https://gitea.example.com/onlyowner', /无法从链接中解析 owner\/repo/],
    ['https://gitea.example.com/acme/handbook/src/branch/main/%2e%2e/x', /非法路径段/],
  ];
  for (const [input, pattern] of rejected) {
    it(`rejects ${JSON.stringify(input)}`, () => {
      expect(() => parseDocsUrl(input)).toThrow(pattern);
      expect(() => parseDocsUrl(input)).toThrow(UsageError);
    });
  }

  it('does not echo embedded credentials in error messages', () => {
    let message = '';
    try {
      parseDocsUrl('https://user:super-secret-password@github.com/acme/handbook');
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/用户名或密码/);
    expect(message).not.toContain('super-secret-password');
  });
});

describe('validateDocsSubdir / validateDocsRef', () => {
  it('normalizes valid POSIX relative subdirectories', () => {
    expect(validateDocsSubdir('docs')).toBe('docs');
    expect(validateDocsSubdir(' docs ')).toBe('docs');
    expect(validateDocsSubdir('docs/')).toBe('docs');
    expect(validateDocsSubdir('docs/guide/')).toBe('docs/guide');
    expect(validateDocsSubdir('docs//guide')).toBe('docs/guide');
    expect(validateDocsSubdir('文档/指南')).toBe('文档/指南');
  });

  const badSubdirs: Array<[string, RegExp]> = [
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
  for (const [input, pattern] of badSubdirs) {
    it(`rejects subdir ${JSON.stringify(input.slice(0, 30))}`, () => {
      expect(() => validateDocsSubdir(input)).toThrow(pattern);
    });
  }

  it('accepts valid refs (branches, tags, slashes, hashes)', () => {
    for (const ref of [
      'main',
      'v1.0.0',
      'feature/x',
      'release/1.0',
      'abc1234',
      'refs/heads/main',
    ]) {
      expect(validateDocsRef(ref), ref).toBe(ref);
    }
  });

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
    it(`rejects ref ${JSON.stringify(input)}`, () => {
      expect(() => validateDocsRef(input)).toThrow(pattern);
    });
  }
});

describe('allocateRootName', () => {
  it('slugifies the repo name into a config-valid lowercase root name', () => {
    expect(allocateRootName('Handbook', [])).toBe('handbook');
    expect(allocateRootName('My Docs!!', [])).toBe('my-docs');
    expect(allocateRootName('docs.v2', [])).toBe('docs.v2');
    expect(allocateRootName('___', [])).toBe('docs');
    expect(allocateRootName('你好', [])).toBe('docs');
    expect(allocateRootName('-Leading', [])).toBe('leading');
    const long = allocateRootName('a'.repeat(80), []);
    expect(long).toBe('a'.repeat(40));
    expect(long.length).toBeLessThanOrEqual(40);
    for (const base of ['Handbook', 'A.B_c-d', 'x y z', '...', '123']) {
      const name = allocateRootName(base, []);
      expect(name, base).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
      expect(name.length).toBeLessThanOrEqual(40);
    }
  });

  it('adds -2 / -3 on conflicts (case-insensitive) and keeps names <= 40 chars', () => {
    expect(allocateRootName('handbook', ['handbook'])).toBe('handbook-2');
    expect(allocateRootName('handbook', ['handbook', 'handbook-2'])).toBe('handbook-3');
    expect(allocateRootName('Handbook', ['HANDBOOK', 'Handbook-2'])).toBe(
      'Handbook-3'.toLowerCase(),
    );
    expect(allocateRootName('a'.repeat(60), ['a'.repeat(40)])).toBe(`${'a'.repeat(38)}-2`);
    expect(allocateRootName('a'.repeat(60), ['a'.repeat(40), `${'a'.repeat(38)}-2`])).toBe(
      `${'a'.repeat(38)}-3`,
    );
    const spaced = allocateRootName('x y z', ['x-y-z', 'x-y-z-2', 'x-y-z-3']);
    expect(spaced).toBe('x-y-z-4');
  });
});

describe('sparseCheckoutPattern / buildDocsSourceUrl', () => {
  it('anchors sparse-checkout patterns at the repo root', () => {
    expect(sparseCheckoutPattern('docs')).toBe('/docs/**');
    expect(sparseCheckoutPattern('docs/guide')).toBe('/docs/guide/**');
  });

  it('rebuilds normalized browser URLs', () => {
    expect(
      buildDocsSourceUrl({
        provider: 'github',
        protocol: 'https:',
        host: 'github.com',
        owner: 'acme',
        repo: 'handbook',
        prefix: '',
        ref: null,
        refKind: null,
        subdir: 'docs',
      }),
    ).toBe('https://github.com/acme/handbook');
    expect(
      buildDocsSourceUrl({
        provider: 'gitea',
        protocol: 'http:',
        host: 'localhost:8080',
        owner: 'acme',
        repo: 'handbook',
        prefix: 'team/gitea',
        ref: 'v1',
        refKind: 'tag',
        subdir: 'docs guide',
      }),
    ).toBe('http://localhost:8080/team/gitea/acme/handbook/src/tag/v1/docs%20guide');
  });
});

/* -------------------------------------------------------------------------- */
/* Real local git: sparse clone + sync primitives                              */
/* -------------------------------------------------------------------------- */

describe('cloneDocsRepo (real git, local file:// upstream)', () => {
  it('checks out only the target docs folder (src/ and root files stay absent)', async () => {
    const dir = newDir();
    const upstream = makeUpstream(dir, 'upstream');
    const repoDir = join(dir, 'clone', 'handbook');
    await cloneDocsRepo({ cloneUrl: fileUrl(upstream), ref: null, subdir: 'docs', repoDir });

    expect(readdirSync(repoDir).sort()).toEqual(['.git', 'docs']);
    expect(existsSync(join(repoDir, 'docs', 'a.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'b.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(false);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('original a');
    // Tracked files remain in the index; only the worktree is sparse.
    const lsFiles = runGit(['ls-files'], repoDir);
    expect(lsFiles).toContain('src/other.md');
  });

  it('supports a nested subdir (only that subtree is materialized)', async () => {
    const dir = newDir();
    const upstream = makeUpstream(dir, 'upstream');
    const repoDir = join(dir, 'clone', 'nested');
    await cloneDocsRepo({ cloneUrl: fileUrl(upstream), ref: null, subdir: 'docs/sub', repoDir });

    expect(existsSync(join(repoDir, 'docs', 'sub', 'b.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'a.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(false);
  });

  it('supports a fixed branch ref from /tree/<ref> URLs', async () => {
    const dir = newDir();
    const upstream = makeUpstream(dir, 'upstream');
    runGit(['checkout', '-q', '-b', 'feature'], upstream);
    writeTree(upstream, {
      'docs/a.md': '# Feature A\n\nfeature content\n',
      'docs/feature.md': '# Feature only\n',
    });
    commitAll(upstream, 'feature commit');
    runGit(['checkout', '-q', 'main'], upstream);

    const repoDir = join(dir, 'clone', 'feature');
    await cloneDocsRepo({ cloneUrl: fileUrl(upstream), ref: 'feature', subdir: 'docs', repoDir });
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('feature content');
    expect(existsSync(join(repoDir, 'docs', 'feature.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
  });

  it('cleans up the partial directory when the repo has no docs folder', async () => {
    const dir = newDir();
    const upstream = makeUpstream(dir, 'no-docs', {
      'src/other.md': '# Other\n',
      'README.md': '# root\n',
    });
    const repoDir = join(dir, 'clone', 'nodocs');
    const error = await captureCliError(() =>
      cloneDocsRepo({ cloneUrl: fileUrl(upstream), ref: null, subdir: 'docs', repoDir }),
    );
    expect(error.message).toMatch(/不存在目录 docs/);
    expect(error.hint ?? '').toContain('--path');
    expect(existsSync(repoDir)).toBe(false);
  });

  it('cleans up on an unknown ref and leaves existing directories untouched', async () => {
    const dir = newDir();
    const upstream = makeUpstream(dir, 'upstream');
    const badRef = join(dir, 'clone', 'badref');
    const refError = await captureCliError(() =>
      cloneDocsRepo({
        cloneUrl: fileUrl(upstream),
        ref: 'does-not-exist',
        subdir: 'docs',
        repoDir: badRef,
      }),
    );
    expect(refError.message).toMatch(/git 克隆仓库失败/);
    expect(existsSync(badRef)).toBe(false);

    const existing = join(dir, 'clone', 'existing');
    mkdirSync(existing, { recursive: true });
    writeFileSync(join(existing, 'keep.txt'), 'keep me\n', 'utf8');
    const existingError = await captureCliError(() =>
      cloneDocsRepo({ cloneUrl: fileUrl(upstream), ref: null, subdir: 'docs', repoDir: existing }),
    );
    expect(existingError.message).toMatch(/目标目录已存在/);
    expect(readFileSync(join(existing, 'keep.txt'), 'utf8')).toBe('keep me\n');
  });
});

describe('syncDocsRepo (real git, local file:// upstream)', () => {
  it('updates the default branch with fetch+reset: modify, add and delete are reflected', async () => {
    const dir = newDir();
    const upstream = makeUpstream(dir, 'upstream');
    const repoDir = join(dir, 'clone', 'handbook');
    await cloneDocsRepo({ cloneUrl: fileUrl(upstream), ref: null, subdir: 'docs', repoDir });
    const firstCommit = runGit(['rev-parse', 'HEAD'], upstream);

    writeTree(upstream, {
      'docs/a.md': '# A\n\nupdated a\n',
      'docs/new.md': '# New\n\nnew doc\n',
      'src/other.md': '# Other changed\n',
    });
    rmSync(join(upstream, 'docs', 'sub', 'b.md'));
    const secondCommit = commitAll(upstream, 'second commit');

    const result = await syncDocsRepo({ repoDir, ref: null, subdir: 'docs' });
    expect(result.updated).toBe(true);
    expect(result.previousCommit).toBe(firstCommit);
    expect(result.commit).toBe(secondCommit);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('updated a');
    expect(existsSync(join(repoDir, 'docs', 'new.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'b.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(false);

    const again = await syncDocsRepo({ repoDir, ref: null, subdir: 'docs' });
    expect(again.updated).toBe(false);
    expect(again.previousCommit).toBe(secondCommit);
    expect(again.commit).toBe(secondCommit);
  });

  it('follows a fixed branch ref, including upstream history rewrites', async () => {
    const dir = newDir();
    const upstream = makeUpstream(dir, 'upstream');
    runGit(['checkout', '-q', '-b', 'feature'], upstream);
    writeTree(upstream, { 'docs/a.md': '# Feature A\n\nfeature v1\n' });
    commitAll(upstream, 'feature v1');
    runGit(['checkout', '-q', 'main'], upstream);

    const repoDir = join(dir, 'clone', 'feature');
    await cloneDocsRepo({ cloneUrl: fileUrl(upstream), ref: 'feature', subdir: 'docs', repoDir });
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('feature v1');

    // Main moving must not affect a fixed-ref import.
    writeTree(upstream, { 'docs/a.md': '# Main A\n\nmain branch\n' });
    commitAll(upstream, 'main moves');
    const fixedBefore = await syncDocsRepo({ repoDir, ref: 'feature', subdir: 'docs' });
    expect(fixedBefore.updated).toBe(false);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('feature v1');

    runGit(['checkout', '-q', 'feature'], upstream);
    writeTree(upstream, { 'docs/a.md': '# Feature A\n\nfeature v2\n', 'docs/f2.md': '# F2\n' });
    commitAll(upstream, 'feature v2');
    runGit(['checkout', '-q', 'main'], upstream);

    const fixed = await syncDocsRepo({ repoDir, ref: 'feature', subdir: 'docs' });
    expect(fixed.updated).toBe(true);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('feature v2');
    expect(existsSync(join(repoDir, 'docs', 'f2.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
  });

  it('supports a tag ref and detects a moved tag', async () => {
    const dir = newDir();
    const upstream = makeUpstream(dir, 'upstream');
    runGit(['tag', 'v1'], upstream);
    const repoDir = join(dir, 'clone', 'tagged');
    await cloneDocsRepo({ cloneUrl: fileUrl(upstream), ref: 'v1', subdir: 'docs', repoDir });
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('original a');

    const unchanged = await syncDocsRepo({ repoDir, ref: 'v1', subdir: 'docs' });
    expect(unchanged.updated).toBe(false);

    writeTree(upstream, { 'docs/a.md': '# A\n\nretagged a\n' });
    commitAll(upstream, 'retag');
    runGit(['tag', '-f', 'v1'], upstream);
    const moved = await syncDocsRepo({ repoDir, ref: 'v1', subdir: 'docs' });
    expect(moved.updated).toBe(true);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('retagged a');
  });

  it('rejects a sync when the upstream no longer has the docs folder', async () => {
    const dir = newDir();
    const upstream = makeUpstream(dir, 'upstream');
    const repoDir = join(dir, 'clone', 'handbook');
    await cloneDocsRepo({ cloneUrl: fileUrl(upstream), ref: null, subdir: 'docs', repoDir });

    runGit(['rm', '-r', '-q', 'docs'], upstream);
    commitAll(upstream, 'remove docs');
    const error = await captureCliError(() => syncDocsRepo({ repoDir, ref: null, subdir: 'docs' }));
    expect(error.message).toMatch(/同步后的仓库中不存在目录 docs/);
    expect(existsSync(join(repoDir, 'docs', 'a.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
  });
});

describe('git error mapping (injectable GitExec)', () => {
  it('maps a missing git executable to a clear Chinese error and cleans up', async () => {
    const dir = newDir();
    const repoDir = join(dir, 'clone', 'missing-git');
    const missing = createGitExec({ gitPath: '/nonexistent/devdock-git-binary' });
    const error = await captureCliError(() =>
      cloneDocsRepo({
        cloneUrl: 'https://example.invalid/acme/handbook.git',
        ref: null,
        subdir: 'docs',
        repoDir,
        git: missing,
      }),
    );
    expect(error.message).toMatch(/未找到系统 git 命令/);
    expect(error.hint ?? '').toContain('安装 git');
    expect(existsSync(repoDir)).toBe(false);
  });

  it('maps timeouts and auth/network failures to actionable hints', async () => {
    const dir = newDir();
    const timeoutGit: GitExec = () => Promise.reject(new GitExecError('timeout', 'timed out'));
    const timeoutError = await captureCliError(() =>
      cloneDocsRepo({
        cloneUrl: 'https://github.com/acme/handbook.git',
        ref: null,
        subdir: 'docs',
        repoDir: join(dir, 'clone', 'timeout'),
        git: timeoutGit,
        timeoutMs: 5000,
      }),
    );
    expect(timeoutError.message).toMatch(/超时（5 秒）/);
    expect(existsSync(join(dir, 'clone', 'timeout'))).toBe(false);

    const authGit: GitExec = () =>
      Promise.reject(
        new GitExecError('failed', 'exit 128', {
          stderr:
            "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n",
          exitCode: 128,
        }),
      );
    const authError = await captureCliError(() =>
      cloneDocsRepo({
        cloneUrl: 'https://github.com/acme/private.git',
        ref: null,
        subdir: 'docs',
        repoDir: join(dir, 'clone', 'auth'),
        git: authGit,
      }),
    );
    expect(authError.message).toMatch(/git 克隆仓库失败/);
    expect(authError.message).toContain('terminal prompts disabled');
    expect(authError.hint ?? '').toContain('credential helper');
    expect(authError.hint ?? '').toContain('insteadOf');
    expect(existsSync(join(dir, 'clone', 'auth'))).toBe(false);

    const networkGit: GitExec = () =>
      Promise.reject(
        new GitExecError('failed', 'exit 128', {
          stderr:
            "fatal: unable to access 'https://gitea.example.com/a/b.git/': Could not resolve host: gitea.example.com\n",
          exitCode: 128,
        }),
      );
    const networkError = await captureCliError(() =>
      cloneDocsRepo({
        cloneUrl: 'https://gitea.example.com/a/b.git',
        ref: null,
        subdir: 'docs',
        repoDir: join(dir, 'clone', 'network'),
        git: networkGit,
      }),
    );
    expect(networkError.hint ?? '').toMatch(/网络或主机不可达/);
  });

  it('redacts URL credentials / query tokens from git failure text', async () => {
    const dir = newDir();
    const leakyGit: GitExec = () =>
      Promise.reject(
        new GitExecError('failed', 'exit 128', {
          stderr:
            "fatal: unable to access 'https://user:topsecret@example.com/a/b.git?token=querysecret': Connection refused\n",
          exitCode: 128,
        }),
      );
    const error = await captureCliError(() =>
      cloneDocsRepo({
        cloneUrl: 'https://example.com/a/b.git',
        ref: null,
        subdir: 'docs',
        repoDir: join(dir, 'clone', 'leaky'),
        git: leakyGit,
      }),
    );
    expect(error.message).not.toContain('topsecret');
    expect(error.message).not.toContain('querysecret');
    expect(error.message).toMatch(/Connection refused/);
  });
});

/* -------------------------------------------------------------------------- */
/* Service level: add / list / sync with a temp config + real local git        */
/* -------------------------------------------------------------------------- */

async function makeServiceEnv(): Promise<{
  dir: string;
  configPath: string;
  config: DevdockConfig;
  port: number;
}> {
  const dir = newDir();
  const port = await getFreePort();
  const config = makeTestConfig({ dir, server: { port } });
  const configPath = writeTestConfig(dir, config);
  return { dir, configPath, config, port };
}

function cliDepsFor(dir: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    io: createMemoryIO({ color: false, columns: 220 }),
    env: { HOME: join(dir, 'home') },
    cwd: dir,
    fetch: unreachableFetch,
    ...extra,
  };
}

function dbDocIds(config: DevdockConfig): string[] {
  const handle = openDatabase({ path: getDevdockPaths(config).dbPath });
  try {
    const rows = handle.sqlite.prepare('SELECT id FROM docs ORDER BY id').all() as Array<{
      id: string;
    }>;
    return rows.map((row) => row.id);
  } finally {
    handle.close();
  }
}

describe('addDocsRoot + docs list + docs sync (real git, file:// clone)', () => {
  it('imports only docs, updates config (0600) and metadata, then syncs and reindexes', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const upstream = makeUpstream(dir, 'upstream-handbook');
    const originalConfigText = readFileSync(configPath, 'utf8');
    const originalRoots = config.docs.roots;
    const source = localSource(upstream, 'https://github.com/acme/handbook');

    const runtime = makeRuntime(
      { configPath, fetch: unreachableFetch, env: { HOME: join(dir, 'home') } },
      dir,
    ).runtime;
    const outcome = await addDocsRoot(runtime, source, { index: false });
    expect(outcome.root).toEqual({
      name: 'handbook',
      path: join(config.dataDir, 'repos', 'handbook', 'docs'),
    });
    expect(outcome.index).toBeNull();
    expect(outcome.metadataPath).toBe(getDocsMetadataPath(config.dataDir, 'handbook'));

    // Config: original roots/fields preserved, 0600 permissions, new root appended.
    const reloaded = loadConfig({ configPath });
    expect(reloaded.docs.roots).toEqual([...originalRoots, outcome.root]);
    expect(reloaded.docs.watch).toBe(config.docs.watch);
    expect(reloaded.docs.ignore).toEqual(config.docs.ignore);
    expect(reloaded.server.port).toBe(config.server.port);
    expect(reloaded.gateway).toEqual(config.gateway);
    expect(reloaded.security).toEqual(config.security);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(configPath, 'utf8')).not.toBe(originalConfigText);

    // Worktree: only docs (src/ and root README absent).
    const repoDir = getDocsRepoDir(config.dataDir, 'handbook');
    expect(readdirSync(repoDir).sort()).toEqual(['.git', 'docs']);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'docs', 'a.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'b.md'))).toBe(true);
    expect(existsSync(join(config.dataDir, 'repos', 'handbook.source.json'))).toBe(true);
    expect(statSync(outcome.metadataPath).mode & 0o777).toBe(0o600);
    expect(outcome.metadata).toMatchObject({
      version: 1,
      name: 'handbook',
      provider: 'github',
      host: 'github.com',
      owner: 'acme',
      repo: 'handbook',
      prefix: '',
      ref: null,
      refKind: null,
      subdir: 'docs',
      sourceUrl: 'https://github.com/acme/handbook',
    });
    expect(outcome.metadata.sourceUrl).not.toContain('?');

    // docs list --json (no server, no DB).
    const listIo = createMemoryIO({ color: false });
    const listCode = await runCli(
      argv('docs', 'list', '--json', '--config', configPath),
      cliDepsFor(dir, { io: listIo }),
    );
    expect(listCode, listIo.errText).toBe(0);
    expect(listIo.errText).toBe('');
    const listed = JSON.parse(listIo.outText) as {
      configPath: string;
      dataDir: string;
      reposDir: string;
      items: Array<Record<string, unknown>>;
    };
    expect(listed.configPath).toBe(configPath);
    expect(listed.dataDir).toBe(config.dataDir);
    expect(listed.reposDir).toBe(getDocsReposDir(config.dataDir));
    expect(listed.items).toHaveLength(2);
    expect(listed.items[0]).toMatchObject({
      name: 'docs',
      kind: 'manual',
      metadata: null,
      pathExists: true,
    });
    expect(listed.items[1]).toMatchObject({
      name: 'handbook',
      kind: 'imported',
      path: outcome.root.path,
      repoExists: true,
      pathExists: true,
    });
    expect((listed.items[1] as { metadata: { sourceUrl: string } }).metadata.sourceUrl).toBe(
      'https://github.com/acme/handbook',
    );

    // Human-readable list output mentions the imported root + source.
    const humanIo = createMemoryIO({ color: false, columns: 200 });
    expect(
      await runCli(argv('docs', 'list', '--config', configPath), cliDepsFor(dir, { io: humanIo })),
    ).toBe(0);
    expect(humanIo.outText).toContain('handbook');
    expect(humanIo.outText).toContain('导入');
    expect(humanIo.outText).toContain('https://github.com/acme/handbook');
    expect(humanIo.outText).toContain('handbook.source.json');

    // Upstream moves: modify + add + delete + change src.
    writeTree(upstream, {
      'docs/a.md': '# A\n\nupdated a\n',
      'docs/new.md': '# New\n\nnew doc\n',
      'src/other.md': '# Other changed\n',
    });
    rmSync(join(upstream, 'docs', 'sub', 'b.md'));
    const newCommit = commitAll(upstream, 'update docs');

    const syncIo = createMemoryIO({ color: false });
    const syncCode = await runCli(
      argv('docs', 'sync', 'handbook', '--json', '--config', configPath),
      cliDepsFor(dir, { io: syncIo }),
    );
    expect(syncCode, syncIo.errText).toBe(0);
    const syncResult = JSON.parse(syncIo.outText) as {
      synced: Array<{
        name: string;
        updated: boolean;
        commit: string;
        path: string;
        metadata: { lastSyncedAt?: string; lastCommit?: string };
      }>;
      skipped: Array<{ name: string; reason: string }>;
      index: {
        indexed: number;
        unchanged: number;
        removed: number;
        errors: unknown[];
        total: number;
      } | null;
      indexSource: string;
      serverStale: boolean;
    };
    expect(syncResult.synced).toHaveLength(1);
    expect(syncResult.synced[0]).toMatchObject({
      name: 'handbook',
      updated: true,
      commit: newCommit,
      path: outcome.root.path,
    });
    expect(syncResult.synced[0]?.metadata.lastSyncedAt).toBeTruthy();
    expect(syncResult.synced[0]?.metadata.lastCommit).toBe(newCommit);
    // Named sync only touches the requested root (manual roots are not listed as skipped).
    expect(syncResult.skipped).toEqual([]);
    expect(syncResult.indexSource).toBe('local');
    expect(syncResult.serverStale).toBe(false);
    expect(syncResult.index).not.toBeNull();
    expect(syncResult.index?.errors).toEqual([]);
    expect(syncResult.index?.indexed).toBe(2);
    expect(syncResult.index?.total).toBe(2);

    // Worktree + metadata + DB reflect the sync.
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('updated a');
    expect(existsSync(join(repoDir, 'docs', 'new.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'b.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    // rootName is `handbook` and the configured root path is `<repo>/docs`, so
    // doc ids are relative to that root (`handbook/a.md`, not `handbook/docs/a.md`).
    expect(dbDocIds(config)).toEqual(['handbook/a.md', 'handbook/new.md']);
    const metadataAfter = readDocsSourceMetadata(config.dataDir, 'handbook').metadata;
    expect(metadataAfter?.lastCommit).toBe(newCommit);

    // Second sync with no upstream change (all roots mode): updated=false, manual root skipped.
    const noopIo = createMemoryIO({ color: false });
    const noopCode = await runCli(
      argv('docs', 'sync', '--json', '--config', configPath),
      cliDepsFor(dir, { io: noopIo }),
    );
    expect(noopCode, noopIo.errText).toBe(0);
    const noop = JSON.parse(noopIo.outText) as {
      synced: Array<{ updated: boolean; name: string }>;
      skipped: Array<{ name: string; reason: string }>;
      index: { indexed: number; unchanged: number; removed: number } | null;
    };
    expect(noop.synced[0]).toMatchObject({ name: 'handbook', updated: false });
    expect(noop.skipped).toEqual([
      { name: 'docs', reason: '手动配置的根，没有来源元数据（跳过）' },
    ]);
    expect(noop.index).toMatchObject({ indexed: 0, unchanged: 2, removed: 0 });

    // Non-JSON sync output shows the table + commit info.
    const humanSyncIo = createMemoryIO({ color: false, columns: 200 });
    expect(
      await runCli(
        argv('docs', 'sync', 'handbook', '--config', configPath),
        cliDepsFor(dir, { io: humanSyncIo }),
      ),
    ).toBe(0);
    expect(humanSyncIo.outText).toContain('文档同步');
    expect(humanSyncIo.outText).toContain('handbook');
    expect(humanSyncIo.outText).toContain('无变化');
    expect(humanSyncIo.outText).toContain('索引完成');
  }, 120_000);

  it('registers an imported root under a fixed ref and syncs that ref', async () => {
    const dir = newDir();
    const port = await getFreePort();
    const config = makeTestConfig({ dir, server: { port } });
    const configPath = writeTestConfig(dir, config);
    const upstream = makeUpstream(dir, 'feature-repo');
    runGit(['checkout', '-q', '-b', 'feature'], upstream);
    writeTree(upstream, { 'docs/a.md': '# Feature A\n\nfeature v1\n' });
    commitAll(upstream, 'feature v1');
    runGit(['checkout', '-q', 'main'], upstream);
    const source = localSource(upstream, 'https://github.com/acme/feature-repo/tree/feature/docs');
    const runtime = makeRuntime({ configPath, fetch: unreachableFetch }, dir).runtime;
    const outcome = await addDocsRoot(runtime, source, { index: false });
    expect(outcome.root.name).toBe('feature-repo');
    expect(outcome.metadata.ref).toBe('feature');
    expect(outcome.metadata.refKind).toBe('tree');

    runGit(['checkout', '-q', 'feature'], upstream);
    writeTree(upstream, { 'docs/a.md': '# Feature A\n\nfeature v2\n' });
    const featureCommit = commitAll(upstream, 'feature v2');
    runGit(['checkout', '-q', 'main'], upstream);

    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv('docs', 'sync', '--json', '--config', configPath),
      cliDepsFor(dir, { io }),
    );
    expect(code, io.errText).toBe(0);
    const result = JSON.parse(io.outText) as {
      synced: Array<{ commit: string; updated: boolean }>;
    };
    expect(result.synced[0]).toMatchObject({ commit: featureCommit, updated: true });
    expect(
      readFileSync(join(config.dataDir, 'repos', 'feature-repo', 'docs', 'a.md'), 'utf8'),
    ).toContain('feature v2');
    expect(dbDocIds(config)).toEqual(['feature-repo/a.md', 'feature-repo/sub/b.md']);
  }, 120_000);

  it('skips manual roots in --all mode and rejects them by name with a clear message', async () => {
    const dir = newDir();
    const port = await getFreePort();
    const config = makeTestConfig({ dir, server: { port } });
    const configPath = writeTestConfig(dir, config);
    const runtime = makeRuntime({ configPath, fetch: unreachableFetch }, dir).runtime;

    const manualOnly = await syncDocsRoots(runtime, {});
    expect(manualOnly.synced).toEqual([]);
    expect(manualOnly.index).toBeNull();
    expect(manualOnly.skipped).toEqual([
      { name: 'docs', reason: '手动配置的根，没有来源元数据（跳过）' },
    ]);

    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv('docs', 'sync', 'docs', '--config', configPath),
      cliDepsFor(dir, { io }),
    );
    expect(code).toBe(1);
    expect(io.outText).toBe('');
    expect(io.errText).toContain('不是通过 docs add 导入的');
    expect(io.errText).toContain('没有来源元数据');

    const missingIo = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv('docs', 'sync', 'no-such-root', '--config', configPath),
        cliDepsFor(dir, { io: missingIo }),
      ),
    ).toBe(1);
    expect(missingIo.errText).toContain('未找到已配置的文档根：no-such-root');

    // --json with no imported roots is still valid JSON on stdout and exits 0.
    const jsonIo = createMemoryIO({ color: false });
    const jsonCode = await runCli(
      argv('docs', 'sync', '--json', '--config', configPath),
      cliDepsFor(dir, { io: jsonIo }),
    );
    expect(jsonCode).toBe(0);
    const parsed = JSON.parse(jsonIo.outText) as {
      synced: unknown[];
      skipped: Array<{ name: string }>;
      index: unknown;
    };
    expect(parsed.synced).toEqual([]);
    expect(parsed.index).toBeNull();
    expect(parsed.skipped).toEqual([
      { name: 'docs', reason: '手动配置的根，没有来源元数据（跳过）' },
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Failure paths: no config change, no incomplete roots, no overwrites         */
/* -------------------------------------------------------------------------- */

describe('addDocsRoot failure semantics (real git)', () => {
  it('cleans up when the repo has no docs directory and leaves config untouched', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const upstream = makeUpstream(dir, 'upstream-nodocs', {
      'README.md': '# root\n',
      'src/other.md': '# Other\n',
    });
    const before = readFileSync(configPath, 'utf8');
    const runtime = makeRuntime({ configPath, fetch: unreachableFetch }, dir).runtime;
    const source = {
      ...parseDocsUrl('https://github.com/acme/nodocs'),
      cloneUrl: fileUrl(upstream),
    };
    const error = await captureCliError(() => addDocsRoot(runtime, source, { index: false }));
    expect(error.message).toMatch(/不存在目录 docs/);
    expect(readFileSync(configPath, 'utf8')).toBe(before);
    expect(loadConfig({ configPath }).docs.roots).toEqual(config.docs.roots);
    const reposDir = getDocsReposDir(config.dataDir);
    expect(existsSync(join(reposDir, 'nodocs'))).toBe(false);
    expect(existsSync(getDocsMetadataPath(config.dataDir, 'nodocs'))).toBe(false);
    expect(existsSync(reposDir) ? readdirSync(reposDir) : []).toEqual([]);
  });

  it('cleans up staging dirs when clone fails and leaves config untouched', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const before = readFileSync(configPath, 'utf8');
    const runtime = makeRuntime({ configPath, fetch: unreachableFetch }, dir).runtime;
    const source = {
      ...parseDocsUrl('https://github.com/acme/missing-repo'),
      cloneUrl: fileUrl(join(dir, 'does-not-exist-upstream')),
    };
    const error = await captureCliError(() => addDocsRoot(runtime, source, { index: false }));
    expect(error.message).toMatch(/git 克隆仓库失败/);
    expect(readFileSync(configPath, 'utf8')).toBe(before);
    const reposDir = getDocsReposDir(config.dataDir);
    expect(existsSync(reposDir) ? readdirSync(reposDir) : []).toEqual([]);
    expect(existsSync(join(reposDir, 'missing-repo'))).toBe(false);
    expect(existsSync(getDocsMetadataPath(config.dataDir, 'missing-repo'))).toBe(false);
  });

  it('never overwrites an existing directory: auto name avoids it and explicit --name errors', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const upstream = makeUpstream(dir, 'upstream-handbook');
    const runtime = makeRuntime({ configPath, fetch: unreachableFetch }, dir).runtime;
    const source = localSource(upstream, 'https://github.com/acme/handbook');
    const reposDir = getDocsReposDir(config.dataDir);
    const existing = join(reposDir, 'handbook');
    mkdirSync(existing, { recursive: true });
    writeFileSync(join(existing, 'keep.txt'), 'existing data\n', 'utf8');

    // Auto naming must not pick the directory that already exists.
    const outcome = await addDocsRoot(runtime, source, { index: false });
    expect(outcome.root.name).toBe('handbook-2');
    expect(existsSync(join(existing, 'keep.txt'))).toBe(true);
    expect(readFileSync(join(existing, 'keep.txt'), 'utf8')).toBe('existing data\n');
    expect(outcome.root.path).toBe(join(reposDir, 'handbook-2', 'docs'));

    // Explicit --name pointing at the existing dir must fail without touching it.
    const before = readFileSync(configPath, 'utf8');
    const explicitSource = localSource(upstream, 'https://github.com/acme/other-repo');
    const error = await captureCliError(() =>
      addDocsRoot(
        runtime,
        { ...explicitSource, repo: 'handbook' },
        { name: 'handbook', index: false },
      ),
    );
    expect(error.message).toMatch(/目标目录已存在/);
    expect(readFileSync(configPath, 'utf8')).toBe(before);
    expect(readFileSync(join(existing, 'keep.txt'), 'utf8')).toBe('existing data\n');
  });

  it('rejects --name conflicts with configured roots (case-insensitive) before cloning', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const upstream = makeUpstream(dir, 'upstream-handbook');
    const runtime = makeRuntime({ configPath, fetch: unreachableFetch }, dir).runtime;
    const source = localSource(upstream, 'https://github.com/acme/handbook');
    const before = readFileSync(configPath, 'utf8');

    const conflict = await captureCliError(() =>
      addDocsRoot(runtime, source, { name: 'DOCS', index: false }),
    );
    expect(conflict).toBeInstanceOf(UsageError);
    expect(conflict.message).toMatch(/根名称已存在：DOCS/);

    const invalid = await captureCliError(() =>
      addDocsRoot(runtime, source, { name: '../evil', index: false }),
    );
    expect(invalid).toBeInstanceOf(UsageError);
    expect(invalid.message).toMatch(/--name 无效/);

    expect(readFileSync(configPath, 'utf8')).toBe(before);
    expect(existsSync(getDocsRepoDir(config.dataDir, 'handbook'))).toBe(false);
  });

  it('rolls back config + metadata + repo when indexing fails', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const upstream = makeUpstream(dir, 'upstream-handbook');
    const before = readFileSync(configPath, 'utf8');
    const io = createMemoryIO({ color: false });
    const runtime = makeRuntime(
      {
        configPath,
        fetch: unreachableFetch,
        io,
        indexerFactory: () => ({
          reindex: () => Promise.reject(new Error('simulated index failure')),
          startWatching: () => Promise.resolve(),
          stopWatching: () => Promise.resolve(),
          status: () => ({ watching: false, indexing: false, lastIndexedAt: null, roots: [] }),
        }),
      },
      dir,
    ).runtime;
    const source = localSource(upstream, 'https://github.com/acme/handbook');
    const error = await captureCliError(() => addDocsRoot(runtime, source, { index: true }));
    expect(error.message).toMatch(/本地索引失败/);
    expect(error.message).toContain('simulated index failure');
    expect(readFileSync(configPath, 'utf8')).toBe(before);
    expect(loadConfig({ configPath }).docs.roots).toEqual(config.docs.roots);
    expect(existsSync(getDocsRepoDir(config.dataDir, 'handbook'))).toBe(false);
    expect(existsSync(getDocsMetadataPath(config.dataDir, 'handbook'))).toBe(false);
  });

  it('does not modify anything when --path is invalid', async () => {
    const { dir, configPath } = await makeServiceEnv();
    const before = readFileSync(configPath, 'utf8');
    const fake = createFakeCloneGit();
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv(
        'docs',
        'add',
        'https://github.com/acme/handbook',
        '--path',
        '../secret',
        '--no-index',
        '--config',
        configPath,
      ),
      cliDepsFor(dir, { io, git: fake.git }),
    );
    expect(code).toBe(2);
    expect(io.outText).toBe('');
    expect(io.errText).toMatch(/子目录路径无效/);
    expect(fake.calls).toEqual([]);
    expect(readFileSync(configPath, 'utf8')).toBe(before);
  });
});

/* -------------------------------------------------------------------------- */
/* CLI command flows with an injected git (no network)                         */
/* -------------------------------------------------------------------------- */

describe('docs CLI commands (injected git, no network)', () => {
  it('docs add parses a GitHub tree URL, sparse-clones, saves config/metadata and prints JSON', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const fake = createFakeCloneGit({ createSubdir: 'docs/guide' });
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv(
        'docs',
        'add',
        'https://github.com/Acme/Handbook/tree/main/docs/guide',
        '--name',
        'guide-root',
        '--no-index',
        '--json',
        '--config',
        configPath,
      ),
      cliDepsFor(dir, { io, git: fake.git }),
    );
    expect(code, io.errText).toBe(0);
    expect(io.errText).toBe('');
    const result = JSON.parse(io.outText) as {
      root: { name: string; path: string };
      metadata: Record<string, unknown>;
      index: null;
      indexSource: null;
      configPath: string;
      dataDir: string;
      repoDir: string;
      metadataPath: string;
      serverStale: boolean;
    };
    expect(result.root).toEqual({
      name: 'guide-root',
      path: join(config.dataDir, 'repos', 'guide-root', 'docs', 'guide'),
    });
    expect(result.metadata).toMatchObject({
      name: 'guide-root',
      provider: 'github',
      host: 'github.com',
      owner: 'Acme',
      repo: 'Handbook',
      prefix: '',
      ref: 'main',
      refKind: 'tree',
      subdir: 'docs/guide',
      cloneUrl: 'https://github.com/Acme/Handbook.git',
      sourceUrl: 'https://github.com/Acme/Handbook/tree/main/docs/guide',
    });
    expect(result.index).toBeNull();
    expect(result.indexSource).toBeNull();
    expect(result.configPath).toBe(configPath);
    expect(result.metadataPath).toBe(getDocsMetadataPath(config.dataDir, 'guide-root'));
    expect(result.serverStale).toBe(false);

    // Config updated, 0600, other roots/fields intact.
    const reloaded = loadConfig({ configPath });
    expect(reloaded.docs.roots.map((root) => root.name)).toEqual(['docs', 'guide-root']);
    expect(reloaded.docs.roots[1]).toEqual(result.root);
    expect(reloaded.docs.watch).toBe(config.docs.watch);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(existsSync(result.root.path)).toBe(true);
    expect(existsSync(getDocsMetadataPath(config.dataDir, 'guide-root'))).toBe(true);
    // The staging directory was renamed into place (no leftover).
    expect(
      readdirSync(getDocsReposDir(config.dataDir)).filter((entry) => entry.startsWith('.staging')),
    ).toEqual([]);

    // Git argument arrays: clone with --branch=main, then non-cone sparse checkout of ONLY the subdir.
    const cloneCall = fake.calls.find((args) => args[0] === 'clone');
    expect(cloneCall).toBeDefined();
    expect(cloneCall).toEqual(
      expect.arrayContaining([
        'clone',
        '--depth',
        '1',
        '--filter=blob:none',
        '--sparse',
        '--branch=main',
        '--',
        'https://github.com/Acme/Handbook.git',
      ]),
    );
    expect(cloneCall?.[cloneCall.length - 1]).toContain('.staging-guide-root-');
    const sparseCall = fake.calls.find((args) => args.includes('sparse-checkout'));
    expect(sparseCall).toEqual([
      '-C',
      expect.stringContaining('.staging-guide-root-'),
      'sparse-checkout',
      'set',
      '--no-cone',
      '/docs/guide/**',
    ]);
    // No shell involvement: every call is a flat argv array.
    expect(fake.calls.every((args) => Array.isArray(args))).toBe(true);
  });

  it('docs add handles a prefixed Gitea URL and prints human-readable source info', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const fake = createFakeCloneGit();
    const io = createMemoryIO({ color: false, columns: 200 });
    const code = await runCli(
      argv(
        'docs',
        'add',
        'http://localhost:8080/gitea/acme/handbook/src/branch/main/docs',
        '--no-index',
        '--config',
        configPath,
      ),
      cliDepsFor(dir, { io, git: fake.git }),
    );
    expect(code, io.errText).toBe(0);
    expect(io.outText).toContain('已导入文档根：handbook');
    expect(io.outText).toContain('Gitea · acme/handbook');
    expect(io.outText).toContain('http://localhost:8080/gitea/acme/handbook/src/branch/main/docs');
    expect(io.outText).toContain('http://localhost:8080/gitea/acme/handbook.git');
    expect(io.outText).toContain('已跳过索引（--no-index）');

    const cloneCall = fake.calls.find((args) => args[0] === 'clone');
    expect(cloneCall).toContain('--branch=main');
    expect(cloneCall?.[cloneCall.length - 2]).toBe('http://localhost:8080/gitea/acme/handbook.git');
    expect(fake.calls.find((args) => args.includes('sparse-checkout'))).toContain('/docs/**');

    const reloaded = loadConfig({ configPath });
    expect(reloaded.docs.roots[1]).toEqual({
      name: 'handbook',
      path: join(config.dataDir, 'repos', 'handbook', 'docs'),
    });
    const metadata = readDocsSourceMetadata(config.dataDir, 'handbook').metadata;
    expect(metadata).toMatchObject({
      provider: 'gitea',
      host: 'localhost:8080',
      prefix: 'gitea',
      ref: 'main',
      refKind: 'branch',
      subdir: 'docs',
      cloneUrl: 'http://localhost:8080/gitea/acme/handbook.git',
      sourceUrl: 'http://localhost:8080/gitea/acme/handbook/src/branch/main/docs',
    });
  });

  it('docs add auto-suffixes a repo name that conflicts with an existing root', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const fake = createFakeCloneGit();
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv(
        'docs',
        'add',
        'https://github.com/acme/docs',
        '--no-index',
        '--json',
        '--config',
        configPath,
      ),
      cliDepsFor(dir, { io, git: fake.git }),
    );
    expect(code, io.errText).toBe(0);
    const result = JSON.parse(io.outText) as { root: { name: string; path: string } };
    expect(result.root.name).toBe('docs-2');
    expect(result.root.path).toBe(join(config.dataDir, 'repos', 'docs-2', 'docs'));
    expect(loadConfig({ configPath }).docs.roots.map((root) => root.name)).toEqual([
      'docs',
      'docs-2',
    ]);
  });

  it('docs add rejects duplicate --name, credentials in URLs and non-http(s) URLs without touching disk', async () => {
    const { dir, configPath } = await makeServiceEnv();
    const before = readFileSync(configPath, 'utf8');
    const fake = createFakeCloneGit();

    const dupIo = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv(
          'docs',
          'add',
          'https://github.com/acme/handbook',
          '--name',
          'docs',
          '--no-index',
          '--config',
          configPath,
        ),
        cliDepsFor(dir, { io: dupIo, git: fake.git }),
      ),
    ).toBe(2);
    expect(dupIo.errText).toContain('根名称已存在：docs');

    const credIo = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv(
          'docs',
          'add',
          'https://alice:topsecret@github.com/acme/handbook',
          '--no-index',
          '--config',
          configPath,
        ),
        cliDepsFor(dir, { io: credIo, git: fake.git }),
      ),
    ).toBe(2);
    expect(credIo.errText).toMatch(/用户名或密码/);
    expect(credIo.errText).not.toContain('topsecret');

    const fileIo = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv('docs', 'add', 'file:///tmp/some-repo', '--no-index', '--config', configPath),
        cliDepsFor(dir, { io: fileIo, git: fake.git }),
      ),
    ).toBe(2);
    expect(fileIo.errText).toMatch(/仅支持 http\/https/);

    const queryIo = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv(
          'docs',
          'add',
          'https://github.com/acme/handbook?token=supersecret',
          '--no-index',
          '--config',
          configPath,
        ),
        cliDepsFor(dir, { io: queryIo, git: fake.git }),
      ),
    ).toBe(2);
    expect(queryIo.errText).toMatch(/查询串/);
    expect(queryIo.errText).not.toContain('supersecret');

    expect(fake.calls).toEqual([]);
    expect(readFileSync(configPath, 'utf8')).toBe(before);
  });

  it('docs add clone failure exits non-zero, prints a Chinese error and leaves no half-import', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const before = readFileSync(configPath, 'utf8');
    const fake = createFakeCloneGit({
      failOnClone: new GitExecError('failed', 'exit 128', {
        stderr:
          "fatal: unable to access 'https://github.com/acme/handbook.git/': Could not resolve host: github.com\n",
        exitCode: 128,
      }),
    });
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv('docs', 'add', 'https://github.com/acme/handbook', '--no-index', '--config', configPath),
      cliDepsFor(dir, { io, git: fake.git }),
    );
    expect(code).toBe(1);
    expect(io.outText).toBe('');
    expect(io.errText).toMatch(/git 克隆仓库失败/);
    expect(io.errText).toMatch(/网络或主机不可达/);
    expect(readFileSync(configPath, 'utf8')).toBe(before);
    const reposDir = getDocsReposDir(config.dataDir);
    expect(existsSync(reposDir) ? readdirSync(reposDir) : []).toEqual([]);
    expect(loadConfig({ configPath }).docs.roots).toEqual(config.docs.roots);
  });

  it('docs add fails when git is missing, with an actionable install hint', async () => {
    const { dir, configPath } = await makeServiceEnv();
    const before = readFileSync(configPath, 'utf8');
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv('docs', 'add', 'https://github.com/acme/handbook', '--no-index', '--config', configPath),
      cliDepsFor(dir, {
        io,
        git: createGitExec({ gitPath: '/nonexistent/devdock-git-binary' }),
      }),
    );
    expect(code).toBe(1);
    expect(io.errText).toMatch(/未找到系统 git 命令/);
    expect(io.errText).toContain('安装 git');
    expect(readFileSync(configPath, 'utf8')).toBe(before);
  });

  it('docs list works with no metadata and no server; docs --help / subcommand help work', async () => {
    const { dir, configPath } = await makeServiceEnv();
    const io = createMemoryIO({ color: false });
    expect(
      await runCli(argv('docs', 'list', '--json', '--config', configPath), cliDepsFor(dir, { io })),
    ).toBe(0);
    const parsed = JSON.parse(io.outText) as {
      items: Array<{
        name: string;
        kind: string;
        metadata: null;
        repoDir: null;
        repoExists: boolean;
      }>;
    };
    expect(parsed.items).toEqual([
      {
        name: 'docs',
        path: join(dir, 'docs'),
        kind: 'manual',
        metadata: null,
        repoDir: null,
        repoExists: false,
        pathExists: true,
      },
    ]);
    expect(io.errText).toBe('');

    for (const args of [
      ['docs', '--help'],
      ['docs', 'add', '--help'],
      ['docs', 'sync', '--help'],
      ['docs', 'list', '--help'],
    ]) {
      const helpIo = createMemoryIO({ color: false, columns: 200 });
      const helpCode = await runCli(argv(...args), cliDepsFor(dir, { io: helpIo }));
      expect(helpCode, args.join(' ')).toBe(0);
      expect(helpIo.outText.length, args.join(' ')).toBeGreaterThan(100);
    }
    const addHelp = createMemoryIO({ color: false, columns: 200 });
    await runCli(argv('docs', 'add', '--help'), cliDepsFor(dir, { io: addHelp }));
    for (const flag of [
      '--name',
      '--path',
      '--ref',
      '--no-index',
      '--json',
      '/tree/',
      '/src/branch/',
      '/gitea',
    ]) {
      expect(addHelp.outText).toContain(flag);
    }
    const rootIo = createMemoryIO({ color: false });
    expect(await runCli(argv('docs'), cliDepsFor(dir, { io: rootIo }))).not.toBe(0);
    // `help({ error: true })` writes to stderr (commander's error output).
    const rootHelp = `${rootIo.outText}\n${rootIo.errText}`;
    expect(rootHelp).toContain('add');
    expect(rootHelp).toContain('sync');
    expect(rootHelp).toContain('list');
  });

  it('docs list reports invalid source metadata as a warning and keeps exit code 0', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const fake = createFakeCloneGit();
    const addIo = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv(
          'docs',
          'add',
          'https://github.com/acme/handbook',
          '--no-index',
          '--config',
          configPath,
        ),
        cliDepsFor(dir, { io: addIo, git: fake.git }),
      ),
    ).toBe(0);
    const metadataPath = getDocsMetadataPath(config.dataDir, 'handbook');
    writeFileSync(metadataPath, '{not valid json', 'utf8');

    const listIo = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv('docs', 'list', '--json', '--config', configPath),
        cliDepsFor(dir, { io: listIo }),
      ),
    ).toBe(0);
    expect(listIo.errText).toContain('来源元数据无效');
    const parsed = JSON.parse(listIo.outText) as {
      items: Array<{ name: string; kind: string; metadataError?: string; metadata: unknown }>;
    };
    const imported = parsed.items.find((item) => item.name === 'handbook');
    expect(imported).toMatchObject({ kind: 'manual', metadata: null });
    expect(imported?.metadataError).toMatch(/JSON/);

    const syncIo = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv('docs', 'sync', 'handbook', '--config', configPath),
        cliDepsFor(dir, { io: syncIo }),
      ),
    ).toBe(1);
    expect(syncIo.errText).toMatch(/来源元数据无效/);
  });

  it('docs sync fails clearly when the imported repo directory was deleted', async () => {
    const { dir, configPath, config } = await makeServiceEnv();
    const fake = createFakeCloneGit();
    const addIo = createMemoryIO({ color: false });
    expect(
      await runCli(
        argv(
          'docs',
          'add',
          'https://github.com/acme/handbook',
          '--no-index',
          '--config',
          configPath,
        ),
        cliDepsFor(dir, { io: addIo, git: fake.git }),
      ),
    ).toBe(0);
    rmSync(getDocsRepoDir(config.dataDir, 'handbook'), { recursive: true, force: true });
    const before = readFileSync(configPath, 'utf8');
    const io = createMemoryIO({ color: false });
    const code = await runCli(
      argv('docs', 'sync', 'handbook', '--config', configPath),
      cliDepsFor(dir, { io, git: fake.git }),
    );
    expect(code).toBe(1);
    expect(io.errText).toMatch(/导入仓库目录不存在/);
    expect(readFileSync(configPath, 'utf8')).toBe(before);
  });
});

/* -------------------------------------------------------------------------- */
/* Metadata helpers                                                            */
/* -------------------------------------------------------------------------- */

describe('metadata helpers', () => {
  it('reads metadata, rejects wrong names / invalid fields and preserves 0600 on write', async () => {
    const dir = newDir();
    const dataDir = join(dir, 'data');
    makeUpstream(dir, 'upstream');
    const metadata = {
      version: 1 as const,
      name: 'handbook',
      provider: 'github' as const,
      host: 'github.com',
      owner: 'acme',
      repo: 'handbook',
      prefix: '',
      ref: null,
      refKind: null,
      subdir: 'docs',
      cloneUrl: 'https://github.com/acme/handbook.git',
      sourceUrl: 'https://github.com/acme/handbook',
      addedAt: '2026-01-01T00:00:00.000Z',
    };
    const { writeDocsSourceMetadata } = await import('../src/lib/docs-import.js');
    const file = writeDocsSourceMetadata(dataDir, metadata);
    expect(file).toBe(join(dataDir, 'repos', 'handbook.source.json'));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readDocsSourceMetadata(dataDir, 'handbook').metadata).toEqual(metadata);
    expect(readDocsSourceMetadata(dataDir, 'unknown')).toEqual({ metadata: null, exists: false });

    // Wrong root name in the file is rejected.
    writeFileSync(file, JSON.stringify({ ...metadata, name: 'other' }), 'utf8');
    const wrong = readDocsSourceMetadata(dataDir, 'handbook');
    expect(wrong.metadata).toBeNull();
    expect(wrong.exists).toBe(true);
    expect(wrong.error).toMatch(/不一致/);

    // Traversal / invalid subdir in metadata is rejected on read.
    writeFileSync(file, JSON.stringify({ ...metadata, subdir: '../outside' }), 'utf8');
    const badSubdir = readDocsSourceMetadata(dataDir, 'handbook');
    expect(badSubdir.metadata).toBeNull();
    expect(badSubdir.error).toMatch(/子目录路径无效/);

    // Missing fields are rejected.
    writeFileSync(file, JSON.stringify({ ...metadata, cloneUrl: undefined }), 'utf8');
    expect(readDocsSourceMetadata(dataDir, 'handbook').metadata).toBeNull();
    // Ensure chmod helper import is exercised on POSIX (no-op on Windows).
    chmodSync(file, 0o600);
    expect(lstatSync(file).isFile()).toBe(true);
  });
});
