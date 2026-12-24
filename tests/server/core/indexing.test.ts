import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_IGNORED_DIRS,
  sciworkConfigSchema,
  docStatsSchema,
  reindexResponseSchema,
  type SciworkConfig,
} from '@shared/index.js';
import { openDatabase, type DatabaseHandle } from '@server/core/db/index.js';
import { AppError, NotFoundError } from '@server/core/errors/index.js';
import { collectDocStats, createDocIndexer, scanRoot } from '@server/core/indexing/index.js';
import type { DocIndexer, IndexerLogger } from '@server/core/indexing/index.js';
import { refreshRepoDocsTags } from '@server/core/taxonomy/index.js';

const NOW = 1_700_000_000_000;
const tempDirs: string[] = [];
const handles: DatabaseHandle[] = [];

interface DocRow {
  id: string;
  root_name: string;
  rel_path: string;
  directory: string;
  title: string;
  tags: string;
  raw_tags: string;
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

interface RepoInput {
  name: string;
  title?: string;
  folder?: string;
  addedAt?: number;
  description?: string;
  autoRegisterTags?: boolean;
}

interface Env {
  baseDir: string;
  dataDir: string;
  handle: DatabaseHandle;
  config: SciworkConfig;
  indexer: DocIndexer;
  nowRef: { current: number };
  addRepo: (input: RepoInput) => Promise<void>;
  insertRepo: (input: RepoInput) => void;
  writeDoc: (repoName: string, relPath: string, content: string) => Promise<string>;
  absPath: (repoName: string, relPath: string) => string;
  repoDir: (repoName: string) => string;
}

afterEach(async () => {
  for (const handle of handles.splice(0)) {
    handle.close();
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempBase(prefix = 'sciwork-index-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function openHandle(dbPath: string): DatabaseHandle {
  const handle = openDatabase(dbPath);
  handles.push(handle);
  return handle;
}

async function writeFileAt(absPath: string, content: string): Promise<string> {
  await mkdir(dirname(absPath), { recursive: true });
  await writeFile(absPath, content, 'utf8');
  return absPath;
}

function makeConfig(
  dataDir: string,
  options: { ignore?: string[]; maxFileBytes?: number } = {},
): SciworkConfig {
  return sciworkConfigSchema.parse({
    dataDir,
    ...(options.ignore !== undefined || options.maxFileBytes !== undefined
      ? {
          docs: {
            ...(options.ignore !== undefined ? { ignore: options.ignore } : {}),
            ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}),
          },
        }
      : {}),
  });
}

function insertRepoRow(handle: DatabaseHandle, input: RepoInput, addedAt: number): void {
  const folder = input.folder ?? '';
  handle.sqlite
    .prepare(
      `INSERT INTO doc_repos
        (name, title, description, provider, host, owner, repo, prefix, clone_url, source_url, ref,
         folder, category_id, auto_register_tags, added_at, updated_at, last_synced_at, last_commit,
         sync_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.name,
      input.title ?? input.name,
      input.description ?? '',
      'github',
      'github.com',
      'owner',
      input.name,
      '',
      `https://github.com/owner/${input.name}.git`,
      `https://github.com/owner/${input.name}`,
      null,
      folder,
      null,
      input.autoRegisterTags === false ? 0 : 1,
      addedAt,
      addedAt,
      null,
      null,
      null,
    );
}

/** Create a safe relative folder path for fixture directories (invalid values are skipped). */
function safeFolderForMkdir(folder: string): string | null {
  const trimmed = folder
    .trim()
    .replace(/\\/gu, '/')
    .replace(/^\.\/+/u, '')
    .replace(/\/+$/u, '');
  if (trimmed === '' || trimmed === '.') {
    return '';
  }
  if (trimmed.startsWith('/')) {
    return null;
  }
  const parts = trimmed.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    return null;
  }
  return parts.join('/');
}

async function createEnv(
  options: {
    ignore?: string[];
    maxFileBytes?: number;
    now?: () => number;
    logger?: IndexerLogger;
  } = {},
): Promise<Env> {
  const baseDir = await makeTempBase();
  const dataDir = join(baseDir, 'data');
  await mkdir(dataDir, { recursive: true });
  const handle = openHandle(join(baseDir, 'sciwork.db'));
  const config = makeConfig(dataDir, options);
  const nowRef = { current: NOW };
  const indexer = createDocIndexer({
    config,
    db: handle.db,
    now: options.now ?? (() => nowRef.current),
    ...(options.logger !== undefined ? { logger: options.logger } : {}),
  });
  let nextAddedAt = 1000;
  const folders = new Map<string, string>();

  const insertRepo = (input: RepoInput): void => {
    const addedAt = input.addedAt ?? nextAddedAt++;
    folders.set(input.name, input.folder ?? '');
    insertRepoRow(handle, input, addedAt);
  };

  const addRepo = async (input: RepoInput): Promise<void> => {
    insertRepo(input);
    const checkout = join(dataDir, 'repos', input.name);
    await mkdir(checkout, { recursive: true });
    const safe = safeFolderForMkdir(input.folder ?? '');
    if (safe !== null && safe !== '') {
      await mkdir(join(checkout, ...safe.split('/')), { recursive: true });
    }
  };

  const repoDir = (repoName: string): string => join(dataDir, 'repos', repoName);
  const docsPath = (repoName: string, relPath: string): string => {
    const folder = safeFolderForMkdir(folders.get(repoName) ?? '') ?? '';
    return join(
      repoDir(repoName),
      ...(folder === '' ? [] : folder.split('/')),
      ...relPath.split('/'),
    );
  };
  const writeDoc = (repoName: string, relPath: string, content: string): Promise<string> =>
    writeFileAt(docsPath(repoName, relPath), content);

  return {
    baseDir,
    dataDir,
    handle,
    config,
    indexer,
    nowRef,
    addRepo,
    insertRepo,
    writeDoc,
    absPath: docsPath,
    repoDir,
  };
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
    const baseDir = await makeTempBase('sciwork-scan-');
    const docsDir = join(baseDir, 'docs');
    const outsideDir = join(baseDir, 'outside');
    await mkdir(docsDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFileAt(join(docsDir, 'README.md'), '# root');
    await writeFileAt(join(docsDir, 'research', 'project.md'), '# project');
    await writeFileAt(join(docsDir, 'research', 'notes.MARKDOWN'), '# notes');
    await writeFileAt(join(docsDir, 'research', 'ignore.txt'), 'not markdown');
    await mkdir(join(docsDir, 'research', 'assets'), { recursive: true });
    await writeFile(join(docsDir, 'research', 'assets', 'pic.png'), PICTURE);
    await writeFileAt(join(docsDir, 'research', '.draft.md'), '# draft');
    await writeFileAt(join(docsDir, 'node_modules', 'pkg', 'readme.md'), '# dependency');
    await writeFileAt(join(docsDir, '.git', 'config.md'), '# git');
    await writeFileAt(join(docsDir, '.hidden', 'secret.md'), '# hidden');
    await writeFileAt(join(docsDir, 'dist', 'out.md'), '# dist');
    await writeFileAt(join(docsDir, 'coverage', 'c.md'), '# coverage');
    await writeFileAt(join(docsDir, '.obsidian', 'note.md'), '# obsidian');
    await writeFileAt(join(docsDir, 'drafts', 'skip.md'), '# draft dir');
    await writeFileAt(join(docsDir, 'drafts', 'private', 'secret.md'), '# draft private');
    await writeFileAt(join(docsDir, 'nested', 'dir', '文档.MD'), '# chinese');
    await writeFileAt(join(outsideDir, 'secret.md'), '# outside secret');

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
    const baseDir = await makeTempBase('sciwork-scan-');
    const docsDir = join(baseDir, 'docs');
    await mkdir(docsDir, { recursive: true });
    await writeFileAt(join(docsDir, 'big.md'), `# big\n${'x'.repeat(2000)}`);
    const files = await scanRoot(
      { name: 'docs', path: docsDir },
      { ignore: [...DEFAULT_IGNORED_DIRS], maxFileBytes: 1024 },
    );
    expect(files).toHaveLength(1);
    expect(files[0]!.size).toBeGreaterThan(1024);
  });

