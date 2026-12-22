/* eslint-disable @typescript-eslint/require-await -- injected fetch handlers intentionally use synchronous bodies */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type {
  DocRepoDiscoverResponse,
  DocRepoFolderCandidate,
  DocRepoListResponse,
  DocRepoSyncResponse,
  DocRepoView,
  ReindexResponse,
} from '@devdock/shared';
import { runCli } from '../src/lib/run-cli.js';
import { createMemoryIO, type MemoryIO } from '../src/ui/io.js';
import { formatTimestamp } from '../src/lib/format.js';
import {
  buildDocsAddRequest,
  buildDocsDiscoverRequest,
  extractCandidateFolders,
} from '../src/commands/docs.js';
import {
  cleanupDir,
  fakeGit,
  fetchFromHandler,
  healthBody,
  jsonResponse,
  makeDocRepoView,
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

/* -------------------------------------------------------------------------- */
/* Fake control API                                                            */
/* -------------------------------------------------------------------------- */

interface CapturedRequest {
  method: string;
  /** Path without the `/api/v1` prefix, e.g. `/docs/repos/handbook/sync`. */
  path: string;
  url: string;
  body: unknown;
  headers: Headers;
}

type Handler = (request: CapturedRequest) => Response | Promise<Response>;

interface FakeDocsApi {
  fetchImpl: typeof fetch;
  calls: CapturedRequest[];
  healthCalls: () => number;
}

/** Keyed by `"METHOD /path"` (health is handled automatically). */
function makeDocsApi(handlers: Record<string, Handler>): FakeDocsApi {
  const calls: CapturedRequest[] = [];
  let healthCalls = 0;
  const fetchImpl = fetchFromHandler(async (url, init) => {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/api\/v1/, '');
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: unknown;
    if (typeof init?.body === 'string' && init.body.length > 0) {
      try {
        body = JSON.parse(init.body) as unknown;
      } catch {
        body = init.body;
      }
    }
    if (path === '/health') {
      healthCalls += 1;
      return jsonResponse(healthBody());
    }
    const request: CapturedRequest = {
      method,
      path,
      url,
      body,
      headers: new Headers(init?.headers),
    };
    calls.push(request);
    const handler = handlers[`${method} ${path}`];
    if (handler === undefined) {
      return jsonResponse(
        { error: { code: 'NOT_FOUND', message: `unexpected ${method} ${path}` } },
        404,
      );
    }
    return handler(request);
  });
  return { fetchImpl, calls, healthCalls: () => healthCalls };
}

function errorEnvelope(code: string, message: string, status: number, details?: unknown): Response {
  return jsonResponse(
    { error: { code, message, ...(details !== undefined ? { details } : {}) } },
    status,
  );
}

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const CANDIDATES: DocRepoFolderCandidate[] = [
  { path: 'docs', title: '团队手册', markdownCount: 12, recommended: true },
  { path: 'guide', title: '使用指南', markdownCount: 3, recommended: false },
];

const DISCOVER_RESPONSE: DocRepoDiscoverResponse = {
  provider: 'github',
  host: 'github.com',
  owner: 'acme',
  repo: 'handbook',
  sourceUrl: 'https://github.com/acme/handbook',
  ref: 'main',
  candidates: CANDIDATES,
};

const REINDEX: ReindexResponse = {
  indexed: 2,
  unchanged: 0,
  removed: 0,
  errors: [],
  total: 2,
  durationMs: 42,
  completedAt: 1_700_000_300_000,
};

function repoView(overrides: Partial<DocRepoView> = {}): DocRepoView {
  return makeDocRepoView(overrides);
}

function syncResponse(
  view: DocRepoView = repoView(),
  reindex: ReindexResponse = REINDEX,
): DocRepoSyncResponse {
  return { repo: view, reindex };
}

interface TestEnv {
  dir: string;
  configPath: string;
  configText: string;
  io: MemoryIO;
}

async function makeEnv(port = 45101): Promise<TestEnv> {
  const dir = newDir();
  const config = makeTestConfig({ dir, server: { port } });
  const configPath = writeTestConfig(dir, config);
  return {
    dir,
    configPath,
    configText: readFileSync(configPath, 'utf8'),
    io: createMemoryIO({ color: false, columns: 200 }),
  };
}

async function runDocs(
  env: TestEnv,
  fetchImpl: typeof fetch,
  args: readonly string[],
): Promise<number> {
  return runCli(argv('docs', ...args, '--config', env.configPath), {
    io: env.io,
    env: { HOME: join(env.dir, 'home') },
    cwd: env.dir,
    fetch: fetchImpl,
    git: fakeGit(),
  });
}

/* -------------------------------------------------------------------------- */
/* Pure request builders                                                       */
/* -------------------------------------------------------------------------- */

