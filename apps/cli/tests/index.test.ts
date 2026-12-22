import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ReindexResponse } from '@devdock/shared';
import { runCli } from '../src/lib/run-cli.js';
import { reindexSummaryRows } from '../src/commands/index.js';
import { getDevdockPaths } from '../src/lib/runtime.js';
import { createMemoryIO } from '../src/ui/io.js';
import {
  cleanupDir,
  fetchFromHandler,
  healthBody,
  jsonResponse,
  makeTempDir,
  makeTestConfig,
  unreachableFetch,
  writeTestConfig,
} from './helpers.js';

const tempDirs: string[] = [];
function newDir(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) {
    cleanupDir(dir);
  }
});

function argv(...args: string[]): string[] {
  return ['node', 'devdock', ...args];
}

const sampleResult: ReindexResponse = {
  indexed: 5,
  unchanged: 2,
  removed: 1,
  errors: [],
  total: 8,
  durationMs: 123,
  completedAt: 1700000000000,
};

describe('index summary formatting', () => {
  it('exposes indexed / unchanged / removed / errors / total / duration', () => {
    const rows = reindexSummaryRows(sampleResult);
    expect(rows.map((row) => row.label)).toEqual([
      '已索引 (indexed)',
      '未变化 (unchanged)',
      '已移除 (removed)',
      '错误 (errors)',
      '文档总数 (total)',
      '耗时 (durationMs)',
    ]);
    expect(rows.map((row) => row.value)).toEqual(['5', '2', '1', '0', '8', '123ms（123ms）']);
  });
});

describe('index command (API-first)', () => {
  it('POSTs /docs/reindex with an empty object and prints the counts', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45041 } });
    const configPath = writeTestConfig(dir, config);
    let seenUrl = '';
    let seenMethod = '';
    let seenBody: unknown = null;
    const fetchImpl = fetchFromHandler((url, init) => {
      if (url.endsWith('/api/v1/health')) {
        return jsonResponse(healthBody());
      }
      seenUrl = url;
      seenMethod = init?.method ?? 'GET';
      seenBody = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      if (url.endsWith('/api/v1/docs/reindex') && seenMethod === 'POST') {
        return jsonResponse(sampleResult);
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'unexpected' } }, 404);
    });
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(argv('index', '--config', configPath), {
      io,
      env: { HOME: join(dir, 'home') },
      cwd: dir,
      fetch: fetchImpl,
    });
    expect(code, io.errText).toBe(0);
    expect(seenUrl).toBe('http://127.0.0.1:45041/api/v1/docs/reindex');
    expect(seenMethod).toBe('POST');
    expect(seenBody).toEqual({});
    expect(io.outText).toContain('索引完成');
    expect(io.outText).toContain('控制 API');
    expect(io.outText).toContain('已索引 (indexed)');
    expect(io.outText).toContain('5');
    expect(io.outText).toContain('未变化 (unchanged)');
    expect(io.outText).toContain('已移除 (removed)');
    expect(io.outText).toContain('错误 (errors)');
    // API-first means the local DB is never touched on success.
    expect(existsSync(getDevdockPaths(config).dbPath)).toBe(false);
  });

  it('--json writes only the raw ReindexResponse to stdout', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45042 } });
    const configPath = writeTestConfig(dir, config);
    const fetchImpl = fetchFromHandler((url) =>
      jsonResponse(url.endsWith('/api/v1/health') ? healthBody() : sampleResult),
    );
    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('index', '--json', '--config', configPath), {
      io,
      env: { HOME: join(dir, 'home') },
      cwd: dir,
      fetch: fetchImpl,
    });
    expect(code).toBe(0);
    expect(JSON.parse(io.outText)).toEqual(sampleResult);
    expect(io.errText).toBe('');
  });

  it('lists index errors without failing the command', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45043 } });
    const configPath = writeTestConfig(dir, config);
    const withErrors: ReindexResponse = {
      ...sampleResult,
      errors: [{ id: 'docs/bad.md', error: 'frontmatter 解析失败', failedAt: 1700000000000 }],
    };
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(argv('index', '--config', configPath), {
      io,
      env: { HOME: join(dir, 'home') },
      cwd: dir,
      fetch: fetchFromHandler((url) =>
        jsonResponse(url.endsWith('/api/v1/health') ? healthBody() : withErrors),
      ),
    });
    expect(code).toBe(0);
    expect(io.outText).toContain('错误 (errors)');
    expect(io.errText).toContain('docs/bad.md');
    expect(io.errText).toContain('frontmatter 解析失败');
    expect(io.outText).toContain('devdock index');
  });

  it('surfaces API errors (reachable server, HTTP 500) without local fallback', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45044 } });
    const configPath = writeTestConfig(dir, config);
    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('index', '--config', configPath), {
      io,
      env: { HOME: join(dir, 'home') },
      cwd: dir,
      fetch: fetchFromHandler(() =>
        jsonResponse({ error: { code: 'REINDEX_FAILED', message: '索引器内部错误' } }, 500),
      ),
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('索引器内部错误');
    expect(io.errText).toContain('server.log');
    expect(existsSync(getDevdockPaths(config).dbPath)).toBe(false);
  });

  it('a missing config exits 1 with the init hint', async () => {
    const dir = newDir();
    const io = createMemoryIO({ color: false });
    const code = await runCli(argv('index', '--config', join(dir, 'nope.yaml')), {
      io,
      env: { HOME: join(dir, 'home') },
      cwd: dir,
    });
    expect(code).toBe(1);
    expect(io.errText).toContain('devdock init');
  });
});

