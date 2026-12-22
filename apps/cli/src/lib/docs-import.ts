import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  devdockConfigSchema,
  docStatsSchema,
  reindexResponseSchema,
  type DevdockConfig,
  type DocStats,
  type DocsRootConfig,
  type ReindexResponse,
} from '@devdock/shared';
import {
  ApiRequestError,
  createControlApiClient,
  isControlReachable,
  toCliError,
} from './api-client.js';
import { loadCliConfig, saveCliConfig } from './config.js';
import type { CliRuntime } from './context.js';
import { CliError, UsageError } from './errors.js';
import { openLocalIndexer, type ReindexOutcome } from './index-service.js';
import { slugifyRootName, validateRootName } from '../prompts/wizard.js';

/**
 * GitHub / Gitea `./docs` import domain logic.
 *
 * This module is intentionally self-contained and testable:
 * - URL parsing, path/ref validation, root-name allocation and metadata are
 *   pure (no network, no filesystem);
 * - clone/sync primitives accept an injectable `GitExec` (the production
 *   runner uses `execFile('git', args)` with an argument array and never a
 *   shell), and tests may use `file://` clone URLs locally;
 * - high-level service functions accept a `CliRuntime` so git, fetch and the
 *   indexer factory can be replaced in tests.
 *
 * Only `parseDocsUrl` enforces http(s); it is the single gate for user input.
 * Metadata may contain a `file:` clone URL when it was produced by tests via
 * the lower-level `addDocsRoot` entry point — production imports always go
 * through `parseDocsUrl` first.
 */

/* -------------------------------------------------------------------------- */
/* Constants / shared types                                                    */
/* -------------------------------------------------------------------------- */

export const DOCS_DEFAULT_SUBDIR = 'docs';
export const DOCS_MAX_ROOTS = 32;
export const DOCS_MAX_ROOT_NAME_LENGTH = 40;
export const DOCS_GIT_TIMEOUT_MS = 120_000;

export type DocsProvider = 'github' | 'gitea';
export type DocsRefKind = 'branch' | 'tag' | 'tree';

/** A validated import source parsed from a browser URL (plus CLI overrides). */
export interface ParsedDocsSource {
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
  refKind: DocsRefKind | null;
  /** POSIX relative path inside the repo (default `docs`). */
  subdir: string;
  /** URL passed to `git clone` (always http(s) for production input). */
  cloneUrl: string;
  /** Normalized browser URL without query string / fragment / credentials. */
  sourceUrl: string;
}

export interface DocsSourceOverrides {
  path?: string;
  ref?: string;
}

/** Non-sensitive metadata persisted at `<dataDir>/repos/<rootName>.source.json`. */
export interface DocsSourceMetadata {
  version: 1;
  name: string;
  provider: DocsProvider;
  host: string;
  owner: string;
  repo: string;
  prefix: string;
  ref: string | null;
  refKind: DocsRefKind | null;
  subdir: string;
  cloneUrl: string;
  sourceUrl: string;
  addedAt: string;
  lastSyncedAt?: string;
  lastCommit?: string;
}

/* -------------------------------------------------------------------------- */
/* Validation: root names, subdir, ref, owner/repo                            */
/* -------------------------------------------------------------------------- */

