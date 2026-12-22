import { afterEach, describe, expect, it } from 'vitest';
import { AppError, ConflictError, NotFoundError } from '@server/core/errors/index.js';
import type {
  DocRepoDiscoverResponse,
  DocRepoFolderCandidate,
  DocRepoView,
  ReindexResponse,
} from '@shared/index.js';
import {
  createFakeRepoManager,
  createTestApp,
  errorOf,
  json,
  makeRepoView,
  type FakeRepoManager,
  type TestApp,
} from './helpers.js';

let current: TestApp | undefined;

afterEach(async () => {
  if (current !== undefined) {
    const app = current;
    current = undefined;
    await app.close();
  }
});

async function setup(manager?: FakeRepoManager): Promise<{ t: TestApp; manager: FakeRepoManager }> {
  const t = await createTestApp(
    manager === undefined ? { seedRepos: [] } : { repoManager: manager, seedRepos: [] },
  );
  current = t;
  return { t, manager: manager ?? t.repoManager };
}

const CANDIDATE_TWO: DocRepoFolderCandidate = {
  path: 'docs',
  title: '文档',
  markdownCount: 3,
  recommended: true,
};
const CANDIDATE_OTHER: DocRepoFolderCandidate = {
  path: 'notes',
  title: 'Notes',
  markdownCount: 2,
  recommended: false,
};

const DISCOVER_RESULT: DocRepoDiscoverResponse = {
  provider: 'github',
  host: 'github.com',
  owner: 'octo',
  repo: 'notes',
  sourceUrl: 'https://github.com/octo/notes',
  ref: 'main',
  candidates: [CANDIDATE_TWO, CANDIDATE_OTHER],
};

const REINDEX_RESULT: ReindexResponse = {
  indexed: 2,
  unchanged: 1,
  removed: 0,
  errors: [],
  total: 3,
  durationMs: 5,
  completedAt: 1700000001234,
};

function repoAlpha(): DocRepoView {
  return makeRepoView({
    name: 'alpha',
    title: 'Alpha Notes',
    description: 'Alpha 仓库文档',
    provider: 'github',
    host: 'github.com',
    owner: 'octo',
    repo: 'alpha-notes',
    folder: 'docs',
    sourceUrl: 'https://github.com/octo/alpha-notes/tree/main/docs',
    ref: 'main',
    addedAt: 1700000000100,
    updatedAt: 1700000000200,
    lastSyncedAt: 1700000000300,
    lastCommit: 'deadbeef',
    counts: {
      docs: 4,
      folders: 2,
      tags: 2,
      categories: { research: 2, course: 1, literature: 0, book: 0, other: 1 },
    },
    folders: [
      { path: 'research', name: 'research', parent: null, docCount: 3, directDocs: 2 },
      { path: 'research/deep', name: 'deep', parent: 'research', docCount: 1, directDocs: 1 },
    ],
    rootDocs: 1,
  });
}

function repoBeta(): DocRepoView {
  return makeRepoView({
    name: 'beta',
    title: 'Beta Handbook',
    provider: 'gitea',
    host: 'gitea.example.test',
    owner: 'team',
    repo: 'handbook',
    folder: 'handbook/docs',
    sourceUrl: 'https://gitea.example.test/team/handbook/src/branch/main/handbook/docs',
    rootDocs: 2,
  });
}

async function postJson(
  t: TestApp,
  url: string,
  body: unknown,
): Promise<{ statusCode: number; body: string; headers: Record<string, unknown> }> {
  return t.app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify(body),
  });
}

