import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_IGNORED_DIRS,
  devdockConfigSchema,
  docStatsSchema,
  reindexResponseSchema,
  type DevdockConfig,
} from '@devdock/shared';
import { openDatabase, type DatabaseHandle } from '../src/db/index.js';
import { DocIndexer, collectDocStats, createDocIndexer, scanRoot } from '../src/indexing/index.js';

const NOW = 1_700_000_000_000;
const tempDirs: string[] = [];
const handles: DatabaseHandle[] = [];

interface DocRow {
  id: string;
  root_name: string;
  rel_path: string;
  directory: string;
  title: string;
  category: string;
  tags: string;
  date: string | null;
  description: string | null;
  frontmatter: string;
  html: string;
  toc: string;
  excerpt: string;
  body_text: string;
  content_hash: string;
  mtime_ms: number;
  size: number;
  indexed_at: number;
}

interface ErrorRow {
  id: string;
  root_name: string;
  rel_path: string;
  error: string;
  failed_at: number;
}

afterEach(async () => {
  for (const handle of handles.splice(0)) {
    handle.close();
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempBase(prefix = 'devdock-index-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function openHandle(dbPath: string): DatabaseHandle {
  const handle = openDatabase(dbPath);
  handles.push(handle);
  return handle;
}

async function writeDoc(rootDir: string, relPath: string, content: string): Promise<string> {
  const absPath = join(rootDir, ...relPath.split('/'));
  await mkdir(dirname(absPath), { recursive: true });
  await writeFile(absPath, content, 'utf8');
  return absPath;
}

function makeConfig(
  baseDir: string,
  roots: Array<{ name: string; path: string }>,
  options: { ignore?: string[]; maxFileBytes?: number; watch?: boolean } = {},
): DevdockConfig {
  return devdockConfigSchema.parse({
    dataDir: join(baseDir, 'data'),
    docs: {
      roots,
      ...(options.ignore !== undefined ? { ignore: options.ignore } : {}),
      ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}),
      ...(options.watch !== undefined ? { watch: options.watch } : {}),
    },
  });
}

function allDocs(handle: DatabaseHandle): DocRow[] {
  return handle.sqlite.prepare('SELECT * FROM docs ORDER BY id').all() as DocRow[];
}

function getDoc(handle: DatabaseHandle, id: string): DocRow | undefined {
  return handle.sqlite.prepare('SELECT * FROM docs WHERE id = ?').get(id) as DocRow | undefined;
}

function getErrorRows(handle: DatabaseHandle): ErrorRow[] {
  return handle.sqlite.prepare('SELECT * FROM index_errors ORDER BY id').all() as ErrorRow[];
}

function ftsDocIds(handle: DatabaseHandle, query: string): string[] {
  const match = query
    .split(/\s+/u)
    .filter(Boolean)
    .map((token) => `"${token.replace(/"/gu, '""')}"`)
    .join(' ');
  const rows = handle.sqlite
    .prepare('SELECT doc_id FROM docs_fts WHERE docs_fts MATCH ? ORDER BY doc_id')
    .all(match) as Array<{ doc_id: string }>;
  return rows.map((row) => row.doc_id);
}

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const DEFAULT_IGNORE = [...DEFAULT_IGNORED_DIRS, 'drafts'];
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('scanRoot', () => {
  it('collects markdown files with ignore/hidden/symlink handling and stable order', async () => {
    const baseDir = await makeTempBase('devdock-scan-');
    const docsDir = join(baseDir, 'docs');
    const outsideDir = join(baseDir, 'outside');
    await mkdir(docsDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeDoc(docsDir, 'README.md', '# root');
    await writeDoc(docsDir, 'research/project.md', '# project');
    await writeDoc(docsDir, 'research/notes.MARKDOWN', '# notes');
    await writeDoc(docsDir, 'research/ignore.txt', 'not markdown');
    await mkdir(join(docsDir, 'research', 'assets'), { recursive: true });
    await writeFile(join(docsDir, 'research', 'assets', 'pic.png'), PICTURE);
    await writeDoc(docsDir, 'research/.draft.md', '# draft');
    await writeDoc(docsDir, 'node_modules/pkg/readme.md', '# dependency');
    await writeDoc(docsDir, '.git/config.md', '# git');
    await writeDoc(docsDir, '.hidden/secret.md', '# hidden');
    await writeDoc(docsDir, 'dist/out.md', '# dist');
    await writeDoc(docsDir, 'coverage/c.md', '# coverage');
    await writeDoc(docsDir, '.obsidian/note.md', '# obsidian');
    await writeDoc(docsDir, 'drafts/skip.md', '# draft dir');
    await writeDoc(docsDir, 'drafts/private/secret.md', '# draft private');
    await writeDoc(docsDir, 'nested/dir/文档.MD', '# chinese');
    await writeDoc(outsideDir, 'secret.md', '# outside secret');

    // A symlink that escapes the root is skipped, including a symlinked dir.
    await symlink(join(outsideDir, 'secret.md'), join(docsDir, 'linked-outside.md'));
    await symlink(outsideDir, join(docsDir, 'escape-dir'));
    // An in-root symlink to a file is followed (canonical scan also sees target).
    await symlink(join(docsDir, 'research', 'project.md'), join(docsDir, 'link-inside.md'));
    // A symlinked dir whose target is already reachable canonically is not
    // duplicated; canonical relPaths win.
    await symlink(join(docsDir, 'research'), join(docsDir, 'linked-dir'));
    // Broken symlink is ignored.
    await symlink(join(docsDir, 'does-not-exist.md'), join(docsDir, 'broken.md'));

    const files = await scanRoot(
      { name: 'docs', path: docsDir },
      { ignore: DEFAULT_IGNORE, maxFileBytes: 2 * 1024 * 1024 },
    );
    expect(files.map((file) => file.relPath)).toEqual([
      'README.md',
      'link-inside.md',
      'nested/dir/文档.MD',
      'research/notes.MARKDOWN',
      'research/project.md',
    ]);
    expect(files.every((file) => !file.relPath.includes('\\'))).toBe(true);
    for (const file of files) {
      expect(file.absPath.startsWith(docsDir)).toBe(true);
      const info = await stat(file.absPath);
      expect(file.mtimeMs).toBe(info.mtimeMs);
      expect(file.size).toBe(info.size);
      expect(file.size).toBeGreaterThanOrEqual(0);
    }
    const nested = files.find((file) => file.relPath === 'nested/dir/文档.MD');
    expect(nested?.absPath).toBe(join(docsDir, 'nested', 'dir', '文档.MD'));
    const link = files.find((file) => file.relPath === 'link-inside.md');
    expect(link?.absPath).toBe(join(docsDir, 'link-inside.md'));
  });

  it('returns oversized files so the indexer can record the error', async () => {
    const baseDir = await makeTempBase('devdock-scan-');
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeDoc(docsDir, 'big.md', `# big\n${'x'.repeat(2000)}`);
    const files = await scanRoot(
      { name: 'docs', path: docsDir },
      { ignore: [...DEFAULT_IGNORED_DIRS], maxFileBytes: 1024 },
    );
    expect(files).toHaveLength(1);
    expect(files[0]!.size).toBeGreaterThan(1024);
  });

  it('rejects a missing root or a root path that is not a directory', async () => {
    const baseDir = await makeTempBase('devdock-scan-');
    await expect(
      scanRoot(
        { name: 'missing', path: join(baseDir, 'nope') },
        { ignore: [], maxFileBytes: 1024 },
      ),
    ).rejects.toThrow(/文档根目录/);

    const filePath = join(baseDir, 'not-a-dir');
    await writeFile(filePath, 'x');
    await expect(
      scanRoot({ name: 'file', path: filePath }, { ignore: [], maxFileBytes: 1024 }),
    ).rejects.toThrow(/不是目录/);
  });
});

describe('DocIndexer: initial index, persistence fields and FTS sync', () => {
  it('indexes markdown docs, writes normalized rows, syncs FTS and exposes stats', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    const alpha = [
      '---',
      'title: 项目 Alpha',
      'tags: [AI, 科研]',
      'date: 2026-01-05',
      'category: 科研',
      'description: 项目描述',
      '---',
      '# Alpha 项目',
      '',
      '深度学习 项目 关键词 project-keyword',
      '',
    ].join('\n');
    const card = '# 文献卡片\n\n深度学习 相关论文 摘要 lit-keyword\n';
    const notes = [
      '---',
      'title: 凸优化笔记',
      'tags: "课程, 数学"',
      'category: 课程',
      'date: "2026-02-01"',
      '---',
      '# 凸优化',
      '',
      '课程 内容 convex-keyword',
      '',
    ].join('\n');
    const readme = '# 首页\n\n欢迎使用 devdock 文档库 home-keyword\n';
    await writeDoc(docsDir, 'research/project-alpha.md', alpha);
    await writeDoc(docsDir, 'literature/card.md', card);
    await writeDoc(docsDir, 'course/notes.md', notes);
    await writeDoc(docsDir, 'README.md', readme);
    await writeDoc(docsDir, 'literature/文献卡片模板.md', '# 模板\n\n中文文件名中文文件名\n');
    await mkdir(join(docsDir, 'assets'), { recursive: true });
    await writeFile(join(docsDir, 'assets', 'pic.png'), PICTURE);
    await writeDoc(docsDir, 'drafts/wip.md', '# 草稿 wip-keyword\n');
    await writeDoc(docsDir, 'node_modules/pkg/readme.md', '# dependency\n');
    await writeDoc(docsDir, '.hidden/secret.md', '# hidden\n');

    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }], {
      ignore: DEFAULT_IGNORE,
    });
    const indexer = createDocIndexer({ config, db: handle.db, now: () => NOW });
    expect(indexer).toBeInstanceOf(DocIndexer);

    expect(indexer.status()).toEqual({
      watching: false,
      indexing: false,
      lastIndexedAt: null,
      roots: [{ name: 'sample', path: docsDir }],
    });
    expect(allDocs(handle)).toEqual([]);

    const result = await indexer.reindex();
    expect(reindexResponseSchema.parse(result)).toEqual(result);
    expect(result.indexed).toBe(5);
    expect(result.unchanged).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.total).toBe(5);
    expect(result.completedAt).toBe(NOW);
    expect(result.durationMs).toBe(0);

    const rows = allDocs(handle);
    expect(rows.map((row) => row.id)).toEqual([
      'sample/README.md',
      'sample/course/notes.md',
      'sample/literature/card.md',
      'sample/literature/文献卡片模板.md',
      'sample/research/project-alpha.md',
    ]);
    expect(rows.some((row) => row.id.includes('node_modules'))).toBe(false);
    expect(rows.some((row) => row.id.includes('.hidden'))).toBe(false);
    expect(rows.some((row) => row.id.includes('drafts'))).toBe(false);
    expect(rows.some((row) => row.id.includes('assets'))).toBe(false);

    const alphaRow = getDoc(handle, 'sample/research/project-alpha.md')!;
    expect(alphaRow.root_name).toBe('sample');
    expect(alphaRow.rel_path).toBe('research/project-alpha.md');
    expect(alphaRow.directory).toBe('sample/research');
    expect(alphaRow.title).toBe('项目 Alpha');
    expect(alphaRow.category).toBe('research');
    expect(JSON.parse(alphaRow.tags)).toEqual(['AI', '科研']);
    expect(alphaRow.date).toBe('2026-01-05T00:00:00.000Z');
    expect(alphaRow.description).toBe('项目描述');
    expect(JSON.parse(alphaRow.frontmatter)).toEqual({
      title: '项目 Alpha',
      tags: ['AI', '科研'],
      date: '2026-01-05T00:00:00.000Z',
      category: 'research',
      description: '项目描述',
    });
    expect(JSON.parse(alphaRow.toc)).toEqual([{ id: 'alpha-项目', text: 'Alpha 项目', level: 1 }]);
    expect(alphaRow.html).toContain('project-keyword');
    expect(alphaRow.html).toContain('id="alpha-项目"');
    expect(alphaRow.body_text).toContain('深度学习 项目 关键词 project-keyword');
    expect(alphaRow.excerpt).toContain('深度学习');
    expect(alphaRow.content_hash).toBe(sha256(alpha));
    expect(alphaRow.size).toBe(Buffer.byteLength(alpha));
    expect(alphaRow.mtime_ms).toBe(
      (await stat(join(docsDir, 'research', 'project-alpha.md'))).mtimeMs,
    );
    expect(alphaRow.indexed_at).toBe(NOW);

    const cardRow = getDoc(handle, 'sample/literature/card.md')!;
    expect(cardRow.title).toBe('文献卡片');
    expect(cardRow.category).toBe('literature');
    expect(cardRow.date).toBeNull();
    expect(cardRow.description).toBeNull();
    expect(JSON.parse(cardRow.frontmatter)).toEqual({
      tags: [],
      date: null,
      category: 'literature',
      description: null,
    });

    const notesRow = getDoc(handle, 'sample/course/notes.md')!;
    expect(notesRow.title).toBe('凸优化笔记');
    expect(notesRow.category).toBe('course');
    expect(JSON.parse(notesRow.tags)).toEqual(['课程', '数学']);
    expect(notesRow.date).toBe('2026-02-01');
    expect(notesRow.directory).toBe('sample/course');

    const readmeRow = getDoc(handle, 'sample/README.md')!;
    expect(readmeRow.title).toBe('首页');
    expect(readmeRow.category).toBe('other');
    expect(readmeRow.directory).toBe('sample');
    expect(readmeRow.rel_path).toBe('README.md');

    const chineseRow = getDoc(handle, 'sample/literature/文献卡片模板.md')!;
    expect(chineseRow.title).toBe('模板');
    expect(chineseRow.directory).toBe('sample/literature');
    expect(chineseRow.category).toBe('literature');

    // FTS is maintained exclusively by the DB triggers.
    expect(ftsDocIds(handle, '深度学习')).toEqual([
      'sample/literature/card.md',
      'sample/research/project-alpha.md',
    ]);
    expect(ftsDocIds(handle, 'convex-keyword')).toEqual(['sample/course/notes.md']);
    expect(ftsDocIds(handle, 'home-keyword')).toEqual(['sample/README.md']);
    expect(ftsDocIds(handle, 'project-keyword')).toEqual(['sample/research/project-alpha.md']);

    expect(indexer.status()).toEqual({
      watching: false,
      indexing: false,
      lastIndexedAt: NOW,
      roots: [{ name: 'sample', path: docsDir }],
    });

    const stats = await indexer.getStats();
    expect(docStatsSchema.parse(stats)).toEqual(stats);
    expect(stats.totalDocs).toBe(5);
    expect(stats.totalTags).toBe(4);
    expect(stats.byCategory).toEqual({
      research: 1,
      course: 1,
      literature: 2,
      book: 0,
      other: 1,
    });
    expect(stats.byDirectory).toEqual([
      { value: 'sample/literature', count: 2 },
      { value: 'sample', count: 1 },
      { value: 'sample/course', count: 1 },
      { value: 'sample/research', count: 1 },
    ]);
    expect(stats.tags).toEqual([
      { value: 'AI', count: 1 },
      { value: '数学', count: 1 },
      { value: '科研', count: 1 },
      { value: '课程', count: 1 },
    ]);
    expect(stats.lastIndexedAt).toBe(NOW);
    expect(stats.watching).toBe(false);
    expect(stats.indexing).toBe(false);
    expect(stats.errors).toEqual([]);
    expect(stats.roots).toEqual([{ name: 'sample', path: docsDir }]);
    expect(Number.isInteger(stats.dbSizeBytes)).toBe(true);
    expect(stats.dbSizeBytes).toBeGreaterThanOrEqual(0);
    expect(stats.fts).toEqual({
      tokenizer: 'trigram',
      minMatchLength: 3,
      fallback: 'like',
    });

    // A second run with no changes reads nothing new and keeps indexedAt.
    const second = await indexer.reindex();
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(5);
    expect(second.removed).toBe(0);
    expect(second.errors).toEqual([]);
    expect(second.total).toBe(5);
    expect(getDoc(handle, 'sample/research/project-alpha.md')!.indexed_at).toBe(NOW);
  });

  it('keeps stats consistent across categories/tags facets and directives', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeDoc(docsDir, 'research/a.md', '---\ntags: [AI, ml]\ncategory: research\n---\n# A\n');
    await writeDoc(docsDir, 'research/sub/b.md', '---\ntags: [AI]\ncategory: research\n---\n# B\n');
    await writeDoc(docsDir, 'course/c.md', '---\ntags: [课程]\ncategory: course\n---\n# C\n');
    await writeDoc(docsDir, 'misc/d.md', '# D\n');
    await writeDoc(docsDir, 'bad.md', '---\ntitle: 123\n---\n# Bad\n');

    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }], {
      ignore: DEFAULT_IGNORE,
    });
    const indexer = new DocIndexer({ config, db: handle.db, now: () => NOW });
    const result = await indexer.reindex();
    expect(result.indexed).toBe(4);
    expect(result.errors.map((error) => error.id)).toEqual(['sample/bad.md']);
    expect(result.total).toBe(4);

    const stats = await indexer.getStats();
    expect(stats.totalDocs).toBe(4);
    expect(stats.totalTags).toBe(3);
    expect(stats.tags).toEqual([
      { value: 'AI', count: 2 },
      { value: 'ml', count: 1 },
      { value: '课程', count: 1 },
    ]);
    expect(stats.byCategory).toEqual({
      research: 2,
      course: 1,
      literature: 0,
      book: 0,
      other: 1,
    });
    expect(stats.byDirectory).toEqual([
      { value: 'sample/course', count: 1 },
      { value: 'sample/misc', count: 1 },
      { value: 'sample/research', count: 1 },
      { value: 'sample/research/sub', count: 1 },
    ]);
    expect(stats.errors).toEqual(result.errors);
    expect(stats.errors[0]!.error).toContain('frontmatter');
    expect(stats.errors[0]!.failedAt).toBe(NOW);

    // The standalone aggregator accepts the same inputs.
    const direct = collectDocStats({
      db: handle.db,
      config,
      lastIndexedAt: NOW,
      watching: false,
      indexing: false,
    });
    expect(direct).toEqual(stats);
  });
});