const ROOT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OWNER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REPO_PATTERN = /^[A-Za-z0-9_.][A-Za-z0-9._-]*$/;
const SUBDIR_FORBIDDEN_GLOB = /[*?[]/;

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

function failSubdir(message: string, hint?: string): never {
  throw new UsageError(`子目录路径无效：${message}`, {
    hint:
      hint ??
      '请传入仓库根下的 POSIX 相对目录（默认 docs），例如 `--path docs` 或 `--path docs/guide`；不能是绝对路径，不能包含 ..、反斜杠、NUL、控制字符或通配符。',
  });
}

/**
 * Normalize and validate a docs subdirectory. The result is always a POSIX
 * relative path with no `.` / `..` / empty segments and no glob characters, so
 * it is safe to use as both a filesystem path and a sparse-checkout pattern.
 */
export function validateDocsSubdir(raw: string): string {
  if (typeof raw !== 'string') {
    failSubdir('必须是字符串');
  }
  const value = raw.trim();
  if (value.length === 0) {
    failSubdir(
      '不能为空',
      '默认取仓库中的 docs 目录；如需指定请传入相对目录，例如 `--path docs/guide`。',
    );
  }
  if (value.length > 512) {
    failSubdir(`路径过长（${value.length} 字符，最多 512）`);
  }
  if (hasControlChars(value)) {
    failSubdir('不能包含 NUL 或控制字符');
  }
  if (value.includes('\\')) {
    failSubdir('不能包含反斜杠（请使用 / 分隔的 POSIX 路径）');
  }
  if (value.startsWith('/')) {
    failSubdir('必须是仓库内的相对路径，不能以 / 开头');
  }
  if (/^[A-Za-z]:/.test(value)) {
    failSubdir('不能是带盘符的绝对路径');
  }
  if (SUBDIR_FORBIDDEN_GLOB.test(value)) {
    failSubdir('不能包含 *、?、[ 等通配符（sparse-checkout 会按字面路径处理）');
  }
  const segments: string[] = [];
  for (const segment of value.split('/')) {
    if (segment === '') {
      // Collapse repeated/trailing slashes; a path made only of slashes was handled above.
      continue;
    }
    if (segment === '.' || segment === '..' || segment.includes('..')) {
      failSubdir('不能包含 . 或 .. 路径段');
    }
    if (segment.toLowerCase() === '.git') {
      failSubdir('不能指向 .git 内部目录');
    }
    if (segment.length > 255) {
      failSubdir('单个路径段过长（最多 255 字符）');
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    failSubdir('不能为空');
  }
  return segments.join('/');
}

/**
 * Validate a fixed git ref (branch/tag/commit-ish) without invoking git.
 * Mirrors `git check-ref-format` rules closely enough to reject traversal,
 * option injection and refs git itself would refuse.
 */
export function validateDocsRef(raw: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const hint =
    'ref 可以是分支名或 tag 名（如 main、v1.0、release/1.0）；不要包含 ..、空格、~ ^ : ? * [ \\ 或控制字符，不能以 - 或 / 开头/结尾。';
  if (value.length === 0) {
    throw new UsageError('ref 不能为空；如未指定分支/tag，请省略 --ref 使用默认分支。', { hint });
  }
  if (value.length > 255) {
    throw new UsageError('ref 过长（最多 255 个字符）。', { hint });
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
    throw new UsageError(`ref 无效：${value}`, { hint });
  }
  for (const segment of value.split('/')) {
    if (
      segment.length === 0 ||
      segment.startsWith('.') ||
      segment.endsWith('.') ||
      segment.endsWith('.lock')
    ) {
      throw new UsageError(`ref 无效：${value}`, { hint });
    }
  }
  return value;
}

function validateOwnerRepo(value: string, label: 'owner' | 'repo'): string {
  const pattern = label === 'owner' ? OWNER_PATTERN : REPO_PATTERN;
  if (value.length === 0 || value.length > 100 || !pattern.test(value) || /^\.+$/.test(value)) {
    throw new UsageError(`仓库链接中的 ${label} 无效：${value || '（空）'}`, {
      hint: '链接应形如 https://github.com/<owner>/<repo> 或 Gitea 的 .../<owner>/<repo>；owner/repo 只能包含字母、数字、点、下划线和连字符。',
    });
  }
  return value;
}

/* -------------------------------------------------------------------------- */
/* Root naming                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Pick a root name from the repo slug. Conflicts (case-insensitive) get a
 * `-2` / `-3` … suffix while staying within `maxLength` characters.
 */
export function allocateRootName(
  base: string,
  taken: Iterable<string>,
  maxLength: number = DOCS_MAX_ROOT_NAME_LENGTH,
): string {
  const takenSet = new Set<string>();
  for (const name of taken) {
    takenSet.add(name.toLowerCase());
  }
  const slug = slugifyRootName(base);
  for (let index = 1; index <= 9999; index += 1) {
    const suffix = index === 1 ? '' : `-${index}`;
    let stem = slug;
    const room = maxLength - suffix.length;
    if (stem.length > room) {
      stem = stem
        .slice(0, Math.max(1, room))
        .replace(/[-._]+$/g, '')
        .slice(0, Math.max(1, room));
    }
    const candidate = `${stem}${suffix}`;
    if (!takenSet.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  throw new CliError(`无法为仓库 ${base} 分配可用的文档根名称（已尝试 9999 个后缀）。`, {
    hint: '请用 `--name <name>` 指定一个未被占用的名称，或先清理 <dataDir>/repos 下不再使用的导入目录。',
  });
}

/* -------------------------------------------------------------------------- */
/* URL parsing                                                                 */
/* -------------------------------------------------------------------------- */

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
export function buildDocsSourceUrl(
  source: Pick<
    ParsedDocsSource,
    'provider' | 'protocol' | 'host' | 'owner' | 'repo' | 'prefix' | 'ref' | 'refKind' | 'subdir'
  >,
): string {
  const origin = `${source.protocol}//${source.host}`;
  const prefixPath = source.prefix.length > 0 ? `/${encodePosixPath(source.prefix)}` : '';
  const repoPath = `${prefixPath}/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}`;
  if (source.ref === null) {
    return `${origin}${repoPath}`;
  }
  const ref = encodeURIComponent(source.ref);
  const subdir = encodePosixPath(source.subdir);
  if (source.provider === 'github') {
    return `${origin}${repoPath}/tree/${ref}${subdir.length > 0 ? `/${subdir}` : ''}`;
  }
  const kind = source.refKind === 'tag' ? 'tag' : 'branch';
  return `${origin}${repoPath}/src/${kind}/${ref}${subdir.length > 0 ? `/${subdir}` : ''}`;
}

const ILLEGAL_URL_PATH_MESSAGE = '仓库链接的路径包含非法路径段（不允许 . / .. / 反斜杠 / NUL）。';
const ILLEGAL_URL_PATH_HINT =
  '请提供规范的 GitHub/Gitea 仓库或 docs 目录链接，例如 https://github.com/owner/repo 或 https://github.com/owner/repo/tree/main/docs；不要包含 .. 或编码后的路径穿越。';

/**
 * Scan the raw (pre-`new URL`) path before URL normalization can silently
 * collapse `..` / `%2e%2e` segments or turn backslashes into slashes. Encoded
 * slashes inside a ref (`feature%2Fx`) remain allowed; dot traversal does not.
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
    throw new UsageError(ILLEGAL_URL_PATH_MESSAGE, { hint: ILLEGAL_URL_PATH_HINT });
  }
  for (const rawSegment of rawPath.split('/')) {
    if (rawSegment.length === 0) {
      continue;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      throw new UsageError('仓库链接的路径包含无效的百分号编码。', {
        hint: '请直接粘贴浏览器地址栏中的仓库链接，不要手工截断或改写编码。',
      });
    }
    if (hasControlChars(decoded) || decoded.includes('\\')) {
      throw new UsageError(ILLEGAL_URL_PATH_MESSAGE, { hint: ILLEGAL_URL_PATH_HINT });
    }
    for (const part of decoded.split('/')) {
      if (part === '.' || part === '..') {
        throw new UsageError(ILLEGAL_URL_PATH_MESSAGE, { hint: ILLEGAL_URL_PATH_HINT });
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
    throw new UsageError('仓库链接的路径包含无效的百分号编码。', {
      hint: '请直接粘贴浏览器地址栏中的仓库链接，不要手工截断或改写编码。',
    });
  }
  for (const segment of decoded) {
    if (
      segment.length === 0 ||
      segment === '.' ||
      segment === '..' ||
      segment.includes('\\') ||
      hasControlChars(segment)
    ) {
      throw new UsageError(ILLEGAL_URL_PATH_MESSAGE, { hint: ILLEGAL_URL_PATH_HINT });
    }
  }
  return decoded;
}

function missingOwnerRepo(raw: string): never {
  throw new UsageError(`无法从链接中解析 owner/repo：${raw}`, {
    hint: '支持的链接形式：https://github.com/<owner>/<repo>、https://github.com/<owner>/<repo>/tree/<ref>[/<subdir>]；Gitea：https://<host>[/<prefix>]/<owner>/<repo> 或 .../src/branch/<ref>[/<subdir>]（/src/tag/<ref> 亦可）。',
  });
}

/**
 * Parse a GitHub or Gitea browser URL into a validated import source.
 * Rejects non-http(s) schemes, embedded credentials, query strings/fragments,
 * path traversal and malformed owner/repo/ref/subdir. Defaults: ref = remote
 * default branch, subdir = `docs`.
 */
export function parseDocsUrl(raw: string): ParsedDocsSource {
  const input = typeof raw === 'string' ? raw.trim() : '';
  if (input.length === 0) {
    throw new UsageError('请提供 GitHub 或 Gitea 仓库链接。', {
      hint: '例如 `devdock docs add https://github.com/owner/repo` 或 Gitea 的 `http://localhost:8080/gitea/owner/repo`。',
    });
  }
  if (input.length > 2048) {
    throw new UsageError('仓库链接过长（最多 2048 字符）。');
  }
  scanRawUrlPath(input);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new UsageError(`仓库链接格式无效：${input}`, {
      hint: '请粘贴完整的 http/https 链接，例如 https://github.com/owner/repo。',
    });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError(`仅支持 http/https 仓库链接，收到：${url.protocol}`, {
      hint: '生产导入只接受 http(s)；SSH 远端请通过 git 的 url.<ssh>.insteadOf 或 credential helper 配合 https 链接使用。',
    });
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new UsageError('仓库链接不能包含用户名或密码（含 token）。', {
      hint: '请删除 URL 中的凭据：私有仓库用 git credential helper（如 `git config --global credential.helper`）或在 git 配置中用 url.<ssh>.insteadOf 改写为 SSH 远端；devdock 不会把凭据写入日志或元数据。',
    });
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    throw new UsageError('仓库链接不能包含查询串（?）或片段（#）。', {
      hint: '请只保留仓库地址/树路径本身；devdock 不会保存查询串，也拒绝可能携带 token 的 URL。',
    });
  }
  if (url.hostname.length === 0) {
    throw new UsageError('仓库链接缺少主机名。', {
      hint: '例如 https://github.com/owner/repo 或 http://localhost:8080/gitea/owner/repo。',
    });
  }
  const rawPath = url.pathname;
  if (rawPath.includes('\\') || hasControlChars(rawPath)) {
    throw new UsageError('仓库链接的路径包含非法字符（反斜杠 / NUL / 控制字符）。');
  }
  const segments = decodePathSegments(rawPath);
  if (segments.length < 2) {
    missingOwnerRepo(input);
  }
  const hostname = url.hostname.toLowerCase();
  const host = url.host.toLowerCase();
  // The scheme check above guarantees one of these two values.
  const protocol: 'http:' | 'https:' = url.protocol === 'https:' ? 'https:' : 'http:';
  const isGithub = hostname === 'github.com' || hostname === 'www.github.com';

  if (isGithub) {
    const owner = validateOwnerRepo(segments[0] ?? '', 'owner');
    const repo = validateOwnerRepo(stripGitSuffix(segments[1] ?? ''), 'repo');
    let ref: string | null = null;
    let refKind: DocsRefKind | null = null;
    let subdir = DOCS_DEFAULT_SUBDIR;
    if (segments.length > 2) {
      if (segments[2] !== 'tree') {
        throw new UsageError('无法识别的 GitHub 链接。', {
          hint: '支持 https://github.com/<owner>/<repo>[.git] 与 https://github.com/<owner>/<repo>/tree/<ref>[/<subdir>]（例如 .../tree/main/docs）。',
        });
      }
      const rawRef = segments[3];
      if (rawRef === undefined) {
        throw new UsageError('GitHub /tree/ 链接缺少 ref（分支/tag 名）。', {
          hint: '例如 https://github.com/owner/repo/tree/main/docs；若使用默认分支与默认 docs 目录，直接用 https://github.com/owner/repo 即可。',
        });
      }
      ref = validateDocsRef(rawRef);
      refKind = 'tree';
      if (segments.length > 4) {
        subdir = validateDocsSubdir(segments.slice(4).join('/'));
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
      subdir,
    };
    return {
      ...built,
      cloneUrl: `https://github.com/${owner}/${repo}.git`,
      sourceUrl: buildDocsSourceUrl(built),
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
        throw new UsageError('Gitea /src/branch/ 或 /src/tag/ 链接缺少 ref（分支/tag 名）。', {
          hint: '例如 http://localhost:8080/gitea/owner/repo/src/branch/main/docs；省略 ref 请直接用仓库根链接。',
        });
      }
    }
  }
  let owner: string;
  let repo: string;
  let prefixSegments: string[];
  let ref: string | null = null;
  let refKind: DocsRefKind | null = null;
  let subdir = DOCS_DEFAULT_SUBDIR;
  if (marker >= 0) {
    owner = validateOwnerRepo(segments[marker - 2] ?? '', 'owner');
    repo = validateOwnerRepo(stripGitSuffix(segments[marker - 1] ?? ''), 'repo');
    prefixSegments = segments.slice(0, marker - 2);
    const rawRef = segments[marker + 2];
    if (rawRef === undefined) {
      throw new UsageError('Gitea 浏览器链接缺少 ref（分支/tag 名）。', {
        hint: '例如 http://localhost:8080/gitea/owner/repo/src/branch/main/docs。',
      });
    }
    ref = validateDocsRef(rawRef);
    refKind = segments[marker + 1] === 'tag' ? 'tag' : 'branch';
    if (segments.length > marker + 3) {
      subdir = validateDocsSubdir(segments.slice(marker + 3).join('/'));
    }
  } else {
    prefixSegments = segments.slice(0, segments.length - 2);
    owner = validateOwnerRepo(segments[segments.length - 2] ?? '', 'owner');
    repo = validateOwnerRepo(stripGitSuffix(segments[segments.length - 1] ?? ''), 'repo');
  }
  for (const segment of prefixSegments) {
    if (segment === '.' || segment === '..' || segment.includes('\\') || segment.includes('\0')) {
      throw new UsageError('Gitea 部署前缀包含非法路径段。');
    }
  }
  const prefix = prefixSegments.join('/');
  if (prefix.length > 1024) {
    throw new UsageError('Gitea 部署前缀过长（最多 1024 字符）。');
  }
  const clonePath = `/${encodePosixPath(prefix)}${prefix.length > 0 ? '/' : ''}${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`;
  const built = {
    provider: 'gitea' as const,
    protocol,
    host,
    owner,
    repo,
    prefix,
    ref,
    refKind,
    subdir,
  };
  return {
    ...built,
    cloneUrl: `${protocol}//${host}${clonePath}`,
    sourceUrl: buildDocsSourceUrl(built),
  };
}

/**
 * Apply `--path` / `--ref` overrides on top of a parsed URL and rebuild the
 * normalized source URL + clone URL fields.
 */
export function applyDocsSourceOverrides(
  parsed: ParsedDocsSource,
  overrides: DocsSourceOverrides,
): ParsedDocsSource {
  const subdir = overrides.path !== undefined ? validateDocsSubdir(overrides.path) : parsed.subdir;
  let ref = parsed.ref;
  let refKind = parsed.refKind;
  if (overrides.ref !== undefined) {
    ref = validateDocsRef(overrides.ref);
    refKind = parsed.provider === 'github' ? 'tree' : parsed.refKind === 'tag' ? 'tag' : 'branch';
  }
  const built = {
    provider: parsed.provider,
    protocol: parsed.protocol,
    host: parsed.host,
    owner: parsed.owner,
    repo: parsed.repo,
    prefix: parsed.prefix,
    ref,
    refKind,
    subdir,
  };
  return {
    ...parsed,
    ...built,
    sourceUrl: buildDocsSourceUrl(built),
  };
}

/* -------------------------------------------------------------------------- */
/* Filesystem layout + metadata                                                */
/* -------------------------------------------------------------------------- */

export function getDocsReposDir(dataDir: string): string {
  return join(dataDir, 'repos');
}

function assertSafeRootName(name: string): string {
  if (
    name.length === 0 ||
    name.length > DOCS_MAX_ROOT_NAME_LENGTH ||
    !ROOT_NAME_PATTERN.test(name)
  ) {
    throw new UsageError(`文档根名称无效：${name || '（空）'}`, {
      hint: '名称需匹配 [A-Za-z0-9][A-Za-z0-9._-]*，最长 40 个字符。',
    });
  }
  return name;
}

export function getDocsRepoDir(dataDir: string, name: string): string {
  return join(getDocsReposDir(dataDir), assertSafeRootName(name));
}

export function getDocsMetadataPath(dataDir: string, name: string): string {
  return join(getDocsReposDir(dataDir), `${assertSafeRootName(name)}.source.json`);
}

export function getDocsRootPath(dataDir: string, name: string, subdir: string): string {
  return join(getDocsRepoDir(dataDir, name), ...subdir.split('/'));
}

const docsSourceMetadataSchema = z
  .object({
    version: z.literal(1),
    name: z.string().trim().min(1).max(DOCS_MAX_ROOT_NAME_LENGTH).regex(ROOT_NAME_PATTERN),
    provider: z.enum(['github', 'gitea']),
    host: z.string().trim().min(1).max(255),
    owner: z.string().trim().min(1).max(100),
    repo: z.string().trim().min(1).max(100),
    prefix: z.string().max(1024),
    ref: z.string().max(255).nullable(),
    refKind: z.enum(['branch', 'tag', 'tree']).nullable(),
    subdir: z.string().min(1).max(512),
    cloneUrl: z.string().trim().min(1).max(4096),
    sourceUrl: z.string().trim().min(1).max(4096),
    addedAt: z.string().trim().min(1).max(64),
    lastSyncedAt: z.string().trim().min(1).max(64).optional(),
    lastCommit: z
      .string()
      .regex(/^[0-9a-f]{7,64}$/)
      .optional(),
  })
  .strict();

/** Build non-sensitive source metadata from a validated import source. */
export function buildDocsSourceMetadata(
  name: string,
  source: ParsedDocsSource,
  options: { addedAt: string; lastCommit?: string },
): DocsSourceMetadata {
  const safeName = assertSafeRootName(name);
  return {
    version: 1,
    name: safeName,
    provider: source.provider,
    host: source.host,
    owner: source.owner,
    repo: source.repo,
    prefix: source.prefix,
    ref: source.ref,
    refKind: source.refKind,
    subdir: source.subdir,
    cloneUrl: source.cloneUrl,
    sourceUrl: source.sourceUrl,
    addedAt: options.addedAt,
    ...(options.lastCommit !== undefined ? { lastCommit: options.lastCommit } : {}),
  };
}

export interface MetadataReadResult {
  metadata: DocsSourceMetadata | null;
  /** True when a metadata file exists (even if it is invalid). */
  exists: boolean;
  error?: string;
}

/** Read + validate `<dataDir>/repos/<name>.source.json`; never throws. */
export function readDocsSourceMetadata(dataDir: string, name: string): MetadataReadResult {
  let file: string;
  try {
    file = getDocsMetadataPath(dataDir, name);
  } catch {
    return { metadata: null, exists: false, error: `根名称无效：${name}` };
  }
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { metadata: null, exists: false };
    }
    return { metadata: null, exists: true, error: '无法读取来源元数据文件（请检查文件权限）' };
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text) as unknown;
  } catch {
    return { metadata: null, exists: true, error: '来源元数据不是有效的 JSON' };
  }
  const parsed = docsSourceMetadataSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { metadata: null, exists: true, error: '来源元数据格式无效或字段缺失' };
  }
  if (parsed.data.name !== name) {
    return {
      metadata: null,
      exists: true,
      error: `来源元数据中的根名称（${parsed.data.name}）与配置中的根（${name}）不一致`,
    };
  }
  let subdir: string;
  let ref: string | null;
  try {
    subdir = validateDocsSubdir(parsed.data.subdir);
    ref = parsed.data.ref === null ? null : validateDocsRef(parsed.data.ref);
  } catch (error) {
    return {
      metadata: null,
      exists: true,
      error: error instanceof Error ? error.message : '来源元数据中的 subdir/ref 无效',
    };
  }
  return { metadata: { ...parsed.data, subdir, ref }, exists: true };
}