describe('docs request builders', () => {
  it('maps --path to folder and trims/omits optional fields', () => {
    expect(
      buildDocsAddRequest('  https://github.com/acme/handbook  ', {
        path: '  docs  ',
        ref: ' main ',
        title: ' 团队手册 ',
      }),
    ).toEqual({
      url: 'https://github.com/acme/handbook',
      folder: 'docs',
      ref: 'main',
      title: '团队手册',
    });
    expect(buildDocsAddRequest('https://github.com/acme/handbook')).toEqual({
      url: 'https://github.com/acme/handbook',
    });
    expect(
      buildDocsAddRequest('https://github.com/acme/handbook', {
        path: '  ',
        ref: '',
        title: '   ',
      }),
    ).toEqual({ url: 'https://github.com/acme/handbook' });
  });

  it('rejects empty URLs, over-long titles and bad discover input with UsageError hints', () => {
    expect(() => buildDocsAddRequest('   ')).toThrow(/请提供 GitHub \/ Gitea 仓库链接/);
    expect(() =>
      buildDocsAddRequest('https://github.com/acme/handbook', { title: 'x'.repeat(81) }),
    ).toThrow(/docs add 参数无效/);
    expect(
      buildDocsDiscoverRequest(' https://github.com/acme/handbook ', { ref: ' dev ' }),
    ).toEqual({
      url: 'https://github.com/acme/handbook',
      ref: 'dev',
    });
    expect(() => buildDocsDiscoverRequest('')).toThrow(/请提供 GitHub \/ Gitea 仓库链接/);
    expect(() =>
      buildDocsDiscoverRequest('https://github.com/acme/handbook', { ref: 'x'.repeat(201) }),
    ).toThrow(/docs discover 参数无效/);
  });

  it('extracts candidate folders defensively from error details', () => {
    expect(extractCandidateFolders({ candidates: CANDIDATES })).toEqual(CANDIDATES);
    expect(extractCandidateFolders({ details: { candidates: CANDIDATES } })).toEqual(CANDIDATES);
    expect(extractCandidateFolders({ candidates: [] })).toEqual([]);
    expect(extractCandidateFolders({ candidates: [{ path: 1 }] })).toEqual([]);
    expect(extractCandidateFolders(undefined)).toEqual([]);
    expect(extractCandidateFolders('nope')).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* docs discover                                                               */
/* -------------------------------------------------------------------------- */

describe('docs discover', () => {
  it('POSTs /docs/repos/discover with {url, ref} and prints raw JSON with --json', async () => {
    const env = await makeEnv(45101);
    const api = makeDocsApi({
      'POST /docs/repos/discover': (request) => {
        expect(request.body).toEqual({ url: 'https://github.com/acme/handbook', ref: 'dev' });
        return jsonResponse({ ...DISCOVER_RESPONSE, ref: 'dev' });
      },
    });
    const code = await runDocs(env, api.fetchImpl, [
      'discover',
      'https://github.com/acme/handbook',
      '--ref',
      'dev',
      '--json',
    ]);
    expect(code, env.io.errText).toBe(0);
    expect(JSON.parse(env.io.outText)).toEqual({ ...DISCOVER_RESPONSE, ref: 'dev' });
    expect(env.io.errText).toBe('');
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /docs/repos/discover',
    ]);
    expect(api.healthCalls()).toBe(1);
    // docs is a pure API client: the config file is never modified.
    expect(readFileSync(env.configPath, 'utf8')).toBe(env.configText);
  });

  it('prints a candidate table with recommendation and a ready-to-run add command', async () => {
    const env = await makeEnv(45102);
    const api = makeDocsApi({
      'POST /docs/repos/discover': () => jsonResponse({ ...DISCOVER_RESPONSE, ref: null }),
    });
    const code = await runDocs(env, api.fetchImpl, [
      'discover',
      'https://github.com/acme/handbook',
    ]);
    expect(code, env.io.errText).toBe(0);
    for (const word of [
      '文档仓库候选文件夹',
      'github · acme/handbook',
      'https://github.com/acme/handbook',
      '默认分支',
      'docs',
      '团队手册',
      '12',
      '★ 推荐',
      'guide',
      '使用指南',
      '推荐：docs',
      'devdock docs add https://github.com/acme/handbook --path docs',
    ]) {
      expect(env.io.outText, word).toContain(word);
    }
    expect(env.io.errText).toBe('');
  });

  it('reports zero candidates as a warning and exits 0', async () => {
    const env = await makeEnv(45103);
    const api = makeDocsApi({
      'POST /docs/repos/discover': () => jsonResponse({ ...DISCOVER_RESPONSE, candidates: [] }),
    });
    const code = await runDocs(env, api.fetchImpl, ['discover', 'https://github.com/acme/empty']);
    expect(code, env.io.errText).toBe(0);
    expect(env.io.outText).toContain('文档仓库候选文件夹');
    expect(env.io.errText).toContain('未发现包含 Markdown 文档的候选文件夹');
    expect(env.io.outText).toContain('--ref');
    expect(env.io.outText).toContain('--path');
  });

  it('maps clone errors to a Chinese hint with the server message', async () => {
    const env = await makeEnv(45104);
    const api = makeDocsApi({
      'POST /docs/repos/discover': () =>
        errorEnvelope('REPO_CLONE_FAILED', 'git clone 失败（仓库不可访问）', 502, {
          hint: '检查仓库链接、网络或服务端 git 凭据',
        }),
    });
    const code = await runDocs(env, api.fetchImpl, ['discover', 'https://github.com/acme/private']);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('git clone 失败（仓库不可访问）');
    expect(env.io.errText).toContain('检查仓库链接、网络或服务端 git 凭据');
    expect(env.io.outText).toBe('');
  });

  it('fails clearly when the control service is offline (no local work)', async () => {
    const env = await makeEnv(45105);
    const code = await runDocs(env, unreachableFetch, [
      'discover',
      'https://github.com/acme/handbook',
    ]);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('控制服务未运行');
    expect(env.io.errText).toContain('devdock serve --daemon');
    expect(env.io.errText).toContain('docs');
    expect(env.io.outText).toBe('');
  });
});

/* -------------------------------------------------------------------------- */
/* docs add                                                                    */
/* -------------------------------------------------------------------------- */

describe('docs add', () => {
  it('POSTs /docs/repos with {url, folder, ref, title} and outputs the raw DocRepoView with --json', async () => {
    const env = await makeEnv(45111);
    const view = repoView({ ref: 'main', title: '团队手册' });
    let seenToken: string | null = null;
    const api = makeDocsApi({
      'POST /docs/repos': (request) => {
        expect(request.body).toEqual({
          url: 'https://github.com/acme/handbook',
          folder: 'docs',
          ref: 'main',
          title: '团队手册',
        });
        seenToken = request.headers.get('x-api-token');
        return jsonResponse(view, 201);
      },
    });
    const code = await runDocs(env, api.fetchImpl, [
      'add',
      'https://github.com/acme/handbook',
      '--path',
      'docs',
      '--ref',
      'main',
      '--title',
      '团队手册',
      '--json',
    ]);
    expect(code, env.io.errText).toBe(0);
    expect(JSON.parse(env.io.outText)).toEqual(view);
    expect(env.io.errText).toBe('');
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /docs/repos']);
    expect(seenToken).toBeNull();
    expect(readFileSync(env.configPath, 'utf8')).toBe(env.configText);
  });

  it('omits folder/ref/title when flags are absent and prints a repo card', async () => {
    const env = await makeEnv(45112);
    const view = repoView({ folder: 'docs', ref: null });
    const api = makeDocsApi({
      'POST /docs/repos': (request) => {
        expect(request.body).toEqual({ url: 'https://github.com/acme/handbook' });
        return jsonResponse(view, 201);
      },
    });
    const code = await runDocs(env, api.fetchImpl, ['add', 'https://github.com/acme/handbook']);
    expect(code, env.io.errText).toBe(0);
    for (const word of [
      '文档仓库已添加：handbook',
      '团队手册',
      'github · acme/handbook',
      'https://github.com/acme/handbook',
      '默认分支',
      'abcdef12',
      '文档数',
      '文件夹数',
      '标签数',
      'devdock docs list',
      'devdock docs sync',
      'devdock docs remove',
    ]) {
      expect(env.io.outText, word).toContain(word);
    }
    expect(env.io.errText).toBe('');
  });

  it('sends the apiToken header when configured', async () => {
    const dir = newDir();
    const config = makeTestConfig({
      dir,
      server: { port: 45113 },
      apiToken: 'token-0123456789abcdef',
    });
    const configPath = writeTestConfig(dir, config);
    const env: TestEnv = {
      dir,
      configPath,
      configText: readFileSync(configPath, 'utf8'),
      io: createMemoryIO({ color: false, columns: 200 }),
    };
    let token: string | null = null;
    const api = makeDocsApi({
      'POST /docs/repos': (request) => {
        token = request.headers.get('x-api-token');
        return jsonResponse(repoView(), 201);
      },
    });
    const code = await runDocs(env, api.fetchImpl, [
      'add',
      'https://github.com/acme/handbook',
      '--json',
    ]);
    expect(code, env.io.errText).toBe(0);
    expect(token).toBe('token-0123456789abcdef');
  });

  it('when folder is omitted and multiple candidates exist: shows candidates + --path hint, rc=1', async () => {
    const env = await makeEnv(45114);
    const api = makeDocsApi({
      'POST /docs/repos': () =>
        errorEnvelope('REPO_FOLDER_REQUIRED', '发现多个候选文件夹，请用 --path 指定', 400, {
          candidates: CANDIDATES,
          hint: '可用 --path 指定文件夹',
        }),
    });
    const code = await runDocs(env, api.fetchImpl, ['add', 'https://github.com/acme/handbook']);
    expect(code).toBe(1);
    expect(env.io.outText).toBe('');
    for (const word of [
      '添加仓库失败：发现多个候选文件夹',
      '检测到 2 个候选文件夹',
      'docs',
      '团队手册',
      'guide',
      '使用指南',
      '★ 推荐',
      '--path',
      'devdock docs add https://github.com/acme/handbook --path docs',
      '可用 --path 指定文件夹',
    ]) {
      expect(env.io.errText, word).toContain(word);
    }
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /docs/repos']);
  });

  it('multi-candidate error with --json keeps stdout empty and prints candidates to stderr', async () => {
    const env = await makeEnv(45115);
    const api = makeDocsApi({
      'POST /docs/repos': () =>
        errorEnvelope('REPO_FOLDER_REQUIRED', '需要指定文件夹', 400, { candidates: CANDIDATES }),
    });
    const code = await runDocs(env, api.fetchImpl, [
      'add',
      'https://github.com/acme/handbook',
      '--json',
    ]);
    expect(code).toBe(1);
    expect(env.io.outText).toBe('');
    expect(env.io.errText).toContain('--path docs');
    expect(env.io.errText).toContain('使用指南');
    expect(env.io.errText).toContain('guide');
  });

  it('zero candidates: REPO_FOLDER_REQUIRED with [] gives --ref/--path guidance', async () => {
    const env = await makeEnv(45116);
    const api = makeDocsApi({
      'POST /docs/repos': () =>
        errorEnvelope('REPO_FOLDER_REQUIRED', '未找到 doc 候选文件夹', 400, { candidates: [] }),
    });
    const code = await runDocs(env, api.fetchImpl, ['add', 'https://github.com/acme/empty']);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('未发现可自动选择的候选文件夹');
    expect(env.io.errText).toContain('--ref');
    expect(env.io.errText).toContain('--path');
    expect(env.io.errText).toContain('未找到 doc 候选文件夹');
  });

  it('maps REPO_ALREADY_EXISTS to both the server hint and the existing repo name', async () => {
    const env = await makeEnv(45117);
    const api = makeDocsApi({
      'POST /docs/repos': () =>
        errorEnvelope('REPO_ALREADY_EXISTS', '同一来源/文件夹/分支的仓库已存在', 409, {
          name: 'handbook',
          hint: '可同步已有仓库',
        }),
    });
    const code = await runDocs(env, api.fetchImpl, [
      'add',
      'https://github.com/acme/handbook',
      '--path',
      'docs',
    ]);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('同一来源/文件夹/分支的仓库已存在');
    expect(env.io.errText).toContain('可同步已有仓库');
    expect(env.io.errText).toContain('handbook');
    expect(env.io.errText).toContain('devdock docs sync');
    expect(env.io.errText).toContain('devdock docs remove');
  });

  it('maps clone failures (502 REPO_CLONE_FAILED) with server hint', async () => {
    const env = await makeEnv(45118);
    const api = makeDocsApi({
      'POST /docs/repos': () =>
        errorEnvelope('REPO_CLONE_FAILED', 'git clone 失败', 502, { hint: '检查网络/仓库可见性' }),
    });
    const code = await runDocs(env, api.fetchImpl, ['add', 'https://github.com/acme/handbook']);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('添加仓库失败：git clone 失败');
    expect(env.io.errText).toContain('检查网络/仓库可见性');
  });

  it('offline: clear Chinese message telling the user to start serve; rc=1; no API calls', async () => {
    const env = await makeEnv(45119);
    const code = await runDocs(env, unreachableFetch, ['add', 'https://github.com/acme/handbook']);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('控制服务未运行');
    expect(env.io.errText).toContain('devdock serve --daemon');
    expect(env.io.errText).toContain('添加文档仓库');
    expect(env.io.outText).toBe('');
  });

  it('invalid --title fails as a usage error (exit 2) before any API call', async () => {
    const env = await makeEnv(45120);
    let called = false;
    const api = makeDocsApi({
      'POST /docs/repos': () => {
        called = true;
        return jsonResponse(repoView(), 201);
      },
    });
    const code = await runDocs(env, api.fetchImpl, [
      'add',
      'https://github.com/acme/handbook',
      '--title',
      'x'.repeat(81),
    ]);
    expect(code).toBe(2);
    expect(env.io.errText).toContain('docs add 参数无效');
    expect(called).toBe(false);
    expect(api.healthCalls()).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* docs list                                                                   */
/* -------------------------------------------------------------------------- */

describe('docs list', () => {
  it('GETs /docs/repos and outputs {items} raw with --json', async () => {
    const env = await makeEnv(45121);
    const items = [
      repoView(),
      repoView({
        name: 'notes',
        title: '课程笔记',
        provider: 'gitea',
        host: 'gitea.example.com',
        owner: 'team',
        repo: 'notes',
        folder: 'notes/guide',
        sourceUrl: 'https://gitea.example.com/team/notes',
        ref: 'dev',
        counts: {
          docs: 1,
          folders: 0,
          tags: 1,
          categories: { research: 0, course: 1, literature: 0, book: 0, other: 0 },
        },
        folders: [],
        rootDocs: 1,
        lastSyncedAt: null,
        lastCommit: null,
        syncError: 'git fetch 失败：远端不可达',
      }),
    ];
    const response: DocRepoListResponse = { items };
    const api = makeDocsApi({ 'GET /docs/repos': () => jsonResponse(response) });
    const code = await runDocs(env, api.fetchImpl, ['list', '--json']);
    expect(code, env.io.errText).toBe(0);
    expect(JSON.parse(env.io.outText)).toEqual(response);
    expect(env.io.errText).toBe('');
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /docs/repos']);
    expect(readFileSync(env.configPath, 'utf8')).toBe(env.configText);
  });

  it('prints name/title/provider/owner/repo/folder/ref/docs/folders/lastSyncedAt/syncError in a table', async () => {
    const env = await makeEnv(45122);
    const items = [
      repoView(),
      repoView({
        name: 'notes',
        title: '课程笔记',
        provider: 'gitea',
        host: 'gitea.example.com',
        owner: 'team',
        repo: 'notes',
        folder: 'notes/guide',
        sourceUrl: 'https://gitea.example.com/team/notes',
        ref: 'dev',
        counts: {
          docs: 1,
          folders: 0,
          tags: 1,
          categories: { research: 0, course: 1, literature: 0, book: 0, other: 0 },
        },
        folders: [],
        rootDocs: 1,
        lastSyncedAt: null,
        lastCommit: null,
        syncError: 'git fetch 失败：远端不可达',
      }),
    ];
    const api = makeDocsApi({ 'GET /docs/repos': () => jsonResponse({ items }) });
    const code = await runDocs(env, api.fetchImpl, ['list']);
    expect(code, env.io.errText).toBe(0);
    for (const word of [
      '文档仓库',
      'handbook',
      '团队手册',
      'github · acme/handbook',
      'gitea · team/notes',
      'notes/guide',
      '默认分支',
      'dev',
      formatTimestamp(1_700_000_200_000),
      'git fetch 失败：远端不可达',
      '仓库数量',
      '2',
      '文档总数',
      '4',
      'devdock docs sync',
      'devdock docs remove',
    ]) {
      expect(env.io.outText, word).toContain(word);
    }
    expect(env.io.errText).toBe('');
  });

  it('empty list prints guidance and exits 0', async () => {
    const env = await makeEnv(45123);
    const api = makeDocsApi({ 'GET /docs/repos': () => jsonResponse({ items: [] }) });
    const code = await runDocs(env, api.fetchImpl, ['list']);
    expect(code, env.io.errText).toBe(0);
    expect(env.io.outText).toContain('尚未添加任何文档仓库');
    expect(env.io.outText).toContain('devdock docs add');
    expect(env.io.outText).toContain('devdock docs discover');
    expect(env.io.outText).toContain('添加仓库');
  });

  it('offline: rc=1 with serve hint; stdout empty', async () => {
    const env = await makeEnv(45124);
    const code = await runDocs(env, unreachableFetch, ['list', '--json']);
    expect(code).toBe(1);
    expect(env.io.outText).toBe('');
    expect(env.io.errText).toContain('控制服务未运行');
    expect(env.io.errText).toContain('devdock serve --daemon');
  });

  it('401 is surfaced with an auth hint (no fallback to the local DB)', async () => {
    const env = await makeEnv(45125);
    const api = makeDocsApi({
      'GET /docs/repos': () => errorEnvelope('UNAUTHORIZED', '未授权访问', 401),
    });
    const code = await runDocs(env, api.fetchImpl, ['list']);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('未授权访问');
    expect(env.io.errText).toContain('鉴权失败');
    expect(env.io.errText).toContain('DEVDOCK_API_TOKEN');
  });
});

/* -------------------------------------------------------------------------- */
/* docs sync                                                                   */
/* -------------------------------------------------------------------------- */

describe('docs sync', () => {
  it('named sync: POSTs /docs/repos/:name/sync with {} and prints a card + reindex summary', async () => {
    const env = await makeEnv(45131);
    const synced = repoView({ lastSyncedAt: 1_700_000_500_000, lastCommit: 'fedcba9876543210' });
    const api = makeDocsApi({
      'POST /docs/repos/handbook/sync': (request) => {
        expect(request.body).toEqual({});
        return jsonResponse(syncResponse(synced));
      },
    });
    const code = await runDocs(env, api.fetchImpl, ['sync', 'handbook']);
    expect(code, env.io.errText).toBe(0);
    for (const word of [
      '仓库同步完成：handbook（团队手册）',
      'fedcba98',
      '已索引 (indexed)',
      '未变化 (unchanged)',
      '已移除 (removed)',
      '错误 (errors)',
      '文档总数 (total)',
      '耗时 (durationMs)',
      '索引完成（来源：控制 API）',
    ]) {
      expect(env.io.outText, word).toContain(word);
    }
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /docs/repos/handbook/sync',
    ]);
  });

  it('named sync --json wraps the API response as {synced:[{name,repo,reindex}],failed:[],indexSource:"api"}', async () => {
    const env = await makeEnv(45132);
    const synced = repoView();
    const payload = syncResponse(synced);
    const api = makeDocsApi({
      'POST /docs/repos/handbook/sync': () => jsonResponse(payload),
    });
    const code = await runDocs(env, api.fetchImpl, ['sync', 'handbook', '--json']);
    expect(code, env.io.errText).toBe(0);
    expect(JSON.parse(env.io.outText)).toEqual({
      synced: [{ name: 'handbook', repo: payload.repo, reindex: payload.reindex }],
      failed: [],
      indexSource: 'api',
    });
    expect(env.io.errText).toBe('');
  });

  it('named sync failure: non-JSON prints error + hint, rc=1; server syncError is recorded in failed', async () => {
    const env = await makeEnv(45133);
    const api = makeDocsApi({
      'POST /docs/repos/handbook/sync': () =>
        errorEnvelope('REPO_SYNC_FAILED', 'git fetch 失败（远端不可达）', 502, {
          hint: '检查网络后重试 devdock docs sync handbook',
        }),
    });
    const code = await runDocs(env, api.fetchImpl, ['sync', 'handbook']);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('同步仓库失败：handbook');
    expect(env.io.errText).toContain('git fetch 失败（远端不可达）');
    expect(env.io.errText).toContain('检查网络后重试 devdock docs sync handbook');
    expect(env.io.outText).toBe('');

    const jsonEnv = await makeEnv(45134);
    const jsonApi = makeDocsApi({
      'POST /docs/repos/handbook/sync': () =>
        errorEnvelope('REPO_SYNC_FAILED', 'git fetch 失败（远端不可达）', 502, {
          hint: '检查网络后重试',
        }),
    });
    const jsonCode = await runDocs(jsonEnv, jsonApi.fetchImpl, ['sync', 'handbook', '--json']);
    expect(jsonCode).toBe(1);
    const report = JSON.parse(jsonEnv.io.outText) as {
      synced: unknown[];
      failed: Array<{ name: string; error: string }>;
      indexSource: string;
    };
    expect(report.synced).toEqual([]);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]?.name).toBe('handbook');
    expect(report.failed[0]?.error).toContain('git fetch 失败（远端不可达）');
    expect(report.indexSource).toBe('api');
  });

  it('named sync 404: rc=1 with 仓库不存在 hint (docs list)', async () => {
    const env = await makeEnv(45135);
    const api = makeDocsApi({
      'POST /docs/repos/missing/sync': () => errorEnvelope('REPO_NOT_FOUND', '仓库不存在', 404),
    });
    const code = await runDocs(env, api.fetchImpl, ['sync', 'missing']);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('同步仓库失败：missing');
    expect(env.io.errText).toContain('仓库不存在');
    expect(env.io.errText).toContain('devdock docs list');
  });

  it('all sync: GET list then POST each repo sequentially; partial failure exits 1 and is summarised', async () => {
    const env = await makeEnv(45136);
    const views = [repoView(), repoView({ name: 'notes', title: '课程笔记' })];
    const api = makeDocsApi({
      'GET /docs/repos': () => jsonResponse({ items: views }),
      'POST /docs/repos/handbook/sync': () => jsonResponse(syncResponse(views[0] ?? repoView())),
      'POST /docs/repos/notes/sync': () =>
        errorEnvelope('REPO_SYNC_FAILED', 'git fetch 失败：notes 远端不可达', 502, {
          hint: '检查 notes 仓库的网络',
        }),
    });
    const code = await runDocs(env, api.fetchImpl, ['sync', '--json']);
    expect(code).toBe(1);
    const report = JSON.parse(env.io.outText) as {
      synced: Array<{ name: string; repo: DocRepoView; reindex: ReindexResponse }>;
      failed: Array<{ name: string; error: string }>;
      indexSource: string;
    };
    expect(report.synced).toHaveLength(1);
    expect(report.synced[0]?.name).toBe('handbook');
    expect(report.synced[0]?.repo.name).toBe('handbook');
    expect(report.synced[0]?.reindex).toEqual(REINDEX);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]?.name).toBe('notes');
    expect(report.failed[0]?.error).toContain('git fetch 失败：notes 远端不可达');
    expect(report.indexSource).toBe('api');
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /docs/repos',
      'POST /docs/repos/handbook/sync',
      'POST /docs/repos/notes/sync',
    ]);

    const textEnv = await makeEnv(45137);
    const textApi = makeDocsApi({
      'GET /docs/repos': () => jsonResponse({ items: views }),
      'POST /docs/repos/handbook/sync': () => jsonResponse(syncResponse(views[0] ?? repoView())),
      'POST /docs/repos/notes/sync': () =>
        errorEnvelope('REPO_SYNC_FAILED', 'git fetch 失败：notes 远端不可达', 502),
    });
    const textCode = await runDocs(textEnv, textApi.fetchImpl, ['sync']);
    expect(textCode).toBe(1);
    expect(textEnv.io.outText).toContain('文档同步');
    expect(textEnv.io.outText).toContain('handbook');
    expect(textEnv.io.outText).toContain('notes');
    expect(textEnv.io.outText).toContain('失败');
    expect(textEnv.io.outText).toContain('成功');
    expect(textEnv.io.errText).toContain('仓库 notes 同步失败');
    expect(textEnv.io.errText).toContain('git fetch 失败：notes 远端不可达');
    expect(textEnv.io.errText).toContain('有 1 个仓库同步失败');
  });

  it('all sync success: rc=0, ordered sequential calls, no failures', async () => {
    const env = await makeEnv(45138);
    const views = [repoView(), repoView({ name: 'notes', title: '课程笔记' })];
    const api = makeDocsApi({
      'GET /docs/repos': () => jsonResponse({ items: views }),
      'POST /docs/repos/handbook/sync': () => jsonResponse(syncResponse(views[0] ?? repoView())),
      'POST /docs/repos/notes/sync': () => jsonResponse(syncResponse(views[1] ?? repoView())),
    });
    const jsonEnv = await makeEnv(45139);
    const jsonCode = await runDocs(jsonEnv, api.fetchImpl, ['sync', '--json']);
    expect(jsonCode, jsonEnv.io.errText).toBe(0);
    const report = JSON.parse(jsonEnv.io.outText) as {
      synced: Array<{ name: string }>;
      failed: unknown[];
    };
    expect(report.synced.map((item) => item.name)).toEqual(['handbook', 'notes']);
    expect(report.failed).toEqual([]);

    const textCode = await runDocs(env, api.fetchImpl, ['sync']);
    expect(textCode, env.io.errText).toBe(0);
    expect(env.io.outText).toContain('全部 2 个仓库同步完成');
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /docs/repos',
      'POST /docs/repos/handbook/sync',
      'POST /docs/repos/notes/sync',
      'GET /docs/repos',
      'POST /docs/repos/handbook/sync',
      'POST /docs/repos/notes/sync',
    ]);
  });

  it('all sync with no repos: rc=0, no sync calls, informative output', async () => {
    const env = await makeEnv(45140);
    const api = makeDocsApi({ 'GET /docs/repos': () => jsonResponse({ items: [] }) });
    const jsonCode = await runDocs(env, api.fetchImpl, ['sync', '--json']);
    expect(jsonCode, env.io.errText).toBe(0);
    expect(JSON.parse(env.io.outText)).toEqual({ synced: [], failed: [], indexSource: 'api' });
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /docs/repos']);

    const textEnv = await makeEnv(45141);
    const textCode = await runDocs(textEnv, api.fetchImpl, ['sync']);
    expect(textCode, textEnv.io.errText).toBe(0);
    expect(textEnv.io.outText).toContain('尚未添加任何文档仓库');
  });

  it('encodes the repo name in the URL path (e.g. spaces → %20)', async () => {
    const env = await makeEnv(45142);
    const api = makeDocsApi({
      'POST /docs/repos/a%20b/sync': () => errorEnvelope('REPO_NOT_FOUND', '仓库不存在', 404),
    });
    const code = await runDocs(env, api.fetchImpl, ['sync', 'a b', '--json']);
    expect(code).toBe(1);
    expect(api.calls[0]?.path).toBe('/docs/repos/a%20b/sync');
    expect(api.calls[0]?.url).toContain('/api/v1/docs/repos/a%20b/sync');
    const report = JSON.parse(env.io.outText) as { failed: Array<{ name: string }> };
    expect(report.failed[0]?.name).toBe('a b');
  });

  it('offline: rc=1 with serve hint', async () => {
    const env = await makeEnv(45143);
    const code = await runDocs(env, unreachableFetch, ['sync']);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('控制服务未运行');
    expect(env.io.errText).toContain('devdock serve --daemon');
  });
});

