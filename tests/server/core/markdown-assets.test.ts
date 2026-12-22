import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@server/core/errors/index.js';
import { resolveDocAsset } from '@server/core/markdown/index.js';

let baseDir = '';
let rootDir = '';
let outsideDir = '';

async function expectAppError(
  promise: Promise<unknown>,
  expected: { code: string; status: number },
): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(expected.code);
    expect(appError.status).toBe(expected.status);
    return appError;
  }
  throw new Error('expected resolveDocAsset to reject');
}

describe('resolveDocAsset', () => {
  beforeAll(async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'devdock-assets-'));
    rootDir = join(baseDir, 'docs');
    outsideDir = join(baseDir, 'outside');
    await mkdir(join(rootDir, 'assets'), { recursive: true });
    await mkdir(join(rootDir, '.hidden'), { recursive: true });
    await mkdir(join(rootDir, 'escape-dir-target'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFile(join(rootDir, 'assets', 'pic.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    await writeFile(join(rootDir, 'assets', 'upper.PNG'), 'png');
    await writeFile(join(rootDir, 'assets', 'note.txt'), 'text');
    await writeFile(join(rootDir, 'assets', 'doc.md'), '# not an asset extension');
    await writeFile(join(rootDir, 'assets', 'evil.exe'), 'MZ');
    await writeFile(join(rootDir, 'assets', 'noext'), 'none');
    await writeFile(join(rootDir, 'assets', '.hidden.png'), 'hidden');
    await writeFile(join(rootDir, '.hidden', 'secret.png'), 'secret');
    await mkdir(join(rootDir, 'guide'), { recursive: true });
    await writeFile(join(rootDir, 'guide', 'note.md'), '# guide');
    await writeFile(join(rootDir, 'guide', '中文 图.png'), 'zh');
    await writeFile(join(outsideDir, 'outside.png'), 'outside');
    await symlink(join(outsideDir, 'outside.png'), join(rootDir, 'assets', 'escape.png'));
    await symlink(join(outsideDir), join(rootDir, 'escape-dir'));
    await symlink(join(rootDir, 'assets', 'pic.png'), join(rootDir, 'assets', 'inside-link.png'));
    await symlink(join(rootDir, 'assets'), join(rootDir, 'assets-link'));
  });

  afterAll(async () => {
    if (baseDir !== '') {
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  const roots = () => [{ name: 'docs', path: rootDir }];

  it('resolves a regular asset to its canonical path and metadata', async () => {
    const result = await resolveDocAsset({ roots: roots(), docId: 'docs/assets/pic.png' });
    expect(result.rootName).toBe('docs');
    expect(result.relPath).toBe('assets/pic.png');
    expect(result.ext).toBe('.png');
    expect(result.size).toBe(8);
    expect(result.absPath).toBe(await realpath(join(rootDir, 'assets', 'pic.png')));
    expect(result.absPath.startsWith(await realpath(rootDir))).toBe(true);
  });

  it('accepts uppercase extensions, nested paths and unicode names', async () => {
    const upper = await resolveDocAsset({ roots: roots(), docId: 'docs/assets/upper.PNG' });
    expect(upper.ext).toBe('.png');
    const zh = await resolveDocAsset({ roots: roots(), docId: 'docs/guide/中文 图.png' });
    expect(zh.relPath).toBe('guide/中文 图.png');
    expect(zh.ext).toBe('.png');
  });

  it('accepts symlinks that stay inside the root and resolves them canonically', async () => {
    const inside = await resolveDocAsset({ roots: roots(), docId: 'docs/assets/inside-link.png' });
    expect(inside.absPath).toBe(await realpath(join(rootDir, 'assets', 'pic.png')));
    const viaDir = await resolveDocAsset({ roots: roots(), docId: 'docs/assets-link/pic.png' });
    expect(viaDir.absPath).toBe(await realpath(join(rootDir, 'assets', 'pic.png')));
  });

  it('rejects missing files, directories, unknown roots and disallowed extensions with 404', async () => {
    await expectAppError(resolveDocAsset({ roots: roots(), docId: 'docs/assets/missing.png' }), {
      code: 'ASSET_NOT_FOUND',
      status: 404,
    });
    await expectAppError(resolveDocAsset({ roots: roots(), docId: 'unknown/assets/pic.png' }), {
      code: 'ASSET_NOT_FOUND',
      status: 404,
    });
    await expectAppError(resolveDocAsset({ roots: roots(), docId: 'docs/assets' }), {
      code: 'ASSET_NOT_FOUND',
      status: 404,
    });
    await expectAppError(resolveDocAsset({ roots: roots(), docId: 'docs/assets/evil.exe' }), {
      code: 'ASSET_NOT_FOUND',
      status: 404,
    });
    await expectAppError(resolveDocAsset({ roots: roots(), docId: 'docs/assets/noext' }), {
      code: 'ASSET_NOT_FOUND',
      status: 404,
    });
    await expectAppError(resolveDocAsset({ roots: roots(), docId: 'docs/assets/doc.md' }), {
      code: 'ASSET_NOT_FOUND',
      status: 404,
    });
    await expectAppError(
      resolveDocAsset({
        roots: [{ name: 'docs', path: join(baseDir, 'does-not-exist') }],
        docId: 'docs/a.png',
      }),
      { code: 'ASSET_NOT_FOUND', status: 404 },
    );
  });

  it('rejects traversal, hidden segments, backslashes and NUL as invalid paths (400)', async () => {
    for (const docId of [
      'docs/../outside/outside.png',
      'docs/assets/../../outside/outside.png',
      'docs/../docs/assets/pic.png',
      '../docs/assets/pic.png',
      '/docs/assets/pic.png',
      'docs/assets/pic.png/',
      'docs//assets/pic.png',
      'docs/assets\\pic.png',
      'docs\\assets\\pic.png',
      'docs/assets/pic.png\0.txt',
      'docs/./assets/pic.png',
      'docs',
      '',
      'docs/.hidden/secret.png',
      'docs/assets/.hidden.png',
      'docs/%2e%2e/outside/outside.png',
      'docs/assets/%2e%2e/%2e%2e/outside/outside.png',
      'docs/%2ehidden/secret.png',
      'docs/assets%2Fpic.png',
    ]) {
      await expectAppError(resolveDocAsset({ roots: roots(), docId }), {
        code: 'INVALID_ASSET_PATH',
        status: 400,
      });
    }
  });

  it('rejects symlinks that escape the root', async () => {
    await expectAppError(resolveDocAsset({ roots: roots(), docId: 'docs/assets/escape.png' }), {
      code: 'INVALID_ASSET_PATH',
      status: 400,
    });
    await expectAppError(
      resolveDocAsset({ roots: roots(), docId: 'docs/escape-dir/outside.png' }),
      {
        code: 'INVALID_ASSET_PATH',
        status: 400,
      },
    );
  });

  it('does not leak real filesystem paths in error messages', async () => {
    const missing = await expectAppError(
      resolveDocAsset({ roots: roots(), docId: 'docs/assets/missing.png' }),
      { code: 'ASSET_NOT_FOUND', status: 404 },
    );
    const escaped = await expectAppError(
      resolveDocAsset({ roots: roots(), docId: 'docs/assets/escape.png' }),
      { code: 'INVALID_ASSET_PATH', status: 400 },
    );
    for (const error of [missing, escaped]) {
      expect(error.message).not.toContain(baseDir);
      expect(error.message).not.toContain(rootDir);
      expect(error.message).not.toContain(outsideDir);
      expect(error.message).not.toContain('outside.png');
    }
  });

  it('matches root names exactly first and falls back to case-insensitive root lookup', async () => {
    const result = await resolveDocAsset({ roots: roots(), docId: 'DOCS/assets/pic.png' });
    expect(result.rootName).toBe('docs');
  });
});