/** Atomically write metadata with 0600 permissions (POSIX). */
export function writeDocsSourceMetadata(dataDir: string, metadata: DocsSourceMetadata): string {
  const file = getDocsMetadataPath(dataDir, metadata.name);
  const validated = docsSourceMetadataSchema.safeParse(metadata);
  if (!validated.success) {
    throw new CliError(`来源元数据无效，拒绝写入：${file}`, {
      hint: '这是内部错误；请设置 DEVDOCK_DEBUG=1 重新执行并反馈日志。',
    });
  }
  try {
    mkdirSync(getDocsReposDir(dataDir), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(validated.data, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    renameSync(tmp, file);
    try {
      chmodSync(file, 0o600);
    } catch {
      // Best effort on platforms without POSIX permissions.
    }
  } catch (error) {
    throw new CliError(`写入来源元数据失败：${file}`, {
      hint: '请检查 <dataDir>/repos 目录权限与磁盘空间。',
      cause: error,
    });
  }
  return file;
}

function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Git runner (execFile, no shell) + clone/sync primitives                     */
/* -------------------------------------------------------------------------- */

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

/** Low-level git failure (mapped to a concise Chinese `CliError` by services). */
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

const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

function redactSensitiveText(text: string): string {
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
          timeout: callOptions.timeoutMs ?? options.defaultTimeoutMs ?? DOCS_GIT_TIMEOUT_MS,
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
          const codeValue = (error as NodeJS.ErrnoException).code;
          if (codeValue === 'ENOENT') {
            rejectPromise(
              new GitExecError('missing', `未找到 git 可执行文件：${gitPath}`, {
                stdout: out,
                stderr: err,
              }),
            );
            return;
          }
          const killed = (error as NodeJS.ErrnoException & { killed?: boolean }).killed === true;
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
          const exitCode = typeof codeValue === 'number' ? codeValue : null;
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
    return '仓库不存在或无权访问：请确认 owner/repo 与 Gitea 部署前缀正确；私有仓库请配置 git credential helper（不把 token/密码写进 URL），或在 git 配置中用 url.<ssh>.insteadOf 把 https 地址改写为 SSH 远端并配置好 SSH key。';
  }
  if (
    /Could not resolve host|Failed to connect|Connection timed out|Connection refused|Network is unreachable|unable to access|SSL certificate problem|gnutls|TLS|The requested URL returned error: 5\d\d/i.test(
      text,
    )
  ) {
    return '网络或主机不可达：检查 WSL 网络/代理、GitHub/Gitea 地址与端口；Gitea 经 devdock 网关访问时确认路径前缀（如 http://localhost:8080/gitea/<owner>/<repo>）与网关路由正确。可先在 WSL 中手动运行 `git ls-remote` 排查。';
  }
  if (
    /Remote branch .* not found|couldn't find remote ref|invalid reference|not a valid object name|unknown revision|pathspec .* did not match|did not match any file/i.test(
      text,
    )
  ) {
    return '指定的分支/tag（ref）不存在或仓库为空：检查链接中的 ref 或 --ref 是否拼写正确；不指定 ref 时使用远端默认分支。';
  }
  if (/not a git repository|does not appear to be a git repository/i.test(text)) {
    return '导入目录不是有效的 git 仓库：可能仓库目录被修改或删除；请重新 docs add（可换 --name）或手动清理后重试。';
  }
  return '请检查仓库链接、网络与 git 凭据；可先在 WSL 中执行 `git ls-remote <clone-url>` 验证访问（不要把 token 写入 URL 或命令历史），设置 DEVDOCK_DEBUG=1 可查看详细堆栈。';
}