/* -------------------------------------------------------------------------- */
/* docs remove                                                                 */
/* -------------------------------------------------------------------------- */

describe('docs remove', () => {
  it('DELETEs /docs/repos/:name and outputs the raw {name,deleted,removedDocs} with --json', async () => {
    const env = await makeEnv(45151);
    const api = makeDocsApi({
      'DELETE /docs/repos/handbook': () =>
        jsonResponse({ name: 'handbook', deleted: true, removedDocs: 4 }),
    });
    const code = await runDocs(env, api.fetchImpl, ['remove', 'handbook', '--json']);
    expect(code, env.io.errText).toBe(0);
    expect(JSON.parse(env.io.outText)).toEqual({ name: 'handbook', deleted: true, removedDocs: 4 });
    expect(env.io.errText).toBe('');
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'DELETE /docs/repos/handbook',
    ]);
    expect(readFileSync(env.configPath, 'utf8')).toBe(env.configText);
  });

  it('prints a confirmation card (name, removed docs, checkout dir) without --json', async () => {
    const env = await makeEnv(45152);
    const api = makeDocsApi({
      'DELETE /docs/repos/handbook': () =>
        jsonResponse({ name: 'handbook', deleted: true, removedDocs: 7 }),
    });
    const code = await runDocs(env, api.fetchImpl, ['remove', 'handbook']);
    expect(code, env.io.errText).toBe(0);
    for (const word of [
      '已移除文档仓库：handbook',
      '已移除文档数',
      '7',
      '<dataDir>/repos/handbook',
      '配置文件未改动',
    ]) {
      expect(env.io.outText, word).toContain(word);
    }
    expect(env.io.errText).toBe('');
  });

  it('404 REPO_NOT_FOUND: rc=1, clear message and docs list hint', async () => {
    const env = await makeEnv(45153);
    const api = makeDocsApi({
      'DELETE /docs/repos/missing': () =>
        errorEnvelope('REPO_NOT_FOUND', '仓库不存在：missing', 404, {
          hint: '先运行 devdock docs list',
        }),
    });
    const code = await runDocs(env, api.fetchImpl, ['remove', 'missing']);
    expect(code).toBe(1);
    expect(env.io.errText).toContain('移除仓库「missing」失败：仓库不存在：missing');
    expect(env.io.errText).toContain('先运行 devdock docs list');
    expect(env.io.errText).toContain('devdock docs list');
    expect(env.io.outText).toBe('');
  });

  it('encodes the name in DELETE and offline gives serve hint', async () => {
    const env = await makeEnv(45154);
    const api = makeDocsApi({
      'DELETE /docs/repos/a%2Fb': () => errorEnvelope('REPO_NOT_FOUND', '仓库不存在', 404),
    });
    const code = await runDocs(env, api.fetchImpl, ['remove', 'a/b']);
    expect(code).toBe(1);
    expect(api.calls[0]?.path).toBe('/docs/repos/a%2Fb');

    const offlineEnv = await makeEnv(45155);
    const offlineCode = await runDocs(offlineEnv, unreachableFetch, [
      'remove',
      'handbook',
      '--json',
    ]);
    expect(offlineCode).toBe(1);
    expect(offlineEnv.io.outText).toBe('');
    expect(offlineEnv.io.errText).toContain('控制服务未运行');
    expect(offlineEnv.io.errText).toContain('devdock serve --daemon');
  });
});

