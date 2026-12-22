import type { Stats } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DocsRootConfig } from '@devdock/shared';
import type { ScannedFile, ScanRootOptions } from './types.js';

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown']);

interface DirectoryTask {
  absDir: string;
  relSegments: string[];
  realDir: string;
  viaSymlink: boolean;
}

function normalizeIgnore(ignore: readonly string[]): string[] {
  const normalized: string[] = [];
  for (const raw of ignore) {
    const entry = raw.trim().replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
    if (entry !== '') {
      normalized.push(entry);
    }
  }
  return normalized;
}

/**
 * A path is ignored when any segment is hidden (starts with '.') or matches an
 * ignore entry, or when the relative path is under an ignore entry that
 * contains a slash (e.g. `drafts/private`).
 */
function isIgnoredPath(relSegments: readonly string[], ignore: readonly string[]): boolean {
  for (const segment of relSegments) {
    if (segment.startsWith('.') || ignore.includes(segment)) {
      return true;
    }
  }
  const relPath = relSegments.join('/');
  for (const entry of ignore) {
    if (entry.includes('/') && (relPath === entry || relPath.startsWith(`${entry}/`))) {
      return true;
    }
  }
  return false;
}

function isContainedIn(baseReal: string, targetReal: string): boolean {
  const rel = relative(baseReal, targetReal);
  if (rel === '' || isAbsolute(rel)) {
    return false;
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Recursively collect Markdown files under one document root.
 *
 * - only `.md` / `.markdown` (case-insensitive)
 * - ignored/hidden path segments are skipped
 * - symlinks are resolved and skipped when they leave `realpath(root.path)`;
 *   in-root symlinked files/dirs are followed (directories with cycle guard)
 * - oversized files are still returned (the indexer records the size error)
 * - result is sorted by posix `relPath`
 */
export async function scanRoot(
  root: DocsRootConfig,
  options: ScanRootOptions,
): Promise<ScannedFile[]> {
  const ignore = normalizeIgnore(options.ignore);
  const rootAbs = resolve(root.path);
  let rootReal: string;
  try {
    rootReal = await realpath(rootAbs);
  } catch (error) {
    throw new Error(`文档根目录不存在或无法访问: ${root.name} (${rootAbs})`, { cause: error });
  }
  let rootStats: Stats;
  try {
    rootStats = await stat(rootReal);
  } catch (error) {
    throw new Error(`无法读取文档根目录: ${root.name} (${rootAbs})`, { cause: error });
  }
  if (!rootStats.isDirectory()) {
    throw new Error(`文档根路径不是目录: ${root.name} (${rootAbs})`);
  }

  const files: ScannedFile[] = [];
  const visitedDirs = new Set<string>([rootReal]);
  let queue: DirectoryTask[] = [
    { absDir: rootAbs, relSegments: [], realDir: rootReal, viaSymlink: false },
  ];
  let cursor = 0;
  const deferredSymlinks: DirectoryTask[] = [];
  for (;;) {
    if (cursor >= queue.length) {
      if (deferredSymlinks.length === 0) {
        break;
      }
      queue = deferredSymlinks.splice(0, deferredSymlinks.length);
      cursor = 0;
    }
    const task = queue[cursor];
    cursor += 1;
    if (task === undefined) {
      continue;
    }
    if (task.viaSymlink) {
      // Canonical directories are visited first; a symlinked directory is only
      // followed when its real target has not been indexed through a real path
      // (this also breaks cycles). Files keep the symlink-relative relPath.
      if (visitedDirs.has(task.realDir)) {
        continue;
      }
      visitedDirs.add(task.realDir);
    }
    const entries = await readdir(task.absDir, { withFileTypes: true }).catch(() => null);
    if (entries === null) {
      // An unreadable subdirectory must not abort the whole root scan.
      continue;
    }
    entries.sort((a, b) => compareNames(a.name, b.name));
    for (const entry of entries) {
      const relSegments = [...task.relSegments, entry.name];
      const absPath = join(task.absDir, entry.name);

      if (entry.isSymbolicLink()) {
        let targetReal: string;
        let targetStats: Stats;
        try {
          targetReal = await realpath(absPath);
          if (!isContainedIn(rootReal, targetReal)) {
            continue; // symlink escapes the document root
          }
          targetStats = await stat(targetReal);
        } catch {
          continue; // broken link / permission problem
        }
        if (targetStats.isDirectory()) {
          if (isIgnoredPath(relSegments, ignore)) {
            continue;
          }
          deferredSymlinks.push({
            absDir: absPath,
            relSegments,
            realDir: targetReal,
            viaSymlink: true,
          });
          continue;
        }
        if (!targetStats.isFile()) {
          continue;
        }
        if (isIgnoredPath(relSegments, ignore)) {
          continue;
        }
        if (!MARKDOWN_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
          continue;
        }
        files.push({
          relPath: relSegments.join('/'),
          absPath,
          mtimeMs: targetStats.mtimeMs,
          size: targetStats.size,
        });
        continue;
      }

      if (entry.isDirectory()) {
        if (isIgnoredPath(relSegments, ignore)) {
          continue;
        }
        const childReal = join(task.realDir, entry.name);
        if (visitedDirs.has(childReal)) {
          continue;
        }
        visitedDirs.add(childReal);
        queue.push({ absDir: absPath, relSegments, realDir: childReal, viaSymlink: false });
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (isIgnoredPath(relSegments, ignore)) {
        continue;
      }
      if (!MARKDOWN_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        continue;
      }
      let fileStats: Stats;
      try {
        fileStats = await stat(absPath);
      } catch {
        continue;
      }
      if (!fileStats.isFile()) {
        continue;
      }
      files.push({
        relPath: relSegments.join('/'),
        absPath,
        mtimeMs: fileStats.mtimeMs,
        size: fileStats.size,
      });
    }
  }

  files.sort((a, b) => compareNames(a.relPath, b.relPath));
  return files;
}
