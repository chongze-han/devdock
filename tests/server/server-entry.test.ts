import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveConfig } from '@server/core/config/index.js';
import {
  createWorkspace,
  errorOf,
  makeConfig,
  rawHttpRequest,
  seedWorkspaceRepo,
  startUpstream,
} from './helpers.js';
import {
  REPO_ROOT,
  SERVER_SRC,
  TSX_BIN,
  cleanEnv,
  getFreePort,
  spawnProcess,
  stopChild,
  waitForCondition,
  waitForExit,
  waitForHealth,
} from './process-helpers.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) {
      try {
        await cleanup();
      } catch {
        // best-effort teardown
      }
    }
  }
});

function parseJsonLines(text: string): Array<Record<string, unknown>> {
  return text
    .split('\n')
    .filter((line) => line.trim().startsWith('{'))
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        return {};
      }
    });
}

describe('server entry point (tsx source mode)', () => {
  it('boots with real indexer/search/proxy/gateway, serves docs + search + gateway, writes the pino log file, survives a port-conflict second instance and shuts down cleanly on SIGTERM', async () => {
    const ws = createWorkspace('sciwork-entry-');
    cleanups.push(() => ws.cleanup());

    // v0.4: only repositories registered in doc_repos are document sources.
    // Seed the `sample` repo row (checkout `<dataDir>/repos/sample`, folder
    // `docs`, i.e. the workspace's docsDir) so the real indexer picks up the
    // Markdown file below on startup, without needing a git clone.
    writeFileSync(
      join(ws.docsDir, 'hello.md'),
      [
        '---',
        'title: Hello Sciwork',
        'tags: [demo, 中文]',
        'category: research',
        'description: 入口测试文档',
        '---',
        '',
        '# Hello Sciwork',
        '',
        '这是 sciwork 的入口集成测试 searchterm。',
        '更多内容用于全文搜索验证。',
        '',
      ].join('\n'),
    );

    const port = await getFreePort();
    const gatewayPort = await getFreePort();
    const config = makeConfig(ws, { port, gatewayPort });
    seedWorkspaceRepo(ws);
    const configPath = join(ws.dir, 'config.yaml');
    saveConfig(config, configPath);
    const logFile = join(ws.dir, 'nested', 'logs', 'server.log');

    const server = spawnProcess(
      TSX_BIN,
      [SERVER_SRC],
      cleanEnv({ SCIWORK_CONFIG: configPath, SCIWORK_LOG_FILE: logFile }),
      REPO_ROOT,
    );
    cleanups.push(async () => {
      if (server.exitInfo() === undefined) {
        server.kill('SIGKILL');
        await server.exit;
      }
    });

    const control = `http://127.0.0.1:${port}`;
    const gateway = `http://127.0.0.1:${gatewayPort}`;

    const health = await waitForHealth(`${control}/api/v1/health`, server);
    expect(health.status).toBe('ok');
    expect(health.name).toBe('sciwork');
    expect(health.version).toBe('0.10.0');
    expect(typeof health.uptimeSeconds).toBe('number');

    // The log file (pino JSON, parent dirs auto-created) records startup, the
    // initial reindex and the structured request log for the health poll.
    await waitForCondition(
      () => existsSync(logFile) && readFileSync(logFile, 'utf8').includes('sciwork server started'),
      8000,
      'server started log line',
    );
    const logText = readFileSync(logFile, 'utf8');
    const logLines = parseJsonLines(logText);
    const startedLine = logLines.find((line) => line.msg === 'sciwork server started');
    expect(startedLine).toBeDefined();
    expect(String(startedLine?.controlUrl)).toBe(control);
    expect(String(startedLine?.gatewayUrl)).toBe(gateway);
    // v0.7: startup log exposes the root portal + built-in workbench URLs.
    expect(String(startedLine?.portalUrl)).toBe(`${gateway}/`);
    expect(String(startedLine?.workbenchUrl)).toBe(`${gateway}/sciwork/`);
    expect(startedLine?.workbenchPath).toBe('/sciwork');
    expect(
      logLines.some((line) => line.msg === 'initial reindex completed' && line.indexed === 1),
    ).toBe(true);
    const healthLine = logLines.find(
      (line) =>
        line.msg === 'request completed' && line.path === '/api/v1/health' && line.status === 200,
    );
    expect(healthLine?.requestId).toEqual(expect.any(String));
    expect(healthLine?.method).toBe('GET');
    expect(typeof healthLine?.durationMs).toBe('number');

    // v0.7 gateway built-ins (real control + real web dist):
    //  - `/` renders the server-side service portal (no route configured yet);
    //  - `/sciwork/` proxies the Web workbench shell with an injected base;
    //  - `/sciwork/api/v1/health` works without a token, other APIs are blocked
    //    by the gateway because this config has no apiToken.
    const portalResponse = await rawHttpRequest(gateway, { path: '/' });
    expect(portalResponse.status).toBe(200);
    expect(portalResponse.headers['content-type']).toContain('text/html');
    expect(portalResponse.text).toContain('服务导航');
    expect(portalResponse.text).toContain('href="/sciwork/"');
    expect(portalResponse.text).toContain('还没有手动添加的代理服务');
    expect(portalResponse.headers['cache-control']).toBe('no-store');

    const workbenchShell = await rawHttpRequest(gateway, { path: '/sciwork/' });
    expect(workbenchShell.status).toBe(200);
    expect(workbenchShell.headers['content-type']).toContain('text/html');
    expect(workbenchShell.text).toContain('<base href="/sciwork/">');
    expect(workbenchShell.text).toContain('id="root"');

    const workbenchHealth = await rawHttpRequest(gateway, { path: '/sciwork/api/v1/health' });
    expect(workbenchHealth.status).toBe(200);
    expect(JSON.parse(workbenchHealth.text)).toMatchObject({ status: 'ok', name: 'sciwork' });
    const workbenchBlocked = await rawHttpRequest(gateway, { path: '/sciwork/api/v1/docs' });
    expect(workbenchBlocked.status).toBe(403);
    expect(errorOf(workbenchBlocked).code).toBe('WORKBENCH_TOKEN_REQUIRED');

    // Real indexer + docs API.
    const listResponse = await fetch(`${control}/api/v1/docs`);
    expect(listResponse.status).toBe(200);
    const list = (await listResponse.json()) as {
      total: number;
      items: Array<{ id: string; title: string; tags: string[] }>;
    };
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ id: 'sample/hello.md', title: 'Hello Sciwork' });
    expect(list.items[0]?.tags).toEqual(expect.arrayContaining(['demo', '中文']));

    // Real repository API (core DocRepoManager) over the seeded doc_repos row:
    // list/get report the imported repo, its folder and counts.
    const reposResponse = await fetch(`${control}/api/v1/docs/repos`);
    expect(reposResponse.status).toBe(200);
    const reposBody = (await reposResponse.json()) as {
      items: Array<{
        name: string;
        title: string;
        folder: string;
        provider: string;
        counts: { docs: number };
        folders: unknown[];
        rootDocs: number;
      }>;
    };
    expect(reposBody.items).toHaveLength(1);
    expect(reposBody.items[0]).toMatchObject({
      name: 'sample',
      title: 'Sample Docs',
      folder: 'docs',
      provider: 'github',
    });
    expect(reposBody.items[0]?.counts.docs).toBe(1);
    expect(Array.isArray(reposBody.items[0]?.folders)).toBe(true);

    const repoDetailResponse = await fetch(`${control}/api/v1/docs/repos/sample`);
    expect(repoDetailResponse.status).toBe(200);
    expect(((await repoDetailResponse.json()) as { name: string }).name).toBe('sample');

    // repo/folder filters: folder='' is the docs root, unknown folder is empty.
    const rootDocs = (await (await fetch(`${control}/api/v1/docs?repo=sample&folder=`)).json()) as {
      total: number;
      items: Array<{ id: string }>;
    };
    expect(rootDocs.total).toBe(1);
    expect(rootDocs.items[0]?.id).toBe('sample/hello.md');
    const missingFolder = (await (
      await fetch(`${control}/api/v1/docs?repo=sample&folder=missing`)
    ).json()) as { total: number };
    expect(missingFolder.total).toBe(0);

    const detailResponse = await fetch(`${control}/api/v1/docs/sample/hello.md`);
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as { html: string; toc: unknown[] };
    expect(detail.html).toContain('<h1');
    expect(detail.html).toContain('searchterm');
    expect(Array.isArray(detail.toc)).toBe(true);

    // Real search engine (FTS5 trigram path for a >=3 char token).
    const searchResponse = await fetch(`${control}/api/v1/search?q=sciwork`);
    expect(searchResponse.status).toBe(200);
    const search = (await searchResponse.json()) as {
      mode: string;
      total: number;
      items: Array<{ id: string }>;
    };
    expect(search.total).toBeGreaterThanOrEqual(1);
    expect(search.items[0]?.id).toBe('sample/hello.md');

    // Search repo filter: matching repo has the hit, another repo has none.
    const scopedSearch = (await (
      await fetch(`${control}/api/v1/search?q=sciwork&repo=sample`)
    ).json()) as { total: number; items: Array<{ id: string }> };
    expect(scopedSearch.total).toBeGreaterThanOrEqual(1);
    expect(scopedSearch.items[0]?.id).toBe('sample/hello.md');
    const otherRepoSearch = (await (
      await fetch(`${control}/api/v1/search?q=sciwork&repo=other`)
    ).json()) as { total: number };
    expect(otherRepoSearch.total).toBe(0);

    // Reindex via the API (body {}).
    const reindexResponse = await fetch(`${control}/api/v1/docs/reindex`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(reindexResponse.status).toBe(200);
    const reindex = (await reindexResponse.json()) as {
      indexed: number;
      unchanged: number;
      total: number;
      errors: unknown[];
    };
    expect(reindex.total).toBe(1);
    expect(reindex.errors).toEqual([]);
    expect(reindex.indexed + reindex.unchanged).toBe(1);

    // Real gateway: register a local upstream through the control API, then
    // proxy a request through the separately listening gateway port.
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ method: req.method, path: req.url }));
    });
    cleanups.push(upstream.close);
    const createRoute = await fetch(`${control}/api/v1/proxy/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'echo', prefix: '/', upstreams: [upstream.url] }),
    });
    expect(createRoute.status).toBe(201);
    const routeView = (await createRoute.json()) as { id: string; name: string };
    expect(routeView.name).toBe('echo');

    const proxied = await rawHttpRequest(gateway, {
      path: '/hello?x=1',
      headers: { 'content-type': 'application/json', 'x-request-id': 'entry-gw-1' },
    });
    expect(proxied.status).toBe(200);
    expect(JSON.parse(proxied.text)).toMatchObject({ method: 'GET', path: '/hello?x=1' });
    expect(proxied.headers['x-request-id']).toBe('entry-gw-1');

    // A second server on the same ports must fail with a non-zero exit code
    // (startup error), without taking the first instance down.
    const second = spawnProcess(
      TSX_BIN,
      [SERVER_SRC],
      cleanEnv({ SCIWORK_CONFIG: configPath, SCIWORK_LOG_FILE: join(ws.dir, 'second.log') }),
      REPO_ROOT,
    );
    cleanups.push(async () => {
      if (second.exitInfo() === undefined) {
        second.kill('SIGKILL');
        await second.exit;
      }
    });
    const secondExit = await waitForExit(second, 120_000);
    expect(secondExit.code).not.toBe(0);
    expect(secondExit.code).not.toBeNull();
    expect(second.getStderr()).toContain('启动失败');
    const firstStillHealthy = await fetch(`${control}/api/v1/health`);
    expect(firstStillHealthy.status).toBe(200);

    // Graceful SIGTERM: closes listeners/watcher/registry/DB and exits 0.
    const exit = await stopChild(server, 'SIGTERM', 30_000);
    expect(exit.code).toBe(0);
    await waitForCondition(
      () => readFileSync(logFile, 'utf8').includes('sciwork server stopped'),
      8000,
      'server stopped log line',
    );
    const shutdownLines = parseJsonLines(readFileSync(logFile, 'utf8'));
    expect(
      shutdownLines.some(
        (line) => line.msg === 'received shutdown signal' && line.signal === 'SIGTERM',
      ),
    ).toBe(true);

    // Both listeners are really closed.
    await expect(fetch(`${control}/api/v1/health`)).rejects.toThrow();
    await expect(fetch(`${gateway}/after`)).rejects.toThrow();
  }, 300_000);

  it('exits non-zero on invalid env, missing config and invalid env overrides, without leaking the token value', async () => {
    const ws = createWorkspace('sciwork-entry-bad-');
    cleanups.push(() => ws.cleanup());
    const config = makeConfig(ws, {
      port: await getFreePort(),
      gatewayPort: await getFreePort(),
    });
    const configPath = join(ws.dir, 'config.yaml');
    saveConfig(config, configPath);

    // 1) Invalid port + too-short token: ConfigError; stderr names the
    //    variable but never prints the token value.
    const badEnv = spawnProcess(
      TSX_BIN,
      [SERVER_SRC],
      cleanEnv({
        SCIWORK_CONFIG: configPath,
        SCIWORK_PORT: 'not-a-port',
        SCIWORK_API_TOKEN: 'tiny',
      }),
      REPO_ROOT,
    );
    const badEnvExit = await waitForExit(badEnv, 90_000);
    expect(badEnvExit.code).not.toBe(0);
    expect(badEnvExit.code).not.toBeNull();
    expect(badEnv.getStderr()).toContain('启动失败');
    expect(badEnv.getStderr()).toContain('环境变量');
    expect(badEnv.getStderr()).toContain('SCIWORK_PORT');
    expect(badEnv.getStderr()).not.toContain('tiny');

    // 2) Missing config file -> ConfigError, non-zero exit.
    const missing = spawnProcess(
      TSX_BIN,
      [SERVER_SRC],
      cleanEnv({ SCIWORK_CONFIG: join(ws.dir, 'does-not-exist.yaml') }),
      REPO_ROOT,
    );
    const missingExit = await waitForExit(missing, 90_000);
    expect(missingExit.code).not.toBe(0);
    expect(missing.getStderr()).toContain('启动失败');

    // 3) Env override binds a non-loopback host without an apiToken: the shared
    //    config schema must reject the combination at startup.
    const badHost = spawnProcess(
      TSX_BIN,
      [SERVER_SRC],
      cleanEnv({ SCIWORK_CONFIG: configPath, SCIWORK_HOST: '0.0.0.0' }),
      REPO_ROOT,
    );
    const badHostExit = await waitForExit(badHost, 90_000);
    expect(badHostExit.code).not.toBe(0);
    expect(badHost.getStderr()).toContain('启动失败');
    expect(badHost.getStderr()).not.toContain('0.0.0.0');
  }, 300_000);
});
