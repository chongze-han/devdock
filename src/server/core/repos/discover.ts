import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  docRepoDiscoverRequestSchema,
  docRepoDiscoverResponseSchema,
  type DocRepoDiscoverRequest,
  type DocRepoDiscoverResponse,
  type DocRepoFolderCandidate,
} from '@shared/index.js';
import { AppError } from '../errors/index.js';
import { GIT_TIMEOUT_MS, createGitExec, runGitWithErrors, type GitExec } from './git.js';
import { parseRepoRequest } from './request.js';
import {
  applyRepoOverrides,
  getReposDir,
  isMarkdownPath,
  parseRepoUrl,
  titleForFolder,
  validateRepoFolder,
} from './url.js';

export interface ComputeCandidatesOptions {
  repo: string;
  /** Folder hint from the URL (`/tree/<ref>/<folder>` etc.), if any. */
  pathHint?: string | null;
}

function normalizeTreeFiles(files: readonly string[]): string[] {
  const result: string[] = [];
  for (const raw of files) {
    const path = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (path.length === 0 || path.startsWith('/')) {
      continue;
    }
    const segments = path.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      continue;
    }
    result.push(path);
  }
  return result;
}

/**
 * Derive docs-folder candidates from a `git ls-tree -r --name-only` file list.
 *
 * Candidates are every directory whose basename is `docs` (case-insensitive)
 * and that contains at least one `.md`/`.markdown` file in its subtree, plus
 * the URL path hint when it contains Markdown. Recommendation order:
 * 1. a valid path hint; 2. root `docs`; 3. the only candidate; otherwise none.
 */
export function computeFolderCandidates(
  files: readonly string[],
  options: ComputeCandidatesOptions,
): DocRepoFolderCandidate[] {
  const normalizedFiles = normalizeTreeFiles(files);
  const markdownFiles = normalizedFiles.filter((file) => isMarkdownPath(file));

  const directories = new Set<string>();
  for (const file of markdownFiles) {
    let slash = file.lastIndexOf('/');
    while (slash > 0) {
      const directory = file.slice(0, slash);
      directories.add(directory);
      slash = directory.lastIndexOf('/');
    }
  }

  let hint: string | null = null;
  if (options.pathHint !== undefined && options.pathHint !== null) {
    try {
      hint = validateRepoFolder(options.pathHint);
    } catch {
      hint = null;
    }
  }

  const countMarkdownUnder = (directory: string): number => {
    const prefix = `${directory}/`;
    let count = 0;
    for (const file of markdownFiles) {
      if (file.startsWith(prefix)) {
        count += 1;
      }
    }
    return count;
  };

  const candidatePaths = new Set<string>();
  for (const directory of directories) {
    const basename = directory.slice(directory.lastIndexOf('/') + 1);
    if (basename.toLowerCase() === 'docs' && countMarkdownUnder(directory) > 0) {
      candidatePaths.add(directory);
    }
  }
  if (hint !== null && countMarkdownUnder(hint) > 0) {
    candidatePaths.add(hint);
  }

  const paths = [...candidatePaths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const hintCandidate = hint !== null && candidatePaths.has(hint) ? hint : null;
  const rootDocs = paths.find((path) => path.toLowerCase() === 'docs') ?? null;
  let recommendedPath: string | null = null;
  if (hintCandidate !== null) {
    recommendedPath = hintCandidate;
  } else if (rootDocs !== null) {
    recommendedPath = rootDocs;
  } else if (paths.length === 1) {
    recommendedPath = paths[0] ?? null;
  }

  return paths.map((path) => ({
    path,
    title: titleForFolder(path, options.repo),
    markdownCount: countMarkdownUnder(path),
    recommended: path === recommendedPath,
  }));
}

export interface DiscoverRepoOptions extends DocRepoDiscoverRequest {
  /** Absolute data directory; temporary clones live under `<dataDir>/repos/.discover-*`. */
  dataDir: string;
  git?: GitExec;
  timeoutMs?: number;
}

/**
 * Read-only remote discovery: shallow/no-checkout clone into a temporary
 * `.discover-*` directory, list files via `ls-tree`, compute candidates, and
 * always remove the temporary directory. No database or persistent repo state
 * is written.
 */
export async function discoverRepo(options: DiscoverRepoOptions): Promise<DocRepoDiscoverResponse> {
  const request = parseRepoRequest(docRepoDiscoverRequestSchema, {
    url: options.url,
    ...(options.ref === undefined ? {} : { ref: options.ref }),
  });
  const parsed = applyRepoOverrides(parseRepoUrl(request.url), {
    ...(request.ref === undefined ? {} : { ref: request.ref }),
  });
  const git = options.git ?? createGitExec();
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
  const reposDir = resolve(getReposDir(options.dataDir));
  try {
    mkdirSync(reposDir, { recursive: true, mode: 0o700 });
  } catch {
    throw new AppError(500, 'REPO_STORAGE_ERROR', `无法创建仓库目录：${reposDir}`, {
      details: { hint: '请检查 dataDir 的写入权限与磁盘空间。' },
    });
  }
  const tempDir = join(reposDir, `.discover-${randomBytes(6).toString('hex')}`);
  try {
    const cloneArgs: string[] = ['clone', '--depth', '1', '--filter=blob:none', '--no-checkout'];
    if (parsed.ref !== null) {
      cloneArgs.push('--branch', parsed.ref);
    }
    cloneArgs.push('--', parsed.cloneUrl, tempDir);
    await runGitWithErrors(git, cloneArgs, {
      operation: '克隆仓库（发现文档目录）',
      timeoutMs,
      code: 'REPO_CLONE_FAILED',
    });
    const listed = await runGitWithErrors(
      git,
      ['-C', tempDir, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', '-z', 'HEAD'],
      { operation: '列出仓库文件', timeoutMs, code: 'REPO_DISCOVER_FAILED' },
    );
    const files = listed.stdout.includes('\0')
      ? listed.stdout.split('\0')
      : listed.stdout.split(/\r?\n/);
    const candidates = computeFolderCandidates(files, {
      repo: parsed.repo,
      pathHint: parsed.pathHint,
    });
    return docRepoDiscoverResponseSchema.parse({
      provider: parsed.provider,
      host: parsed.host,
      owner: parsed.owner,
      repo: parsed.repo,
      sourceUrl: parsed.sourceUrl,
      ref: parsed.ref,
      candidates,
    });
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of the discovery clone.
    }
  }
}
