import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  defaultProxyHealthCheck,
  proxyRouteCreateSchema,
  type ProxyRouteCreate,
} from '@shared/index.js';
import { openDatabase, type DatabaseHandle } from '@server/core/db/index.js';
import { ConflictError, NotFoundError } from '@server/core/errors/index.js';
import { ProxyRouteRepository } from '@server/core/proxy/index.js';

const dirs: string[] = [];
const handles: DatabaseHandle[] = [];

function makeRepo(): { repo: ProxyRouteRepository; handle: DatabaseHandle } {
  const dir = mkdtempSync(join(tmpdir(), 'devdock-proxy-repo-'));
  dirs.push(dir);
  const handle = openDatabase(join(dir, 'test.db'));
  handles.push(handle);
  return { repo: new ProxyRouteRepository(handle.db), handle };
}

function makeInput(overrides: Record<string, unknown> = {}): ProxyRouteCreate {
  return proxyRouteCreateSchema.parse({
    name: 'gitea',
    upstreams: ['http://127.0.0.1:3000/'],
    ...overrides,
  });
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

afterEach(() => {
  for (const handle of handles.splice(0)) {
    handle.close();
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ProxyRouteRepository', () => {
  it('creates routes with defaults, a UUID and timestamps', () => {
    const { repo } = makeRepo();
    const route = repo.create(makeInput(), 1_700_000_000_000);
    expect(route.id).toMatch(UUID_PATTERN);
    expect(route.name).toBe('gitea');
    expect(route.host).toBeNull();
    expect(route.prefix).toBe('/');
    expect(route.upstreams).toEqual(['http://127.0.0.1:3000']);
    expect(route.stripPrefix).toBe(false);
    expect(route.headers).toEqual({});
    expect(route.healthCheck).toEqual(defaultProxyHealthCheck);
    expect(route.enabled).toBe(true);
    expect(route.createdAt).toBe(1_700_000_000_000);
    expect(route.updatedAt).toBe(1_700_000_000_000);

    expect(repo.get(route.id)).toEqual(route);
    expect(repo.getByName('gitea')).toEqual(route);
    expect(repo.list()).toEqual([route]);
  });

  it('normalizes host, prefix, headers and custom health checks', () => {
    const { repo } = makeRepo();
    const route = repo.create(
      makeInput({
        name: 'Gitea-API',
        host: 'Gitea.Localhost',
        prefix: '/api/',
        upstreams: ['http://127.0.0.1:3000/', 'http://127.0.0.1:3001/'],
        stripPrefix: true,
        headers: { 'X-Custom-Header': 'value', 'X-Trace': 'on' },
        healthCheck: {
          enabled: true,
          path: '/healthz',
          intervalMs: 5000,
          timeoutMs: 500,
          failThreshold: 2,
          recoverThreshold: 3,
          removeUnhealthy: false,
        },
        enabled: false,
      }),
      1000,
    );
    expect(route).toMatchObject({
      name: 'Gitea-API',
      host: 'gitea.localhost',
      prefix: '/api',
      upstreams: ['http://127.0.0.1:3000', 'http://127.0.0.1:3001'],
      stripPrefix: true,
      headers: { 'x-custom-header': 'value', 'x-trace': 'on' },
      enabled: false,
    });
    expect(route.healthCheck).toMatchObject({
      path: '/healthz',
      intervalMs: 5000,
      timeoutMs: 500,
      failThreshold: 2,
      recoverThreshold: 3,
      removeUnhealthy: false,
    });
    expect(repo.get(route.id)?.headers['x-trace']).toBe('on');
  });

  it('stores empty or null hosts as host-less routes', () => {
    const { repo } = makeRepo();
    const fromEmpty = repo.create(makeInput({ name: 'empty-host', host: '' }), 10);
    const fromNull = repo.create(makeInput({ name: 'null-host', host: null }), 20);
    const omitted = repo.create(makeInput({ name: 'omitted-host' }), 30);
    expect(fromEmpty.host).toBeNull();
    expect(fromNull.host).toBeNull();
    expect(omitted.host).toBeNull();
  });

  it('rejects duplicate names with ConflictError on create and update', () => {
    const { repo } = makeRepo();
    const first = repo.create(makeInput({ name: 'docs' }), 100);
    expect(() => repo.create(makeInput({ name: 'docs' }), 200)).toThrowError(ConflictError);
    try {
      repo.create(makeInput({ name: 'docs' }), 200);
    } catch (error) {
      const conflict = error as ConflictError;
      expect(conflict.status).toBe(409);
      expect(conflict.code).toBe('CONFLICT');
      expect(conflict.details).toMatchObject({ name: 'docs', existingId: first.id });
    }
    expect(repo.list()).toHaveLength(1);

    const second = repo.create(makeInput({ name: 'blog' }), 300);
    try {
      repo.update(second.id, makeInput({ name: 'docs' }), 400);
      throw new Error('expected ConflictError');
    } catch (error) {
      expect(error).toBeInstanceOf(ConflictError);
      expect((error as ConflictError).details).toMatchObject({ existingId: first.id });
    }
    // The failed update leaves the existing route untouched.
    expect(repo.get(second.id)?.name).toBe('blog');
    expect(repo.get(first.id)?.name).toBe('docs');
  });

  it('updates a route, preserving createdAt and bumping updatedAt', () => {
    const { repo } = makeRepo();
    const created = repo.create(makeInput({ name: 'docs' }), 1000);
    const updated = repo.update(
      created.id,
      makeInput({
        name: 'docs-v2',
        host: 'docs.localhost',
        prefix: '/docs',
        upstreams: ['http://127.0.0.1:4100/', 'http://127.0.0.1:4101/'],
        stripPrefix: true,
        headers: { 'X-From': 'repo-test' },
        enabled: false,
        healthCheck: {
          enabled: true,
          path: '/ready',
          intervalMs: 2000,
          timeoutMs: 300,
          failThreshold: 1,
          recoverThreshold: 1,
          removeUnhealthy: true,
        },
      }),
      2000,
    );
    expect(updated.id).toBe(created.id);
    expect(updated.createdAt).toBe(1000);
    expect(updated.updatedAt).toBe(2000);
    expect(updated).toMatchObject({
      name: 'docs-v2',
      host: 'docs.localhost',
      prefix: '/docs',
      upstreams: ['http://127.0.0.1:4100', 'http://127.0.0.1:4101'],
      stripPrefix: true,
      headers: { 'x-from': 'repo-test' },
      enabled: false,
    });
    expect(updated.healthCheck.path).toBe('/ready');
    expect(repo.getByName('docs-v2')?.id).toBe(created.id);
    expect(repo.getByName('docs')).toBeUndefined();
    expect(repo.list()).toEqual([updated]);

    // Reusing the route's own name is allowed and still bumps updatedAt.
    const renamedBack = repo.update(created.id, makeInput({ name: 'docs-v2' }), 2500);
    expect(renamedBack.updatedAt).toBe(2500);
    expect(renamedBack.createdAt).toBe(1000);
    expect(renamedBack.host).toBeNull();
  });

  it('throws NotFoundError when updating a missing route', () => {
    const { repo } = makeRepo();
    try {
      repo.update('missing-id', makeInput(), 100);
      throw new Error('expected NotFoundError');
    } catch (error) {
      expect(error).toBeInstanceOf(NotFoundError);
      expect((error as NotFoundError).status).toBe(404);
      expect((error as NotFoundError).code).toBe('NOT_FOUND');
    }
  });

  it('removes routes and reports whether anything was deleted', () => {
    const { repo } = makeRepo();
    const route = repo.create(makeInput({ name: 'temp' }), 100);
    expect(repo.remove(route.id)).toBe(true);
    expect(repo.remove(route.id)).toBe(false);
    expect(repo.remove('does-not-exist')).toBe(false);
    expect(repo.get(route.id)).toBeUndefined();
    expect(repo.getByName('temp')).toBeUndefined();
    expect(repo.list()).toEqual([]);
    // The name can be reused after deletion.
    const recreated = repo.create(makeInput({ name: 'temp' }), 200);
    expect(recreated.id).not.toBe(route.id);
    expect(repo.list()).toHaveLength(1);
  });

  it('lists routes ordered by createdAt then id', () => {
    const { repo } = makeRepo();
    const late = repo.create(makeInput({ name: 'late' }), 300);
    const early = repo.create(makeInput({ name: 'early' }), 100);
    const middle = repo.create(makeInput({ name: 'middle' }), 200);
    expect(repo.list().map((route) => route.name)).toEqual(['early', 'middle', 'late']);
    expect(repo.list().map((route) => route.id)).toEqual([early.id, middle.id, late.id]);
  });

  it('persists routes across database reopens', () => {
    const { repo, handle } = makeRepo();
    const created = repo.create(
      makeInput({
        name: 'persisted',
        host: 'persisted.localhost',
        prefix: '/p',
        upstreams: ['http://127.0.0.1:5000', 'http://127.0.0.1:5001'],
        headers: { 'X-Persist': 'yes' },
      }),
      500,
    );
    const dbPath = handle.path;
    handle.close();
    handles.splice(handles.indexOf(handle), 1);
    const reopened = openDatabase(dbPath);
    handles.push(reopened);
    const secondRepo = new ProxyRouteRepository(reopened.db);
    expect(secondRepo.list()).toEqual([created]);
    expect(secondRepo.getByName('persisted')?.headers).toEqual({ 'x-persist': 'yes' });
  });

  it('validates input through the shared schema before writing', () => {
    const { repo } = makeRepo();
    expect(() =>
      repo.create({ name: 'bad name', upstreams: [] } as unknown as ProxyRouteCreate, 1),
    ).toThrow();
    expect(repo.list()).toEqual([]);
  });
});
