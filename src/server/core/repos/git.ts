import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AppError, ConflictError } from '../errors/index.js';
import { isMarkdownPath, sparseCheckoutPattern, validateRepoFolder } from './url.js';

export const GIT_TIMEOUT_MS = 120_000;
export const GIT_MAX_BUFFER = 16 * 1024 * 1024;

export interface GitCommandResult {
  stdout: string;
  stderr: string;
}

export interface GitCommandOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** Injectable git runner; args are passed as an argv array (never a shell string). */
export type GitExec = (
  args: readonly string[],
  options?: GitCommandOptions,
) => Promise<GitCommandResult>;

export type GitExecErrorKind = 'missing' | 'timeout' | 'failed';

/** Low-level git failure (mapped to a concise Chinese `AppError` by services). */
export class GitExecError extends Error {
  readonly kind: GitExecErrorKind;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;

  constructor(
    kind: GitExecErrorKind,
    message: string,
    options: { stdout?: string; stderr?: string; exitCode?: number | null } = {},
  ) {
    super(message);
    this.name = 'GitExecError';
    this.kind = kind;
    this.stdout = options.stdout ?? '';
    this.stderr = options.stderr ?? '';
    this.exitCode = options.exitCode ?? null;
  }
}

export interface CreateGitExecOptions {
  /** Override the git executable (tests use a nonexistent path to simulate a missing git). */
  gitPath?: string;
  baseEnv?: NodeJS.ProcessEnv;
  defaultTimeoutMs?: number;
}

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

/** Strip ANSI escapes and redact URL credentials / query tokens from git text. */
export function redactSensitiveText(text: string): string {
  return text
    .replace(ANSI_PATTERN, '')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
    .replace(
      /([?&](?:token|access_token|auth|password|passwd|secret|key|access_key|private_token)=)[^\s&#]+/gi,
      '$1***',
    );
}

/**
 * Production git runner: `execFile('git', args)` (no shell), non-interactive
 * (`GIT_TERMINAL_PROMPT=0`), 120s default timeout, string output. Credential
 * helpers and SSH rewrites configured in the user's git config still apply.
 */
export function createGitExec(options: CreateGitExecOptions = {}): GitExec {
  const gitPath = options.gitPath ?? 'git';
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...(options.baseEnv ?? {}),
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    LANG: 'C',
  };
  return (args: readonly string[], callOptions: GitCommandOptions = {}) =>
    new Promise<GitCommandResult>((resolvePromise, rejectPromise) => {
      execFile(
        gitPath,
        [...args],
        {
          ...(callOptions.cwd !== undefined ? { cwd: callOptions.cwd } : {}),
          env: { ...baseEnv, ...(callOptions.env ?? {}) },
          timeout: callOptions.timeoutMs ?? options.defaultTimeoutMs ?? GIT_TIMEOUT_MS,
          maxBuffer: GIT_MAX_BUFFER,
          encoding: 'utf8',
          windowsHide: true,
          killSignal: 'SIGTERM',
        },
        (error, stdout, stderr) => {
          const out = typeof stdout === 'string' ? stdout : '';
          const err = typeof stderr === 'string' ? stderr : '';
          if (error === null) {
            resolvePromise({ stdout: out, stderr: err });
            return;
          }
          const rawCode = (error as { code?: unknown }).code;
          if (rawCode === 'ENOENT') {
            rejectPromise(
              new GitExecError('missing', `未找到 git 可执行文件：${gitPath}`, {
                stdout: out,
                stderr: err,
              }),
            );
            return;
          }
          const killed = (error as { killed?: unknown }).killed === true;
          if (killed) {
            rejectPromise(
              new GitExecError('timeout', 'git command timed out', {
                stdout: out,
                stderr: err,
                exitCode: null,
              }),
            );
            return;
          }
          const exitCode = typeof rawCode === 'number' ? rawCode : null;
          rejectPromise(
            new GitExecError('failed', error.message, {
              stdout: out,
              stderr: err,
              exitCode,
            }),
          );
        },
      );
    });
}

function summarizeGitFailure(stderr: string, stdout: string): string {
  const combined = redactSensitiveText(stderr).trim() || redactSensitiveText(stdout).trim();
  if (combined.length === 0) {
    return '';
  }
  const lines = combined
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter(
      (line) =>
        !/^(Cloning into |warning: |hint: |From | \* |HEAD is now |Already up to date|remote: (Counting|Compressing|Total|Enumerating|Finding|Writing))/i.test(
          line,
        ),
    );
  const primary = lines.filter((line) => /^(fatal:|error:|remote:)/i.test(line));
  const chosen = primary.length > 0 ? primary.slice(-3) : lines.slice(-3);
  const summary = chosen.join(' / ');
  return summary.length > 500 ? `${summary.slice(0, 500)}…` : summary;
}

