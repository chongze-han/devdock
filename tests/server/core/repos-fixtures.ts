import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { SciworkConfig, ReindexResponse } from '@shared/index.js';
import { parseConfig } from '@server/core/config/index.js';
import {
  docRepos,
  docs,
  indexErrors,
  openDatabase,
  type DatabaseHandle,
  type SciworkDb,
} from '@server/core/db/index.js';
import { getSqliteClient } from '@server/core/indexing/sqlite.js';
import { resolveDocTags } from '@server/core/taxonomy/index.js';
import {
  createDocRepoManager,
  createGitExec,
  getRepoDocsPath,
  type DocRepoManager,
  type GitCommandOptions,
  type GitExec,
  type RepoIndexer,
} from '@server/core/repos/index.js';

/* -------------------------------------------------------------------------- */
/* Temp resources                                                              */
/* -------------------------------------------------------------------------- */

const tempDirs: string[] = [];
const handles: DatabaseHandle[] = [];

export function makeRepoDir(prefix = 'sciwork-repos-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

export function closeRepoResources(): Promise<void> {
  for (const handle of handles.splice(0)) {
    try {
      handle.close();
    } catch {
      // Already closed by the test.
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  return Promise.resolve();
}

/* -------------------------------------------------------------------------- */
/* Real local git fixtures (file:// upstreams)                                 */
/* -------------------------------------------------------------------------- */

export function runGit(args: readonly string[], cwd: string): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

export function writeTree(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, ...relative.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
}

export function commitAll(dir: string, message: string): string {
  runGit(['add', '-A'], dir);
  runGit(
    ['-c', 'user.name=Sciwork Test', '-c', 'user.email=test@example.com', 'commit', '-qm', message],
    dir,
  );
  return runGit(['rev-parse', 'HEAD'], dir);
}

export function fileUrl(path: string): string {
  return `file://${path}`;
}

export const HANDBOOK_FILES: Record<string, string> = {
  'README.md': '# Upstream root\n\nRoot file that must NOT be checked out.\n',
  'docs/a.md': '---\ntags: alpha, shared\ncategory: research\n---\n# Alpha\n\noriginal alpha\n',
  'docs/sub/b.md': '---\ntags: beta, shared\ncategory: course\n---\n# Beta\n\noriginal beta\n',
  'docs/sub/deep/c.md': '---\ntags: gamma\ncategory: book\n---\n# Gamma\n\noriginal gamma\n',
  'docs/sample/s.md': '---\ntags: sample\ncategory: literature\n---\n# Sample\n\nsample content\n',
  'docs/notes.txt': 'not markdown\n',
  'CR-2026-001/docs/index.md':
    '---\ntags: cr, shared\ncategory: research\n---\n# CR Index\n\ncr index\n',
  'CR-2026-001/docs/guide/overview.md':
    '---\ntags: cr-guide\ncategory: course\n---\n# CR Guide\n\ncr guide\n',
  'CR-2026-001/src/code.ts': 'export const x = 1;\n',
  'src/other.md':
    '---\ntags: other\ncategory: other\n---\n# Other\n\nsource file that must NOT be checked out\n',
  'notes/readme.md': '---\ntags: notes\ncategory: other\n---\n# Notes\n\nnotes folder\n',
  'empty-docs/docs/readme.txt': 'no markdown here\n',
};

/** Create a real local git repository with a `main` branch. */
export function makeUpstream(
  parent: string,
  name: string,
  files: Record<string, string> = HANDBOOK_FILES,
): string {
  const repo = join(parent, name);
  mkdirSync(repo, { recursive: true });
  runGit(['init', '-q', '-b', 'main'], repo);
  writeTree(repo, files);
  commitAll(repo, 'initial commit');
  return repo;
}

export interface LocalGitFixture {
  git: GitExec;
  calls: string[][];
}

/**
 * Real git runner that rewrites the clone URL (the argument after `--` in
 * `git clone ...`) through `urlMap`, so manager flows can parse production
 * http(s) URLs while cloning from local `file://` upstreams.
 */
export function createLocalGit(urlMap: Map<string, string>): LocalGitFixture {
  const real = createGitExec();
  const calls: string[][] = [];
  const git: GitExec = (args: readonly string[], opts?: GitCommandOptions) => {
    calls.push([...args]);
    const next = [...args];
    if (next[0] === 'clone') {
      const dash = next.indexOf('--');
      if (dash >= 0) {
        const original = next[dash + 1];
        if (original !== undefined) {
          const mapped = urlMap.get(original);
          if (mapped !== undefined) {
            next[dash + 1] = mapped;
          }
        }
      }
    }
    return real(next, opts);
  };
  return { git, calls };
}

/* -------------------------------------------------------------------------- */
/* Fake indexer: scans the real cloned docs folder and writes docs rows         */
/* -------------------------------------------------------------------------- */

export interface FakeIndexerState {
  calls: string[];
  now: () => number;
  /** When set, the next reindexRepo call throws this error. */
  fail: Error | undefined;
  /** When true, a failing call first inserts partial docs/index_errors rows. */
  failMutates: boolean;
}

export interface FakeIndexerFixture {
  indexer: RepoIndexer;
  state: FakeIndexerState;
}

function walkMarkdown(directory: string, root = directory): string[] {
  const result: string[] = [];
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    if (entry.name === '.git') {
      continue;
    }
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      result.push(...walkMarkdown(full, root));
    } else if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name)) {
      const relative = full
        .slice(root.length + 1)
        .split('\\')
        .join('/');
      result.push(relative);
    }
  }
  return result.sort();
}

