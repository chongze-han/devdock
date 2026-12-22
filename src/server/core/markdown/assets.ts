import type { Stats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { ALLOWED_ASSET_EXTENSIONS } from '@shared/index.js';
import { BadRequestError, NotFoundError } from '../errors/index.js';
import type { ResolveDocAssetInput, ResolvedDocAsset } from './types.js';

const ALLOWED_EXTENSIONS = new Set<string>(ALLOWED_ASSET_EXTENSIONS);
const MAX_DOC_ID_LENGTH = 1024;

function invalidAssetPath(): BadRequestError {
  return new BadRequestError('资源路径非法', { code: 'INVALID_ASSET_PATH' });
}

function assetNotFound(): NotFoundError {
  return new NotFoundError('资源不存在', { code: 'ASSET_NOT_FOUND' });
}

function isContainedIn(baseReal: string, targetReal: string): boolean {
  const rel = relative(baseReal, targetReal);
  if (rel === '' || isAbsolute(rel)) {
    return false;
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

/**
 * Resolve an asset doc id (`<root>/<relative/path>`) to a canonical file inside
 * one of the configured document roots. Rejects traversal, hidden segments,
 * symlink escapes and non-allowlisted extensions. Errors never include the
 * real filesystem path.
 */
export async function resolveDocAsset(input: ResolveDocAssetInput): Promise<ResolvedDocAsset> {
  const raw = input.docId;
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_DOC_ID_LENGTH ||
    raw.startsWith('/') ||
    raw.endsWith('/') ||
    raw.includes('\\') ||
    raw.includes('\0')
  ) {
    throw invalidAssetPath();
  }

  const segments = raw.split('/');
  if (segments.length < 2) {
    throw invalidAssetPath();
  }
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment.startsWith('.')) {
      throw invalidAssetPath();
    }
    // Defend against double-encoded traversal/hidden segments.
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      continue;
    }
    if (decoded !== segment) {
      if (
        decoded === '' ||
        decoded === '.' ||
        decoded === '..' ||
        decoded.startsWith('.') ||
        decoded.includes('/') ||
        decoded.includes('\\') ||
        decoded.includes('\0')
      ) {
        throw invalidAssetPath();
      }
    }
  }

  const rootName = segments[0];
  if (rootName === undefined || rootName === '') {
    throw invalidAssetPath();
  }
  const relParts = segments.slice(1);
  const root =
    input.roots.find((candidate) => candidate.name === rootName) ??
    input.roots.find((candidate) => candidate.name.toLowerCase() === rootName.toLowerCase());
  if (root === undefined) {
    throw assetNotFound();
  }

  let rootReal: string;
  let rootStats: Stats;
  try {
    rootReal = await realpath(resolve(root.path));
    rootStats = await stat(rootReal);
  } catch {
    throw assetNotFound();
  }
  if (!rootStats.isDirectory()) {
    throw assetNotFound();
  }

  const candidate = resolve(rootReal, ...relParts);
  if (!isContainedIn(rootReal, candidate)) {
    throw invalidAssetPath();
  }

  let targetReal: string;
  try {
    targetReal = await realpath(candidate);
  } catch {
    throw assetNotFound();
  }
  if (!isContainedIn(rootReal, targetReal)) {
    throw invalidAssetPath();
  }

  let targetStats: Stats;
  try {
    targetStats = await stat(targetReal);
  } catch {
    throw assetNotFound();
  }
  if (!targetStats.isFile()) {
    throw assetNotFound();
  }

  const ext = extname(targetReal).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw assetNotFound();
  }

  return {
    absPath: targetReal,
    rootName: root.name,
    relPath: relParts.join('/'),
    ext,
    size: targetStats.size,
  };
}