function hintForGitFailure(text: string): string {
  if (
    /could not read Username|terminal prompts disabled|Authentication failed|Invalid username or password|HTTP Basic: Access denied|Permission denied \(publickey\)|Host key verification failed|The requested URL returned error: 40[13]|Repository not found|repository .* not found/i.test(
      text,
    )
  ) {
    return '仓库不存在或无权访问：请确认 owner/repo、ref 与 Gitea 部署前缀正确；私有仓库请配置 git credential helper（不要把 token/密码写进 URL），或在 git 配置中用 url.<ssh>.insteadOf 把 https 地址改写为 SSH 远端并配置好 SSH key。';
  }
  if (
    /Could not resolve host|Failed to connect|Connection timed out|Connection refused|Network is unreachable|unable to access|SSL certificate problem|gnutls|TLS|The requested URL returned error: 5\d\d/i.test(
      text,
    )
  ) {
    return '网络或主机不可达：请检查 WSL 网络/代理与 GitHub/Gitea 地址、端口及部署前缀，确认后重试；可先在 WSL 中手动运行 git ls-remote 排查。';
  }
  if (
    /Remote branch .* not found|couldn't find remote ref|invalid reference|not a valid object name|unknown revision|pathspec .* did not match|did not match any file/i.test(
      text,
    )
  ) {
    return '指定的分支/tag（ref）不存在或仓库为空：请检查链接中的 ref 或 add.ref 是否拼写正确；不指定 ref 时使用远端默认分支。';
  }
  if (/not a git repository|does not appear to be a git repository/i.test(text)) {
    return '本地导入目录不是有效的 git 仓库：可能仓库目录被修改或损坏；请移除该仓库后重新添加。';
  }
  return '请检查仓库链接、网络与 git 凭据；可先运行 git ls-remote <clone-url> 验证访问（不要把 token 写入 URL 或命令历史）。';
}

export interface GitFailureContext {
  /** Chinese operation name used in messages, e.g. `克隆仓库`. */
  operation: string;
  timeoutMs: number;
  /** AppError code for generic git failures (e.g. REPO_CLONE_FAILED / REPO_SYNC_FAILED). */
  code: string;
}

function toGitAppError(error: unknown, context: GitFailureContext): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (error instanceof GitExecError) {
    if (error.kind === 'missing') {
      return new AppError(500, 'GIT_NOT_FOUND', '未找到系统 git 命令，无法导入或同步仓库。', {
        details: {
          reason: 'git-missing',
          hint: '请先在 WSL 中安装 git（如 sudo apt-get install git 或 sudo pacman -S git），确认 git --version 可用后重试。',
        },
      });
    }
    if (error.kind === 'timeout') {
      return new AppError(
        504,
        'GIT_TIMEOUT',
        `git ${context.operation}超时（${Math.round(context.timeoutMs / 1000)} 秒）。`,
        {
          details: {
            reason: 'git-timeout',
            hint: '检查网络/代理与仓库地址是否可达；大型仓库或慢网络可稍后重试，网络恢复后重新同步即可。',
          },
        },
      );
    }
    const detail = summarizeGitFailure(error.stderr, error.stdout);
    const hint = hintForGitFailure(`${error.stderr}\n${error.stdout}`);
    const message =
      detail.length > 0
        ? `git ${context.operation}失败：${detail}`
        : `git ${context.operation}失败（退出码 ${error.exitCode ?? '未知'}）。`;
    return new AppError(502, context.code, message, {
      details: { reason: 'git-failed', hint, operation: context.operation },
    });
  }
  if (error instanceof Error) {
    return new AppError(
      502,
      context.code,
      `git ${context.operation}失败：${redactSensitiveText(error.message)}`,
      {
        details: {
          reason: 'git-failed',
          hint: '请确认系统 git 可用且网络/仓库地址正确；可查看服务日志排查详情。',
          operation: context.operation,
        },
      },
    );
  }
  return new AppError(502, context.code, `git ${context.operation}失败。`, {
    details: {
      reason: 'git-failed',
      hint: '请确认系统 git 可用且网络/仓库地址正确。',
      operation: context.operation,
    },
  });
}

