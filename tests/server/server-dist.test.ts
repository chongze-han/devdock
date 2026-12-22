import { existsSync, writeFileSync } from 'node:fs';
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
  SERVER_DIST,
  cleanEnv,
  getFreePort,
  spawnProcess,
  stopChild,
  waitForCondition,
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

/**
 * These tests exercise the bundled artifact (`node dist/server/index.js`).
 * They only run when `pnpm build` has produced dist/server/index.js; the
 * tsx-source entry tests in server-entry.test.ts always run. Run
 * `pnpm build && pnpm test` to cover both source and bundle.
 */
describe.skipIf(!existsSync(SERVER_DIST))('built dist/server/index.js entry', () => {
  it('starts with node, serves control API + gateway, logs pino JSON to stdout and exits 0 on SIGTERM', async () => {
    const ws = createWorkspace('sciwork-dist-');
    cleanups.push(() => ws.cleanup());
    writeFileSync(
      join(ws.docsDir, 'bundled.md'),
      [
        '---',
        'title: Bundled Entry',
        'tags: [dist]',
        'category: course',
        '---',
        '',
        '# Bundled Entry',
        '',
        'bundled server body for search',
        '',
      ].join('\n'),
    );

    const port = await getFreePort();
    const gatewayPort = await getFreePort();
    const configPath = join(ws.dir, 'config.yaml');
    saveConfig(makeConfig(ws, { port, gatewayPort }), configPath);
    // Register the seeded `sample` repo so the real indexer has a source root.
    seedWorkspaceRepo(ws);

    const server = spawnProcess(
      process.execPath,
      [SERVER_DIST],
      cleanEnv({ SCIWORK_CONFIG: configPath }),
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

    // No SCIWORK_LOG_FILE -> pino JSON goes to stdout.
    await waitForCondition(
      () => server.getStdout().includes('sciwork server started'),
      8000,
      'dist started log line on stdout',
    );
    const stdoutLines = parseJsonLines(server.getStdout());
    const started = stdoutLines.find((line) => line.msg === 'sciwork server started');
    expect(started?.service).toBe('sciwork-server');
    expect(String(started?.controlUrl)).toBe(control);
    expect(String(started?.portalUrl)).toBe(`${gateway}/`);
    expect(String(started?.workbenchUrl)).toBe(`${gateway}/sciwork/`);
    expect(
      stdoutLines.some((line) => line.msg === 'initial reindex completed' && line.indexed === 1),
    ).toBe(true);

    // v0.7 gateway built-ins in the bundled entry: portal at /, workbench proxy
    // at /sciwork (with injected base), health exempt, other APIs blocked (no apiToken).
    const portal = await rawHttpRequest(gateway, { path: '/' });
    expect(portal.status).toBe(200);
    expect(portal.headers['content-type']).toContain('text/html');
    expect(portal.text).toContain('服务导航');
    expect(portal.text).toContain('href="/sciwork/"');
    const wbShell = await rawHttpRequest(gateway, { path: '/sciwork/' });
    expect(wbShell.status).toBe(200);
    expect(wbShell.text).toContain('<base href="/sciwork/">');
    const wbHealth = await rawHttpRequest(gateway, { path: '/sciwork/api/v1/health' });
    expect(wbHealth.status).toBe(200);
    const wbBlocked = await rawHttpRequest(gateway, { path: '/sciwork/api/v1/docs' });
    expect(wbBlocked.status).toBe(403);
    expect(errorOf(wbBlocked).code).toBe('WORKBENCH_TOKEN_REQUIRED');

    // Bundled core works: docs list, detail, search.
    const list = (await (await fetch(`${control}/api/v1/docs`)).json()) as {
      total: number;
      items: Array<{ id: string }>;
    };
    expect(list.total).toBe(1);
    expect(list.items[0]?.id).toBe('sample/bundled.md');

    // Bundled DocRepoManager + doc_repos table: repo cards report the seeded repo.
    const repoList = (await (await fetch(`${control}/api/v1/docs/repos`)).json()) as {
      items: Array<{ name: string; title: string; folder: string; counts: { docs: number } }>;
    };
    expect(repoList.items).toHaveLength(1);
    expect(repoList.items[0]).toMatchObject({ name: 'sample', folder: 'docs' });
    expect(repoList.items[0]?.counts.docs).toBe(1);

    const detail = await fetch(`${control}/api/v1/docs/sample/bundled.md`);
    expect(detail.status).toBe(200);
    expect(((await detail.json()) as { html: string }).html).toContain('Bundled Entry');
    const search = (await (await fetch(`${control}/api/v1/search?q=bundled`)).json()) as {
      total: number;
      items: Array<{ id: string }>;
    };
    expect(search.total).toBeGreaterThanOrEqual(1);
    expect(search.items[0]?.id).toBe('sample/bundled.md');

    // Bundled gateway + core proxy registry.
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ path: req.url }));
    });
    cleanups.push(upstream.close);
    const created = await fetch(`${control}/api/v1/proxy/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'dist-echo', prefix: '/', upstreams: [upstream.url] }),
    });
    expect(created.status).toBe(201);
    const proxied = await rawHttpRequest(gateway, { path: '/bundled?via=gateway' });
    expect(proxied.status).toBe(200);
    expect(JSON.parse(proxied.text)).toEqual({ path: '/bundled?via=gateway' });

    // Graceful shutdown.
    const exit = await stopChild(server, 'SIGTERM', 30_000);
    expect(exit.code).toBe(0);
    await waitForCondition(
      () => server.getStdout().includes('sciwork server stopped'),
      10_000,
      'dist stopped log line',
    );
    await expect(fetch(`${control}/api/v1/health`)).rejects.toThrow();
    await expect(fetch(`${gateway}/after`)).rejects.toThrow();
  }, 300_000);

  it('exits non-zero for invalid env in the bundled entry', async () => {
    const ws = createWorkspace('sciwork-dist-bad-');
    cleanups.push(() => ws.cleanup());
    const configPath = join(ws.dir, 'config.yaml');
    saveConfig(
      makeConfig(ws, { port: await getFreePort(), gatewayPort: await getFreePort() }),
      configPath,
    );
    const bad = spawnProcess(
      process.execPath,
      [SERVER_DIST],
      cleanEnv({ SCIWORK_CONFIG: configPath, SCIWORK_PORT: 'nope' }),
      REPO_ROOT,
    );
    const started = Date.now();
    for (;;) {
      const info = bad.exitInfo();
      if (info !== undefined) {
        expect(info.code).not.toBe(0);
        expect(info.code).not.toBeNull();
        break;
      }
      if (Date.now() - started > 90_000) {
        bad.kill('SIGKILL');
        await bad.exit;
        throw new Error(`dist entry did not exit on invalid env\nstderr:\n${bad.getStderr()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(bad.getStderr()).toContain('启动失败');
    expect(bad.getStderr()).toContain('环境变量');
    // Env validation fails before the logger exists, so the reason is on stderr.
    expect(
      parseJsonLines(bad.getStdout()).some((line) => line.msg === 'sciwork server started'),
    ).toBe(false);
  }, 180_000);
});