function gitErrorToCliError(error: unknown, operation: string, timeoutMs: number): CliError {
  if (error instanceof CliError) {
    return error;
  }
  if (error instanceof GitExecError) {
    if (error.kind === 'missing') {
      return new CliError('未找到系统 git 命令，无法导入或同步仓库。', {
        hint: '请先在 WSL 中安装 git（例如 `sudo pacman -S git` 或 `sudo apt-get install git`），确认 `git --version` 可用后重试。',
        cause: error,
      });
    }
    if (error.kind === 'timeout') {
      return new CliError(`git ${operation}超时（${Math.round(timeoutMs / 1000)} 秒）。`, {
        hint: '检查网络/代理与仓库地址是否可达；大型仓库或慢网络可稍后重试；docs sync 可在网络恢复后重新执行。',
        cause: error,
      });
    }
    const detail = summarizeGitFailure(error.stderr, error.stdout);
    const hint = hintForGitFailure(`${error.stderr}\n${error.stdout}`);
    return new CliError(
      detail.length > 0
        ? `git ${operation}失败：${detail}`
        : `git ${operation}失败（退出码 ${error.exitCode ?? '未知'}）。`,
      { hint, cause: error },
    );
  }
  if (error instanceof Error) {
    return new CliError(`git ${operation}失败：${redactSensitiveText(error.message)}`, {
      hint: '请确认系统 git 可用且网络/仓库地址正确；设置 DEVDOCK_DEBUG=1 可查看详细错误。',
      cause: error,
    });
  }
  return new CliError(`git ${operation}失败。`, { cause: error });
}