describe('GET /api/v1/docs/repos', () => {
  it('returns {items: []} when no repository is imported (and does not fall through to /docs/*)', async () => {
    const { t, manager } = await setup();
    manager.repos = [];
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/docs/repos' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['x-request-id']).toEqual(expect.any(String));
    expect(json(response)).toEqual({ items: [] });
    expect(manager.calls.some((call) => call.method === 'list')).toBe(true);
  });

  it('lists full DocRepoView cards (folders, counts, sync metadata) in manager order', async () => {
    const alpha = repoAlpha();
    const beta = repoBeta();
    const manager = createFakeRepoManager({ repos: [alpha, beta] });
    const { t } = await setup(manager);

    const response = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs/repos',
      headers: { 'x-request-id': 'repos-list-1' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).toBe('repos-list-1');
    const body = json(response) as { items: DocRepoView[] };
    expect(body.items).toEqual([alpha, beta]);
    const first = body.items[0]!;
    expect(first.folders).toEqual(alpha.folders);
    expect(first.folders[1]).toMatchObject({ path: 'research/deep', parent: 'research' });
    expect(first.counts).toEqual(alpha.counts);
    expect(first.rootDocs).toBe(1);
    expect(first.lastSyncedAt).toBe(1700000000300);
    expect(first.lastCommit).toBe('deadbeef');
    expect(first.syncError).toBeNull();
    expect(body.items[1]?.provider).toBe('gitea');
    expect(body.items[1]?.folder).toBe('handbook/docs');

    const line = t.logs.lines().find((entry) => entry.requestId === 'repos-list-1');
    expect(line?.msg).toBe('request completed');
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/api/v1/docs/repos');
    expect(line?.status).toBe(200);
  });
});