describe('index command (local DocIndexer fallback)', () => {
  it('indexes real temp docs when the server is unreachable, incrementally', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const docsDir = join(dir, 'docs');
    mkdirSync(docsDir, { recursive: true });
    writeFileSync(
      join(docsDir, 'one.md'),
      '# 第一篇\n\n这是第一篇测试文档的正文内容，用于验证本地回退索引。\n',
    );
    const deps = {
      env: { HOME: join(dir, 'home') },
      cwd: dir,
      fetch: unreachableFetch,
    } as const;

    const io1 = createMemoryIO({ color: false });
    const code1 = await runCli(argv('index', '--config', configPath), { ...deps, io: io1 });
    expect(code1, io1.errText).toBe(0);
    expect(io1.outText).toContain('本地 DocIndexer');
    expect(io1.outText).toContain('已索引 (indexed)');
    expect(io1.errText).toContain('控制服务未运行');
    expect(existsSync(getDevdockPaths(config).dbPath)).toBe(true);

    const io2 = createMemoryIO({ color: false });
    const code2 = await runCli(argv('index', '--config', configPath), { ...deps, io: io2 });
    expect(code2, io2.errText).toBe(0);
    expect(io2.outText).toMatch(/未变化 \(unchanged\).*1/);

    writeFileSync(
      join(docsDir, 'two.md'),
      '# 第二篇\n\n这是第二篇测试文档的正文内容，长度不同以便被识别为变化。\n',
    );
    const io3 = createMemoryIO({ color: false });
    const code3 = await runCli(argv('index', '--json', '--config', configPath), {
      ...deps,
      io: io3,
    });
    expect(code3, io3.errText).toBe(0);
    const third = JSON.parse(io3.outText) as ReindexResponse;
    expect(third).toMatchObject({ indexed: 1, unchanged: 1, removed: 0, total: 2 });
    expect(third.completedAt).toBeGreaterThan(0);

    rmSync(join(docsDir, 'one.md'));
    const io4 = createMemoryIO({ color: false });
    const code4 = await runCli(argv('index', '--config', configPath), { ...deps, io: io4 });
    expect(code4, io4.errText).toBe(0);
    expect(io4.outText).toMatch(/已移除 \(removed\).*1/);
  });

  it('reports per-file errors from the local indexer without exiting non-zero', async () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const configPath = writeTestConfig(dir, config);
    const docsDir = join(dir, 'docs');
    mkdirSync(docsDir, { recursive: true });
    writeFileSync(join(docsDir, 'good.md'), '# 正常文档\n\n正常内容。\n');
    writeFileSync(
      join(docsDir, 'bad.md'),
      '---\ntitle: [unterminated\n---\n\nbroken frontmatter\n',
    );
    const io = createMemoryIO({ color: false, columns: 160 });
    const code = await runCli(argv('index', '--config', configPath), {
      io,
      env: { HOME: join(dir, 'home') },
      cwd: dir,
      fetch: unreachableFetch,
    });
    expect(code, io.errText).toBe(0);
    expect(io.outText).toContain('错误 (errors)');
    expect(io.errText).toContain('bad.md');
  });
});
