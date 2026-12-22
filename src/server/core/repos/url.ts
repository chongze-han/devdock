import { join } from 'node:path';
import { AppError } from '../errors/index.js';

/** GitHub and Gitea are the only supported document repository providers. */
export type DocsProvider = 'github' | 'gitea';
export type RepoRefKind = 'tree' | 'branch' | 'tag';

export const REPO_DEFAULT_FOLDER = 'docs';
export const REPO_NAME_MAX_LENGTH = 40;

/** A validated repository URL (or URL plus explicit overrides). */
export interface ParsedRepoSource {
  provider: DocsProvider;
  /** Protocol of the browser URL (also used when rebuilding `sourceUrl`). */
  protocol: 'http:' | 'https:';
  /** Host including non-default port, e.g. `github.com` / `localhost:8080`. */
  host: string;
  owner: string;
  repo: string;
  /** Gitea deployment path prefix without leading/trailing slash (may be ''). */
  prefix: string;
  /** Fixed ref, or null to follow the remote default branch. */
  ref: string | null;
  refKind: RepoRefKind | null;
  /** Explicit folder from a `/tree/...` or `/src/branch|tag/...` URL, or null. */
  pathHint: string | null;
  /** URL passed to `git clone` (always http(s) for production input). */
  cloneUrl: string;
  /** Normalized browser URL without query string / fragment / credentials. */
  sourceUrl: string;
}

export interface RepoSourceOverrides {
  folder?: string;
  ref?: string;
}