describe('DocIndexer: incremental hashing and mtime handling', () => {
  it('re-parses only changed files and leaves unchanged docs untouched', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeDoc(docsDir, 'a.md', '# A\n\nalpha 内容 第一版\n');
    await writeDoc(docsDir, 'b.md', '# B\n\nbeta 内容 不变\n');
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    let tick = NOW;
    const indexer = createDocIndexer({ config, db: handle.db, now: () => (tick += 1000) });

    const first = await indexer.reindex();
    expect(first.indexed).toBe(2);
    const firstA = getDoc(handle, 'sample/a.md')!;
    const firstB = getDoc(handle, 'sample/b.md')!;
    expect(firstA.indexed_at).toBe(NOW + 1000);
    expect(firstB.indexed_at).toBe(NOW + 1000);

    // Touch only the mtime of b: content hash still matches, so it is
    // unchanged and only its mtime/size metadata is refreshed.
    const bPath = join(docsDir, 'b.md');
    const future = new Date(Date.now() + 60_000);
    await utimes(bPath, future, future);
    const touchedStat = await stat(bPath);

    await sleep(15);
    const aPath = join(docsDir, 'a.md');
    const oldAStat = await stat(aPath);
    // Same length content (so size is identical) with a newer mtime.
    const newA = '# A\n\nalpha 内容 第二版\n';
    expect(Buffer.byteLength(newA)).toBe(Buffer.byteLength('# A\n\nalpha 内容 第一版\n'));
    await writeFile(aPath, newA, 'utf8');
    await utimes(aPath, oldAStat.atime, new Date(oldAStat.mtimeMs + 5000));

    const second = await indexer.reindex();
    expect(second.indexed).toBe(1);
    expect(second.unchanged).toBe(1);
    expect(second.removed).toBe(0);
    expect(second.errors).toEqual([]);
    expect(second.total).toBe(2);

    const secondA = getDoc(handle, 'sample/a.md')!;
    const secondB = getDoc(handle, 'sample/b.md')!;
    expect(secondA.content_hash).toBe(sha256(newA));
    expect(secondA.html).toContain('第二版');
    expect(secondA.html).not.toContain('第一版');
    expect(secondA.indexed_at).toBe(NOW + 3000);
    // b's content-derived fields and indexedAt stay untouched; only mtime/size are refreshed.
    expect(secondB.indexed_at).toBe(firstB.indexed_at);
    expect(secondB.content_hash).toBe(firstB.content_hash);
    expect(secondB.html).toBe(firstB.html);
    expect(secondB.title).toBe(firstB.title);
    expect(secondB.mtime_ms).toBe(touchedStat.mtimeMs);
    expect(secondB.size).toBe(touchedStat.size);

    // Third run is fully unchanged.
    const third = await indexer.reindex();
    expect(third.indexed).toBe(0);
    expect(third.unchanged).toBe(2);
    expect(getDoc(handle, 'sample/a.md')!.indexed_at).toBe(NOW + 3000);
  });

  it('detects changed content when mtime and size were restored to the old values (sha256 path)', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    const original = '# 文档\n\n旧关键词 old-token 内容\n';
    const path = await writeDoc(docsDir, 'same-meta.md', original);
    // Pin a whole-second mtime so restoring it later is bit-exact.
    const fixedMtime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    await utimes(path, fixedMtime, fixedMtime);
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    const indexer = createDocIndexer({ config, db: handle.db, now: () => NOW });

    await indexer.reindex();
    const before = await stat(path);
    const replacement = '# 文档\n\n新关键词 new-token 内容\n';
    expect(Buffer.byteLength(replacement)).toBe(Buffer.byteLength(original));
    await writeFile(path, replacement, 'utf8');
    // Restore mtime + atime to the original values so mtimeMs and size are unchanged.
    await utimes(path, before.atime, before.mtime);
    const after = await stat(path);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.size).toBe(before.size);

    const result = await indexer.reindex();
    expect(result.indexed).toBe(1);
    expect(result.unchanged).toBe(0);
    expect(result.errors).toEqual([]);
    const row = getDoc(handle, 'sample/same-meta.md')!;
    expect(row.content_hash).toBe(sha256(replacement));
    expect(row.html).toContain('new-token');
    expect(row.html).not.toContain('old-token');
    expect(ftsDocIds(handle, 'new-token')).toEqual(['sample/same-meta.md']);
    expect(ftsDocIds(handle, 'old-token')).toEqual([]);
  });

  it('fast-skips when mtime+size and inode metadata are unchanged, without re-rendering', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeDoc(docsDir, 'doc.md', '# 文档\n\n第一版内容\n');
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    const indexer = createDocIndexer({ config, db: handle.db, now: () => NOW });

    await indexer.reindex();
    const before = getDoc(handle, 'sample/doc.md')!;
    const second = await indexer.reindex();
    expect(second.unchanged).toBe(1);
    expect(second.indexed).toBe(0);
    const after = getDoc(handle, 'sample/doc.md')!;
    expect(after).toEqual(before);
  });

  it('refreshes only mtime/size when a file is touched without content changes', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    const path = await writeDoc(docsDir, 'doc.md', '# 文档\n\n稳定内容\n');
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    let tick = NOW;
    const indexer = createDocIndexer({ config, db: handle.db, now: () => (tick += 500) });
    await indexer.reindex();
    const first = getDoc(handle, 'sample/doc.md')!;

    const newTime = new Date(first.mtime_ms + 10_000);
    await utimes(path, newTime, newTime);
    const result = await indexer.reindex();
    expect(result.indexed).toBe(0);
    expect(result.unchanged).toBe(1);
    const second = getDoc(handle, 'sample/doc.md')!;
    expect(second.mtime_ms).toBe((await stat(path)).mtimeMs);
    expect(second.size).toBe(first.size);
    expect(second.content_hash).toBe(first.content_hash);
    expect(second.html).toBe(first.html);
    expect(second.indexed_at).toBe(first.indexed_at);
  });
});

