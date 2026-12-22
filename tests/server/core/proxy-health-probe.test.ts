import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { defaultProxyHealthCheck, type ProxyRoute } from '@shared/index.js';
import { ProxyRegistry, probeHttpUpstream } from '@server/core/proxy/index.js';

interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
}

describe('probeHttpUpstream (default Node http probe)', () => {
  let server: Server;
  let baseUrl: string;
  let hits: Map<string, number>;
  let requests: RecordedRequest[];

  beforeEach(async () => {
    hits = new Map();
    requests = [];
    server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const path = request.url ?? '';
      hits.set(path, (hits.get(path) ?? 0) + 1);
      requests.push({ method: request.method, url: request.url, headers: request.headers });
      if (path === '/ok') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('ok');
      } else if (path === '/no-content') {
        response.writeHead(204);
        response.end();
      } else if (path === '/redirect') {
        response.writeHead(302, { location: '/ok' });
        response.end('moved');
      } else if (path === '/not-found') {
        response.writeHead(404, { 'content-type': 'text/plain' });
        response.end('missing');
      } else if (path === '/error') {
        response.writeHead(503, { 'content-type': 'text/plain' });
        response.end('down');
      } else if (path === '/hang') {
        // Deliberately never respond; the probe must time out and destroy the socket.
      } else {
        response.writeHead(200);
        response.end();
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('test server did not expose a TCP address');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('treats 2xx as healthy, performs a GET and reports non-negative latency', async () => {
    const result = await probeHttpUpstream(`${baseUrl}/ok`, { timeoutMs: 2000 });
    expect(result.ok).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(result.latencyMs)).toBe(true);
    expect(hits.get('/ok')).toBe(1);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('GET');
    expect(requests[0]?.url).toBe('/ok');
    await expect(
      probeHttpUpstream(`${baseUrl}/no-content`, { timeoutMs: 2000 }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('treats 3xx as healthy and never follows redirects', async () => {
    const result = await probeHttpUpstream(`${baseUrl}/redirect`, { timeoutMs: 2000 });
    expect(result.ok).toBe(true);
    expect(hits.get('/redirect')).toBe(1);
    // The redirect target must not have been requested by the probe.
    expect(hits.get('/ok')).toBeUndefined();
  });

  it('treats 4xx and 5xx responses as failures with the HTTP status in the error', async () => {
    const notFound = await probeHttpUpstream(`${baseUrl}/not-found`, { timeoutMs: 2000 });
    expect(notFound.ok).toBe(false);
    expect(notFound.error).toBe('HTTP 404');
    const serverError = await probeHttpUpstream(`${baseUrl}/error`, { timeoutMs: 2000 });
    expect(serverError.ok).toBe(false);
    expect(serverError.error).toBe('HTTP 503');
  });

  it('fails with a Chinese timeout error when the upstream does not respond in time', async () => {
    const started = Date.now();
    const result = await probeHttpUpstream(`${baseUrl}/hang`, { timeoutMs: 120 });
    const elapsed = Date.now() - started;
    expect(result.ok).toBe(false);
    expect(result.error).toBe('健康检查超时');
    expect(elapsed).toBeGreaterThanOrEqual(100);
    expect(elapsed).toBeLessThan(2000);
  });

  it('fails on connection errors without throwing', async () => {
    // Reserve a port, then close it so the probe gets ECONNREFUSED.
    const probeServer = createServer();
    await new Promise<void>((resolve) => {
      probeServer.listen(0, '127.0.0.1', () => resolve());
    });
    const address = probeServer.address();
    if (address === null || typeof address === 'string') {
      throw new Error('could not allocate a port');
    }
    const closedPort = address.port;
    await new Promise<void>((resolve) => {
      probeServer.close(() => resolve());
    });
    const result = await probeHttpUpstream(`http://127.0.0.1:${closedPort}/`, {
      timeoutMs: 1000,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(result.error).not.toBe('健康检查超时');
  });

  it('rejects malformed URLs and non-http protocols without making a request', async () => {
    const invalid = await probeHttpUpstream('not a url', { timeoutMs: 100 });
    expect(invalid).toMatchObject({ ok: false, latencyMs: 0 });
    expect(invalid.error).toBeTruthy();
    const ftp = await probeHttpUpstream('ftp://127.0.0.1/file', { timeoutMs: 100 });
    expect(ftp).toMatchObject({ ok: false, latencyMs: 0 });
    expect(ftp.error).toBeTruthy();
  });
});

describe('ProxyRegistry with the default HTTP probe', () => {
  it('marks routes healthy/unhealthy from real local HTTP responses', async () => {
    const server = createServer((request, response) => {
      if (request.url === '/up') {
        response.writeHead(200);
        response.end('ok');
      } else {
        response.writeHead(500);
        response.end('down');
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('test server did not expose a TCP address');
      }
      const base = `http://127.0.0.1:${address.port}`;
      const route: ProxyRoute = {
        id: 'probe-route',
        name: 'probe-route',
        host: null,
        prefix: '/',
        upstreams: [base],
        stripPrefix: false,
        headers: {},
        healthCheck: {
          ...defaultProxyHealthCheck,
          path: '/up',
          intervalMs: 1000,
          timeoutMs: 1000,
          failThreshold: 1,
          recoverThreshold: 1,
        },
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      };
      const registry = new ProxyRegistry({ store: { list: () => [route] } });
      await registry.checkNow();
      const healthy = registry.getView('probe-route')?.health.upstreams[0];
      expect(healthy).toMatchObject({
        status: 'healthy',
        consecutiveSuccesses: 1,
        lastError: null,
      });
      expect(healthy?.lastLatencyMs).toBeGreaterThanOrEqual(0);
      expect(healthy?.lastCheckedAt).not.toBeNull();

      // Change the health path to a failing endpoint and re-check.
      route.healthCheck = { ...route.healthCheck, path: '/down' };
      registry.refresh();
      await registry.checkNow();
      expect(registry.getView('probe-route')?.health.upstreams[0]).toMatchObject({
        status: 'unhealthy',
        consecutiveFailures: 1,
        lastError: 'HTTP 500',
      });
      registry.stop();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });
});