  it('rejects a missing root or a root path that is not a directory', async () => {
    const baseDir = await makeTempBase('sciwork-scan-');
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

describe('DocIndexer: repository sources, folder structure and stats', () => {
  it('indexes docs from all doc_repos, preserving folder structure and repo namespaces', async () => {
    const env = await createEnv({ ignore: DEFAULT_IGNORE });
    const { handle, indexer } = env;
    await env.addRepo({ name: 'alpha', title: 'Alpha 文档', folder: 'docs' });
    await env.addRepo({ name: 'beta', title: 'Beta 仓库', folder: '' });
    await env.addRepo({ name: 'gamma', title: 'Gamma 指南', folder: 'docs/guide' });
    await env.addRepo({ name: 'empty', title: '空仓库', folder: 'docs' });

    const alphaProject = [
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
    await env.writeDoc('alpha', 'README.md', '# Alpha 首页\n\n欢迎 alpha-home-token\n');
    await env.writeDoc('alpha', 'research/project-alpha.md', alphaProject);
    await env.writeDoc('alpha', 'research/sub/deep.md', '# 深层文档\n\nalpha-deep-token\n');
    await writeFileAt(env.absPath('alpha', 'assets/pic.png'), PICTURE.toString('latin1'));
    await env.writeDoc('alpha', 'drafts/wip.md', '# 草稿 wip-token\n');
    await env.writeDoc('alpha', 'node_modules/pkg/readme.md', '# dependency\n');
    await env.writeDoc('alpha', '.hidden/secret.md', '# hidden\n');
    await env.writeDoc('alpha', '.obsidian/note.md', '# obsidian\n');
    await writeFileAt(env.absPath('alpha', 'notes.txt'), 'not markdown');
    await env.writeDoc('beta', 'top.md', '# Beta Top\n\nbeta-top-token\n');
    await env.writeDoc('beta', 'guides/a.md', '# Beta Guide\n\nbeta-guide-token\n');
    await env.writeDoc('gamma', 'note.md', '# Gamma Note\n\ngamma-note-token\n');

    const result = await indexer.reindex();
    expect(reindexResponseSchema.parse(result)).toEqual(result);
    expect(result.indexed).toBe(6);
    expect(result.unchanged).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.total).toBe(6);
    expect(result.completedAt).toBe(NOW);
    expect(result.durationMs).toBe(0);

    const rows = allDocs(handle);
    expect(rows.map((row) => row.id)).toEqual([
      'alpha/README.md',
      'alpha/research/project-alpha.md',
      'alpha/research/sub/deep.md',
      'beta/guides/a.md',
      'beta/top.md',
      'gamma/note.md',
    ]);
    expect(rows.some((row) => row.id.includes('node_modules'))).toBe(false);
    expect(rows.some((row) => row.id.includes('.hidden'))).toBe(false);
    expect(rows.some((row) => row.id.includes('drafts'))).toBe(false);
    expect(rows.some((row) => row.id.includes('notes.txt'))).toBe(false);

    const projectRow = getDoc(handle, 'alpha/research/project-alpha.md')!;
    expect(projectRow.root_name).toBe('alpha');
    expect(projectRow.rel_path).toBe('research/project-alpha.md');
    expect(projectRow.directory).toBe('alpha/research');
    expect(projectRow.title).toBe('项目 Alpha');
    expect(JSON.parse(projectRow.tags) as string[]).toEqual(['AI', '科研']);
    expect(JSON.parse(projectRow.raw_tags) as string[]).toEqual(['AI', '科研']);
    expect(projectRow.date).toBe('2026-01-05T00:00:00.000Z');
    expect(projectRow.description).toBe('项目描述');
    expect(JSON.parse(projectRow.frontmatter) as unknown).toEqual({
      title: '项目 Alpha',
      tags: ['AI', '科研'],
      date: '2026-01-05T00:00:00.000Z',
      description: '项目描述',
    });
    expect(JSON.parse(projectRow.toc) as unknown).toEqual([
      { id: 'alpha-项目', text: 'Alpha 项目', level: 1 },
    ]);
    expect(projectRow.html).toContain('project-keyword');
    expect(projectRow.html).toContain('id="alpha-项目"');
    expect(projectRow.body_text).toContain('深度学习 项目 关键词 project-keyword');
    expect(projectRow.excerpt).toContain('深度学习');
    expect(projectRow.content_hash).toBe(sha256(alphaProject));
    expect(projectRow.size).toBe(Buffer.byteLength(alphaProject));
    expect(projectRow.mtime_ms).toBe(
      (await stat(env.absPath('alpha', 'research/project-alpha.md'))).mtimeMs,
    );
    expect(projectRow.indexed_at).toBe(NOW);

    const alphaReadme = getDoc(handle, 'alpha/README.md')!;
    expect(alphaReadme.root_name).toBe('alpha');
    expect(alphaReadme.rel_path).toBe('README.md');
    expect(alphaReadme.directory).toBe('alpha');
    expect(alphaReadme.title).toBe('Alpha 首页');
    expect(JSON.parse(alphaReadme.tags) as string[]).toEqual([]);
    expect(JSON.parse(alphaReadme.raw_tags) as string[]).toEqual([]);

    const betaTop = getDoc(handle, 'beta/top.md')!;
    expect(betaTop.root_name).toBe('beta');
    expect(betaTop.rel_path).toBe('top.md');
    expect(betaTop.directory).toBe('beta');
    expect(betaTop.title).toBe('Beta Top');

    const gammaNote = getDoc(handle, 'gamma/note.md')!;
    expect(gammaNote.root_name).toBe('gamma');
    expect(gammaNote.rel_path).toBe('note.md');
    expect(gammaNote.directory).toBe('gamma');
    expect(gammaNote.title).toBe('Gamma Note');

    // FTS is maintained exclusively by DB triggers, keyed by the public doc id.
    expect(ftsDocIds(handle, '深度学习')).toEqual(['alpha/research/project-alpha.md']);
    expect(ftsDocIds(handle, 'project-keyword')).toEqual(['alpha/research/project-alpha.md']);
    expect(ftsDocIds(handle, 'alpha-home-token')).toEqual(['alpha/README.md']);
    expect(ftsDocIds(handle, 'beta-top-token')).toEqual(['beta/top.md']);
    expect(ftsDocIds(handle, 'gamma-note-token')).toEqual(['gamma/note.md']);
    expect(ftsDocIds(handle, 'wip-token')).toEqual([]);
    expect(ftsDocIds(handle, 'alpha-deep-token')).toEqual(['alpha/research/sub/deep.md']);

    expect(indexer.status()).toEqual({ indexing: false, lastIndexedAt: NOW });

    const stats = await indexer.getStats();
    expect(docStatsSchema.parse(stats)).toEqual(stats);
    expect('watching' in stats).toBe(false);
    expect('roots' in stats).toBe(false);
    expect(stats.totalDocs).toBe(6);
    expect(stats.totalTags).toBe(2);
    expect(stats).not.toHaveProperty('byCategory');
    expect(stats.byDirectory).toEqual([
      { value: 'alpha', count: 1 },
      { value: 'alpha/research', count: 1 },
      { value: 'alpha/research/sub', count: 1 },
      { value: 'beta', count: 1 },
      { value: 'beta/guides', count: 1 },
      { value: 'gamma', count: 1 },
    ]);
    expect(stats.tags).toEqual([
      { value: 'AI', count: 1 },
      { value: '科研', count: 1 },
    ]);
    expect(stats.repos).toEqual([
      { name: 'alpha', title: 'Alpha 文档', docCount: 3 },
      { name: 'beta', title: 'Beta 仓库', docCount: 2 },
      { name: 'gamma', title: 'Gamma 指南', docCount: 1 },
      { name: 'empty', title: '空仓库', docCount: 0 },
    ]);
    expect(stats.lastIndexedAt).toBe(NOW);
    expect(stats.indexing).toBe(false);
    expect(stats.errors).toEqual([]);
    expect(Number.isInteger(stats.dbSizeBytes)).toBe(true);
    expect(stats.dbSizeBytes).toBeGreaterThanOrEqual(0);
    expect(stats.fts).toEqual({ tokenizer: 'trigram', minMatchLength: 3, fallback: 'like' });

    // collectDocStats is the standalone aggregation behind getStats().
    expect(collectDocStats({ db: handle.db, lastIndexedAt: NOW, indexing: false })).toEqual(stats);

    // A second full pass with no changes does not re-render anything.
    const second = await indexer.reindex();
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(6);
    expect(second.removed).toBe(0);
    expect(second.errors).toEqual([]);
    expect(second.total).toBe(6);
    expect(getDoc(handle, 'alpha/research/project-alpha.md')).toEqual(projectRow);
  });

  it('treats empty and dot folders as the checkout root and supports nested docs folders', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'empty-folder', folder: '' });
    await env.addRepo({ name: 'dot-folder', folder: '.' });
    await env.addRepo({ name: 'nested', folder: 'docs/guide' });
    await env.writeDoc('empty-folder', 'root.md', '# Root\n\nempty-root-token\n');
    await env.writeDoc('dot-folder', 'root.md', '# DotRoot\n\ndot-root-token\n');
    await env.writeDoc('nested', 'note.md', '# Nested\n\nnested-token\n');

    const result = await env.indexer.reindex();
    expect(result.indexed).toBe(3);
    expect(result.errors).toEqual([]);
    const rows = allDocs(env.handle);
    expect(rows.map((row) => row.id)).toEqual([
      'dot-folder/root.md',
      'empty-folder/root.md',
      'nested/note.md',
    ]);
    expect(rows.find((row) => row.id === 'dot-folder/root.md')?.directory).toBe('dot-folder');
    expect(rows.find((row) => row.id === 'empty-folder/root.md')?.rel_path).toBe('root.md');
    expect(rows.find((row) => row.id === 'nested/note.md')?.rel_path).toBe('note.md');
    expect(ftsDocIds(env.handle, 'nested-token')).toEqual(['nested/note.md']);

    const one = await env.indexer.reindexRepo('dot-folder');
    expect(one.indexed).toBe(0);
    expect(one.unchanged).toBe(1);
    expect(one.removed).toBe(0);
    expect(one.total).toBe(3);
  });
});