const OWNER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REPO_PATTERN = /^[A-Za-z0-9_.][A-Za-z0-9._-]*$/;
const REPO_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FOLDER_FORBIDDEN_GLOB = /[*?[]/;

/** True for NUL, ASCII control characters and DEL (avoids a control-char regex). */
function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function invalidFolder(message: string, reason: string, hint?: string): never {
  throw new AppError(400, 'REPO_INVALID_FOLDER', `文档目录路径无效：${message}`, {
    details: {
      reason,
      hint:
        hint ??
        '请传入仓库根下的 POSIX 相对目录（如 docs、docs/guide、CR-2026-001/docs）；不能是绝对路径，不能包含 ..、反斜杠、NUL、控制字符或通配符。',
    },
  });
}

/**
 * Normalize and validate a docs folder. The result is always a POSIX relative
 * path with no `.` / `..` / empty segments and no glob characters, so it is
 * safe to use as both a filesystem path and a sparse-checkout pattern.
 */
export function validateRepoFolder(raw: string): string {
  if (typeof raw !== 'string') {
    invalidFolder('必须是字符串', 'not-string');
  }
  const value = raw.trim();
  if (value.length === 0) {
    invalidFolder('不能为空', 'empty', '请指定仓库中包含 Markdown 文档的文件夹，例如 docs。');
  }
  if (value.length > 512) {
    invalidFolder(`路径过长（${value.length} 字符，最多 512）`, 'too-long');
  }
  if (hasControlChars(value)) {
    invalidFolder('不能包含 NUL 或控制字符', 'control-char');
  }
  if (value.includes('\\')) {
    invalidFolder('不能包含反斜杠（请使用 / 分隔的 POSIX 路径）', 'backslash');
  }
  if (value.startsWith('/')) {
    invalidFolder('必须是仓库内的相对路径，不能以 / 开头', 'absolute');
  }
  if (/^[A-Za-z]:/.test(value)) {
    invalidFolder('不能是带盘符的绝对路径', 'drive-path');
  }
  if (FOLDER_FORBIDDEN_GLOB.test(value)) {
    invalidFolder('不能包含 *、?、[ 等通配符', 'wildcard');
  }
  const segments: string[] = [];
  for (const segment of value.split('/')) {
    if (segment === '') {
      continue;
    }
    if (segment === '.' || segment === '..' || segment.includes('..')) {
      invalidFolder('不能包含 . 或 .. 路径段', 'dot-segment');
    }
    if (segment.toLowerCase() === '.git') {
      invalidFolder('不能指向 .git 内部目录', 'git-dir');
    }
    if (segment.length > 255) {
      invalidFolder('单个路径段过长（最多 255 字符）', 'segment-too-long');
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    invalidFolder('不能为空', 'empty');
  }
  return segments.join('/');
}

/** Validate a fixed git ref (branch/tag/commit-ish) without invoking git. */
export function validateRepoRef(raw: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const hint =
    'ref 可以是分支名或 tag 名（如 main、v1.0、release/1.0）；不能包含 ..、空格、~ ^ : ? * [ \\ 或控制字符，不能以 - 或 / 开头/结尾。';
  const fail = (message: string, reason: string): never => {
    throw new AppError(400, 'REPO_INVALID_REF', message, {
      details: { reason, hint },
    });
  };
  if (value.length === 0) {
    fail('ref 不能为空；如未指定分支/tag，请省略 ref 使用默认分支。', 'empty');
  }
  if (value.length > 255) {
    fail('ref 过长（最多 255 个字符）。', 'too-long');
  }
  if (
    hasControlChars(value) ||
    /[\s~^:?*[\]\\]/.test(value) ||
    value === '@' ||
    value.startsWith('-') ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.endsWith('.') ||
    value.includes('..') ||
    value.includes('//') ||
    value.includes('@{') ||
    value.endsWith('.lock')
  ) {
    fail(`ref 无效：${value.slice(0, 80)}`, 'invalid');
  }
  for (const segment of value.split('/')) {
    if (
      segment.length === 0 ||
      segment.startsWith('.') ||
      segment.endsWith('.') ||
      segment.endsWith('.lock')
    ) {
      fail(`ref 无效：${value.slice(0, 80)}`, 'invalid');
    }
  }
  return value;
}

function encodePosixPath(path: string): string {
  return path
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function stripGitSuffix(segment: string): string {
  return segment.endsWith('.git') ? segment.slice(0, -4) : segment;
}

/** Rebuild the normalized browser URL for a source (no query/fragment/userinfo). */
export function buildRepoSourceUrl(
  source: Pick<
    ParsedRepoSource,
    'provider' | 'protocol' | 'host' | 'owner' | 'repo' | 'prefix' | 'ref' | 'refKind' | 'pathHint'
  >,
): string {
  const origin = `${source.protocol}//${source.host}`;
  const prefixPath = source.prefix.length > 0 ? `/${encodePosixPath(source.prefix)}` : '';
  const repoPath = `${prefixPath}/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}`;
  if (source.ref === null) {
    return `${origin}${repoPath}`;
  }
  const ref = encodeURIComponent(source.ref);
  const hint = source.pathHint === null ? '' : encodePosixPath(source.pathHint);
  if (source.provider === 'github') {
    return `${origin}${repoPath}/tree/${ref}${hint.length > 0 ? `/${hint}` : ''}`;
  }
  const kind = source.refKind === 'tag' ? 'tag' : 'branch';
  return `${origin}${repoPath}/src/${kind}/${ref}${hint.length > 0 ? `/${hint}` : ''}`;
}

const ILLEGAL_URL_PATH_MESSAGE = '仓库链接的路径包含非法路径段（不允许 . / .. / 反斜杠 / NUL）。';
const ILLEGAL_URL_PATH_HINT =
  '请提供规范的 GitHub/Gitea 仓库或 docs 文件夹链接，例如 https://github.com/owner/repo 或 https://github.com/owner/repo/tree/main/docs；不要包含 .. 或编码后的路径穿越。';

function failUrl(message: string, reason: string, hint?: string): never {
  throw new AppError(400, 'REPO_INVALID_URL', message, {
    details: { reason, ...(hint === undefined ? {} : { hint }) },
  });
}

/**
 * Scan the raw (pre-`new URL`) path before URL normalization can silently
 * collapse `..` / `%2e%2e` segments or turn backslashes into slashes.
 */
function scanRawUrlPath(input: string): void {
  const schemeIndex = input.indexOf('://');
  if (schemeIndex < 0) {
    return;
  }
  const pathStart = input.indexOf('/', schemeIndex + 3);
  if (pathStart < 0) {
    return;
  }
  let rawPath = input.slice(pathStart);
  const stopIndex = rawPath.search(/[?#]/);
  if (stopIndex >= 0) {
    rawPath = rawPath.slice(0, stopIndex);
  }
  if (rawPath.includes('\\')) {
    failUrl(ILLEGAL_URL_PATH_MESSAGE, 'illegal-path', ILLEGAL_URL_PATH_HINT);
  }
  for (const rawSegment of rawPath.split('/')) {
    if (rawSegment.length === 0) {
      continue;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      failUrl('仓库链接的路径包含无效的百分号编码。', 'invalid-encoding');
    }
    if (hasControlChars(decoded) || decoded.includes('\\')) {
      failUrl(ILLEGAL_URL_PATH_MESSAGE, 'illegal-path', ILLEGAL_URL_PATH_HINT);
    }
    for (const part of decoded.split('/')) {
      if (part === '.' || part === '..') {
        failUrl(ILLEGAL_URL_PATH_MESSAGE, 'illegal-path', ILLEGAL_URL_PATH_HINT);
      }
    }
  }
}

function decodePathSegments(rawPath: string): string[] {
  const rawSegments = rawPath.split('/').filter((segment) => segment.length > 0);
  let decoded: string[];
  try {
    decoded = rawSegments.map((segment) => decodeURIComponent(segment));
  } catch {
    failUrl('仓库链接的路径包含无效的百分号编码。', 'invalid-encoding');
  }
  for (const segment of decoded) {
    if (
      segment.length === 0 ||
      segment === '.' ||
      segment === '..' ||
      segment.includes('\\') ||
      hasControlChars(segment)
    ) {
      failUrl(ILLEGAL_URL_PATH_MESSAGE, 'illegal-path', ILLEGAL_URL_PATH_HINT);
    }
  }
  return decoded;
}

function validateOwnerRepo(value: string, label: 'owner' | 'repo'): string {
  const pattern = label === 'owner' ? OWNER_PATTERN : REPO_PATTERN;
  if (value.length === 0 || value.length > 100 || !pattern.test(value) || /^\.+$/.test(value)) {
    failUrl(
      `仓库链接中的 ${label} 无效。`,
      label === 'owner' ? 'invalid-owner' : 'invalid-repo',
      '链接应形如 https://github.com/<owner>/<repo> 或 Gitea 的 .../<owner>/<repo>；owner/repo 只能包含字母、数字、点、下划线和连字符。',
    );
  }
  return value;
}

function missingOwnerRepo(): never {
  failUrl(
    '无法从链接中解析 owner/repo。',
    'missing-owner-repo',
    '支持的链接形式：https://github.com/<owner>/<repo>、https://github.com/<owner>/<repo>/tree/<ref>[/<folder>]；Gitea：https://<host>[/<prefix>]/<owner>/<repo> 或 .../src/branch/<ref>[/<folder>]（/src/tag/<ref> 亦可）。',
  );
}

/**
 * Parse a GitHub or Gitea browser URL into a validated repository source.
 * Rejects non-http(s) schemes, embedded credentials, query strings/fragments,
 * path traversal and malformed owner/repo/ref/folder. `pathHint` is the folder
 * from `/tree/...` or `/src/branch|tag/...` links, or null when absent.
 */
export function parseRepoUrl(raw: string): ParsedRepoSource {
  const input = typeof raw === 'string' ? raw.trim() : '';
  if (input.length === 0) {
    failUrl(
      '请提供 GitHub 或 Gitea 仓库链接。',
      'empty',
      '例如 https://github.com/owner/repo 或 Gitea 的 http://localhost:8080/gitea/owner/repo。',
    );
  }
  if (input.length > 2048) {
    failUrl('仓库链接过长（最多 2048 字符）。', 'too-long');
  }
  scanRawUrlPath(input);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    failUrl(
      '仓库链接格式无效，请粘贴完整的 http/https 链接。',
      'invalid-format',
      '例如 https://github.com/owner/repo。',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    failUrl(
      `仅支持 http/https 仓库链接，收到：${url.protocol}`,
      'unsupported-protocol',
      '生产导入只接受 http(s)；SSH 远端请通过 git 的 url.<ssh>.insteadOf 或 credential helper 配合 https 链接使用。',
    );
  }
  if (url.username.length > 0 || url.password.length > 0) {
    failUrl(
      '仓库链接不能包含用户名或密码（含 token）。',
      'credentials-not-allowed',
      '请删除 URL 中的凭据：私有仓库用 git credential helper 或 git 的 url.<ssh>.insteadOf 改写为 SSH 远端；devdock 不会保存或记录凭据。',
    );
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    failUrl(
      '仓库链接不能包含查询串（?）或片段（#）。',
      'query-or-fragment-not-allowed',
      '请只保留仓库地址/树路径本身；devdock 不会保存查询串，也拒绝可能携带 token 的 URL。',
    );
  }
  if (url.hostname.length === 0) {
    failUrl('仓库链接缺少主机名。', 'missing-host');
  }
  const rawPath = url.pathname;
  if (rawPath.includes('\\') || hasControlChars(rawPath)) {
    failUrl('仓库链接的路径包含非法字符（反斜杠 / NUL / 控制字符）。', 'illegal-path');
  }
  const segments = decodePathSegments(rawPath);
  if (segments.length < 2) {
    missingOwnerRepo();
  }
  const hostname = url.hostname.toLowerCase();
  const host = url.host.toLowerCase();
  const protocol: 'http:' | 'https:' = url.protocol === 'https:' ? 'https:' : 'http:';
  const isGithub = hostname === 'github.com' || hostname === 'www.github.com';

  if (isGithub) {
    const owner = validateOwnerRepo(segments[0] ?? '', 'owner');
    const repo = validateOwnerRepo(stripGitSuffix(segments[1] ?? ''), 'repo');
    let ref: string | null = null;
    let refKind: RepoRefKind | null = null;
    let pathHint: string | null = null;
    if (segments.length > 2) {
      if (segments[2] !== 'tree') {
        failUrl(
          '无法识别的 GitHub 链接。',
          'unsupported-github-path',
          '支持 https://github.com/<owner>/<repo>[.git] 与 https://github.com/<owner>/<repo>/tree/<ref>[/<folder>]（例如 .../tree/main/docs）。',
        );
      }
      const rawRef = segments[3];
      if (rawRef === undefined) {
        failUrl(
          'GitHub /tree/ 链接缺少 ref（分支/tag 名）。',
          'missing-ref',
          '例如 https://github.com/owner/repo/tree/main/docs；若使用默认分支，直接用 https://github.com/owner/repo 即可。',
        );
      }
      ref = validateRepoRef(rawRef);
      refKind = 'tree';
      if (segments.length > 4) {
        pathHint = validateRepoFolder(segments.slice(4).join('/'));
      }
    }
    const built = {
      provider: 'github' as const,
      protocol,
      host: 'github.com',
      owner,
      repo,
      prefix: '',
      ref,
      refKind,
      pathHint,
    };
    return {
      ...built,
      cloneUrl: `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`,
      sourceUrl: buildRepoSourceUrl(built),
    };
  }

  // Gitea (or any self-hosted forge using Gitea's URL layout).
  let marker = -1;
  for (let index = segments.length - 3; index >= 2; index -= 1) {
    const kind = segments[index + 1];
    if (segments[index] === 'src' && (kind === 'branch' || kind === 'tag')) {
      marker = index;
      break;
    }
  }
  if (marker < 0) {
    for (let index = segments.length - 2; index >= 2; index -= 1) {
      const kind = segments[index + 1];
      if (segments[index] === 'src' && (kind === 'branch' || kind === 'tag')) {
        failUrl(
          'Gitea /src/branch/ 或 /src/tag/ 链接缺少 ref（分支/tag 名）。',
          'missing-ref',
          '例如 http://localhost:8080/gitea/owner/repo/src/branch/main/docs；省略 ref 请直接用仓库根链接。',
        );
      }
    }
  }
  let owner: string;
  let repo: string;
  let prefixSegments: string[];
  let ref: string | null = null;
  let refKind: RepoRefKind | null = null;
  let pathHint: string | null = null;
  if (marker >= 0) {
    owner = validateOwnerRepo(segments[marker - 2] ?? '', 'owner');
    repo = validateOwnerRepo(stripGitSuffix(segments[marker - 1] ?? ''), 'repo');
    prefixSegments = segments.slice(0, marker - 2);
    const rawRef = segments[marker + 2];
    if (rawRef === undefined) {
      failUrl(
        'Gitea 浏览器链接缺少 ref（分支/tag 名）。',
        'missing-ref',
        '例如 http://localhost:8080/gitea/owner/repo/src/branch/main/docs。',
      );
    }
    ref = validateRepoRef(rawRef);
    refKind = segments[marker + 1] === 'tag' ? 'tag' : 'branch';
    if (segments.length > marker + 3) {
      pathHint = validateRepoFolder(segments.slice(marker + 3).join('/'));
    }
  } else {
    prefixSegments = segments.slice(0, Math.max(0, segments.length - 2));
    owner = validateOwnerRepo(segments[segments.length - 2] ?? '', 'owner');
    repo = validateOwnerRepo(stripGitSuffix(segments[segments.length - 1] ?? ''), 'repo');
  }
  for (const segment of prefixSegments) {
    if (segment === '.' || segment === '..' || segment.includes('\\') || hasControlChars(segment)) {
      failUrl('Gitea 部署前缀包含非法路径段。', 'illegal-path');
    }
  }
  const prefix = prefixSegments.join('/');
  if (prefix.length > 1024) {
    failUrl('Gitea 部署前缀过长（最多 1024 个字符）。', 'prefix-too-long');
  }
  const prefixPath = prefix.length > 0 ? `/${encodePosixPath(prefix)}` : '';
  const clonePath = `${prefixPath}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`;
  const built = {
    provider: 'gitea' as const,
    protocol,
    host,
    owner,
    repo,
    prefix,
    ref,
    refKind,
    pathHint,
  };
  return {
    ...built,
    cloneUrl: `${protocol}//${host}${clonePath}`,
    sourceUrl: buildRepoSourceUrl(built),
  };
}

/**
 * Apply explicit folder/ref overrides on top of a parsed URL and rebuild the
 * normalized browser URL. Passing `folder` replaces any URL path hint.
 */
export function applyRepoOverrides(
  source: ParsedRepoSource,
  overrides: RepoSourceOverrides,
): ParsedRepoSource {
  const pathHint =
    overrides.folder !== undefined ? validateRepoFolder(overrides.folder) : source.pathHint;
  let ref = source.ref;
  let refKind = source.refKind;
  if (overrides.ref !== undefined) {
    ref = validateRepoRef(overrides.ref);
    refKind = source.provider === 'github' ? 'tree' : source.refKind === 'tag' ? 'tag' : 'branch';
  }
  const built = {
    provider: source.provider,
    protocol: source.protocol,
    host: source.host,
    owner: source.owner,
    repo: source.repo,
    prefix: source.prefix,
    ref,
    refKind,
    pathHint,
  };
  return {
    ...source,
    ...built,
    sourceUrl: buildRepoSourceUrl(built),
  };
}

/**
 * Default display title for a chosen docs folder:
 * - root `docs` → repository name
 * - `<parent>/docs` → parent folder basename (e.g. `CR-2026-001`)
 * - any other folder → folder basename
 */
export function titleForFolder(folder: string, repo: string): string {
  const normalized = validateRepoFolder(folder);
  const segments = normalized.split('/');
  const basename = segments[segments.length - 1] ?? normalized;
  let title: string;
  if (basename.toLowerCase() === 'docs') {
    title = segments.length === 1 ? repo : (segments[segments.length - 2] ?? repo);
  } else {
    title = basename;
  }
  const trimmed = title.trim();
  const fallback = trimmed.length > 0 ? trimmed : repo.trim() || 'repo';
  return fallback.slice(0, 120);
}

function rawRepoSlug(base: string): string {
  const folded = base
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  let slug = folded.replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/g, '');
  slug = slug.replace(/-{2,}/g, '-').replace(/[-._]+$/g, '');
  if (slug.length > REPO_NAME_MAX_LENGTH) {
    slug = slug.slice(0, REPO_NAME_MAX_LENGTH).replace(/[-._]+$/g, '');
  }
  return slug;
}

/** Lowercase, config-valid slug for a repository name; falls back to `repo`. */
export function slugifyRepoName(base: string): string {
  return rawRepoSlug(base) || 'repo';
}

/**
 * Pick a unique root name from `base`, adding `-2`, `-3` … on case-insensitive
 * conflicts while staying within `maxLength` characters. Empty/Chinese slugs
 * fall back to `repo` (`repo-2`, ...).
 */
export function allocateRepoName(
  base: string,
  taken: Iterable<string>,
  maxLength: number = REPO_NAME_MAX_LENGTH,
): string {
  const takenSet = new Set<string>();
  for (const name of taken) {
    takenSet.add(name.toLowerCase());
  }
  const slug = rawRepoSlug(base) || 'repo';
  for (let index = 1; index <= 9999; index += 1) {
    const suffix = index === 1 ? '' : `-${index}`;
    const room = Math.max(1, maxLength - suffix.length);
    let stem = slug.slice(0, room).replace(/[-._]+$/g, '');
    if (stem.length === 0) {
      stem = 'repo'.slice(0, room);
    }
    const candidate = `${stem}${suffix}`;
    if (!takenSet.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  throw new AppError(
    500,
    'REPO_NAME_EXHAUSTED',
    '无法为仓库分配可用的名称（已尝试 9999 个后缀）。',
    {
      details: { hint: '请清理不再使用的文档仓库后重试。' },
    },
  );
}

/**
 * Allocate a root name from the title first, then the repository name, then
 * `repo` — so a Chinese title on `acme/handbook` still yields `handbook`.
 */
export function allocateRepoNameFromTitle(
  title: string,
  repo: string,
  taken: Iterable<string>,
  maxLength: number = REPO_NAME_MAX_LENGTH,
): string {
  const base = rawRepoSlug(title) || rawRepoSlug(repo) || 'repo';
  return allocateRepoName(base, taken, maxLength);
}

export function getReposDir(dataDir: string): string {
  return join(dataDir, 'repos');
}

/** Validate a repo/root name (used as the doc-id namespace and directory name). */
export function assertValidRepoName(name: string): string {
  if (name.length === 0 || name.length > REPO_NAME_MAX_LENGTH || !REPO_NAME_PATTERN.test(name)) {
    throw new AppError(400, 'REPO_INVALID_NAME', `仓库名称无效：${name.slice(0, 80) || '（空）'}`, {
      details: {
        reason: 'invalid-name',
        hint: '名称需匹配 [A-Za-z0-9][A-Za-z0-9._-]*，最长 40 个字符。',
      },
    });
  }
  return name;
}

/** `<dataDir>/repos/<name>` — the git checkout of an imported repository. */
export function getRepoDir(dataDir: string, name: string): string {
  return join(getReposDir(dataDir), assertValidRepoName(name));
}

/** `<dataDir>/repos/<name>/<folder>` — the selected docs folder inside the checkout. */
export function getRepoDocsPath(dataDir: string, name: string, folder: string): string {
  const repoDir = getRepoDir(dataDir, name);
  const normalized = validateRepoFolder(folder);
  return join(repoDir, ...normalized.split('/'));
}

/** Sparse-checkout pattern that materializes ONLY the selected folder. */
export function sparseCheckoutPattern(folder: string): string {
  return `/${validateRepoFolder(folder)}/**`;
}

export function isMarkdownPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}