async function runGit(
  git: GitExec,
  args: readonly string[],
  timeoutMs: number,
  operation: string,
): Promise<GitCommandResult> {
  try {
    return await git(args, { timeoutMs });
  } catch (error) {
    throw gitErrorToCliError(error, operation, timeoutMs);
  }
}

/** Sparse-checkout pattern that materializes ONLY the target subdirectory. */
export function sparseCheckoutPattern(subdir: string): string {
  return `/${subdir}/**`;
}

function docsSubdirPath(repoDir: string, subdir: string): string {
  return join(repoDir, ...subdir.split('/'));
}

/** Verify `<repoDir>/<subdir>` exists and is a real directory (not a symlink/file). */
export function assertDocsSubdirPresent(
  repoDir: string,
  subdir: string,
  stage: 'clone' | 'sync' = 'clone',
): string {
  const target = docsSubdirPath(repoDir, subdir);
  let stat;
  try {
    stat = lstatSync(target);
  } catch {
    throw new CliError(
      stage === 'clone'
        ? `仓库中不存在目录 ${subdir}，无法作为文档根导入。`
        : `同步后的仓库中不存在目录 ${subdir}（可能上游删除了该目录或 ref 指向了不同的树）。`,
      {
        hint:
          stage === 'clone'
            ? `请检查链接是否指向仓库中的 docs 文件夹，或用 --path 指定实际的文档目录（如 docs、documentation）；sparse-checkout 不会导入仓库中的其他内容。`
            : '请检查上游仓库是否仍包含该目录/ref 是否正确；必要时重新 docs add 并指定正确的 --path/--ref，或从配置中移除该根。',
      },
    );
  }
  if (!stat.isDirectory()) {
    throw new CliError(
      `仓库中的 ${subdir} 不是普通目录（可能是文件或符号链接），不能作为文档根。`,
      {
        hint: '链接应指向仓库中的 docs 文件夹，而不是单个文件；请改用目录链接或 --path 指定目录。',
      },
    );
  }
  return target;
}

export interface CloneDocsRepoOptions {
  cloneUrl: string;
  ref: string | null;
  subdir: string;
  /** Target directory; must not already exist (created by the clone). */
  repoDir: string;
  git?: GitExec;
  timeoutMs?: number;
}

/**
 * Shallow sparse clone of a repo, materializing only `<subdir>`.
 * On any failure the partially-created `repoDir` (when it did not exist
 * before) is removed before the error is rethrown.
 */