describe('DocIndexer: repository tag taxonomy', () => {
  it('auto-registers tags on first index by default, ignores category and records events', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'alpha', folder: 'docs' });
    await env.writeDoc(
      'alpha',
      'a.md',
      '---\ntags: [AI, 科研]\ncategory: [true]\n---\n# A\n\nbody\n',
    );
    const result = await env.indexer.reindex();
    expect(result.errors).toEqual([]);
    const row = getDoc(env.handle, 'alpha/a.md')!;
    expect(JSON.parse(row.tags) as string[]).toEqual(['AI', '科研']);
    expect(JSON.parse(row.raw_tags) as string[]).toEqual(['AI', '科研']);
    expect(JSON.parse(row.frontmatter) as unknown).toEqual({
      tags: ['AI', '科研'],
      date: null,
      description: null,
    });
    const tags = env.handle.sqlite
      .prepare('SELECT slug, name, deleted_at FROM repo_tags ORDER BY slug')
      .all() as Array<{ slug: string; name: string; deleted_at: number | null }>;
    expect(tags.map((tag) => [tag.slug, tag.name, tag.deleted_at])).toEqual([
      ['ai', 'AI', null],
      ['科研', '科研', null],
    ]);
    const events = env.handle.sqlite
      .prepare(
        "SELECT action, repo_name, summary FROM taxonomy_events WHERE repo_name = 'alpha' ORDER BY rowid",
      )
      .all() as Array<{ action: string; repo_name: string; summary: string }>;
    expect(events.map((event) => event.action)).toEqual([
      'repo_tag_auto_registered',
      'repo_tag_auto_registered',
    ]);
    expect(events.every((event) => event.repo_name === 'alpha' && event.summary.length > 0)).toBe(
      true,
    );
  });

  it('ignores undefined tags when autoRegisterTags is false and resolves them after refresh', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'alpha', folder: 'docs', autoRegisterTags: false });
    await env.writeDoc('alpha', 'a.md', '---\ntags: [AI, 科研]\n---\n# A\n\nbody\n');
    await env.indexer.reindex();
    const row = getDoc(env.handle, 'alpha/a.md')!;
    expect(JSON.parse(row.tags) as string[]).toEqual([]);
    expect(JSON.parse(row.raw_tags) as string[]).toEqual(['AI', '科研']);
    expect(JSON.parse(row.frontmatter) as unknown).toEqual({
      tags: [],
      date: null,
      description: null,
    });
    expect(env.handle.sqlite.prepare('SELECT COUNT(*) AS count FROM repo_tags').get()).toEqual({
      count: 0,
    });
    expect(
      env.handle.sqlite.prepare('SELECT COUNT(*) AS count FROM taxonomy_events').get(),
    ).toEqual({ count: 0 });

    env.handle.sqlite
      .prepare(
        `INSERT INTO repo_tags
          (id, repo_name, slug, name, color, created_at, updated_at, deleted_at)
         VALUES ('t-ai', 'alpha', 'ai', 'AI', NULL, ?, ?, NULL)`,
      )
      .run(NOW, NOW);
    expect(refreshRepoDocsTags(env.handle.sqlite, 'alpha', NOW)).toMatchObject({
      scanned: 1,
      updated: 1,
    });
    const updated = getDoc(env.handle, 'alpha/a.md')!;
    expect(JSON.parse(updated.tags) as string[]).toEqual(['AI']);
    expect(JSON.parse(updated.raw_tags) as string[]).toEqual(['AI', '科研']);
    expect((JSON.parse(updated.frontmatter) as { tags: string[] }).tags).toEqual(['AI']);
    const fts = env.handle.sqlite
      .prepare('SELECT tags FROM docs_fts WHERE doc_id = ?')
      .get('alpha/a.md') as { tags: string };
    expect(fts.tags).toBe(JSON.stringify(['AI']));
    expect(refreshRepoDocsTags(env.handle.sqlite, 'alpha', NOW)).toMatchObject({
      scanned: 1,
      updated: 0,
    });
  });

  it('never auto-revives tombstoned tags during reindex or refresh', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'alpha', folder: 'docs' });
    await env.writeDoc('alpha', 'a.md', '---\ntags: [old, keep]\n---\n# A\n\nbody\n');
    await env.indexer.reindex();
    env.handle.sqlite
      .prepare("UPDATE repo_tags SET deleted_at = ? WHERE repo_name = 'alpha' AND slug = 'old'")
      .run(NOW);
    await env.writeDoc('alpha', 'b.md', '---\ntags: [old, new]\n---\n# B\n\nbody b\n');
    await env.indexer.reindex();
    const b = getDoc(env.handle, 'alpha/b.md')!;
    expect(JSON.parse(b.tags) as string[]).toEqual(['new']);
    expect(JSON.parse(b.raw_tags) as string[]).toEqual(['old', 'new']);
    const oldTag = env.handle.sqlite
      .prepare("SELECT deleted_at FROM repo_tags WHERE repo_name = 'alpha' AND slug = 'old'")
      .get() as { deleted_at: number | null };
    expect(oldTag.deleted_at).toBe(NOW);
    const activeNames = env.handle.sqlite
      .prepare(
        "SELECT name FROM repo_tags WHERE repo_name = 'alpha' AND deleted_at IS NULL ORDER BY slug",
      )
      .all() as Array<{ name: string }>;
    expect(activeNames.map((entry) => entry.name).sort()).toEqual(['keep', 'new']);
  });
});