describe('POST /api/v1/docs/repos/discover', () => {
  it('passes {url, ref} to the manager and returns the discover response', async () => {
    const manager = createFakeRepoManager({ discoverResult: DISCOVER_RESULT });
    const { t } = await setup(manager);
    const response = await postJson(t, '/api/v1/docs/repos/discover', {
      url: 'https://github.com/octo/notes',
      ref: 'main',
    });
    expect(response.statusCode).toBe(200);
    expect(json(response)).toEqual(DISCOVER_RESULT);
    const call = manager.calls.find((entry) => entry.method === 'discover');
    expect(call?.args).toEqual([{ url: 'https://github.com/octo/notes', ref: 'main' }]);
  });

  it('omits optional ref and returns empty candidates as-is', async () => {
    const empty: DocRepoDiscoverResponse = { ...DISCOVER_RESULT, ref: null, candidates: [] };
    const manager = createFakeRepoManager({ discoverResult: empty });
    const { t } = await setup(manager);
    const response = await postJson(t, '/api/v1/docs/repos/discover', {
      url: 'https://github.com/octo/notes',
    });
    expect(response.statusCode).toBe(200);
    expect(json(response)).toEqual(empty);
    expect(manager.calls.find((entry) => entry.method === 'discover')?.args).toEqual([
      { url: 'https://github.com/octo/notes' },
    ]);
  });

  it('rejects invalid bodies with 400 VALIDATION_ERROR before calling the manager', async () => {
    const { t, manager } = await setup();
    for (const body of [
      {},
      { url: '' },
      { url: 123 },
      { url: 'https://github.com/o/r', extra: 1 },
      { url: 'https://github.com/o/r', ref: '' },
    ]) {
      const response = await postJson(t, '/api/v1/docs/repos/discover', body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      expect(errorOf(response).code, JSON.stringify(body)).toBe('VALIDATION_ERROR');
    }
    const noBody = await t.app.inject({ method: 'POST', url: '/api/v1/docs/repos/discover' });
    expect(noBody.statusCode).toBe(400);
    expect(errorOf(noBody).code).toBe('VALIDATION_ERROR');
    expect(manager.calls).toEqual([]);

    const badJson = await t.app.inject({
      method: 'POST',
      url: '/api/v1/docs/repos/discover',
      headers: { 'content-type': 'application/json' },
      payload: '{not-json',
    });
    expect(badJson.statusCode).toBe(400);
    expect(errorOf(badJson).code).toBe('INVALID_JSON');
  });

  it('maps core AppErrors (e.g. REPO_INVALID_URL 400) through the unified error envelope', async () => {
    const manager = createFakeRepoManager();
    const { t } = await setup(manager);
    manager.discoverHandler = () =>
      Promise.reject(
        new AppError(400, 'REPO_INVALID_URL', '仓库 URL 非法，仅支持 GitHub / Gitea 仓库链接', {
          details: { reason: 'unsupported host' },
        }),
      );
    const response = await postJson(t, '/api/v1/docs/repos/discover', {
      url: 'https://example.com/not-a-repo',
    });
    expect(response.statusCode).toBe(400);
    const error = errorOf(response);
    expect(error.code).toBe('REPO_INVALID_URL');
    expect(error.message).toContain('仓库 URL 非法');
    expect(error.details).toEqual({ reason: 'unsupported host' });
    expect(error.requestId).toEqual(expect.any(String));
    expect(response.headers['x-request-id']).toBe(error.requestId);
    const line = t.logs.lines().find((entry) => entry.requestId === error.requestId);
    expect(line?.level).toBe(40);
    expect(line?.code).toBe('REPO_INVALID_URL');
    expect(line?.err).toBeUndefined();
  });
});

describe('POST /api/v1/docs/repos (add)', () => {
  it('returns 201 with the bare DocRepoView and passes the validated add input to the manager', async () => {
    const created = makeRepoView({
      name: 'notes',
      title: '团队笔记',
      description: '从 GitHub 导入',
      folder: 'docs',
      ref: 'main',
      sourceUrl: 'https://github.com/octo/notes/tree/main/docs',
      counts: {
        docs: 3,
        folders: 1,
        tags: 1,
        categories: { research: 0, course: 1, literature: 0, book: 0, other: 2 },
      },
      folders: [{ path: 'research', name: 'research', parent: null, docCount: 2, directDocs: 2 }],
      rootDocs: 1,
    });
    const manager = createFakeRepoManager();
    const { t } = await setup(manager);
    manager.addHandler = (input) => {
      expect(input).toEqual({
        url: 'https://github.com/octo/notes',
        folder: 'docs',
        ref: 'main',
        title: '团队笔记',
        description: '从 GitHub 导入',
      });
      return Promise.resolve(created);
    };

    const response = await postJson(t, '/api/v1/docs/repos', {
      url: 'https://github.com/octo/notes',
      folder: 'docs',
      ref: 'main',
      title: '团队笔记',
      description: '从 GitHub 导入',
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers['content-type']).toContain('application/json');
    expect(json(response)).toEqual(created);
    // Bare view: no `repo` wrapper and no `items` envelope.
    const body = json(response);
    expect(body.name).toBe('notes');
    expect(body.repo).toBe('notes');
    expect(body.items).toBeUndefined();
    expect(manager.calls.filter((call) => call.method === 'add')).toHaveLength(1);
  });

  it('passes a non-GitHub/Gitea host URL through to the manager (SSRF allow-list does not apply to doc repos)', async () => {
    const manager = createFakeRepoManager();
    const { t } = await setup(manager);
    manager.addHandler = (input) =>
      Promise.resolve(
        makeRepoView({ name: 'private', folder: input.folder ?? 'docs', sourceUrl: input.url }),
      );
    const response = await postJson(t, '/api/v1/docs/repos', {
      url: 'http://gitea.local:3000/team/private',
      folder: 'docs',
    });
    expect(response.statusCode).toBe(201);
    expect(manager.calls.find((call) => call.method === 'add')?.args).toEqual([
      { url: 'http://gitea.local:3000/team/private', folder: 'docs' },
    ]);
  });

  it('accepts the minimal body {url} (folder omitted → core auto-discovery decides)', async () => {
    const manager = createFakeRepoManager();
    const { t } = await setup(manager);
    manager.addHandler = (input) =>
      Promise.resolve(makeRepoView({ name: 'notes', folder: 'docs', sourceUrl: input.url }));
    const response = await postJson(t, '/api/v1/docs/repos', {
      url: 'https://github.com/octo/notes',
    });
    expect(response.statusCode).toBe(201);
    expect(manager.calls.find((call) => call.method === 'add')?.args).toEqual([
      { url: 'https://github.com/octo/notes' },
    ]);
  });

  it('rejects malformed add bodies with 400 VALIDATION_ERROR (manager not called)', async () => {
    const { t, manager } = await setup();
    const invalidBodies: unknown[] = [
      {},
      { folder: 'docs' },
      { url: '' },
      { url: 'https://github.com/octo/notes', folder: '' },
      { url: 'https://github.com/octo/notes', folder: 42 },
      { url: 'https://github.com/octo/notes', ref: '' },
      { url: 'https://github.com/octo/notes', title: 'x'.repeat(81) },
      { url: 'https://github.com/octo/notes', description: 'x'.repeat(501) },
      { url: 'https://github.com/octo/notes', extra: true },
    ];
    for (const body of invalidBodies) {
      const response = await postJson(t, '/api/v1/docs/repos', body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      expect(errorOf(response).code, JSON.stringify(body)).toBe('VALIDATION_ERROR');
    }
    const noBody = await t.app.inject({ method: 'POST', url: '/api/v1/docs/repos' });
    expect(noBody.statusCode).toBe(400);
    expect(manager.calls).toEqual([]);
  });

  it('maps REPO_FOLDER_REQUIRED 400 with details.candidates and REPO_ALREADY_EXISTS 409 / REPO_CLONE_FAILED 502', async () => {
    const manager = createFakeRepoManager();
    const { t } = await setup(manager);

    // Multiple/zero candidates: core asks the caller to choose a folder explicitly.
    manager.addHandler = () =>
      Promise.reject(
        new AppError(400, 'REPO_FOLDER_REQUIRED', '无法自动确定 docs 文件夹，请显式指定 folder', {
          details: { candidates: [CANDIDATE_TWO, CANDIDATE_OTHER] },
        }),
      );
    const ambiguous = await postJson(t, '/api/v1/docs/repos', {
      url: 'https://github.com/octo/monorepo',
    });
    expect(ambiguous.statusCode).toBe(400);
    const ambiguousError = errorOf(ambiguous);
    expect(ambiguousError.code).toBe('REPO_FOLDER_REQUIRED');
    expect(ambiguousError.details).toEqual({
      candidates: [CANDIDATE_TWO, CANDIDATE_OTHER],
    });
    const ambiguousLog = t.logs
      .lines()
      .find((entry) => entry.requestId === ambiguousError.requestId);
    expect(ambiguousLog?.level).toBe(40);
    expect(ambiguousLog?.err).toBeUndefined();

    // Duplicate (cloneUrl, folder, ref) or occupied target directory → 409.
    manager.addHandler = () =>
      Promise.reject(
        new ConflictError('该仓库与文档文件夹已存在', {
          code: 'REPO_ALREADY_EXISTS',
          details: { name: 'notes' },
        }),
      );
    const conflict = await postJson(t, '/api/v1/docs/repos', {
      url: 'https://github.com/octo/notes',
      folder: 'docs',
    });
    expect(conflict.statusCode).toBe(409);
    const conflictError = errorOf(conflict);
    expect(conflictError.code).toBe('REPO_ALREADY_EXISTS');
    expect(conflictError.details).toEqual({ name: 'notes' });

    // Clone failure → 502 with an actionable hint; 5xx logged with stack, body has none.
    manager.addHandler = () =>
      Promise.reject(
        new AppError(502, 'REPO_CLONE_FAILED', '仓库克隆失败', {
          details: { hint: '请检查网络连接、ref 是否存在，以及仓库是否为公开仓库' },
        }),
      );
    const cloneFailure = await postJson(t, '/api/v1/docs/repos', {
      url: 'https://github.com/octo/missing',
      folder: 'docs',
    });
    expect(cloneFailure.statusCode).toBe(502);
    const cloneError = errorOf(cloneFailure);
    expect(cloneError.code).toBe('REPO_CLONE_FAILED');
    expect(cloneError.details).toEqual({
      hint: '请检查网络连接、ref 是否存在，以及仓库是否为公开仓库',
    });
    expect(cloneFailure.body).not.toContain('stack');
    expect(cloneFailure.body).not.toContain('at ');
    const cloneLog = t.logs
      .lines()
      .find((entry) => entry.requestId === cloneError.requestId && entry.msg === 'request failed');
    expect(cloneLog?.level).toBe(50);
    expect(cloneLog?.status).toBe(502);
    expect(cloneLog?.code).toBe('REPO_CLONE_FAILED');
    expect(typeof (cloneLog?.err as { stack?: string } | undefined)?.stack).toBe('string');

    // Explicit folder not found / empty → 400 with details.folder.
    manager.addHandler = () =>
      Promise.reject(
        new AppError(400, 'REPO_FOLDER_NOT_FOUND', '指定的文档文件夹不存在或不包含 Markdown 文档', {
          details: { folder: 'missing-docs' },
        }),
      );
    const folderMissing = await postJson(t, '/api/v1/docs/repos', {
      url: 'https://github.com/octo/notes',
      folder: 'missing-docs',
    });
    expect(folderMissing.statusCode).toBe(400);
    expect(errorOf(folderMissing).code).toBe('REPO_FOLDER_NOT_FOUND');
    expect(errorOf(folderMissing).details).toEqual({ folder: 'missing-docs' });
  });
});

describe('GET /api/v1/docs/repos/:name', () => {
  it('returns the bare view for an imported repository and is not treated as a document id', async () => {
    const alpha = repoAlpha();
    const manager = createFakeRepoManager({ repos: [alpha] });
    const { t } = await setup(manager);
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/docs/repos/alpha' });
    expect(response.statusCode).toBe(200);
    expect(json(response)).toEqual(alpha);
    expect(json(response).html).toBeUndefined();
    expect(manager.calls).toContainEqual({ method: 'get', args: ['alpha'] });
  });

  it('returns 404 REPO_NOT_FOUND for an unknown repository (not DOC_NOT_FOUND)', async () => {
    const { t } = await setup();
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docs/repos/nope',
      headers: { 'x-request-id': 'repos-404' },
    });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('application/json');
    const error = errorOf(response);
    expect(error.code).toBe('REPO_NOT_FOUND');
    expect(error.requestId).toBe('repos-404');
    const line = t.logs.lines().find((entry) => entry.requestId === 'repos-404');
    expect(line?.level).toBe(40);
    expect(line?.status).toBe(404);
    expect(line?.err).toBeUndefined();
  });

  it('validates :name with docRepoNameSchema → 400 VALIDATION_ERROR for illegal names', async () => {
    const manager = createFakeRepoManager();
    const { t } = await setup(manager);
    for (const name of ['bad%20name', '-leading-dash', 'x'.repeat(41), 'bad%2Fslash']) {
      const response = await t.app.inject({ method: 'GET', url: `/api/v1/docs/repos/${name}` });
      expect(response.statusCode, name).toBe(400);
      expect(errorOf(response).code, name).toBe('VALIDATION_ERROR');
    }
    expect(manager.calls.filter((call) => call.method === 'get')).toEqual([]);
  });
});

describe('POST /api/v1/docs/repos/:name/sync', () => {
  it('syncs one repository with optional {} body and returns {repo, reindex}', async () => {
    const alpha = repoAlpha();
    const synced = {
      ...alpha,
      lastSyncedAt: 1700000005000,
      lastCommit: 'cafebabe',
      syncError: null,
    };
    const manager = createFakeRepoManager({ repos: [alpha] });
    const { t } = await setup(manager);
    manager.syncHandler = (name) => {
      expect(name).toBe('alpha');
      return Promise.resolve({ repo: synced, reindex: REINDEX_RESULT });
    };

    const withBody = await postJson(t, '/api/v1/docs/repos/alpha/sync', {});
    expect(withBody.statusCode).toBe(200);
    expect(withBody.headers['x-request-id']).toEqual(expect.any(String));
    expect(json(withBody)).toEqual({ repo: synced, reindex: REINDEX_RESULT });
    expect(manager.calls.filter((call) => call.method === 'sync')).toEqual([
      { method: 'sync', args: ['alpha'] },
    ]);

    // Absent body is accepted as {}.
    const noBody = await t.app.inject({ method: 'POST', url: '/api/v1/docs/repos/alpha/sync' });
    expect(noBody.statusCode).toBe(200);
    expect(manager.calls.filter((call) => call.method === 'sync')).toHaveLength(2);

    // Unknown body keys are rejected before the manager is invoked.
    const before = manager.calls.filter((call) => call.method === 'sync').length;
    const invalid = await postJson(t, '/api/v1/docs/repos/alpha/sync', { force: true });
    expect(invalid.statusCode).toBe(400);
    expect(errorOf(invalid).code).toBe('VALIDATION_ERROR');
    expect(manager.calls.filter((call) => call.method === 'sync')).toHaveLength(before);
  });

  it('maps sync failures: 404 REPO_NOT_FOUND, 409 REPO_DIR_MISSING, 502 REPO_SYNC_FAILED, 500 REPO_INDEX_FAILED', async () => {
    const alpha = repoAlpha();
    const manager = createFakeRepoManager({ repos: [alpha] });
    const { t } = await setup(manager);

    // Unknown repo: fake manager rejects like core with 404 REPO_NOT_FOUND.
    const missing = await t.app.inject({ method: 'POST', url: '/api/v1/docs/repos/nope/sync' });
    expect(missing.statusCode).toBe(404);
    expect(errorOf(missing).code).toBe('REPO_NOT_FOUND');

    manager.syncHandler = () =>
      Promise.reject(
        new AppError(409, 'REPO_DIR_MISSING', '仓库本地目录缺失，无法同步', {
          details: { hint: '请移除后重新添加该仓库' },
        }),
      );
    const dirMissing = await t.app.inject({ method: 'POST', url: '/api/v1/docs/repos/alpha/sync' });
    expect(dirMissing.statusCode).toBe(409);
    const dirError = errorOf(dirMissing);
    expect(dirError.code).toBe('REPO_DIR_MISSING');
    expect(dirError.details).toEqual({ hint: '请移除后重新添加该仓库' });
    const dirLog = t.logs.lines().find((entry) => entry.requestId === dirError.requestId);
    expect(dirLog?.level).toBe(40);
    expect(dirLog?.err).toBeUndefined();

    manager.syncHandler = () =>
      Promise.reject(
        new AppError(502, 'REPO_SYNC_FAILED', '仓库同步失败', {
          details: { hint: '请检查网络连接与 ref 是否存在' },
        }),
      );
    const syncFailed = await t.app.inject({ method: 'POST', url: '/api/v1/docs/repos/alpha/sync' });
    expect(syncFailed.statusCode).toBe(502);
    const syncError = errorOf(syncFailed);
    expect(syncError.code).toBe('REPO_SYNC_FAILED');
    expect(syncError.details).toEqual({ hint: '请检查网络连接与 ref 是否存在' });
    expect(syncFailed.body).not.toContain('stack');
    const syncLog = t.logs
      .lines()
      .find((entry) => entry.requestId === syncError.requestId && entry.msg === 'request failed');
    expect(syncLog?.level).toBe(50);
    expect(syncLog?.status).toBe(502);
    expect(syncLog?.code).toBe('REPO_SYNC_FAILED');
    expect(typeof (syncLog?.err as { stack?: string } | undefined)?.stack).toBe('string');

    manager.syncHandler = () =>
      Promise.reject(
        new AppError(500, 'REPO_INDEX_FAILED', '仓库已更新但重新索引失败', {
          details: { hint: '请检查文档内容后重试 sync 或全量 reindex' },
        }),
      );
    const indexFailed = await t.app.inject({
      method: 'POST',
      url: '/api/v1/docs/repos/alpha/sync',
    });
    expect(indexFailed.statusCode).toBe(500);
    const indexError = errorOf(indexFailed);
    expect(indexError.code).toBe('REPO_INDEX_FAILED');
    expect(indexError.details).toEqual({ hint: '请检查文档内容后重试 sync 或全量 reindex' });
    expect(indexFailed.body).not.toContain('stack');
  });

  it('validates :name before calling the manager', async () => {
    const manager = createFakeRepoManager({ repos: [repoAlpha()] });
    const { t } = await setup(manager);
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/v1/docs/repos/bad%20name/sync',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(response.statusCode).toBe(400);
    expect(errorOf(response).code).toBe('VALIDATION_ERROR');
    expect(manager.calls.filter((call) => call.method === 'sync')).toEqual([]);
  });
});

describe('DELETE /api/v1/docs/repos/:name', () => {
  it('returns {name, deleted:true, removedDocs}, removes the repository and is idempotently 404 afterwards', async () => {
    const alpha = repoAlpha();
    const beta = repoBeta();
    const manager = createFakeRepoManager({ repos: [alpha, beta] });
    const { t } = await setup(manager);
    manager.removeHandler = (name) => {
      const index = manager.repos.findIndex((view) => view.name === name);
      if (index < 0) {
        return Promise.reject(
          new NotFoundError('文档仓库不存在', { code: 'REPO_NOT_FOUND', details: { name } }),
        );
      }
      manager.repos.splice(index, 1);
      return Promise.resolve({ name, deleted: true as const, removedDocs: 3 });
    };

    const deleted = await t.app.inject({ method: 'DELETE', url: '/api/v1/docs/repos/alpha' });
    expect(deleted.statusCode).toBe(200);
    expect(json(deleted)).toEqual({ name: 'alpha', deleted: true, removedDocs: 3 });
    expect(manager.calls).toContainEqual({ method: 'remove', args: ['alpha'] });

    const list = await t.app.inject({ method: 'GET', url: '/api/v1/docs/repos' });
    expect((json(list) as { items: DocRepoView[] }).items.map((item) => item.name)).toEqual([
      'beta',
    ]);

    const again = await t.app.inject({ method: 'DELETE', url: '/api/v1/docs/repos/alpha' });
    expect(again.statusCode).toBe(404);
    const error = errorOf(again);
    expect(error.code).toBe('REPO_NOT_FOUND');
    expect(error.details).toEqual({ name: 'alpha' });
  });

  it('returns 404 REPO_NOT_FOUND for an unknown name and 400 for an illegal name', async () => {
    const { t, manager } = await setup();
    const unknown = await t.app.inject({ method: 'DELETE', url: '/api/v1/docs/repos/nope' });
    expect(unknown.statusCode).toBe(404);
    expect(errorOf(unknown).code).toBe('REPO_NOT_FOUND');
    expect(manager.calls).toContainEqual({ method: 'remove', args: ['nope'] });

    const invalid = await t.app.inject({ method: 'DELETE', url: '/api/v1/docs/repos/bad%20name' });
    expect(invalid.statusCode).toBe(400);
    expect(errorOf(invalid).code).toBe('VALIDATION_ERROR');
    expect(manager.calls.filter((call) => call.method === 'remove')).toEqual([
      { method: 'remove', args: ['nope'] },
    ]);
  });
});