/* -------------------------------------------------------------------------- */
/* Help / command surface                                                      */
/* -------------------------------------------------------------------------- */

describe('docs help surface', () => {
  it('docs --help lists discover/add/sync/list/remove and no removed local concepts', async () => {
    const env = await makeEnv(45161);
    const io = createMemoryIO({ color: false, columns: 220 });
    const code = await runCli(argv('docs', '--help'), {
      io,
      env: { HOME: join(env.dir, 'home') },
      cwd: env.dir,
    });
    expect(code).toBe(0);
    for (const word of ['discover', 'add', 'sync', 'list', 'remove', '控制 API', 'doc_repos']) {
      expect(io.outText).toContain(word);
    }
    expect(io.outText).not.toContain('--no-index');
    expect(io.outText).not.toContain('source.json');
  });

  it('docs add/discover/remove --help show the v0.4 flags and JSON shapes', async () => {
    const dir = newDir();
    const help = async (args: string[]): Promise<string> => {
      const io = createMemoryIO({ color: false, columns: 220 });
      const code = await runCli(argv(...args), {
        io,
        env: { HOME: join(dir, 'home') },
        cwd: dir,
      });
      expect(code, args.join(' ')).toBe(0);
      return io.outText;
    };
    const addHelp = await help(['docs', 'add', '--help']);
    for (const word of [
      '--path <folder>',
      '--ref <ref>',
      '--title <title>',
      '--json',
      'REPO_FOLDER_REQUIRED',
      'POST /api/v1/docs/repos',
    ]) {
      expect(addHelp).toContain(word);
    }
    expect(addHelp).not.toContain('--no-index');
    expect(addHelp).not.toContain('--name');

    const discoverHelp = await help(['docs', 'discover', '--help']);
    for (const word of ['--ref <ref>', '--json', 'POST /api/v1/docs/repos/discover']) {
      expect(discoverHelp).toContain(word);
    }

    const syncHelp = await help(['docs', 'sync', '--help']);
    for (const word of [
      'indexSource',
      'failed',
      'synced',
      'POST /api/v1/docs/repos/:name/sync',
      '非 0',
    ]) {
      expect(syncHelp).toContain(word);
    }

    const listHelp = await help(['docs', 'list', '--help']);
    for (const word of ['--json', 'GET /api/v1/docs/repos', 'syncError']) {
      expect(listHelp).toContain(word);
    }

    const removeHelp = await help(['docs', 'remove', '--help']);
    for (const word of ['DELETE /api/v1/docs/repos/:name', '--json', 'removedDocs']) {
      expect(removeHelp).toContain(word);
    }
  });

  it('missing required arguments and bare `docs` fail as usage errors', async () => {
    const dir = newDir();
    const bare = createMemoryIO({ color: false });
    expect(
      await runCli(argv('docs'), { io: bare, env: { HOME: join(dir, 'home') }, cwd: dir }),
    ).toBe(1);
    expect(bare.errText).toContain('discover');

    const noUrl = createMemoryIO({ color: false });
    expect(
      await runCli(argv('docs', 'add'), { io: noUrl, env: { HOME: join(dir, 'home') }, cwd: dir }),
    ).not.toBe(0);
    const noName = createMemoryIO({ color: false });
    expect(
      await runCli(argv('docs', 'remove'), {
        io: noName,
        env: { HOME: join(dir, 'home') },
        cwd: dir,
      }),
    ).not.toBe(0);
  });
});
