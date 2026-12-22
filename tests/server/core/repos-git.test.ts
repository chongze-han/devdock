import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '@server/core/errors/index.js';
import {
  GitExecError,
  cloneRepoFolder,
  createGitExec,
  syncRepoFolder,
  type GitExec,
} from '@server/core/repos/index.js';
import {
  closeRepoResources,
  commitAll,
  createManagerEnv,
  fileUrl,
  makeRepoDir,
  makeUpstream,
  runGit,
  writeTree,
} from './repos-fixtures.js';

async function captureAppError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('expected an AppError');
}

afterEach(async () => {
  await closeRepoResources();
});

describe('cloneRepoFolder (real git, file:// upstream)', () => {
  it('checks out only the target docs folder; src and root files stay absent', async () => {
    const dir = makeRepoDir();
    const upstream = makeUpstream(dir, 'upstream');
    const repoDir = join(dir, 'clone', 'handbook');
    const head = runGit(['rev-parse', 'HEAD'], upstream);
    const result = await cloneRepoFolder({
      cloneUrl: fileUrl(upstream),
      ref: null,
      folder: 'docs',
      repoDir,
    });
    expect(result.commit).toBe(head);
    expect(readdirSync(repoDir).sort()).toEqual(['.git', 'docs']);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('original alpha');
    expect(existsSync(join(repoDir, 'docs', 'sub', 'b.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'deep', 'c.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sample', 's.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'CR-2026-001'))).toBe(false);
    expect(existsSync(join(repoDir, 'notes'))).toBe(false);
    // Tracked files remain in the index; only the worktree is sparse.
    expect(runGit(['ls-files'], repoDir)).toContain('src/other.md');
  });

  it('supports a nested folder (only that subtree is materialized)', async () => {
    const dir = makeRepoDir();
    const upstream = makeUpstream(dir, 'upstream');
    const repoDir = join(dir, 'clone', 'nested');
    await cloneRepoFolder({
      cloneUrl: fileUrl(upstream),
      ref: null,
      folder: 'docs/sub',
      repoDir,
    });
    expect(existsSync(join(repoDir, 'docs', 'sub', 'b.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'deep', 'c.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'a.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'docs', 'sample'))).toBe(false);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(false);
  });

  it('supports a fixed branch ref', async () => {
    const dir = makeRepoDir();
    const upstream = makeUpstream(dir, 'upstream');
    runGit(['checkout', '-q', '-b', 'feature'], upstream);
    writeTree(upstream, {
      'docs/a.md': '# Feature A\n\ntags: feature\ncategory: research\n\nfeature content\n',
      'docs/feature.md': '# Feature only\n',
    });
    commitAll(upstream, 'feature commit');
    runGit(['checkout', '-q', 'main'], upstream);
    const repoDir = join(dir, 'clone', 'feature');
    await cloneRepoFolder({
      cloneUrl: fileUrl(upstream),
      ref: 'feature',
      folder: 'docs',
      repoDir,
    });
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('feature content');
    expect(existsSync(join(repoDir, 'docs', 'feature.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
  });

  it('cleans up the partial directory when the folder is missing, has no markdown, or the ref is unknown', async () => {
    const dir = makeRepoDir();
    const noDocs = makeUpstream(dir, 'no-docs', {
      'README.md': '# root\n',
      'src/other.md': '# Other\n',
    });
    const missingDir = join(dir, 'clone', 'nodocs');
    const missing = await captureAppError(
      cloneRepoFolder({
        cloneUrl: fileUrl(noDocs),
        ref: null,
        folder: 'docs',
        repoDir: missingDir,
      }),
    );
    expect(missing.status).toBe(400);
    expect(missing.code).toBe('REPO_FOLDER_NOT_FOUND');
    expect(missing.message).toMatch(/不存在目录 docs/);
    expect((missing.details as { hint?: string }).hint).toContain('folder');
    expect(existsSync(missingDir)).toBe(false);

    const emptyFolder = makeUpstream(dir, 'empty-docs', {
      'empty-docs/docs/readme.txt': 'no markdown\n',
    });
    const emptyDir = join(dir, 'clone', 'empty');
    const empty = await captureAppError(
      cloneRepoFolder({
        cloneUrl: fileUrl(emptyFolder),
        ref: null,
        folder: 'empty-docs/docs',
        repoDir: emptyDir,
      }),
    );
    expect(empty.status).toBe(400);
    expect(empty.code).toBe('REPO_FOLDER_NOT_FOUND');
    expect(empty.message).toMatch(/没有 Markdown 文档/);
    expect(existsSync(emptyDir)).toBe(false);

    const upstream = makeUpstream(dir, 'upstream');
    const badRef = join(dir, 'clone', 'badref');
    const refError = await captureAppError(
      cloneRepoFolder({
        cloneUrl: fileUrl(upstream),
        ref: 'does-not-exist',
        folder: 'docs',
        repoDir: badRef,
      }),
    );
    expect(refError.status).toBe(502);
    expect(refError.code).toBe('REPO_CLONE_FAILED');
    expect(refError.message).toMatch(/git 克隆仓库失败/);
    expect(existsSync(badRef)).toBe(false);
  });

  it('never overwrites an existing directory', async () => {
    const dir = makeRepoDir();
    const upstream = makeUpstream(dir, 'upstream');
    const existing = join(dir, 'clone', 'existing');
    mkdirSync(existing, { recursive: true });
    writeFileSync(join(existing, 'keep.txt'), 'keep me\n', 'utf8');
    const error = await captureAppError(
      cloneRepoFolder({
        cloneUrl: fileUrl(upstream),
        ref: null,
        folder: 'docs',
        repoDir: existing,
      }),
    );
    expect(error.status).toBe(409);
    expect(error.code).toBe('REPO_ALREADY_EXISTS');
    expect(error.message).toMatch(/目标目录已存在/);
    expect(readFileSync(join(existing, 'keep.txt'), 'utf8')).toBe('keep me\n');
  });
});

describe('syncRepoFolder (real git, file:// upstream)', () => {
  it('updates the default branch with fetch+reset: modify, add and delete are reflected', async () => {
    const dir = makeRepoDir();
    const upstream = makeUpstream(dir, 'upstream');
    const repoDir = join(dir, 'clone', 'handbook');
    await cloneRepoFolder({ cloneUrl: fileUrl(upstream), ref: null, folder: 'docs', repoDir });
    const firstCommit = runGit(['rev-parse', 'HEAD'], upstream);

    writeTree(upstream, {
      'docs/a.md': '# A\n\nupdated alpha\n',
      'docs/new.md': '# New\n\nnew doc\n',
      'src/other.md': '# Other changed\n',
    });
    rmSync(join(upstream, 'docs', 'sub', 'b.md'));
    const secondCommit = commitAll(upstream, 'second commit');

    const result = await syncRepoFolder({ repoDir, ref: null, folder: 'docs' });
    expect(result.updated).toBe(true);
    expect(result.previousCommit).toBe(firstCommit);
    expect(result.commit).toBe(secondCommit);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('updated alpha');
    expect(existsSync(join(repoDir, 'docs', 'new.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'b.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'docs', 'sub', 'deep', 'c.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(false);

    const again = await syncRepoFolder({ repoDir, ref: null, folder: 'docs' });
    expect(again.updated).toBe(false);
    expect(again.previousCommit).toBe(secondCommit);
    expect(again.commit).toBe(secondCommit);
  });

  it('follows a fixed branch ref, including upstream history rewrites', async () => {
    const dir = makeRepoDir();
    const upstream = makeUpstream(dir, 'upstream');
    runGit(['checkout', '-q', '-b', 'feature'], upstream);
    writeTree(upstream, { 'docs/a.md': '# Feature A\n\nfeature v1\n' });
    commitAll(upstream, 'feature v1');
    runGit(['checkout', '-q', 'main'], upstream);

    const repoDir = join(dir, 'clone', 'feature');
    await cloneRepoFolder({ cloneUrl: fileUrl(upstream), ref: 'feature', folder: 'docs', repoDir });
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('feature v1');

    // Main moving must not affect a fixed-ref import.
    writeTree(upstream, { 'docs/a.md': '# Main A\n\nmain branch\n' });
    commitAll(upstream, 'main moves');
    const fixedBefore = await syncRepoFolder({ repoDir, ref: 'feature', folder: 'docs' });
    expect(fixedBefore.updated).toBe(false);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('feature v1');

    runGit(['checkout', '-q', 'feature'], upstream);
    writeTree(upstream, {
      'docs/a.md': '# Feature A\n\nfeature v2\n',
      'docs/f2.md': '# F2\n',
    });
    commitAll(upstream, 'feature v2');
    runGit(['checkout', '-q', 'main'], upstream);

    const fixed = await syncRepoFolder({ repoDir, ref: 'feature', folder: 'docs' });
    expect(fixed.updated).toBe(true);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('feature v2');
    expect(existsSync(join(repoDir, 'docs', 'f2.md'))).toBe(true);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
  });

  it('supports a tag ref and detects a moved tag', async () => {
    const dir = makeRepoDir();
    const upstream = makeUpstream(dir, 'upstream');
    runGit(['tag', 'v1'], upstream);
    const repoDir = join(dir, 'clone', 'tagged');
    await cloneRepoFolder({ cloneUrl: fileUrl(upstream), ref: 'v1', folder: 'docs', repoDir });
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('original alpha');

    const unchanged = await syncRepoFolder({ repoDir, ref: 'v1', folder: 'docs' });
    expect(unchanged.updated).toBe(false);

    writeTree(upstream, { 'docs/a.md': '# A\n\nretagged alpha\n' });
    commitAll(upstream, 'retag');
    runGit(['tag', '-f', 'v1'], upstream);
    const moved = await syncRepoFolder({ repoDir, ref: 'v1', folder: 'docs' });
    expect(moved.updated).toBe(true);
    expect(readFileSync(join(repoDir, 'docs', 'a.md'), 'utf8')).toContain('retagged alpha');
  });

  it('rejects a sync when the upstream no longer has the docs folder', async () => {
    const dir = makeRepoDir();
    const upstream = makeUpstream(dir, 'upstream');
    const repoDir = join(dir, 'clone', 'handbook');
    await cloneRepoFolder({ cloneUrl: fileUrl(upstream), ref: null, folder: 'docs', repoDir });

    rmSync(join(upstream, 'docs'), { recursive: true, force: true });
    commitAll(upstream, 'remove docs');
    const error = await captureAppError(syncRepoFolder({ repoDir, ref: null, folder: 'docs' }));
    expect(error.status).toBe(409);
    expect(error.code).toBe('REPO_FOLDER_NOT_FOUND');
    expect(error.message).toMatch(/同步后的仓库中不存在目录 docs/);
    expect(existsSync(join(repoDir, 'docs', 'a.md'))).toBe(false);
    expect(existsSync(join(repoDir, 'src'))).toBe(false);
  });
});

describe('git error mapping (injectable GitExec)', () => {
  it('maps a missing git executable to a clear Chinese error and cleans up', async () => {
    const dir = makeRepoDir();
    const repoDir = join(dir, 'clone', 'missing-git');
    const missing = createGitExec({ gitPath: '/nonexistent/devdock-git-binary' });
    const error = await captureAppError(
      cloneRepoFolder({
        cloneUrl: 'https://example.invalid/acme/handbook.git',
        ref: null,
        folder: 'docs',
        repoDir,
        git: missing,
      }),
    );
    expect(error.status).toBe(500);
    expect(error.code).toBe('GIT_NOT_FOUND');
    expect(error.message).toMatch(/未找到系统 git 命令/);
    expect((error.details as { hint?: string }).hint).toContain('安装 git');
    expect(existsSync(repoDir)).toBe(false);
  });

  it('maps timeouts and auth/network failures to actionable hints', async () => {
    const dir = makeRepoDir();
    const timeoutGit: GitExec = () => Promise.reject(new GitExecError('timeout', 'timed out'));
    const timeoutError = await captureAppError(
      cloneRepoFolder({
        cloneUrl: 'https://github.com/acme/handbook.git',
        ref: null,
        folder: 'docs',
        repoDir: join(dir, 'clone', 'timeout'),
        git: timeoutGit,
        timeoutMs: 5000,
      }),
    );
    expect(timeoutError.status).toBe(504);
    expect(timeoutError.code).toBe('GIT_TIMEOUT');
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
    const authError = await captureAppError(
      cloneRepoFolder({
        cloneUrl: 'https://github.com/acme/private.git',
        ref: null,
        folder: 'docs',
        repoDir: join(dir, 'clone', 'auth'),
        git: authGit,
      }),
    );
    expect(authError.status).toBe(502);
    expect(authError.code).toBe('REPO_CLONE_FAILED');
    expect(authError.message).toMatch(/git 克隆仓库失败/);
    expect(authError.message).toContain('terminal prompts disabled');
    const authHint = (authError.details as { hint?: string }).hint ?? '';
    expect(authHint).toContain('credential helper');
    expect(authHint).toContain('insteadOf');
    expect(existsSync(join(dir, 'clone', 'auth'))).toBe(false);

    const networkGit: GitExec = () =>
      Promise.reject(
        new GitExecError('failed', 'exit 128', {
          stderr:
            "fatal: unable to access 'https://gitea.example.com/a/b.git/': Could not resolve host: gitea.example.com\n",
          exitCode: 128,
        }),
      );
    const networkError = await captureAppError(
      cloneRepoFolder({
        cloneUrl: 'https://gitea.example.com/a/b.git',
        ref: null,
        folder: 'docs',
        repoDir: join(dir, 'clone', 'network'),
        git: networkGit,
      }),
    );
    expect((networkError.details as { hint?: string }).hint).toMatch(/网络或主机不可达/);
  });

  it('redacts URL credentials and query tokens from git failure text', async () => {
    const dir = makeRepoDir();
    const leakyGit: GitExec = () =>
      Promise.reject(
        new GitExecError('failed', 'exit 128', {
          stderr:
            "fatal: unable to access 'https://user:topsecret@example.com/a/b.git?token=querysecret': Connection refused\n",
          exitCode: 128,
        }),
      );
    const error = await captureAppError(
      cloneRepoFolder({
        cloneUrl: 'https://example.com/a/b.git',
        ref: null,
        folder: 'docs',
        repoDir: join(dir, 'clone', 'leaky'),
        git: leakyGit,
      }),
    );
    const text = `${error.message} ${JSON.stringify(error.details)}`;
    expect(text).not.toContain('topsecret');
    expect(text).not.toContain('querysecret');
    expect(error.message).toMatch(/Connection refused/);
  });
});

describe('discoverRepo (real git, file:// upstream via URL rewrite)', () => {
  it('discovers docs candidates from remote refs without persistent writes or temp leftovers', async () => {
    const env = createManagerEnv();
    env.addUpstream('handbook');
    const reposDir = join(env.config.dataDir, 'repos');
    const result = await env.manager.discover({ url: 'https://github.com/acme/handbook' });
    expect(result).toMatchObject({
      provider: 'github',
      host: 'github.com',
      owner: 'acme',
      repo: 'handbook',
      sourceUrl: 'https://github.com/acme/handbook',
      ref: null,
    });
    expect(result.candidates).toEqual([
      {
        path: 'CR-2026-001/docs',
        title: 'CR-2026-001',
        markdownCount: 2,
        recommended: false,
      },
      { path: 'docs', title: 'handbook', markdownCount: 4, recommended: true },
    ]);
    expect(existsSync(reposDir) ? readdirSync(reposDir) : []).toEqual([]);

    const hinted = await env.manager.discover({
      url: 'https://github.com/acme/handbook/tree/main/CR-2026-001/docs',
    });
    expect(hinted.ref).toBe('main');
    expect(hinted.sourceUrl).toBe('https://github.com/acme/handbook/tree/main/CR-2026-001/docs');
    expect(hinted.candidates.map((c) => [c.path, c.title, c.recommended])).toEqual([
      ['CR-2026-001/docs', 'CR-2026-001', true],
      ['docs', 'handbook', false],
    ]);
    expect(readdirSync(reposDir)).toEqual([]);

    const refOverride = await env.manager.discover({
      url: 'https://github.com/acme/handbook',
      ref: 'main',
    });
    expect(refOverride.ref).toBe('main');
    expect(refOverride.sourceUrl).toBe('https://github.com/acme/handbook/tree/main');
    expect(refOverride.candidates.find((c) => c.path === 'docs')?.recommended).toBe(true);
  });

  it('supports Gitea URLs with a deployment prefix and cleans up after clone failures', async () => {
    const env = createManagerEnv();
    const upstream = env.addUpstream('gitea-handbook');
    env.urlMap.set('http://gitea.local:3000/gitea/acme/handbook.git', fileUrl(upstream));
    const result = await env.manager.discover({
      url: 'http://gitea.local:3000/gitea/acme/handbook/src/branch/main/docs/sub',
    });
    expect(result).toMatchObject({
      provider: 'gitea',
      host: 'gitea.local:3000',
      owner: 'acme',
      repo: 'handbook',
      ref: 'main',
      sourceUrl: 'http://gitea.local:3000/gitea/acme/handbook/src/branch/main/docs/sub',
    });
    expect(result.candidates.map((c) => [c.path, c.title, c.recommended])).toEqual([
      ['CR-2026-001/docs', 'CR-2026-001', false],
      ['docs', 'handbook', false],
      ['docs/sub', 'sub', true],
    ]);

    const failure = await captureAppError(
      env.manager.discover({
        url: 'http://gitea.local:3000/gitea/acme/handbook',
        ref: 'no-such-ref',
      }),
    );
    expect(failure.status).toBe(502);
    expect(failure.code).toBe('REPO_CLONE_FAILED');
    const reposDir = join(env.config.dataDir, 'repos');
    const leftovers = existsSync(reposDir) ? readdirSync(reposDir) : [];
    expect(leftovers).toEqual([]);
  });

  it('returns an empty candidate list for repositories without docs and never leaves discovery clones', async () => {
    const env = createManagerEnv();
    env.addUpstream('no-docs-repo', {
      'README.md': '# Root\n',
      'src/other.md': '# Other\n',
    });
    const result = await env.manager.discover({ url: 'https://github.com/acme/no-docs-repo' });
    expect(result.candidates).toEqual([]);
    const reposDir = join(env.config.dataDir, 'repos');
    expect(existsSync(reposDir) ? readdirSync(reposDir) : []).toEqual([]);
  });
});