describe('DocIndexer: reindexRepo single-source updates', () => {
  it('updates only the named repository and leaves other repos untouched', async () => {
    const env = await createEnv({ ignore: DEFAULT_IGNORE });
    const { handle, indexer, nowRef } = env;
    await env.addRepo({ name: 'alpha', title: 'Alpha', folder: 'docs' });
    await env.addRepo({ name: 'beta', title: 'Beta', folder: 'docs' });
    await env.writeDoc('alpha', 'a.md', '# A\n\nstable-a-token\n');
    await env.writeDoc('alpha', 'b.md', '# B 旧\n\nold-b-token\n');
    await env.writeDoc('alpha', 'c.md', '# C\n\nremoved-c-token\n');
    await env.writeDoc('beta', 'x.md', '# X\n\nbeta-x-token\n');
    await env.writeDoc('beta', 'y.md', '# Y\n\nbeta-y-token\n');

    const initial = await indexer.reindex();
    expect(initial.indexed).toBe(5);
    expect(initial.total).toBe(5);
    const betaBefore = allDocs(handle).filter((row) => row.root_name === 'beta');
    expect(betaBefore).toHaveLength(2);
    const aBefore = getDoc(handle, 'alpha/a.md')!;

    // A repository added after the full pass is not indexed by reindexRepo(other).
    await env.addRepo({ name: 'gamma', title: 'Gamma', folder: 'docs' });
    await env.writeDoc('gamma', 'g.md', '# G\n\ngamma-token\n');

    nowRef.current = NOW + 5000;
    const bNew = '# B 新\n\nnew-b-token\n';
    await env.writeDoc('alpha', 'b.md', bNew);
    await rm(env.absPath('alpha', 'c.md'));
    await env.writeDoc('alpha', 'd.md', '# D\n\nadded-d-token\n');

    const result = await indexer.reindexRepo('alpha');
    expect(reindexResponseSchema.parse(result)).toEqual(result);
    expect(result.indexed).toBe(2);
    expect(result.unchanged).toBe(1);
    expect(result.removed).toBe(1);
    expect(result.errors).toEqual([]);
    expect(result.total).toBe(5);
    expect(result.completedAt).toBe(NOW + 5000);

    const alphaIds = allDocs(handle)
      .filter((row) => row.root_name === 'alpha')
      .map((row) => row.id);
    expect(alphaIds).toEqual(['alpha/a.md', 'alpha/b.md', 'alpha/d.md']);
    expect(getDoc(handle, 'alpha/c.md')).toBeUndefined();
    const aAfter = getDoc(handle, 'alpha/a.md')!;
    expect(aAfter.indexed_at).toBe(aBefore.indexed_at);
    expect(aAfter.content_hash).toBe(aBefore.content_hash);
    const bAfter = getDoc(handle, 'alpha/b.md')!;
    expect(bAfter.html).toContain('new-b-token');
    expect(bAfter.title).toBe('B 新');
    expect(bAfter.indexed_at).toBe(NOW + 5000);
    expect(getDoc(handle, 'alpha/d.md')?.html).toContain('added-d-token');

    // Other repositories are byte-for-byte untouched (and gamma is still not indexed).
    expect(allDocs(handle).filter((row) => row.root_name === 'beta')).toEqual(betaBefore);
    expect(getDoc(handle, 'gamma/g.md')).toBeUndefined();
    expect(ftsDocIds(handle, 'new-b-token')).toEqual(['alpha/b.md']);
    expect(ftsDocIds(handle, 'old-b-token')).toEqual([]);
    expect(ftsDocIds(handle, 'removed-c-token')).toEqual([]);
    expect(ftsDocIds(handle, 'added-d-token')).toEqual(['alpha/d.md']);
    expect(ftsDocIds(handle, 'beta-x-token')).toEqual(['beta/x.md']);
    expect(ftsDocIds(handle, 'gamma-token')).toEqual([]);
    expect(indexer.status()).toEqual({ indexing: false, lastIndexedAt: NOW + 5000 });
    expect(getErrorRows(handle)).toEqual([]);

    const stats = await indexer.getStats();
    expect(stats.totalDocs).toBe(5);
    expect(stats.repos).toEqual([
      { name: 'alpha', title: 'Alpha', docCount: 3 },
      { name: 'beta', title: 'Beta', docCount: 2 },
      { name: 'gamma', title: 'Gamma', docCount: 0 },
    ]);
    expect(stats.lastIndexedAt).toBe(NOW + 5000);

    // A full reindex picks up the newly added repository.
    nowRef.current = NOW + 6000;
    const full = await indexer.reindex();
    expect(full.indexed).toBe(1);
    expect(full.unchanged).toBe(5);
    expect(full.removed).toBe(0);
    expect(full.total).toBe(6);
    expect(getDoc(handle, 'gamma/g.md')?.html).toContain('gamma-token');
    expect(ftsDocIds(handle, 'gamma-token')).toEqual(['gamma/g.md']);
  });

  it('throws 404 REPO_NOT_FOUND for an unknown source and leaves state unchanged', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'alpha', title: 'Alpha', folder: 'docs' });
    await env.writeDoc('alpha', 'a.md', '# A\n\nalpha-token\n');
    const initial = await env.indexer.reindex();
    expect(initial.indexed).toBe(1);
    const rowsBefore = allDocs(env.handle);
    const statsBefore = await env.indexer.getStats();

    let caught: unknown;
    try {
      await env.indexer.reindexRepo('does-not-exist');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NotFoundError);
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).status).toBe(404);
    expect((caught as AppError).code).toBe('REPO_NOT_FOUND');
    expect((caught as AppError).message).toContain('does-not-exist');

    expect(allDocs(env.handle)).toEqual(rowsBefore);
    expect(await env.indexer.getStats()).toEqual(statsBefore);
    expect(env.indexer.status().indexing).toBe(false);
  });
});