export function listMarkdownFiles(directory: string): string[] {
  return walkMarkdown(directory);
}

function parseMeta(relPath: string, content: string): { title: string; tags: string[] } {
  const titleMatch = /^#\s+(.+)$/m.exec(content);
  const tagsLine = /^tags:\s*(.+)$/m.exec(content);
  const tags = (tagsLine?.[1] ?? '')
    .trim()
    .replace(/^\[|\]$/gu, '')
    .split(',')
    .map((tag) => tag.trim().replace(/^['"]|['"]$/gu, ''))
    .filter((tag) => tag.length > 0);
  const fallback = basename(relPath).replace(/\.(md|markdown)$/i, '');
  return { title: titleMatch?.[1]?.trim() || fallback, tags };
}

function insertDocRow(
  db: SciworkDb,
  name: string,
  relPath: string,
  content: string,
  timestamp: number,
): void {
  const meta = parseMeta(relPath, content);
  const sqlite = getSqliteClient(db);
  const resolved = resolveDocTags(sqlite, name, meta.tags, timestamp);
  const slash = relPath.lastIndexOf('/');
  const directory = slash > 0 ? `${name}/${relPath.slice(0, slash)}` : name;
  db.insert(docs)
    .values({
      id: `${name}/${relPath}`,
      rootName: name,
      relPath,
      directory,
      title: meta.title,
      tags: resolved.tags,
      rawTags: meta.tags,
      date: null,
      description: null,
      frontmatter: {
        tags: resolved.tags,
        date: null,
        description: null,
      },
      html: `<p>${content}</p>`,
      toc: [],
      excerpt: content.slice(0, 200),
      bodyText: content,
      contentHash: `hash-${name}-${relPath}-${content.length}`,
      mtimeMs: timestamp,
      size: Buffer.byteLength(content, 'utf8'),
      indexedAt: timestamp,
    })
    .run();
}

/**
 * Fake reindexRepo: reads the real sparse checkout in `<dataDir>/repos/<name>/<folder>`
 * and replaces that repo's docs/index_errors rows with rows for the Markdown files found.
 */
export function createFakeIndexer(
  db: SciworkDb,
  config: SciworkConfig,
  now: () => number,
): FakeIndexerFixture {
  const state: FakeIndexerState = {
    calls: [],
    now,
    fail: undefined,
    failMutates: false,
  };
  const indexer: RepoIndexer = {
    reindexRepo(name: string): Promise<ReindexResponse> {
      return Promise.resolve().then(() => {
        state.calls.push(name);
        const timestamp = Math.max(0, Math.trunc(state.now()));
        if (state.fail !== undefined) {
          if (state.failMutates) {
            db.transaction((tx) => {
              const rel = '__partial__.md';
              insertDocRow(db, name, rel, '# Partial\n\ntags: partial\n\npartial doc\n', timestamp);
              tx.insert(indexErrors)
                .values({
                  id: `${name}/${rel}`,
                  rootName: name,
                  relPath: rel,
                  error: state.fail?.message ?? 'partial',
                  failedAt: timestamp,
                })
                .run();
            });
          }
          throw state.fail;
        }
        const row = db.select().from(docRepos).where(eq(docRepos.name, name)).get();
        if (row === undefined) {
          throw new Error(`fake indexer: repo row missing for ${name}`);
        }
        const folderDir = getRepoDocsPath(config.dataDir, row.name, row.folder);
        const files = walkMarkdown(folderDir);
        const previous = db
          .select({ id: docs.id })
          .from(docs)
          .where(eq(docs.rootName, name))
          .all().length;
        db.transaction((tx) => {
          tx.delete(docs).where(eq(docs.rootName, name)).run();
          tx.delete(indexErrors).where(eq(indexErrors.rootName, name)).run();
          for (const rel of files) {
            const content = readFileSync(join(folderDir, ...rel.split('/')), 'utf8');
            insertDocRow(db, name, rel, content, timestamp);
          }
        });
        return {
          indexed: files.length,
          unchanged: 0,
          removed: previous,
          errors: [],
          total: files.length,
          durationMs: 0,
          completedAt: timestamp,
        };
      });
    },
  };
  return { indexer, state };
}

/* -------------------------------------------------------------------------- */
/* Manager environment                                                         */
/* -------------------------------------------------------------------------- */

export interface ManagerEnv {
  dir: string;
  config: SciworkConfig;
  handle: DatabaseHandle;
  db: SciworkDb;
  manager: DocRepoManager;
  git: GitExec;
  gitCalls: string[][];
  urlMap: Map<string, string>;
  indexer: RepoIndexer;
  indexerState: FakeIndexerState;
  upstreamsDir: string;
  clock: { now: number };
  setNow: (value: number) => void;
  addUpstream: (name: string, files?: Record<string, string>) => string;
  registerUpstream: (name: string, upstreamDir: string) => void;
}

export interface ManagerEnvOptions {
  now?: number;
  dataDir?: string;
}

/**
 * Real DB + real git + fake indexer manager environment. Upstreams are
 * registered under `https://github.com/acme/<name>.git` and cloned from a
 * local `file://` repository.
 */
export function createManagerEnv(options: ManagerEnvOptions = {}): ManagerEnv {
  const dir = makeRepoDir();
  const dataDir = options.dataDir ?? join(dir, 'data');
  const config = parseConfig(
    {
      dataDir,
      docs: { ignore: ['.git', 'node_modules'] },
    },
    { baseDir: dir },
  );
  const handle = openDatabase(join(dir, 'sciwork.db'));
  handles.push(handle);
  const clock = { now: options.now ?? 1_000 };
  const now = (): number => clock.now;
  const urlMap = new Map<string, string>();
  const { git, calls } = createLocalGit(urlMap);
  const { indexer, state } = createFakeIndexer(handle.db, config, now);
  const manager = createDocRepoManager({
    config,
    db: handle.db,
    git,
    indexer,
    now,
  });
  const upstreamsDir = join(dir, 'upstreams');
  mkdirSync(upstreamsDir, { recursive: true });
  const registerUpstream = (name: string, upstreamDir: string): void => {
    urlMap.set(`https://github.com/acme/${name}.git`, fileUrl(upstreamDir));
  };
  return {
    dir,
    config,
    handle,
    db: handle.db,
    manager,
    git,
    gitCalls: calls,
    urlMap,
    indexer,
    indexerState: state,
    upstreamsDir,
    clock,
    setNow: (value: number) => {
      clock.now = value;
    },
    addUpstream: (name: string, files = HANDBOOK_FILES): string => {
      const upstream = makeUpstream(upstreamsDir, name, files);
      registerUpstream(name, upstream);
      return upstream;
    },
    registerUpstream,
  };
}