export async function cloneDocsRepo(options: CloneDocsRepoOptions): Promise<void> {
  const git = options.git ?? createGitExec();
  const timeoutMs = options.timeoutMs ?? DOCS_GIT_TIMEOUT_MS;
  const repoDir = options.repoDir;
  const existedBefore = existsSync(repoDir);
  const parent = dirname(repoDir);
  try {
    if (existedBefore) {
      throw new CliError(`目标目录已存在，拒绝覆盖：${repoDir}`, {
        hint: '请换一个 --name，或先确认并手动清理该目录/对应配置根后重试。',
      });
    }
    try {
      mkdirSync(parent, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw new CliError(`无法创建仓库父目录：${parent}`, {
        hint: '请检查 <dataDir>/repos 的权限与磁盘空间。',
        cause: error,
      });
    }
    const cloneArgs: string[] = ['clone', '--depth', '1', '--filter=blob:none', '--sparse'];
    if (options.ref !== null) {
      cloneArgs.push(`--branch=${options.ref}`);
    }
    cloneArgs.push('--', options.cloneUrl, repoDir);
    await runGit(git, cloneArgs, timeoutMs, '克隆仓库');
    await runGit(
      git,
      ['-C', repoDir, 'sparse-checkout', 'set', '--no-cone', sparseCheckoutPattern(options.subdir)],
      timeoutMs,
      '设置 sparse-checkout ',
    );
    assertDocsSubdirPresent(repoDir, options.subdir, 'clone');
  } catch (error) {
    if (!existedBefore) {
      try {
        rmSync(repoDir, { recursive: true, force: true });
      } catch {
        // Best effort cleanup; the original error is more useful.
      }
    }
    throw error;
  }
}

export interface SyncDocsRepoOptions {
  repoDir: string;
  ref: string | null;
  subdir: string;
  git?: GitExec;
  timeoutMs?: number;
}

export interface SyncDocsRepoResult {
  previousCommit: string | null;
  commit: string | null;
  updated: boolean;
}

async function readHeadOrNull(
  git: GitExec,
  repoDir: string,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const result = await git(['-C', repoDir, 'rev-parse', '--verify', 'HEAD'], { timeoutMs });
    const value = result.stdout.trim();
    return /^[0-9a-f]{7,64}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Update an existing imported clone in place.
 * - fixed ref: `git fetch --depth 1 origin <ref>` + `git reset --hard FETCH_HEAD`
 * - default branch: `git fetch --depth 1 origin HEAD` + `git reset --hard FETCH_HEAD`
 *
 * (`git pull --ff-only` is unreliable on depth-1 shallow clones: after an
 * upstream commit the shallow histories have no common ancestor and the pull
 * is rejected as non-fast-forward. Fetch + reset is both robust and supports
 * force-pushed fixed refs.)
 */
export async function syncDocsRepo(options: SyncDocsRepoOptions): Promise<SyncDocsRepoResult> {
  const git = options.git ?? createGitExec();
  const timeoutMs = options.timeoutMs ?? DOCS_GIT_TIMEOUT_MS;
  if (!existsSync(options.repoDir)) {
    throw new CliError(`导入仓库目录不存在：${options.repoDir}`, {
      hint: '本地仓库目录可能已被删除：请重新运行 docs add（可换 --name）或从配置中移除该根后重新导入。',
    });
  }
  const previousCommit = await readHeadOrNull(git, options.repoDir, timeoutMs);
  if (options.ref !== null) {
    await runGit(
      git,
      ['-C', options.repoDir, 'fetch', '--depth', '1', 'origin', options.ref],
      timeoutMs,
      '拉取固定 ref 更新',
    );
  } else {
    await runGit(
      git,
      ['-C', options.repoDir, 'fetch', '--depth', '1', 'origin', 'HEAD'],
      timeoutMs,
      '拉取默认分支更新',
    );
  }
  await runGit(
    git,
    ['-C', options.repoDir, 'reset', '--hard', 'FETCH_HEAD'],
    timeoutMs,
    '重置工作区到远端提交',
  );
  assertDocsSubdirPresent(options.repoDir, options.subdir, 'sync');
  const commit = await readHeadOrNull(git, options.repoDir, timeoutMs);
  return {
    previousCommit,
    commit,
    updated: previousCommit === null || commit === null ? true : previousCommit !== commit,
  };
}

/* -------------------------------------------------------------------------- */
/* High-level services (injectable runtime: git, fetch, indexer factory)       */
/* -------------------------------------------------------------------------- */

export interface DocsAddOptions {
  /** Explicit root name; when omitted a slug of the repo name is allocated. */
  name?: string;
  /** Run the indexer after saving config (default true; `--no-index` sets false). */
  index?: boolean;
  timeoutMs?: number;
}

export interface DocsAddOutcome {
  root: DocsRootConfig;
  metadata: DocsSourceMetadata;
  configPath: string;
  dataDir: string;
  repoDir: string;
  metadataPath: string;
  index: ReindexResponse | null;
  indexSource: 'api' | 'local' | null;
  serverStale: boolean;
}

function nowIso(ctx: CliRuntime): string {
  return new Date(ctx.deps.now !== undefined ? ctx.deps.now() : Date.now()).toISOString();
}

function reposDirTakenNames(dataDir: string, roots: readonly DocsRootConfig[]): string[] {
  const names = roots.map((root) => root.name);
  try {
    for (const entry of readdirSync(getDocsReposDir(dataDir))) {
      if (entry.endsWith('.source.json')) {
        names.push(entry.slice(0, -'.source.json'.length));
      } else {
        names.push(entry);
      }
    }
  } catch {
    // repos/ does not exist yet (fine).
  }
  return names;
}

function asCliError(error: unknown, fallback: string): CliError {
  if (error instanceof CliError) {
    return error;
  }
  if (error instanceof Error) {
    return new CliError(`${fallback}：${redactSensitiveText(error.message)}`, { cause: error });
  }
  return new CliError(fallback, { cause: error });
}

function mapReindexFailure(error: unknown): CliError {
  if (error instanceof CliError) {
    return error;
  }
  return new CliError(`本地索引失败：${error instanceof Error ? error.message : String(error)}`, {
    hint: '确认文档根目录存在且可读、数据目录可写；修复后再次运行 `devdock docs sync` 或 `devdock index`。',
    cause: error,
  });
}

async function reindexLocallyForDocs(
  ctx: CliRuntime,
  config: DevdockConfig,
): Promise<ReindexOutcome> {
  const session = await openLocalIndexer(ctx, config);
  try {
    const result = await session.indexer.reindex();
    return { source: 'local', result };
  } catch (error) {
    throw mapReindexFailure(error);
  } finally {
    session.close();
  }
}

function rootsMatchServer(config: DevdockConfig, stats: DocStats): boolean {
  if (stats.roots.length !== config.docs.roots.length) {
    return false;
  }
  const serverRoots = new Map(stats.roots.map((root) => [root.name, root.path]));
  return config.docs.roots.every((root) => serverRoots.get(root.name) === root.path);
}

export interface DocsReindexOutcome {
  outcome: ReindexOutcome;
  /**
   * True when a control server answered but its loaded docs.roots do not match
   * the current config (typically it was started before `docs add`), so the
   * local indexer was used instead and the server should be restarted.
   */
  serverStale: boolean;
}

/**
 * Reindex after a docs import/sync. API-first, but only when the running
 * control server has loaded the same docs.roots as the current config;
 * otherwise (or when unreachable) a local DocIndexer writes directly to
 * `<dataDir>/devdock.db` using the freshly loaded config. This prevents a
 * stale server (started before `docs add`) from dropping the new root's docs
 * via its unknown-root cleanup.
 */
export async function reindexAfterDocsChange(
  ctx: CliRuntime,
  config: DevdockConfig,
): Promise<DocsReindexOutcome> {
  const reachable = await isControlReachable(config, { fetch: ctx.fetch, timeoutMs: 900 });
  if (!reachable) {
    return { outcome: await reindexLocallyForDocs(ctx, config), serverStale: false };
  }
  const client = createControlApiClient(config, { fetch: ctx.fetch, timeoutMs: 8000 });
  let stats: DocStats | null = null;
  let statsError: string | null = null;
  try {
    stats = await client.request('GET', '/docs/stats', {
      schema: docStatsSchema,
      timeoutMs: 8000,
    });
  } catch (error) {
    if (error instanceof ApiRequestError && error.unreachable) {
      stats = null;
    } else {
      statsError =
        error instanceof CliError
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error);
    }
  }
  if (stats === null) {
    if (statsError !== null) {
      ctx.ui.warn(
        `无法确认运行中的控制服务是否已加载最新文档根（${redactSensitiveText(statsError)}），改用本地 DocIndexer 重建索引。`,
      );
    }
    return { outcome: await reindexLocallyForDocs(ctx, config), serverStale: true };
  }
  if (rootsMatchServer(config, stats)) {
    try {
      const result = await client.request('POST', '/docs/reindex', {
        body: {},
        schema: reindexResponseSchema,
        timeoutMs: 180_000,
      });
      return { outcome: { source: 'api', result }, serverStale: false };
    } catch (error) {
      if (!(error instanceof ApiRequestError && error.unreachable)) {
        throw toCliError(error);
      }
    }
  }
  return { outcome: await reindexLocallyForDocs(ctx, config), serverStale: true };
}

/**
 * Import a validated source: sparse clone into `<dataDir>/repos/<name>`, add
 * `{name, path: <repoDir>/<subdir>}` to docs.roots (preserving all other
 * fields, 0600), write source metadata, then reindex (unless `index: false`).
 *
 * All failure paths before/while persisting roll back: the config is restored,
 * metadata removed and the cloned directory deleted. Existing directories are
 * never overwritten.
 */
export async function addDocsRoot(
  ctx: CliRuntime,
  source: ParsedDocsSource,
  options: DocsAddOptions = {},
): Promise<DocsAddOutcome> {
  const loaded = loadCliConfig(ctx);
  const raw = loaded.raw;
  const dataDir = raw.dataDir;
  const reposDir = getDocsReposDir(dataDir);
  const timeoutMs = options.timeoutMs ?? DOCS_GIT_TIMEOUT_MS;
  if (raw.docs.roots.length >= DOCS_MAX_ROOTS) {
    throw new CliError(`文档根数量已达上限（${DOCS_MAX_ROOTS} 个），无法继续添加。`, {
      hint: '请先从配置文件 docs.roots 中移除不再需要的根（或删除对应导入目录），再重新执行 docs add。',
    });
  }
  let name: string;
  if (options.name !== undefined) {
    const trimmed = options.name.trim();
    const nameError = validateRootName(trimmed);
    if (nameError !== undefined) {
      throw new UsageError(`--name 无效：${nameError}`, {
        hint: '根名称需匹配 [A-Za-z0-9][A-Za-z0-9._-]*，最长 40 个字符；例如 `--name handbook`。',
      });
    }
    if (raw.docs.roots.some((root) => root.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new UsageError(`根名称已存在：${trimmed}`, {
        hint: '请换一个 --name，或先从配置中移除同名根；未修改配置与磁盘。',
      });
    }
    name = trimmed;
  } else {
    name = allocateRootName(source.repo, reposDirTakenNames(dataDir, raw.docs.roots));
  }
  const repoDir = getDocsRepoDir(dataDir, name);
  const metadataPath = getDocsMetadataPath(dataDir, name);
  if (existsSync(repoDir)) {
    throw new CliError(`目标目录已存在，拒绝覆盖：${repoDir}`, {
      hint:
        options.name !== undefined
          ? '请换一个 --name，或确认该目录是旧导入残留后手动清理（不会自动删除已有数据）。'
          : '请清理该目录或改用 --name 指定其他名称；未修改配置与磁盘。',
    });
  }
  if (existsSync(metadataPath)) {
    throw new CliError(`来源元数据文件已存在，拒绝覆盖：${metadataPath}`, {
      hint: '请换一个 --name；如果这是旧导入残留，请确认后手动删除该元数据文件。未修改配置与磁盘。',
    });
  }
  const root: DocsRootConfig = {
    name,
    path: getDocsRootPath(dataDir, name, source.subdir),
  };
  const git = ctx.deps.git ?? createGitExec({ baseEnv: ctx.env });
  const addedAt = nowIso(ctx);
  const stagingDir = join(reposDir, `.staging-${name}-${randomBytes(4).toString('hex')}`);
  let stagingActive = true;
  let repoMoved = false;
  let metadataWritten = false;
  let configSaved = false;
  try {
    await cloneDocsRepo({
      cloneUrl: source.cloneUrl,
      ref: source.ref,
      subdir: source.subdir,
      repoDir: stagingDir,
      git,
      timeoutMs,
    });
    stagingActive = false;
    const lastCommit = await readHeadOrNull(git, stagingDir, timeoutMs);
    try {
      renameSync(stagingDir, repoDir);
    } catch (error) {
      throw new CliError(`无法将导入仓库移动到目标目录：${repoDir}`, {
        hint: '请检查 <dataDir>/repos 的权限，或确认没有并发创建同名目录；未修改配置。',
        cause: error,
      });
    }
    repoMoved = true;
    const metadata = buildDocsSourceMetadata(name, source, {
      addedAt,
      ...(lastCommit !== null ? { lastCommit } : {}),
    });
    writeDocsSourceMetadata(dataDir, metadata);
    metadataWritten = true;
    const nextRaw: DevdockConfig = {
      ...raw,
      docs: { ...raw.docs, roots: [...raw.docs.roots, root] },
    };
    const validated = devdockConfigSchema.safeParse(nextRaw);
    if (!validated.success) {
      throw new CliError('加入文档根后的配置无效，已取消导入。', {
        hint: '请检查 docs.roots 字段；未修改配置与磁盘。',
      });
    }
    saveCliConfig(nextRaw, loaded.configPath, ctx.env);
    configSaved = true;
    let indexResult: ReindexResponse | null = null;
    let indexSource: 'api' | 'local' | null = null;
    let serverStale = false;
    if (options.index !== false) {
      const effective: DevdockConfig = { ...loaded.config, docs: nextRaw.docs };
      const reindexed = await reindexAfterDocsChange(ctx, effective);
      indexResult = reindexed.outcome.result;
      indexSource = reindexed.outcome.source;
      serverStale = reindexed.serverStale;
    }
    return {
      root,
      metadata,
      configPath: loaded.configPath,
      dataDir,
      repoDir,
      metadataPath,
      index: indexResult,
      indexSource,
      serverStale,
    };
  } catch (error) {
    if (configSaved) {
      try {
        saveCliConfig(raw, loaded.configPath, ctx.env);
      } catch (rollbackError) {
        ctx.ui.warn(
          `回滚配置失败：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}；请手动检查 ${loaded.configPath}。`,
        );
      }
    }
    if (metadataWritten) {
      try {
        rmSync(metadataPath, { force: true });
      } catch {
        // Best effort rollback.
      }
    }
    if (repoMoved) {
      try {
        rmSync(repoDir, { recursive: true, force: true });
      } catch {
        // Best effort rollback.
      }
    }
    if (stagingActive) {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // Best effort rollback.
      }
    }
    throw asCliError(error, '导入文档仓库失败，已回滚（未修改配置、未保留半成品目录）');
  }
}

export interface DocsListedRoot {
  name: string;
  path: string;
  kind: 'imported' | 'manual';
  metadata: DocsSourceMetadata | null;
  repoDir: string | null;
  repoExists: boolean;
  pathExists: boolean;
  metadataError?: string;
}

export interface DocsListOutcome {
  configPath: string;
  dataDir: string;
  reposDir: string;
  items: DocsListedRoot[];
}

/** List configured docs roots and their import source info (no server/DB needed). */
export function listDocsRoots(ctx: CliRuntime): DocsListOutcome {
  const { raw, configPath } = loadCliConfig(ctx);
  const reposDir = getDocsReposDir(raw.dataDir);
  const items = raw.docs.roots.map((root): DocsListedRoot => {
    const read = readDocsSourceMetadata(raw.dataDir, root.name);
    const repoDir = getDocsRepoDir(raw.dataDir, root.name);
    const pathExists = isDirectory(root.path);
    if (read.metadata !== null) {
      return {
        name: root.name,
        path: root.path,
        kind: 'imported',
        metadata: read.metadata,
        repoDir,
        repoExists: isDirectory(repoDir),
        pathExists,
      };
    }
    return {
      name: root.name,
      path: root.path,
      kind: 'manual',
      metadata: null,
      repoDir: null,
      repoExists: false,
      pathExists,
      ...(read.error !== undefined ? { metadataError: read.error } : {}),
    };
  });
  return { configPath, dataDir: raw.dataDir, reposDir, items };
}

export interface SyncDocsOptions {
  /** Sync only this root; omitted = all imported roots (manual roots skipped). */
  name?: string;
  timeoutMs?: number;
}

export interface SyncedDocsRoot {
  name: string;
  path: string;
  metadata: DocsSourceMetadata;
  previousCommit: string | null;
  commit: string | null;
  updated: boolean;
}

export interface SkippedDocsRoot {
  name: string;
  reason: string;
}

export interface DocsSyncOutcome {
  synced: SyncedDocsRoot[];
  skipped: SkippedDocsRoot[];
  index: ReindexResponse | null;
  indexSource: 'api' | 'local' | null;
  serverStale: boolean;
}

/**
 * Sync imported roots from their saved source metadata (fixed ref via
 * fetch/reset; default branch via fetch origin HEAD / reset), then reindex.
 * Manual roots (no metadata) are skipped in `--all` mode and rejected with a
 * clear message when requested by name.
 */
export async function syncDocsRoots(
  ctx: CliRuntime,
  options: SyncDocsOptions = {},
): Promise<DocsSyncOutcome> {
  const loaded = loadCliConfig(ctx);
  const raw = loaded.raw;
  const dataDir = raw.dataDir;
  const timeoutMs = options.timeoutMs ?? DOCS_GIT_TIMEOUT_MS;
  const git = ctx.deps.git ?? createGitExec({ baseEnv: ctx.env });
  const targets: Array<{ root: DocsRootConfig; metadata: DocsSourceMetadata }> = [];
  const skipped: SkippedDocsRoot[] = [];
  if (options.name !== undefined) {
    const trimmed = options.name.trim();
    if (trimmed.length === 0) {
      throw new UsageError('请提供要同步的根名称（省略则同步所有导入根）。', {
        hint: '运行 `devdock docs list` 查看已配置的根名称。',
      });
    }
    const root =
      raw.docs.roots.find((item) => item.name === trimmed) ??
      raw.docs.roots.find((item) => item.name.toLowerCase() === trimmed.toLowerCase());
    if (root === undefined) {
      throw new CliError(`未找到已配置的文档根：${trimmed}`, {
        hint: '运行 `devdock docs list` 查看已配置的根名称。',
      });
    }
    const read = readDocsSourceMetadata(dataDir, root.name);
    if (read.metadata === null) {
      if (read.exists) {
        throw new CliError(`文档根 ${root.name} 的来源元数据无效：${read.error ?? '未知错误'}`, {
          hint: `检查 ${getDocsMetadataPath(dataDir, root.name)}，或删除该文件后重新 docs add（换一个 --name）；未修改该根。`,
        });
      }
      throw new CliError(
        `文档根 ${root.name} 不是通过 docs add 导入的，没有来源元数据，无法同步。`,
        {
          hint: '`docs sync` 只更新通过 `docs add` 导入的根；手动配置的根请直接修改其目录中的文件后运行 `devdock index`。',
        },
      );
    }
    targets.push({ root, metadata: read.metadata });
  } else {
    for (const root of raw.docs.roots) {
      const read = readDocsSourceMetadata(dataDir, root.name);
      if (read.metadata !== null) {
        targets.push({ root, metadata: read.metadata });
      } else if (read.exists) {
        throw new CliError(`文档根 ${root.name} 的来源元数据无效：${read.error ?? '未知错误'}`, {
          hint: `检查 ${getDocsMetadataPath(dataDir, root.name)}，或删除该文件将其视为手动根；未同步任何根。`,
        });
      } else {
        skipped.push({ name: root.name, reason: '手动配置的根，没有来源元数据（跳过）' });
      }
    }
  }
  if (targets.length === 0) {
    return { synced: [], skipped, index: null, indexSource: null, serverStale: false };
  }
  const synced: SyncedDocsRoot[] = [];
  for (const target of targets) {
    const { root, metadata: existing } = target;
    const expectedPath = getDocsRootPath(dataDir, root.name, existing.subdir);
    const repoDir = getDocsRepoDir(dataDir, root.name);
    if (resolve(root.path) !== resolve(expectedPath)) {
      throw new CliError(
        `文档根 ${root.name} 的配置路径与导入元数据不一致，拒绝同步：${root.path}（期望 ${expectedPath}）`,
        {
          hint: '请勿手动修改导入根的 path；可把 path 改回上述期望值，或从配置移除该根后重新 docs add。',
        },
      );
    }
    if (!isDirectory(repoDir)) {
      throw new CliError(`导入仓库目录不存在：${repoDir}`, {
        hint: `文档根 ${root.name} 的来源元数据存在，但本地仓库目录缺失；请确认目录未被删除，或从配置移除该根后重新 docs add。`,
      });
    }
    const syncResult = await syncDocsRepo({
      repoDir,
      ref: existing.ref,
      subdir: existing.subdir,
      git,
      timeoutMs,
    });
    const metadata: DocsSourceMetadata = {
      ...existing,
      lastSyncedAt: nowIso(ctx),
      ...(syncResult.commit !== null ? { lastCommit: syncResult.commit } : {}),
    };
    writeDocsSourceMetadata(dataDir, metadata);
    synced.push({
      name: root.name,
      path: root.path,
      metadata,
      previousCommit: syncResult.previousCommit,
      commit: syncResult.commit,
      updated: syncResult.updated,
    });
  }
  const reindexed = await reindexAfterDocsChange(ctx, loaded.config);
  return {
    synced,
    skipped,
    index: reindexed.outcome.result,
    indexSource: reindexed.outcome.source,
    serverStale: reindexed.serverStale,
  };
}