describe('DocIndexer: source removal and empty repositories', () => {
  it('removes docs/errors for sources deleted from doc_repos and clears everything when empty', async () => {
    const env = await createEnv({ ignore: DEFAULT_IGNORE });
    const { handle, indexer } = env;
    await env.addRepo({ name: 'alpha', folder: 'docs' });
    await env.addRepo({ name: 'beta', folder: 'docs' });
    await env.addRepo({ name: 'gamma', folder: 'docs' });
    await env.writeDoc('alpha', 'a.md', '# A\n\nalpha-token\n');
    await env.writeDoc('alpha', 'sub/b.md', '# B\n\nalpha-sub-token\n');
    await env.writeDoc('beta', 'x.md', '# X\n\nbeta-token\n');
    await env.writeDoc('gamma', 'bad.md', '---\ntitle: [oops\n---\n# Bad\n');

    const initial = await indexer.reindex();
    expect(initial.indexed).toBe(3);
    expect(initial.total).toBe(3);
    expect(initial.errors.map((error) => error.id)).toEqual(['gamma/bad.md']);
    expect(getErrorRows(handle).map((row) => row.id)).toEqual(['gamma/bad.md']);

    // Remove beta's source row: its docs/FTS go away even though files remain on disk.
    handle.sqlite.prepare('DELETE FROM doc_repos WHERE name = ?').run('beta');
    const second = await indexer.reindex();
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(2);
    expect(second.removed).toBe(1);
    expect(second.errors.map((error) => error.id)).toEqual(['gamma/bad.md']);
    expect(second.total).toBe(2);
    expect(getDoc(handle, 'beta/x.md')).toBeUndefined();
    expect(ftsDocIds(handle, 'beta-token')).toEqual([]);
    expect(allDocs(handle).map((row) => row.id)).toEqual(['alpha/a.md', 'alpha/sub/b.md']);
    expect((await indexer.getStats()).repos.map((repo) => repo.name)).toEqual(['alpha', 'gamma']);

    // Remove gamma (only had an error row): both its stale file error and root errors clear.
    handle.sqlite.prepare('DELETE FROM doc_repos WHERE name = ?').run('gamma');
    const third = await indexer.reindex();
    expect(third.removed).toBe(0);
    expect(third.errors).toEqual([]);
    expect(third.total).toBe(2);
    expect(getErrorRows(handle)).toEqual([]);

    // Remove the last source: all remaining docs/FTS/errors are cleared.
    handle.sqlite.prepare('DELETE FROM doc_repos').run();
    const fourth = await indexer.reindex();
    expect(fourth.indexed).toBe(0);
    expect(fourth.unchanged).toBe(0);
    expect(fourth.removed).toBe(2);
    expect(fourth.errors).toEqual([]);
    expect(fourth.total).toBe(0);
    expect(allDocs(handle)).toEqual([]);
    expect(getErrorRows(handle)).toEqual([]);
    expect(ftsDocIds(handle, 'alpha-token')).toEqual([]);
    expect(ftsDocIds(handle, 'alpha-sub-token')).toEqual([]);
    const stats = await indexer.getStats();
    expect(stats.totalDocs).toBe(0);
    expect(stats.repos).toEqual([]);
    expect(stats.errors).toEqual([]);
    expect(stats.lastIndexedAt).toBe(NOW);
  });

  it('succeeds on an empty source table and cleans stale docs/errors not owned by any repo', async () => {
    const env = await createEnv();
    const { handle, indexer } = env;
    expect((await indexer.reindex()).total).toBe(0);

    // Simulate leftovers from a previous version / removed sources.
    handle.sqlite
      .prepare(
        `INSERT INTO docs
          (id, root_name, rel_path, directory, title, tags, raw_tags, date, description, frontmatter,
           html, toc, excerpt, body_text, content_hash, mtime_ms, size, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'ghost/old.md',
        'ghost',
        'old.md',
        'ghost',
        'Ghost',
        '[]',
        '[]',
        null,
        null,
        JSON.stringify({ tags: [], date: null, description: null }),
        '<p>ghost-token</p>',
        '[]',
        'ghost-token',
        'ghost-token',
        'hash',
        0,
        10,
        NOW,
      );
    handle.sqlite
      .prepare(
        'INSERT INTO index_errors (id, root_name, rel_path, error, failed_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run('ghost/err.md', 'ghost', 'err.md', 'old error', NOW);
    expect(ftsDocIds(handle, 'ghost-token')).toEqual(['ghost/old.md']);

    const result = await indexer.reindex();
    expect(result.indexed).toBe(0);
    expect(result.unchanged).toBe(0);
    expect(result.removed).toBe(1);
    expect(result.errors).toEqual([]);
    expect(result.total).toBe(0);
    expect(allDocs(handle)).toEqual([]);
    expect(getErrorRows(handle)).toEqual([]);
    expect(ftsDocIds(handle, 'ghost-token')).toEqual([]);
    const stats = await indexer.getStats();
    expect(stats.totalDocs).toBe(0);
    expect(stats.repos).toEqual([]);
    expect(stats.lastIndexedAt).toBe(NOW);
  });
});

describe('DocIndexer: root errors and path safety', () => {
  it('reports missing/invalid repo roots without blocking good repos or escaping checkouts', async () => {
    const env = await createEnv({ ignore: DEFAULT_IGNORE });
    const { handle, indexer, dataDir, baseDir } = env;

    await env.addRepo({ name: 'good', title: 'Good', folder: 'docs', addedAt: 1000 });
    await env.writeDoc('good', 'good.md', '# Good\n\ngood-token\n');

    await env.addRepo({ name: 'good2', title: 'Good 2', folder: 'docs', addedAt: 1009 });
    await env.writeDoc('good2', 'good2.md', '# Good 2\n\ngood2-token\n');

    // Missing checkout directory (row exists, <dataDir>/repos/missing-checkout does not).
    env.insertRepo({ name: 'missing-checkout', folder: 'docs', addedAt: 1001 });

    // Checkout exists but the selected docs folder does not.
    env.insertRepo({ name: 'missing-folder', folder: 'docs', addedAt: 1002 });
    await mkdir(env.repoDir('missing-folder'), { recursive: true });

    // Traversal folder: '../outside' would point at <dataDir>/repos/outside.
    env.insertRepo({ name: 'bad-folder', folder: '../outside', addedAt: 1003 });
    await mkdir(env.repoDir('bad-folder'), { recursive: true });
    await writeFileAt(join(dataDir, 'repos', 'outside', 'leak.md'), '# Leak\n\nleak-token\n');

    // Symlinked docs folder escaping the checkout.
    env.insertRepo({ name: 'symlink-folder', folder: 'docs', addedAt: 1004 });
    await mkdir(env.repoDir('symlink-folder'), { recursive: true });
    const externalDocs = join(baseDir, 'external-docs');
    await writeFileAt(join(externalDocs, 'secret.md'), '# Secret\n\nsecret-token\n');
    await symlink(externalDocs, join(env.repoDir('symlink-folder'), 'docs'));

    // Symlinked checkout escaping <dataDir>/repos.
    env.insertRepo({ name: 'escape-checkout', folder: 'docs', addedAt: 1005 });
    const externalCheckout = join(baseDir, 'external-checkout');
    await writeFileAt(join(externalCheckout, 'docs', 'secret2.md'), '# Secret2\n\nsecret2-token\n');
    await symlink(externalCheckout, env.repoDir('escape-checkout'));

    const result = await indexer.reindex();
    expect(reindexResponseSchema.parse(result)).toEqual(result);
    expect(result.indexed).toBe(2);
    expect(result.unchanged).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.total).toBe(2);
    expect(result.errors.map((error) => error.id)).toEqual([
      'missing-checkout',
      'missing-folder',
      'bad-folder',
      'symlink-folder',
      'escape-checkout',
    ]);
    for (const error of result.errors) {
      expect(error.error.length).toBeGreaterThan(0);
      expect(error.error.length).toBeLessThanOrEqual(1000);
      expect(error.failedAt).toBe(NOW);
    }
    expect(allDocs(handle).map((row) => row.id)).toEqual(['good/good.md', 'good2/good2.md']);
    expect(ftsDocIds(handle, 'good-token')).toEqual(['good/good.md']);
    expect(ftsDocIds(handle, 'good2-token')).toEqual(['good2/good2.md']);
    expect(ftsDocIds(handle, 'leak-token')).toEqual([]);
    expect(ftsDocIds(handle, 'secret-token')).toEqual([]);
    expect(ftsDocIds(handle, 'secret2-token')).toEqual([]);
    const errorRows = getErrorRows(handle);
    expect(errorRows.map((row) => row.id)).toEqual(result.errors.map((error) => error.id).sort());
    for (const row of errorRows) {
      expect(row.root_name).toBe(row.id);
      expect(row.rel_path).toBe('');
      expect(row.failed_at).toBe(NOW);
    }
    const stats = await indexer.getStats();
    expect(stats.errors.map((error) => error.id).sort()).toEqual(
      result.errors.map((error) => error.id).sort(),
    );
    expect(stats.repos).toEqual([
      { name: 'good', title: 'Good', docCount: 1 },
      { name: 'missing-checkout', title: 'missing-checkout', docCount: 0 },
      { name: 'missing-folder', title: 'missing-folder', docCount: 0 },
      { name: 'bad-folder', title: 'bad-folder', docCount: 0 },
      { name: 'symlink-folder', title: 'symlink-folder', docCount: 0 },
      { name: 'escape-checkout', title: 'escape-checkout', docCount: 0 },
      { name: 'good2', title: 'Good 2', docCount: 1 },
    ]);

    // reindexRepo on a broken source resolves (does not throw) with the root error,
    // and does not touch other repositories.
    env.nowRef.current = NOW + 1000;
    const broken = await indexer.reindexRepo('missing-folder');
    expect(reindexResponseSchema.parse(broken)).toEqual(broken);
    expect(broken.indexed).toBe(0);
    expect(broken.unchanged).toBe(0);
    expect(broken.removed).toBe(0);
    expect(broken.total).toBe(2);
    expect(broken.errors.map((error) => error.id)).toEqual(['missing-folder']);
    expect(broken.completedAt).toBe(NOW + 1000);
    expect(allDocs(handle).map((row) => row.id)).toEqual(['good/good.md', 'good2/good2.md']);

    // Fixing the folder clears only that root error and indexes its docs.
    await env.writeDoc('missing-folder', 'fixed.md', '# Fixed\n\nfixed-token\n');
    const fixed = await indexer.reindexRepo('missing-folder');
    expect(fixed.indexed).toBe(1);
    expect(fixed.errors).toEqual([]);
    expect(fixed.total).toBe(3);
    expect(getErrorRows(handle).map((row) => row.id)).not.toContain('missing-folder');
    expect(ftsDocIds(handle, 'fixed-token')).toEqual(['missing-folder/fixed.md']);
    expect(getErrorRows(handle)).toHaveLength(4);
  });

  it('reindexRepo clears stale docs and records a root error when a docs folder disappears, then recovers', async () => {
    const env = await createEnv();
    const { handle, indexer } = env;
    await env.addRepo({ name: 'alpha', folder: 'docs' });
    await env.addRepo({ name: 'beta', folder: 'docs' });
    await env.writeDoc('alpha', 'a.md', '# A\n\nalpha-gone-token\n');
    await env.writeDoc('alpha', 'sub/b.md', '# B\n\nalpha-b-token\n');
    await env.writeDoc('beta', 'x.md', '# X\n\nbeta-stays-token\n');
    const initial = await indexer.reindex();
    expect(initial.indexed).toBe(3);

    // The selected docs folder disappears (e.g. sync changed the branch layout).
    await rm(join(env.repoDir('alpha'), 'docs'), { recursive: true, force: true });
    env.nowRef.current = NOW + 2000;
    const broken = await indexer.reindexRepo('alpha');
    expect(reindexResponseSchema.parse(broken)).toEqual(broken);
    expect(broken.indexed).toBe(0);
    expect(broken.unchanged).toBe(0);
    expect(broken.removed).toBe(2);
    expect(broken.total).toBe(1);
    expect(broken.errors.map((error) => error.id)).toEqual(['alpha']);
    expect(broken.errors[0]!.error).toMatch(/仓库文档目录/);
    expect(getDoc(handle, 'alpha/a.md')).toBeUndefined();
    expect(getDoc(handle, 'alpha/sub/b.md')).toBeUndefined();
    expect(ftsDocIds(handle, 'alpha-gone-token')).toEqual([]);
    expect(ftsDocIds(handle, 'alpha-b-token')).toEqual([]);
    expect(ftsDocIds(handle, 'beta-stays-token')).toEqual(['beta/x.md']);
    expect(getDoc(handle, 'beta/x.md')?.html).toContain('beta-stays-token');
    expect(getErrorRows(handle).map((row) => row.id)).toEqual(['alpha']);
    expect(getErrorRows(handle)[0]).toMatchObject({ root_name: 'alpha', rel_path: '' });
    const statsAfterBreak = await indexer.getStats();
    expect(statsAfterBreak.totalDocs).toBe(1);
    expect(statsAfterBreak.errors.map((error) => error.id)).toEqual(['alpha']);
    expect(statsAfterBreak.repos).toEqual([
      { name: 'alpha', title: 'alpha', docCount: 0 },
      { name: 'beta', title: 'beta', docCount: 1 },
    ]);

    // Restoring the folder clears the root error and indexes the docs again.
    await env.writeDoc('alpha', 'a.md', '# A again\n\nalpha-back-token\n');
    const recovered = await indexer.reindexRepo('alpha');
    expect(recovered.indexed).toBe(1);
    expect(recovered.errors).toEqual([]);
    expect(recovered.total).toBe(2);
    expect(getErrorRows(handle)).toEqual([]);
    expect(ftsDocIds(handle, 'alpha-back-token')).toEqual(['alpha/a.md']);
  });
});

describe('DocIndexer: incremental hashing and mtime handling', () => {
  it('re-parses only changed files and leaves unchanged docs untouched', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'sample', folder: 'docs' });
    let tick = NOW;
    const indexer = createDocIndexer({
      config: env.config,
      db: env.handle.db,
      now: () => (tick += 1000),
    });
    await env.writeDoc('sample', 'a.md', '# A\n\nalpha 内容 第一版\n');
    await env.writeDoc('sample', 'b.md', '# B\n\nbeta 内容 不变\n');

    const first = await indexer.reindex();
    expect(first.indexed).toBe(2);
    const firstA = getDoc(env.handle, 'sample/a.md')!;
    const firstB = getDoc(env.handle, 'sample/b.md')!;
    expect(firstA.indexed_at).toBe(NOW + 1000);
    expect(firstB.indexed_at).toBe(NOW + 1000);

    // Touch only b's mtime: content hash still matches, so it is unchanged and
    // only its mtime/size metadata is refreshed.
    const bPath = env.absPath('sample', 'b.md');
    const future = new Date(Date.now() + 60_000);
    await utimes(bPath, future, future);
    const touchedStat = await stat(bPath);

    await sleep(15);
    const aPath = env.absPath('sample', 'a.md');
    const oldAStat = await stat(aPath);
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

    const secondA = getDoc(env.handle, 'sample/a.md')!;
    const secondB = getDoc(env.handle, 'sample/b.md')!;
    expect(secondA.content_hash).toBe(sha256(newA));
    expect(secondA.html).toContain('第二版');
    expect(secondA.html).not.toContain('第一版');
    expect(secondA.indexed_at).toBe(NOW + 3000);
    expect(secondB.indexed_at).toBe(firstB.indexed_at);
    expect(secondB.content_hash).toBe(firstB.content_hash);
    expect(secondB.html).toBe(firstB.html);
    expect(secondB.title).toBe(firstB.title);
    expect(secondB.mtime_ms).toBe(touchedStat.mtimeMs);
    expect(secondB.size).toBe(touchedStat.size);

    const third = await indexer.reindex();
    expect(third.indexed).toBe(0);
    expect(third.unchanged).toBe(2);
    expect(getDoc(env.handle, 'sample/a.md')!.indexed_at).toBe(NOW + 3000);
  });

  it('forces re-render when the stored Markdown render version is outdated', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'sample', folder: 'docs' });
    await env.writeDoc('sample', 'map.md', '# 导图\n\n```mermaid\nmindmap\n  root((中心))\n```\n');
    const indexer = createDocIndexer({
      config: env.config,
      db: env.handle.db,
      now: () => NOW,
    });
    const first = await indexer.reindex();
    expect(first.indexed).toBe(1);
    const rendered = getDoc(env.handle, 'sample/map.md');
    expect(rendered?.html).toContain('<pre class="mermaid"');

    // Simulate HTML generated by an older renderer while the source is unchanged.
    env.handle.sqlite
      .prepare('UPDATE docs SET html = ? WHERE id = ?')
      .run('<pre class="hljs" data-language="mermaid">old</pre>', 'sample/map.md');
    env.handle.sqlite
      .prepare('UPDATE meta SET value = ? WHERE key = ?')
      .run('old-render-version', 'renderVersion:sample');

    const second = await indexer.reindex();
    expect(second.indexed).toBe(1);
    expect(second.unchanged).toBe(0);
    const refreshed = getDoc(env.handle, 'sample/map.md');
    expect(refreshed?.html).toContain('<pre class="mermaid"');
    expect(refreshed?.html).not.toContain('class="hljs" data-language="mermaid"');
  });

  it('detects changed content when mtime and size were restored to the old values (sha256 path)', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'sample', folder: 'docs' });
    const original = '# 文档\n\n旧关键词 old-token 内容\n';
    const path = await env.writeDoc('sample', 'same-meta.md', original);
    // Pin a whole-second mtime so restoring it later is bit-exact.
    const fixedMtime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    await utimes(path, fixedMtime, fixedMtime);

    await env.indexer.reindex();
    const before = await stat(path);
    const replacement = '# 文档\n\n新关键词 new-token 内容\n';
    expect(Buffer.byteLength(replacement)).toBe(Buffer.byteLength(original));
    await writeFile(path, replacement, 'utf8');
    await utimes(path, before.atime, before.mtime);
    const after = await stat(path);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.size).toBe(before.size);

    const result = await env.indexer.reindex();
    expect(result.indexed).toBe(1);
    expect(result.unchanged).toBe(0);
    expect(result.errors).toEqual([]);
    const row = getDoc(env.handle, 'sample/same-meta.md')!;
    expect(row.content_hash).toBe(sha256(replacement));
    expect(row.html).toContain('new-token');
    expect(row.html).not.toContain('old-token');
    expect(ftsDocIds(env.handle, 'new-token')).toEqual(['sample/same-meta.md']);
    expect(ftsDocIds(env.handle, 'old-token')).toEqual([]);
  });

  it('refreshes only mtime/size when a file is touched without content changes', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'sample', folder: 'docs' });
    const path = await env.writeDoc('sample', 'doc.md', '# 文档\n\n稳定内容\n');
    let tick = NOW;
    const indexer = createDocIndexer({
      config: env.config,
      db: env.handle.db,
      now: () => (tick += 500),
    });
    await indexer.reindex();
    const first = getDoc(env.handle, 'sample/doc.md')!;

    const newTime = new Date(first.mtime_ms + 10_000);
    await utimes(path, newTime, newTime);
    const result = await indexer.reindex();
    expect(result.indexed).toBe(0);
    expect(result.unchanged).toBe(1);
    const second = getDoc(env.handle, 'sample/doc.md')!;
    expect(second.mtime_ms).toBe((await stat(path)).mtimeMs);
    expect(second.size).toBe(first.size);
    expect(second.content_hash).toBe(first.content_hash);
    expect(second.html).toBe(first.html);
    expect(second.indexed_at).toBe(first.indexed_at);
  });
});

describe('DocIndexer: deletion and error isolation', () => {
  it('removes docs, FTS rows and errors for deleted files', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'sample', folder: 'docs' });
    await env.writeDoc('sample', 'a.md', '# A\n\nalpha-token\n');
    await env.writeDoc('sample', 'b.md', '# B\n\nbeta-token\n');
    await env.writeDoc('sample', 'c.md', '# C\n\n---\n');
    await env.writeDoc('sample', 'broken.md', '---\ntitle: [oops\n---\n# Broken\n');
    const { handle, indexer } = env;

    const first = await indexer.reindex();
    expect(first.indexed).toBe(3);
    expect(first.errors.map((error) => error.id)).toEqual(['sample/broken.md']);
    expect(ftsDocIds(handle, 'beta-token')).toEqual(['sample/b.md']);

    await rm(env.absPath('sample', 'b.md'));
    await rm(env.absPath('sample', 'broken.md'));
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
    await env.writeDoc('sample', 'broken.md', '---\ntitle: [oops\n---\n# Broken\n');
    const third = await indexer.reindex();
    expect(third.indexed).toBe(0);
    expect(third.errors.map((error) => error.id)).toEqual(['sample/broken.md']);
    expect(getErrorRows(handle).map((row) => row.id)).toEqual(['sample/broken.md']);
    await rm(env.absPath('sample', 'broken.md'));
    const fourth = await indexer.reindex();
    expect(fourth.removed).toBe(0);
    expect(fourth.errors).toEqual([]);
    expect(getErrorRows(handle)).toEqual([]);
    expect(fourth.total).toBe(2);
  });

  it('isolates parse/validation/size errors and clears them after a fix', async () => {
    const env = await createEnv({ maxFileBytes: 1024 });
    await env.addRepo({ name: 'sample', folder: 'docs' });
    await env.writeDoc('sample', 'good1.md', '# Good 1\n\ngood-one\n');
    await env.writeDoc('sample', 'good2.md', '# Good 2\n\ngood-two\n');
    await env.writeDoc('sample', 'bad-yaml.md', '---\ntitle: [oops\n---\n# Broken\n');
    await env.writeDoc('sample', 'bad-title.md', '---\ntitle: 123\n---\n# Bad Title\n');
    await env.writeDoc('sample', 'bad-js.md', "---js\nreturn { title: 'pwn' };\n---\n# Bad JS\n");
    await env.writeDoc('sample', 'oversized.md', `# Big\n\n${'超'.repeat(2000)}\n`);
    const { handle, indexer } = env;

    const result = await indexer.reindex();
    expect(reindexResponseSchema.parse(result)).toEqual(result);
    expect(result.indexed).toBe(2);
    expect(result.total).toBe(2);
    expect(result.errors.map((error) => error.id)).toEqual([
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
    expect(errorById.get('sample/oversized.md')).toMatch(/超过大小限制/);
    const errorRows = getErrorRows(handle);
    expect(errorRows).toHaveLength(4);
    for (const row of errorRows) {
      expect(row.root_name).toBe('sample');
      expect(row.error.length).toBeLessThanOrEqual(1000);
      expect(row.failed_at).toBe(NOW);
    }

    // Fixing one file clears just its error and indexes it.
    await env.writeDoc(
      'sample',
      'bad-title.md',
      '---\ntitle: 已修复\n---\n# Fixed\n\nfixed-token\n',
    );
    const second = await indexer.reindex();
    expect(second.indexed).toBe(1);
    expect(second.errors.map((error) => error.id)).toEqual([
      'sample/bad-js.md',
      'sample/bad-yaml.md',
      'sample/oversized.md',
    ]);
    expect(getDoc(handle, 'sample/bad-title.md')!.title).toBe('已修复');
    expect(getErrorRows(handle).map((row) => row.id)).not.toContain('sample/bad-title.md');
    expect(second.total).toBe(3);

    // A previously-good doc that becomes invalid loses its docs/FTS row and gets an error.
    await env.writeDoc('sample', 'good1.md', '---\ntitle: 123\n---\n# Broken now\n');
    const third = await indexer.reindex();
    expect(third.indexed).toBe(0);
    expect(third.errors.map((error) => error.id)).toContain('sample/good1.md');
    expect(getDoc(handle, 'sample/good1.md')).toBeUndefined();
    expect(ftsDocIds(handle, 'good-one')).toEqual([]);
    expect(getErrorRows(handle).map((row) => row.id)).toContain('sample/good1.md');
    expect(third.total).toBe(2);

    // Fixing everything yields a clean index again.
    await env.writeDoc('sample', 'good1.md', '# Good 1 again\n\ngood-one-again\n');
    await env.writeDoc('sample', 'bad-yaml.md', '# OK yaml\n\nfixed-yaml\n');
    await env.writeDoc('sample', 'bad-js.md', '# OK js\n\nfixed-js\n');
    await env.writeDoc('sample', 'oversized.md', '# Small\n\nfixed-size\n');
    const fourth = await indexer.reindex();
    expect(fourth.errors).toEqual([]);
    expect(fourth.indexed).toBe(4);
    expect(fourth.total).toBe(6);
    expect(getErrorRows(handle)).toEqual([]);
    expect((await indexer.getStats()).errors).toEqual([]);
    expect(ftsDocIds(handle, 'good-one-again')).toEqual(['sample/good1.md']);
  });

  it('indexes a file at maxFileBytes and rejects one byte over it', async () => {
    const env = await createEnv({ maxFileBytes: 1024 });
    await env.addRepo({ name: 'sample', folder: 'docs' });
    const limitContent = '# L\n';
    const fill = 'a'.repeat(1024 - Buffer.byteLength(limitContent));
    const atLimit = `${limitContent}${fill}`;
    const overLimit = `${limitContent}${fill}b`;
    expect(Buffer.byteLength(atLimit)).toBe(1024);
    expect(Buffer.byteLength(overLimit)).toBe(1025);
    await env.writeDoc('sample', 'at-limit.md', atLimit);
    await env.writeDoc('sample', 'over-limit.md', overLimit);
    const result = await env.indexer.reindex();
    expect(result.indexed).toBe(1);
    expect(result.errors.map((error) => error.id)).toEqual(['sample/over-limit.md']);
    expect(result.errors[0]!.error).toMatch(/超过大小限制/);
    expect(allDocs(env.handle).map((row) => row.id)).toEqual(['sample/at-limit.md']);
  });
});

describe('DocIndexer: queue, status, persistence and clock', () => {
  it('serializes concurrent reindex/reindexRepo calls and reports indexing state', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'alpha', folder: 'docs' });
    await env.writeDoc('alpha', 'a.md', '# A\n\na-token\n');
    await env.writeDoc('alpha', 'b.md', '# B\n\nb-token\n');
    await env.writeDoc('alpha', 'c.md', '# C\n\nc-token\n');
    const { handle, indexer } = env;

    const firstPromise = indexer.reindex();
    expect(indexer.status().indexing).toBe(true);
    const secondPromise = indexer.reindex();
    const statsDuring = await indexer.getStats();
    expect(statsDuring.indexing).toBe(true);
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(first.indexed).toBe(3);
    expect(first.unchanged).toBe(0);
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(3);
    expect(second.total).toBe(3);
    expect(second.errors).toEqual([]);
    expect(indexer.status().indexing).toBe(false);
    expect((await indexer.getStats()).indexing).toBe(false);

    // Two queued single-repo calls: the second sees the first one's result.
    await env.writeDoc('alpha', 'a.md', '# A v2\n\na-token-v2\n');
    env.nowRef.current = NOW + 4000;
    const p1 = indexer.reindexRepo('alpha');
    expect(indexer.status().indexing).toBe(true);
    const p2 = indexer.reindexRepo('alpha');
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.indexed).toBe(1);
    expect(r1.unchanged).toBe(2);
    expect(r2.indexed).toBe(0);
    expect(r2.unchanged).toBe(3);
    expect(r2.removed).toBe(0);
    expect(indexer.status().indexing).toBe(false);
    expect(indexer.status().lastIndexedAt).toBe(NOW + 4000);
    expect(getDoc(handle, 'alpha/a.md')?.html).toContain('a-token-v2');
  });

  it('persists lastIndexedAt through meta and reports it for a fresh indexer', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'alpha', folder: 'docs' });
    await env.writeDoc('alpha', 'a.md', '# A\n\npersisted\n');
    let tick = NOW;
    const indexer = createDocIndexer({
      config: env.config,
      db: env.handle.db,
      now: () => (tick += 100),
    });
    const result = await indexer.reindex();
    expect(result.completedAt).toBe(NOW + 200);
    expect((await indexer.getStats()).lastIndexedAt).toBe(NOW + 200);
    env.handle.close();

    const secondHandle = openHandle(join(env.baseDir, 'sciwork.db'));
    const secondIndexer = createDocIndexer({
      config: env.config,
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

  it('accepts a clock alias and logs through the injected logger', async () => {
    const messages: Array<{ level: string; message: string }> = [];
    const logger: IndexerLogger = {
      info: (message) => messages.push({ level: 'info', message }),
      warn: (message) => messages.push({ level: 'warn', message }),
      error: (message) => messages.push({ level: 'error', message }),
    };
    const env = await createEnv({ logger });
    await env.addRepo({ name: 'sample', folder: 'docs' });
    await env.writeDoc('sample', 'good.md', '# Good\n\nok\n');
    await env.writeDoc('sample', 'bad.md', '---\ntitle: 1\n---\n# Bad\n');
    const indexer = createDocIndexer({
      config: env.config,
      db: env.handle.db,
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

  it('computes non-negative integer duration from an advancing clock', async () => {
    const env = await createEnv();
    await env.addRepo({ name: 'sample', folder: 'docs' });
    await env.writeDoc('sample', 'a.md', '# A\n\nbody\n');
    let current = 5000.4;
    const indexer = createDocIndexer({
      config: env.config,
      db: env.handle.db,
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
  });
});

describe('v0.4 removal of local roots and chokidar watching', () => {
  it('exposes no watcher API, no watching/roots fields and no chokidar dependency', async () => {
    const env = await createEnv();
    const candidate = env.indexer as unknown as Record<string, unknown>;
    expect(candidate.startWatching).toBeUndefined();
    expect(candidate.stopWatching).toBeUndefined();
    expect(Object.keys(env.indexer.status()).sort()).toEqual(['indexing', 'lastIndexedAt']);
    expect('watching' in (await env.indexer.getStats())).toBe(false);
    expect('roots' in (await env.indexer.getStats())).toBe(false);

    const pkg: unknown = JSON.parse(
      await readFile(new URL('../../../package.json', import.meta.url), 'utf8'),
    );
    const dependencies =
      pkg !== null && typeof pkg === 'object'
        ? (pkg as { dependencies?: Record<string, string> }).dependencies
        : undefined;
    expect(dependencies).toBeDefined();
    expect(dependencies?.chokidar).toBeUndefined();
    // Single-app migration: core dependencies now live in the root package.
    expect(dependencies?.['better-sqlite3']).toBeDefined();
    expect(dependencies?.['drizzle-orm']).toBeDefined();
  });
});