/** Run git and map low-level failures to concise, actionable AppErrors. */
export async function runGitWithErrors(
  git: GitExec,
  args: readonly string[],
  context: GitFailureContext,
): Promise<GitCommandResult> {
  try {
    return await git(args, { timeoutMs: context.timeoutMs });
  } catch (error) {
    throw toGitAppError(error, context);
  }
}

function countMarkdownInDirectory(directory: string): number {
  let count = 0;
  const stack: string[] = [directory];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      continue;
    }
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === '.git') {
        continue;
      }
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && isMarkdownPath(entry.name)) {
        count += 1;
      }
    }
  }
  return count;
}

export interface RepoFolderCheck {
  path: string;
  markdownCount: number;
}

/**
 * Verify `<repoRoot>/<folder>` exists, is a real directory (not a symlink or
 * file) and contains at least one `.md`/`.markdown` file.
 */
export function assertRepoFolderPresent(
  repoRoot: string,
  folder: string,
  stage: 'clone' | 'sync' = 'clone',
): RepoFolderCheck {
  const normalized = validateRepoFolder(folder);
  const target = join(repoRoot, ...normalized.split('/'));
  let stat;
  try {
    stat = lstatSync(target);
  } catch {
    stat = undefined;
  }
  if (stat === undefined || !stat.isDirectory()) {
    throw new AppError(
      stage === 'clone' ? 400 : 409,
      'REPO_FOLDER_NOT_FOUND',
      stage === 'clone'
        ? `仓库中不存在目录 ${normalized}（或其不是普通目录），无法作为文档来源。`
        : `同步后的仓库中不存在目录 ${normalized}（可能上游删除了该目录或 ref 指向了不同的代码树）。`,
      {
        details: {
          folder: normalized,
          stage,
          hint:
            stage === 'clone'
              ? '请检查链接是否指向仓库中包含 Markdown 的文件夹，或在添加时显式传入 folder（如 docs、docs/guide）；sparse-checkout 不会导入仓库中的其他内容。'
              : '请检查上游仓库是否仍包含该文件夹以及 ref 是否正确；必要时移除该仓库后重新添加，或恢复上游目录后重试同步。',
        },
      },
    );
  }
  const markdownCount = countMarkdownInDirectory(target);
  if (markdownCount === 0) {
    throw new AppError(
      stage === 'clone' ? 400 : 409,
      'REPO_FOLDER_NOT_FOUND',
      stage === 'clone'
        ? `仓库目录 ${normalized} 中没有 Markdown 文档（.md / .markdown），无法作为文档来源。`
        : `同步后的仓库目录 ${normalized} 中没有 Markdown 文档，无法继续作为文档来源。`,
      {
        details: {
          folder: normalized,
          stage,
          hint:
            stage === 'clone'
              ? '请选择包含 .md/.markdown 文档的文件夹（如 docs、docs/guide），或检查 ref 是否指向正确分支。'
              : '请检查上游仓库是否仍在该文件夹中提供 Markdown 文档，或 ref 是否正确。',
        },
      },
    );
  }
  return { path: target, markdownCount };
}

export interface CloneRepoFolderOptions {
  /** Remote URL (production: http(s); tests may pass `file://`). */
  cloneUrl: string;
  ref: string | null;
  folder: string;
  /** Target checkout directory; must not already exist. */
  repoDir: string;
  git?: GitExec;
  timeoutMs?: number;
}

export interface CloneRepoFolderResult {
  commit: string;
}

async function readHeadStrict(
  git: GitExec,
  repoDir: string,
  timeoutMs: number,
  code: string,
): Promise<string> {
  const result = await runGitWithErrors(git, ['-C', repoDir, 'rev-parse', 'HEAD'], {
    operation: '读取提交',
    timeoutMs,
    code,
  });
  const value = result.stdout.trim();
  if (!/^[0-9a-f]{7,64}$/i.test(value)) {
    throw new AppError(502, code, '无法读取仓库提交哈希，仓库可能不完整。', {
      details: { hint: '请移除后重新添加该仓库；若仍失败请检查 git 版本与网络。' },
    });
  }
  return value;
}