describe('DocIndexer: deletion, error isolation and root handling', () => {
  it('removes docs, FTS rows and errors for deleted files', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeDoc(docsDir, 'a.md', '# A\n\nalpha-token\n');
    await writeDoc(docsDir, 'b.md', '# B\n\nbeta-token\n');
    await writeDoc(docsDir, 'c.md', '# C\n\n---\n');
    await writeDoc(docsDir, 'broken.md', '---\ntitle: [oops\n---\n# Broken\n');
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    const indexer = createDocIndexer({ config, db: handle.db, now: () => NOW });

    const first = await indexer.reindex();
    expect(first.indexed).toBe(3);
    expect(first.errors.map((error) => error.id)).toEqual(['sample/broken.md']);
    expect(ftsDocIds(handle, 'beta-token')).toEqual(['sample/b.md']);

    await rm(join(docsDir, 'b.md'));
    await rm(join(docsDir, 'broken.md'));
    const second = await indexer.reindex();
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(2);
    expect(second.removed).toBe(1);
    expect(second.errors).toEqual([]);
    expect(second.total).toBe(2);
    expect(getDoc(handle, 'sample/b.md')).toBeUndefined();
    expect(ftsDocIds(handle, 'beta-token')).toEqual([]);
    expect(getErrorRows(handle)).toEqual([]);
    expect((await indexer.getStats()).errors).toEqual([]);

    // Deleting an errored file also clears its index_errors row.
    await writeDoc(docsDir, 'broken.md', '---\ntitle: [oops\n---\n# Broken\n');
    const third = await indexer.reindex();
    expect(third.indexed).toBe(0);
    expect(third.errors.map((error) => error.id)).toEqual(['sample/broken.md']);
    expect(getErrorRows(handle).map((row) => row.id)).toEqual(['sample/broken.md']);
    await rm(join(docsDir, 'broken.md'));
    const fourth = await indexer.reindex();
    expect(fourth.removed).toBe(0);
    expect(fourth.errors).toEqual([]);
    expect(getErrorRows(handle)).toEqual([]);
    expect(fourth.total).toBe(2);
  });

  it('isolates parse/validation/size errors and clears them after a fix', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeDoc(docsDir, 'good1.md', '# Good 1\n\ngood-one\n');
    await writeDoc(docsDir, 'good2.md', '# Good 2\n\ngood-two\n');
    await writeDoc(docsDir, 'bad-yaml.md', '---\ntitle: [oops\n---\n# Broken\n');
    await writeDoc(docsDir, 'bad-title.md', '---\ntitle: 123\n---\n# Bad Title\n');
    await writeDoc(docsDir, 'bad-js.md', "---js\nreturn { title: 'pwn' };\n---\n# Bad JS\n");
    await writeDoc(docsDir, 'oversized.md', `# Big\n\n${'超'.repeat(2000)}\n`);
    await writeDoc(docsDir, 'bad-category-bool.md', '---\ncategory: [true]\n---\n# Bad\n');
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }], {
      maxFileBytes: 1024,
    });
    const indexer = createDocIndexer({ config, db: handle.db, now: () => NOW });

    const result = await indexer.reindex();
    expect(reindexResponseSchema.parse(result)).toEqual(result);
    expect(result.indexed).toBe(2);
    expect(result.total).toBe(2);
    expect(result.errors.map((error) => error.id)).toEqual([
      'sample/bad-category-bool.md',
      'sample/bad-js.md',
      'sample/bad-title.md',
      'sample/bad-yaml.md',
      'sample/oversized.md',
    ]);
    expect(allDocs(handle).map((row) => row.id)).toEqual(['sample/good1.md', 'sample/good2.md']);
    expect(ftsDocIds(handle, 'good-one')).toEqual(['sample/good1.md']);
    for (const error of result.errors) {
      expect(error.error.length).toBeGreaterThan(0);
      expect(error.error.length).toBeLessThanOrEqual(1000);
      expect(error.failedAt).toBe(NOW);
    }
    const errorById = new Map(result.errors.map((error) => [error.id, error.error]));
    expect(errorById.get('sample/bad-yaml.md')).toMatch(/frontmatter/i);
    expect(errorById.get('sample/bad-title.md')).toMatch(/frontmatter/i);
    expect(errorById.get('sample/bad-js.md')).toMatch(/frontmatter/i);
    expect(errorById.get('sample/bad-category-bool.md')).toMatch(/frontmatter/i);
    expect(errorById.get('sample/oversized.md')).toMatch(/超过大小限制/);
    const errorRows = getErrorRows(handle);
    expect(errorRows).toHaveLength(5);
    for (const row of errorRows) {
      expect(row.root_name).toBe('sample');
      expect(row.error.length).toBeLessThanOrEqual(1000);
      expect(row.failed_at).toBe(NOW);
    }

    // Fixing one file clears just its error and indexes it.
    await writeDoc(docsDir, 'bad-title.md', '---\ntitle: 已修复\n---\n# Fixed\n\nfixed-token\n');
    const second = await indexer.reindex();
    expect(second.indexed).toBe(1);
    expect(second.errors.map((error) => error.id)).toEqual([
      'sample/bad-category-bool.md',
      'sample/bad-js.md',
      'sample/bad-yaml.md',
      'sample/oversized.md',
    ]);
    expect(getDoc(handle, 'sample/bad-title.md')!.title).toBe('已修复');
    expect(getErrorRows(handle).map((row) => row.id)).not.toContain('sample/bad-title.md');
    expect(second.total).toBe(3);

    // A previously-good doc that becomes invalid loses its docs/FTS row and gets an error.
    await writeDoc(docsDir, 'good1.md', '---\ntitle: 123\n---\n# Broken now\n');
    const third = await indexer.reindex();
    expect(third.indexed).toBe(0);
    expect(third.errors.map((error) => error.id)).toContain('sample/good1.md');
    expect(getDoc(handle, 'sample/good1.md')).toBeUndefined();
    expect(ftsDocIds(handle, 'good-one')).toEqual([]);
    expect(getErrorRows(handle).map((row) => row.id)).toContain('sample/good1.md');
    expect(third.total).toBe(2);

    // Fixing everything yields a clean index again.
    await writeDoc(docsDir, 'good1.md', '# Good 1 again\n\ngood-one-again\n');
    await writeDoc(docsDir, 'bad-yaml.md', '# OK yaml\n\nfixed-yaml\n');
    await writeDoc(docsDir, 'bad-js.md', '# OK js\n\nfixed-js\n');
    await writeDoc(docsDir, 'bad-category-bool.md', '# OK cat\n\nfixed-cat\n');
    await writeDoc(docsDir, 'oversized.md', '# Small\n\nfixed-size\n');
    const fourth = await indexer.reindex();
    expect(fourth.errors).toEqual([]);
    expect(fourth.indexed).toBe(5);
    expect(fourth.total).toBe(7);
    expect(getErrorRows(handle)).toEqual([]);
    expect((await indexer.getStats()).errors).toEqual([]);
    expect(ftsDocIds(handle, 'good-one-again')).toEqual(['sample/good1.md']);
  });

  it('handles multiple roots, root-level errors, missing roots and root removal', async () => {
    const baseDir = await makeTempBase();
    const docsA = join(baseDir, 'docs-a');
    const docsB = join(baseDir, 'docs-b');
    await mkdir(join(docsA, 'guide'), { recursive: true });
    await mkdir(join(docsB, 'guide'), { recursive: true });
    await writeDoc(docsA, 'guide/note.md', '# Alpha Note\n\nalpha-shared\n');
    await writeDoc(docsB, 'guide/note.md', '# Beta Note\n\nbeta-shared\n');
    await writeDoc(docsB, 'only-b.md', '# Only B\n\nonly-b-token\n');
    const handle = openHandle(join(baseDir, 'devdock.db'));

    const configTwo = makeConfig(baseDir, [
      { name: 'alpha', path: docsA },
      { name: 'beta', path: docsB },
      { name: 'missing', path: join(baseDir, 'no-such-root') },
    ]);
    const indexer = createDocIndexer({ config: configTwo, db: handle.db, now: () => NOW });
    const first = await indexer.reindex();
    expect(first.indexed).toBe(3);
    expect(first.total).toBe(3);
    expect(first.errors.map((error) => error.id)).toEqual(['missing']);
    expect(first.errors[0]!.error).toContain('根目录');
    expect(allDocs(handle).map((row) => row.id)).toEqual([
      'alpha/guide/note.md',
      'beta/guide/note.md',
      'beta/only-b.md',
    ]);
    expect(getDoc(handle, 'alpha/guide/note.md')!.title).toBe('Alpha Note');
    expect(getDoc(handle, 'beta/guide/note.md')!.title).toBe('Beta Note');
    expect(getDoc(handle, 'beta/guide/note.md')!.directory).toBe('beta/guide');
    expect(getErrorRows(handle)[0]).toMatchObject({
      id: 'missing',
      root_name: 'missing',
      rel_path: '',
    });
    const statsWithError = await indexer.getStats();
    expect(statsWithError.errors.map((error) => error.id)).toEqual(['missing']);
    expect(statsWithError.roots.map((root) => root.name)).toEqual(['alpha', 'beta', 'missing']);

    // Creating the missing root clears the root-level error and indexes it.
    await mkdir(join(baseDir, 'no-such-root'), { recursive: true });
    await writeDoc(join(baseDir, 'no-such-root'), 'new.md', '# New Root\n\nnew-root-token\n');
    const second = await indexer.reindex();
    expect(second.indexed).toBe(1);
    expect(second.unchanged).toBe(3);
    expect(second.errors).toEqual([]);
    expect(second.total).toBe(4);
    expect(getErrorRows(handle)).toEqual([]);
    expect(ftsDocIds(handle, 'new-root-token')).toEqual(['missing/new.md']);

    // Removing a root directory records a root-level error and removes its docs.
    await rm(docsB, { recursive: true, force: true });
    const third = await indexer.reindex();
    expect(third.removed).toBe(2);
    expect(third.errors.map((error) => error.id)).toEqual(['beta']);
    expect(third.total).toBe(2);
    expect(allDocs(handle).map((row) => row.id)).toEqual(['alpha/guide/note.md', 'missing/new.md']);
    expect(ftsDocIds(handle, 'beta-shared')).toEqual([]);
    expect(ftsDocIds(handle, 'only-b-token')).toEqual([]);
    expect(getErrorRows(handle).map((row) => row.id)).toEqual(['beta']);
    expect(getErrorRows(handle)[0]!.rel_path).toBe('');

    // Removing a root from the config deletes its docs/errors (and stale errors).
    const configOne = makeConfig(baseDir, [
      { name: 'alpha', path: docsA },
      { name: 'gamma', path: join(baseDir, 'gamma-missing') },
    ]);
    const indexer2 = createDocIndexer({ config: configOne, db: handle.db, now: () => NOW });
    const fourth = await indexer2.reindex();
    expect(fourth.indexed).toBe(0);
    expect(fourth.unchanged).toBe(1);
    expect(fourth.removed).toBe(1);
    expect(fourth.errors.map((error) => error.id)).toEqual(['gamma']);
    expect(fourth.total).toBe(1);
    expect(allDocs(handle).map((row) => row.id)).toEqual(['alpha/guide/note.md']);
    expect(ftsDocIds(handle, 'new-root-token')).toEqual([]);
    expect(getErrorRows(handle).map((row) => row.id)).toEqual(['gamma']);
  });

  it('never indexes symlinks that escape the document root', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    const outsideDir = join(baseDir, 'outside');
    await mkdir(docsDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeDoc(docsDir, 'real.md', '# Real\n\nreal-in-root\n');
    const outsidePath = join(outsideDir, 'secret.md');
    await writeFile(outsidePath, '# Secret\n\noutside-secret-token\n', 'utf8');
    await symlink(outsidePath, join(docsDir, 'escape.md'));
    await symlink(outsideDir, join(docsDir, 'escape-dir'));

    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    const indexer = createDocIndexer({ config, db: handle.db, now: () => NOW });
    const result = await indexer.reindex();
    expect(result.indexed).toBe(1);
    expect(result.errors).toEqual([]);
    expect(allDocs(handle).map((row) => row.id)).toEqual(['sample/real.md']);
    expect(ftsDocIds(handle, 'outside-secret-token')).toEqual([]);
    expect(ftsDocIds(handle, 'real-in-root')).toEqual(['sample/real.md']);
  });
});

