import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_IGNORED_DIRS, devdockConfigSchema } from '@devdock/shared';
import { openDatabase, type DatabaseHandle } from '../src/db/index.js';
import { createDocIndexer, type DocIndexer, type IndexerLogger } from '../src/indexing/index.js';

const tempDirs: string[] = [];
const handles: DatabaseHandle[] = [];
const indexers: DocIndexer[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error('waitFor timed out');
    }
    await sleep(30);
  }
}

afterEach(async () => {
  for (const indexer of indexers.splice(0)) {
    try {
      await indexer.stopWatching();
    } catch {
      // Cleanup should continue even if a test already stopped/broke the watcher.
    }
  }
  for (const handle of handles.splice(0)) {
    handle.close();
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function writeDoc(rootDir: string, relPath: string, content: string): Promise<string> {
  const absPath = join(rootDir, ...relPath.split('/'));
  await mkdir(dirname(absPath), { recursive: true });
  await writeFile(absPath, content, 'utf8');
  return absPath;
}

interface WatchFixture {
  baseDir: string;
  docsDir: string;
  handle: DatabaseHandle;
  indexer: DocIndexer;
  messages: Array<{ level: 'info' | 'warn' | 'error'; message: string }>;
}

async function createWatchFixture(options: { ignore?: string[] } = {}): Promise<WatchFixture> {
  const baseDir = await mkdtemp(join(tmpdir(), 'devdock-watch-'));
  tempDirs.push(baseDir);
  const docsDir = join(baseDir, 'docs');
  await mkdir(docsDir, { recursive: true });
  const handle = openDatabase(join(baseDir, 'devdock.db'));
  handles.push(handle);
  const config = devdockConfigSchema.parse({
    dataDir: join(baseDir, 'data'),
    docs: {
      roots: [{ name: 'sample', path: docsDir }],
      ignore: options.ignore ?? [...DEFAULT_IGNORED_DIRS],
    },
  });
  const messages: WatchFixture['messages'] = [];
  const logger: IndexerLogger = {
    info: (message) => messages.push({ level: 'info', message }),
    warn: (message) => messages.push({ level: 'warn', message }),
    error: (message) => messages.push({ level: 'error', message }),
  };
  const indexer = createDocIndexer({ config, db: handle.db, logger });
  indexers.push(indexer);
  return { baseDir, docsDir, handle, indexer, messages };
}

function docIds(handle: DatabaseHandle): string[] {
  const rows = handle.sqlite.prepare('SELECT id FROM docs ORDER BY id').all() as Array<{
    id: string;
  }>;
  return rows.map((row) => row.id);
}

function getRow(
  handle: DatabaseHandle,
  id: string,
): { title: string; html: string; body_text: string; indexed_at: number } | undefined {
  return handle.sqlite
    .prepare('SELECT title, html, body_text, indexed_at FROM docs WHERE id = ?')
    .get(id) as { title: string; html: string; body_text: string; indexed_at: number } | undefined;
}

function ftsMatches(handle: DatabaseHandle, tokens: string[]): string[] {
  const query = tokens.map((token) => `"${token.replace(/"/gu, '""')}"`).join(' ');
  const rows = handle.sqlite
    .prepare('SELECT doc_id FROM docs_fts WHERE docs_fts MATCH ? ORDER BY doc_id')
    .all(query) as Array<{ doc_id: string }>;
  return rows.map((row) => row.doc_id);
}

describe('DocIndexer watching (chokidar v4)', () => {
  it('indexes added/changed files, removes unlinked files and stops cleanly', async () => {
    const fixture = await createWatchFixture();
    const { docsDir, handle, indexer } = fixture;

    // No initial reindex: a watched add event is enough to build the doc.
    await indexer.startWatching();
    expect(indexer.status().watching).toBe(true);
    // startWatching is idempotent.
    await indexer.startWatching();
    expect(indexer.status().watching).toBe(true);

    const filePath = await writeDoc(docsDir, 'guide/watched.md', '# Watched\n\nwatch-token\n');
    await waitFor(() => docIds(handle).includes('sample/guide/watched.md'));
    const added = getRow(handle, 'sample/guide/watched.md')!;
    expect(added.title).toBe('Watched');
    expect(added.html).toContain('watch-token');
    expect(added.body_text).toContain('watch-token');
    expect(ftsMatches(handle, ['watch-token'])).toEqual(['sample/guide/watched.md']);
    expect(indexer.status().lastIndexedAt).not.toBeNull();

    // Change: the existing row is re-rendered.
    const firstIndexedAt = added.indexed_at;
    await sleep(20);
    await writeFile(filePath, '# Watched v2\n\nwatch-token-two\n\nupdated body content\n', 'utf8');
    await waitFor(() => getRow(handle, 'sample/guide/watched.md')?.title === 'Watched v2');
    const changed = getRow(handle, 'sample/guide/watched.md')!;
    expect(changed.html).toContain('watch-token-two');
    expect(changed.html).not.toContain('watch-token\n');
    expect(changed.body_text).toContain('updated body content');
    expect(changed.indexed_at).toBeGreaterThanOrEqual(firstIndexedAt);
    expect(ftsMatches(handle, ['watch-token-two'])).toEqual(['sample/guide/watched.md']);

    // Unlink: docs row, FTS row and any error are removed.
    await rm(filePath);
    await waitFor(() => !docIds(handle).includes('sample/guide/watched.md'));
    expect(docIds(handle)).toEqual([]);
    expect(ftsMatches(handle, ['watch-token-two'])).toEqual([]);
    expect(indexer.status().watching).toBe(true);

    await indexer.stopWatching();
    expect(indexer.status().watching).toBe(false);
    // After stopWatching, further filesystem events are no longer processed.
    await writeDoc(docsDir, 'after-stop.md', '# After Stop\n\nafter-stop-token\n');
    await sleep(450);
    expect(docIds(handle)).toEqual([]);
    // stopWatching is idempotent.
    await indexer.stopWatching();
    expect(indexer.status().watching).toBe(false);
    expect(fixture.messages.some((entry) => entry.level === 'info')).toBe(true);
    expect(fixture.messages.some((entry) => entry.level === 'error')).toBe(false);
  });

  it('ignores non-markdown files, hidden paths and configured ignore directories', async () => {
    const fixture = await createWatchFixture({ ignore: [...DEFAULT_IGNORED_DIRS, 'drafts'] });
    const { docsDir, handle, indexer } = fixture;
    await indexer.startWatching();

    await writeDoc(docsDir, 'assets/pic.png', 'not markdown');
    await writeDoc(docsDir, 'assets/note.txt', 'not markdown');
    await writeDoc(docsDir, 'node_modules/pkg/readme.md', '# dependency\n');
    await writeDoc(docsDir, '.hidden/secret.md', '# hidden\n');
    await writeDoc(docsDir, 'drafts/wip.md', '# draft\n');
    await sleep(450);
    expect(docIds(handle)).toEqual([]);

    // The watcher is still alive and handles a real markdown add.
    await writeDoc(docsDir, 'real/ok.md', '# Real OK\n\nreal-watch-token\n');
    await waitFor(() => docIds(handle).includes('sample/real/ok.md'));
    expect(docIds(handle)).toEqual(['sample/real/ok.md']);
    expect(ftsMatches(handle, ['real-watch-token'])).toEqual(['sample/real/ok.md']);
    await indexer.stopWatching();
  });

  it('coalesces rapid writes and syncs directory removals', async () => {
    const fixture = await createWatchFixture();
    const { docsDir, handle, indexer } = fixture;
    await indexer.startWatching();

    // Write several files back-to-back: debounce should coalesce them into one
    // or a few incremental reindex runs that end with all docs indexed.
    await Promise.all([
      writeDoc(docsDir, 'batch/one.md', '# One\n\nbatch-one\n'),
      writeDoc(docsDir, 'batch/two.md', '# Two\n\nbatch-two\n'),
      writeDoc(docsDir, 'batch/three.md', '# Three\n\nbatch-three\n'),
    ]);
    await waitFor(() => docIds(handle).length === 3, 10000);
    expect(docIds(handle)).toEqual([
      'sample/batch/one.md',
      'sample/batch/three.md',
      'sample/batch/two.md',
    ]);

    // Removing the whole directory removes all docs and FTS rows.
    await rm(join(docsDir, 'batch'), { recursive: true, force: true });
    await waitFor(() => docIds(handle).length === 0, 10000);
    expect(ftsMatches(handle, ['batch-one'])).toEqual([]);
    expect(ftsMatches(handle, ['batch-two'])).toEqual([]);
    expect(ftsMatches(handle, ['batch-three'])).toEqual([]);
    const stats = await indexer.getStats();
    expect(stats.totalDocs).toBe(0);
    expect(stats.watching).toBe(true);
    expect(stats.errors).toEqual([]);
    await indexer.stopWatching();
    expect((await indexer.getStats()).watching).toBe(false);
  });

  it('does not index files in ignored directories that existed before watching started', async () => {
    const fixture = await createWatchFixture({ ignore: [...DEFAULT_IGNORED_DIRS, 'drafts'] });
    const { docsDir, handle, indexer } = fixture;
    await writeDoc(docsDir, 'node_modules/pkg/old.md', '# old dependency\n');
    await writeDoc(docsDir, 'drafts/old.md', '# old draft\n');
    await writeDoc(docsDir, 'normal.md', '# Normal\n\nnormal-token\n');

    // Initial reindex respects ignore rules.
    const initial = await indexer.reindex();
    expect(initial.indexed).toBe(1);
    expect(docIds(handle)).toEqual(['sample/normal.md']);

    await indexer.startWatching();
    await writeDoc(docsDir, 'node_modules/pkg/new.md', '# new dependency\n');
    await writeDoc(docsDir, 'drafts/new.md', '# new draft\n');
    await sleep(400);
    expect(docIds(handle)).toEqual(['sample/normal.md']);
    await indexer.stopWatching();
  });
});