async function readHeadOrNull(
  git: GitExec,
  repoDir: string,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const result = await git(['-C', repoDir, 'rev-parse', '--verify', 'HEAD'], { timeoutMs });
    const value = result.stdout.trim();
    return /^[0-9a-f]{7,64}$/i.test(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Shallow sparse clone of a repository, materializing ONLY `<folder>`.
 * On any failure the partially-created `repoDir` is removed before rethrowing.
 */
export async function cloneRepoFolder(
  options: CloneRepoFolderOptions,
): Promise<CloneRepoFolderResult> {
  const git = options.git ?? createGitExec();
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
  const folder = validateRepoFolder(options.folder);
  const repoDir = options.repoDir;
  const existedBefore = existsSync(repoDir);
  const parent = dirname(repoDir);
  if (existedBefore) {
    throw new ConflictError(`目标目录已存在，拒绝覆盖：${repoDir}`, {
      code: 'REPO_ALREADY_EXISTS',
      details: { path: repoDir, hint: '请换一个仓库名称，或确认并手动清理该目录后重试。' },
    });
  }
  try {
    try {
      mkdirSync(parent, { recursive: true, mode: 0o700 });
    } catch {
      throw new AppError(500, 'REPO_STORAGE_ERROR', `无法创建仓库父目录：${parent}`, {
        details: { hint: '请检查 dataDir/repos 的写入权限与磁盘空间。' },
      });
    }
    const cloneArgs: string[] = ['clone', '--depth', '1', '--filter=blob:none', '--sparse'];
    if (options.ref !== null) {
      cloneArgs.push('--branch', options.ref);
    }
    cloneArgs.push('--', options.cloneUrl, repoDir);
    await runGitWithErrors(git, cloneArgs, {
      operation: '克隆仓库',
      timeoutMs,
      code: 'REPO_CLONE_FAILED',
    });
    await runGitWithErrors(
      git,
      ['-C', repoDir, 'sparse-checkout', 'set', '--no-cone', sparseCheckoutPattern(folder)],
      { operation: '设置 sparse-checkout ', timeoutMs, code: 'REPO_CLONE_FAILED' },
    );
    assertRepoFolderPresent(repoDir, folder, 'clone');
    const commit = await readHeadStrict(git, repoDir, timeoutMs, 'REPO_CLONE_FAILED');
    return { commit };
  } catch (error) {
    if (!existedBefore) {
      try {
        rmSync(repoDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup; the original error is more useful.
      }
    }
    throw error;
  }
}

export interface SyncRepoFolderOptions {
  repoDir: string;
  ref: string | null;
  folder: string;
  git?: GitExec;
  timeoutMs?: number;
}

export interface SyncRepoFolderResult {
  previousCommit: string | null;
  commit: string | null;
  updated: boolean;
}

/**
 * Update an existing checkout in place using `fetch --depth 1` + `reset --hard
 * FETCH_HEAD` (robust on shallow histories and force-pushed fixed refs).
 * Throws `REPO_DIR_MISSING` / `REPO_FOLDER_NOT_FOUND` / git AppErrors.
 */
export async function syncRepoFolder(
  options: SyncRepoFolderOptions,
): Promise<SyncRepoFolderResult> {
  const git = options.git ?? createGitExec();
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
  const folder = validateRepoFolder(options.folder);
  if (!existsSync(options.repoDir)) {
    throw new AppError(
      409,
      'REPO_DIR_MISSING',
      `本地仓库目录不存在，无法同步：${options.repoDir}`,
      {
        details: {
          hint: '本地仓库目录可能已被删除或移动：请移除该仓库后重新添加，或恢复目录后重试。',
        },
      },
    );
  }
  const previousCommit = await readHeadOrNull(git, options.repoDir, timeoutMs);
  const fetchArgs = [
    '-C',
    options.repoDir,
    'fetch',
    '--depth',
    '1',
    'origin',
    options.ref ?? 'HEAD',
  ];
  await runGitWithErrors(git, fetchArgs, {
    operation: '拉取仓库更新',
    timeoutMs,
    code: 'REPO_SYNC_FAILED',
  });
  await runGitWithErrors(git, ['-C', options.repoDir, 'reset', '--hard', 'FETCH_HEAD'], {
    operation: '重置工作区到远端提交',
    timeoutMs,
    code: 'REPO_SYNC_FAILED',
  });
  assertRepoFolderPresent(options.repoDir, folder, 'sync');
  const commit = await readHeadOrNull(git, options.repoDir, timeoutMs);
  return {
    previousCommit,
    commit,
    updated: previousCommit === null || commit === null ? true : previousCommit !== commit,
  };
}