describe('DocIndexer: concurrency, status and timing', () => {
  it('serializes concurrent reindex calls and reports indexing state', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    for (let index = 0; index < 15; index += 1) {
      await writeDoc(
        docsDir,
        `docs/doc-${String(index).padStart(2, '0')}.md`,
        `# Doc ${index}\n\nbody-${index}\n`,
      );
    }
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    const indexer = createDocIndexer({ config, db: handle.db, now: () => NOW });

    const firstPromise = indexer.reindex();
    expect(indexer.status().indexing).toBe(true);
    const secondPromise = indexer.reindex();
    const statsDuring = await indexer.getStats();
    expect(statsDuring.indexing).toBe(true);
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(first.indexed).toBe(15);
    expect(first.unchanged).toBe(0);
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(15);
    expect(second.total).toBe(15);
    expect(second.errors).toEqual([]);
    expect(indexer.status().indexing).toBe(false);
    const statsAfter = await indexer.getStats();
    expect(statsAfter.indexing).toBe(false);
    expect(statsAfter.totalDocs).toBe(15);
    expect(statsAfter.lastIndexedAt).toBe(NOW);
  });

  it('persists lastIndexedAt through meta and reports it for a fresh indexer', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeDoc(docsDir, 'a.md', '# A\n\npersisted\n');
    const dbPath = join(baseDir, 'devdock.db');
    const handle = openHandle(dbPath);
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    let tick = NOW;
    const indexer = createDocIndexer({ config, db: handle.db, now: () => (tick += 100) });
    const result = await indexer.reindex();
    expect(result.completedAt).toBe(NOW + 200);
    expect((await indexer.getStats()).lastIndexedAt).toBe(NOW + 200);
    handle.close();

    const secondHandle = openHandle(dbPath);
    const secondIndexer = createDocIndexer({
      config,
      db: secondHandle.db,
      now: () => NOW + 9999,
    });
    expect(secondIndexer.status().lastIndexedAt).toBe(NOW + 200);
    expect((await secondIndexer.getStats()).lastIndexedAt).toBe(NOW + 200);
    const second = await secondIndexer.reindex();
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(1);
    expect(second.completedAt).toBe(NOW + 9999);
    expect((await secondIndexer.getStats()).lastIndexedAt).toBe(NOW + 9999);
  });

  it('accepts a clock alias and logs through the injected logger without failing', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeDoc(docsDir, 'good.md', '# Good\n\nok\n');
    await writeDoc(docsDir, 'bad.md', '---\ntitle: 1\n---\n# Bad\n');
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    const messages: Array<{ level: string; message: string }> = [];
    const logger = {
      info: (message: string) => {
        messages.push({ level: 'info', message });
      },
      warn: (message: string) => {
        messages.push({ level: 'warn', message });
      },
      error: (message: string) => {
        messages.push({ level: 'error', message });
      },
    };
    const indexer = createDocIndexer({
      config,
      db: handle.db,
      logger,
      clock: { now: () => NOW },
    });
    const result = await indexer.reindex();
    expect(result.completedAt).toBe(NOW);
    expect(result.durationMs).toBe(0);
    expect(messages.some((entry) => entry.level === 'warn')).toBe(true);
    expect(messages.some((entry) => entry.level === 'info')).toBe(true);
    expect(messages.every((entry) => entry.level !== 'error')).toBe(true);
  });

  it('computes non-negative integer duration from a monotonically advancing clock', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeDoc(docsDir, 'a.md', '# A\n\nbody\n');
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }]);
    let current = 5000.4;
    const indexer = createDocIndexer({
      config,
      db: handle.db,
      now: () => {
        const value = current;
        current += 0.3;
        return value;
      },
    });
    const result = await indexer.reindex();
    expect(Number.isInteger(result.durationMs)).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(result.completedAt)).toBe(true);
    expect(result.completedAt).toBeGreaterThanOrEqual(5000);
    expect(Number.isInteger(result.errors.length)).toBe(true);
  });
});

describe('DocIndexer: maxFileBytes boundaries', () => {
  it('indexes a file at the limit and rejects one byte over it', async () => {
    const baseDir = await makeTempBase();
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    const limitContent = '# L\n'; // will be padded to exactly 1024 bytes
    const fill = 'a'.repeat(1024 - Buffer.byteLength(limitContent));
    const atLimit = `${limitContent}${fill}`;
    const overLimit = `${limitContent}${fill}b`;
    expect(Buffer.byteLength(atLimit)).toBe(1024);
    expect(Buffer.byteLength(overLimit)).toBe(1025);
    await writeDoc(docsDir, 'at-limit.md', atLimit);
    await writeDoc(docsDir, 'over-limit.md', overLimit);
    const handle = openHandle(join(baseDir, 'devdock.db'));
    const config = makeConfig(baseDir, [{ name: 'sample', path: docsDir }], {
      maxFileBytes: 1024,
    });
    const indexer = createDocIndexer({ config, db: handle.db, now: () => NOW });
    const result = await indexer.reindex();
    expect(result.indexed).toBe(1);
    expect(result.errors.map((error) => error.id)).toEqual(['sample/over-limit.md']);
    expect(result.errors[0]!.error).toMatch(/超过大小限制/);
    expect(allDocs(handle).map((row) => row.id)).toEqual(['sample/at-limit.md']);
  });
});
