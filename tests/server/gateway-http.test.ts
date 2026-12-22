import { createHash } from 'node:crypto';
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { proxyRouteCreateSchema } from '@shared/index.js';
import {
  createTestGateway,
  errorOf,
  rawHttpRequest,
  startEchoUpstream,
  startUpstream,
  type TestGateway,
  type TestUpstream,
} from './helpers.js';

const cleanups: Array<() => Promise<void>> = [];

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

async function startGateway(
  options: Parameters<typeof createTestGateway>[0] = {},
): Promise<{ t: TestGateway; base: string; port: number }> {
  const t = await createTestGateway(options);
  cleanups.push(t.close);
  const base = await t.gateway.listen({ host: '127.0.0.1', port: 0 });
  return { t, base, port: Number(new URL(base).port) };
}

async function startUp(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<TestUpstream> {
  const upstream = await startUpstream(handler);
  cleanups.push(upstream.close);
  return upstream;
}

async function echoUpstream(): Promise<TestUpstream> {
  const upstream = await startEchoUpstream();
  cleanups.push(upstream.close);
  return upstream;
}

/** Insert a route directly through the repository and hot-refresh the registry. */
function addRoute(
  t: TestGateway,
  input: Record<string, unknown>,
): Promise<ReturnType<TestGateway['repo']['create']>> {
  const parsed = proxyRouteCreateSchema.parse({ prefix: '/', ...input });
  const route = t.repo.create(parsed);
  t.registry.refresh();
  return Promise.resolve(route);
}

function uuidLike(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}

interface EchoPayload {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  bodyLength: number;
  bodySha256: string;
  bodyText: string;
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function deterministicBytes(length: number): Buffer {
  const buffer = Buffer.allocUnsafe(length);
  for (let index = 0; index < length; index += 1) {
    buffer[index] = index % 251;
  }
  return buffer;
}

function makeLabelUpstream(label: string): Promise<TestUpstream> {
  return startUp((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ upstream: label, url: req.url, headers: req.headers }));
  });
}

describe('gateway routing errors', () => {
  it('returns unified JSON 404 NO_ROUTE (with x-request-id) for unmatched paths and methods (non-root)', async () => {
    const { t, base } = await startGateway();
    // v0.7: `GET /` (and `/index.html`) no longer 404 — without a matching root
    // route the gateway renders the service portal (covered in gateway-workbench /
    // portal tests). Other unmatched paths and non-GET methods stay JSON 404.
    for (const [method, path] of [
      ['GET', '/nope'],
      ['POST', '/nope'],
      ['OPTIONS', '/whatever'],
      ['POST', '/'],
      ['GET', '/nope/index.html'],
    ] as const) {
      const response = await rawHttpRequest(base, { method, path });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(response.headers['content-type'], `${method} ${path}`).toContain('application/json');
      const error = errorOf(response);
      expect(error.code).toBe('NO_ROUTE');
      expect(error.message).toBe('未找到匹配的代理路由');
      expect(error.requestId).toEqual(expect.any(String));
      expect(response.headers['x-request-id']).toBe(error.requestId);
      expect(response.text).not.toContain('stack');
    }

    const rid = 'gw-404';
    const response = await rawHttpRequest(base, {
      path: '/missing?secret=1',
      headers: { 'x-request-id': rid },
    });
    expect(response.status).toBe(404);
    expect(response.headers['x-request-id']).toBe(rid);
    expect(errorOf(response).requestId).toBe(rid);
    const line = t.logs.lines().find((entry) => entry.requestId === rid);
    expect(line?.level).toBe(40);
    expect(line?.msg).toBe('request rejected');
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/missing');
    expect(line?.status).toBe(404);
    expect(line?.code).toBe('NO_ROUTE');
    expect(typeof line?.durationMs).toBe('number');
    expect(line?.err).toBeUndefined();
    expect(JSON.stringify(line)).not.toContain('stack');
  });

  it('rejects traversal / backslash / NUL paths with 400 INVALID_PATH before routing', async () => {
    const { base } = await startGateway();
    for (const path of ['/%2e%2e/secret', '/a/%2e%2e/b', '/a%5Cb', '/a%00b']) {
      const response = await rawHttpRequest(base, { path });
      expect(response.status, path).toBe(400);
      expect(response.headers['content-type'], path).toContain('application/json');
      const error = errorOf(response);
      expect(error.code, path).toBe('INVALID_PATH');
      expect(error.requestId, path).toEqual(expect.any(String));
      expect(response.headers['x-request-id'], path).toBe(error.requestId);
    }
  });
});

describe('gateway HTTP forwarding', () => {
  it('forwards GET path+raw query, route headers, X-Forwarded-*, host and request id; strips hop-by-hop', async () => {
    const upstream = await echoUpstream();
    const { t, base, port } = await startGateway();
    await addRoute(t, {
      name: 'echo',
      prefix: '/',
      upstreams: [upstream.url],
      headers: { 'X-Route-Header': 'route-value' },
    });

    const rid = 'gw-get-1';
    const response = await rawHttpRequest(base, {
      path: '/hello/world?x=1&y=%E4%B8%AD&space=a%20b',
      headers: {
        'x-request-id': rid,
        'x-forwarded-for': '203.0.113.7',
        'x-forwarded-proto': 'https',
        connection: 'keep-alive, x-secret-hop',
        'x-secret-hop': 'must-not-forward',
        'keep-alive': 'timeout=5',
        'proxy-connection': 'keep-alive',
        te: 'gzip',
        'x-custom-client': 'abc',
        origin: 'http://localhost:5173',
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    const echo = JSON.parse(response.text) as EchoPayload;
    expect(echo.method).toBe('GET');
    expect(echo.url).toBe('/hello/world?x=1&y=%E4%B8%AD&space=a%20b');

    const headers = echo.headers;
    expect(headers['x-request-id']).toBe(rid);
    expect(headers['x-route-header']).toBe('route-value');
    expect(headers['x-custom-client']).toBe('abc');
    expect(headers['x-forwarded-for']).toBe('203.0.113.7, 127.0.0.1');
    // The spoofed X-Forwarded-Proto is replaced by the real socket protocol.
    expect(headers['x-forwarded-proto']).toBe('http');
    expect(headers['x-forwarded-host']).toBe(`127.0.0.1:${port}`);
    // Host is preserved so upstreams validate Origin/Host against the public authority.
    expect(headers.host).toBe(`127.0.0.1:${port}`);
    // Hop-by-hop headers and headers named in Connection are not forwarded.
    expect(headers['x-secret-hop']).toBeUndefined();
    expect(headers['keep-alive']).toBeUndefined();
    expect(headers['proxy-connection']).toBeUndefined();
    expect(headers.te).toBeUndefined();
    expect(headers['transfer-encoding']).toBeUndefined();
    expect(headers.connection === undefined || headers.connection === 'keep-alive').toBe(true);

    // Response headers: request id is set, upstream headers are preserved, and
    // the gateway does not inject CORS/helmet headers.
    expect(response.headers['x-request-id']).toBe(rid);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.headers['x-content-type-options']).toBeUndefined();
    expect(response.headers['content-security-policy']).toBeUndefined();
    expect(response.headers['x-route-header']).toBeUndefined();

    const line = t.logs.lines().find((entry) => entry.requestId === rid);
    expect(line?.level).toBe(30);
    expect(line?.msg).toBe('request completed');
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/hello/world');
    expect(line?.status).toBe(200);
    expect(typeof line?.durationMs).toBe('number');
  });

  it('does not leak upstream hop-by-hop response headers or Connection-listed headers', async () => {
    const upstream = await startUp((_req, res) => {
      res.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8',
        'x-upstream-custom': 'ok',
        'x-upstream-secret': 'leak',
        'proxy-connection': 'keep-alive',
        'keep-alive': 'timeout=99',
        te: 'gzip',
        connection: 'keep-alive, x-upstream-secret',
      });
      res.end('hello from upstream');
    });
    const { t, base } = await startGateway();
    await addRoute(t, { name: 'resp', prefix: '/resp', upstreams: [upstream.url] });

    const response = await rawHttpRequest(base, { path: '/resp/x' });
    expect(response.status).toBe(200);
    expect(response.text).toBe('hello from upstream');
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.headers['x-upstream-custom']).toBe('ok');
    expect(response.headers['x-upstream-secret']).toBeUndefined();
    expect(response.headers['proxy-connection']).toBeUndefined();
    expect(response.headers.te).toBeUndefined();
    // The gateway's own keep-alive header may be present, but never the upstream's value.
    expect(response.headers['keep-alive']).not.toBe('timeout=99');
    expect(String(response.headers.connection ?? '')).not.toContain('x-upstream-secret');
    expect(response.headers['x-request-id']).toEqual(expect.any(String));
  });

  it('replaces an invalid inbound request id with a generated UUID and forwards that id upstream', async () => {
    const upstream = await echoUpstream();
    const { t, base } = await startGateway();
    await addRoute(t, { name: 'echo', prefix: '/', upstreams: [upstream.url] });
    const response = await rawHttpRequest(base, {
      path: '/x',
      headers: { 'x-request-id': 'bad id with spaces' },
    });
    expect(response.status).toBe(200);
    const assigned = response.headers['x-request-id'];
    expect(uuidLike(assigned)).toBe(true);
    expect(assigned).not.toBe('bad id with spaces');
    const echo = JSON.parse(response.text) as EchoPayload;
    expect(echo.headers['x-request-id']).toBe(assigned);
    expect(t.logs.lines().some((entry) => entry.requestId === assigned)).toBe(true);
  });
});

describe('gateway request bodies', () => {
  it('forwards bodies for POST/PUT/PATCH/DELETE/OPTIONS without altering bytes, and supports HEAD', async () => {
    const upstream = await echoUpstream();
    const { t, base } = await startGateway({ maxBodyBytes: 2 * 1024 * 1024 });
    await addRoute(t, { name: 'echo', prefix: '/', upstreams: [upstream.url] });

    const jsonBody = JSON.stringify({ hello: '世界', n: 42 });
    const binary = deterministicBytes(64 * 1024);
    const multipart = '--xyz\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--xyz--\r\n';
    const cases: Array<{
      method: string;
      path: string;
      contentType: string;
      body: Buffer | string;
    }> = [
      {
        method: 'POST',
        path: '/json?x=1',
        contentType: 'application/json; charset=utf-8',
        body: jsonBody,
      },
      { method: 'POST', path: '/binary', contentType: 'application/octet-stream', body: binary },
      { method: 'PUT', path: '/put', contentType: 'text/plain; charset=utf-8', body: 'hello text' },
      {
        method: 'PATCH',
        path: '/patch',
        contentType: 'application/merge-patch+json',
        body: '{"a":1}',
      },
      { method: 'DELETE', path: '/del', contentType: 'application/json', body: '{"id":7}' },
      { method: 'OPTIONS', path: '/opt', contentType: 'text/plain', body: 'opts' },
      {
        method: 'POST',
        path: '/multipart',
        contentType: 'multipart/form-data; boundary=xyz',
        body: multipart,
      },
    ];

    for (const testCase of cases) {
      const response = await rawHttpRequest(base, {
        method: testCase.method,
        path: testCase.path,
        headers: { 'content-type': testCase.contentType },
        body: testCase.body,
      });
      const label = `${testCase.method} ${testCase.path}`;
      expect(response.status, label).toBe(200);
      const echo = JSON.parse(response.text) as EchoPayload;
      const expected = Buffer.isBuffer(testCase.body) ? testCase.body : Buffer.from(testCase.body);
      expect(echo.method, label).toBe(testCase.method);
      expect(echo.url, label).toBe(testCase.path);
      expect(echo.bodyLength, label).toBe(expected.length);
      expect(echo.bodySha256, label).toBe(sha256(expected));
      expect(echo.headers['content-type'], label).toBe(testCase.contentType);
      // Content-Length framing is preserved for declared-length bodies.
      expect(echo.headers['content-length'], label).toBe(String(expected.length));
    }

    // HEAD: upstream sees HEAD; the HTTP response has no body.
    const head = await rawHttpRequest(base, { method: 'HEAD', path: '/head' });
    expect(head.status).toBe(200);
    expect(head.body.length).toBe(0);
    expect(upstream.requests.at(-1)?.method).toBe('HEAD');

    const get = await rawHttpRequest(base, { path: '/get?q=1' });
    expect(get.status).toBe(200);
    expect((JSON.parse(get.text) as EchoPayload).method).toBe('GET');
  });

  it('forwards a multi-megabyte body intact (no truncation / corruption)', async () => {
    const upstream = await echoUpstream();
    const { t, base } = await startGateway({ maxBodyBytes: 5 * 1024 * 1024 });
    await addRoute(t, { name: 'echo', prefix: '/', upstreams: [upstream.url] });

    const big = deterministicBytes(3 * 1024 * 1024 + 17);
    const response = await rawHttpRequest(base, {
      method: 'POST',
      path: '/big',
      headers: { 'content-type': 'application/octet-stream', 'x-request-id': 'gw-big' },
      body: big,
    });
    expect(response.status).toBe(200);
    const echo = JSON.parse(response.text) as EchoPayload;
    expect(echo.bodyLength).toBe(big.length);
    expect(echo.bodySha256).toBe(sha256(big));
    expect(echo.headers['content-length']).toBe(String(big.length));
    expect(response.headers['x-request-id']).toBe('gw-big');
  });

  it('streams request bodies without buffering: upstream sees the first chunk before the client finishes', async () => {
    for (const chunked of [false, true]) {
      let resolveFirst: () => void = () => undefined;
      let firstSeen = false;
      const firstChunk = new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });
      let total = 0;
      const upstream = await startUp((req, res) => {
        req.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (!firstSeen) {
            firstSeen = true;
            resolveFirst();
          }
        });
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ total }));
        });
        req.on('error', () => undefined);
      });
      const { t, base } = await startGateway();
      await addRoute(t, {
        name: `stream-${String(chunked)}`,
        prefix: '/stream',
        upstreams: [upstream.url],
      });

      const target = new URL(base);
      const first = Buffer.from('AAAAAAAA');
      const second = Buffer.from('BBBBBBBB');
      const label = chunked ? 'chunked' : 'content-length';
      const outcome = await new Promise<{ status: number; body: string; firstBeforeEnd: boolean }>(
        (resolve, reject) => {
          const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
          if (chunked) {
            headers['transfer-encoding'] = 'chunked';
          } else {
            headers['content-length'] = String(first.length + second.length);
          }
          let firstBeforeEnd = false;
          const req = httpRequest(
            {
              host: target.hostname,
              port: Number(target.port),
              method: 'POST',
              path: '/stream/upload',
              headers,
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (chunk: Buffer) => chunks.push(chunk));
              res.on('end', () =>
                resolve({
                  status: res.statusCode ?? 0,
                  body: Buffer.concat(chunks).toString('utf8'),
                  firstBeforeEnd,
                }),
              );
            },
          );
          req.on('error', reject);
          const guard = setTimeout(() => {
            req.destroy(new Error(`gateway buffered the request body (${label})`));
          }, 5000);
          req.on('close', () => clearTimeout(guard));
          req.write(first);
          void firstChunk.then(() => {
            firstBeforeEnd = true;
            req.end(second);
          });
        },
      );

      expect(outcome.firstBeforeEnd, label).toBe(true);
      expect(outcome.status, label).toBe(200);
      expect(JSON.parse(outcome.body), label).toEqual({ total: first.length + second.length });
    }
  });

  it('enforces maxBodyBytes: oversized Content-Length is rejected before forwarding; oversized chunked stream gets 413', async () => {
    const upstream = await echoUpstream();
    const { t, base } = await startGateway({ maxBodyBytes: 1024 });
    await addRoute(t, { name: 'limit', prefix: '/', upstreams: [upstream.url] });

    // Declared Content-Length > limit: rejected immediately, upstream untouched.
    const tooBig = Buffer.alloc(2048, 0x61);
    const byLength = await rawHttpRequest(base, {
      method: 'POST',
      path: '/big',
      headers: { 'content-type': 'application/octet-stream', 'x-request-id': 'gw-413' },
      body: tooBig,
    });
    expect(byLength.status).toBe(413);
    expect(byLength.headers['content-type']).toContain('application/json');
    expect(byLength.headers['x-request-id']).toBe('gw-413');
    const lengthError = errorOf(byLength);
    expect(lengthError.code).toBe('PAYLOAD_TOO_LARGE');
    expect(lengthError.requestId).toBe('gw-413');
    expect(byLength.text).not.toContain('at ');
    expect(upstream.requests).toHaveLength(0);
    const lengthLog = t.logs.lines().find((entry) => entry.requestId === 'gw-413');
    expect(lengthLog?.level).toBe(40);
    expect(lengthLog?.status).toBe(413);
    expect(lengthLog?.code).toBe('PAYLOAD_TOO_LARGE');
    expect(lengthLog?.err).toBeUndefined();

    // Chunked (unknown length) > limit: the counting stream aborts and 413 is returned.
    const chunkedBig = Buffer.alloc(4096, 0x62);
    const byChunked = await rawHttpRequest(base, {
      method: 'POST',
      path: '/chunked-big',
      headers: { 'content-type': 'application/octet-stream', 'x-request-id': 'gw-413-chunked' },
      body: chunkedBig,
      chunked: true,
    });
    expect(byChunked.status).toBe(413);
    expect(byChunked.headers['content-type']).toContain('application/json');
    expect(byChunked.headers['x-request-id']).toBe('gw-413-chunked');
    const chunkedError = errorOf(byChunked);
    expect(chunkedError.code).toBe('PAYLOAD_TOO_LARGE');
    expect(chunkedError.requestId).toBe('gw-413-chunked');
    expect(byChunked.text).not.toContain('at ');
    expect(byChunked.text).not.toContain('SCIWORK_BODY_TOO_LARGE');
    // reply-from also emits its own warn ("response errored") with only the
    // requestId binding; select our structured completion line explicitly.
    const chunkedLog = t.logs
      .lines()
      .find((entry) => entry.requestId === 'gw-413-chunked' && entry.msg === 'request rejected');
    expect(chunkedLog?.level).toBe(40);
    expect(chunkedLog?.status).toBe(413);
    expect(chunkedLog?.code).toBe('PAYLOAD_TOO_LARGE');
    expect(chunkedLog?.err).toBeUndefined();

    // Chunked body within the limit is forwarded intact with chunked framing.
    const small = Buffer.alloc(512, 0x63);
    const byChunkedSmall = await rawHttpRequest(base, {
      method: 'POST',
      path: '/chunked-small',
      headers: { 'content-type': 'application/octet-stream' },
      body: small,
      chunked: true,
    });
    expect(byChunkedSmall.status).toBe(200);
    const echoSmall = JSON.parse(byChunkedSmall.text) as EchoPayload;
    expect(echoSmall.bodyLength).toBe(512);
    expect(echoSmall.bodySha256).toBe(sha256(small));
    expect(echoSmall.headers['content-length']).toBeUndefined();
    expect(String(echoSmall.headers['transfer-encoding'] ?? '')).toContain('chunked');

    // Exactly maxBodyBytes is allowed (the limit is "greater than").
    const exact = Buffer.alloc(1024, 0x64);
    const atLimit = await rawHttpRequest(base, {
      method: 'POST',
      path: '/exact',
      headers: { 'content-type': 'application/octet-stream' },
      body: exact,
    });
    expect(atLimit.status).toBe(200);
    expect((JSON.parse(atLimit.text) as EchoPayload).bodyLength).toBe(1024);

    // Gateway still healthy after aborted chunked upload.
    const after = await rawHttpRequest(base, { path: '/after' });
    expect(after.status).toBe(200);
  });
});

describe('gateway upstream failures, timeouts and SSE', () => {
  it('maps upstream timeouts to 504 GATEWAY_TIMEOUT and logs the error with stack', async () => {
    const slow = await startUp((_req, res) => {
      const timer = setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('late');
        }
      }, 1500);
      timer.unref();
    });
    const { t, base } = await startGateway({ upstreamTimeoutMs: 200 });
    await addRoute(t, { name: 'slow', prefix: '/slow', upstreams: [slow.url] });

    const started = Date.now();
    const response = await rawHttpRequest(base, {
      path: '/slow/x',
      headers: { 'x-request-id': 'gw-504' },
    });
    const elapsed = Date.now() - started;

    expect(response.status).toBe(504);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['x-request-id']).toBe('gw-504');
    const error = errorOf(response);
    expect(error.code).toBe('GATEWAY_TIMEOUT');
    expect(error.requestId).toBe('gw-504');
    expect(error.message).toContain('超时');
    expect(response.text).not.toContain('stack');
    expect(response.text).not.toContain('FST_REPLY_FROM');
    expect(elapsed).toBeGreaterThanOrEqual(180);
    expect(elapsed).toBeLessThan(1400);

    const line = t.logs
      .lines()
      .find((entry) => entry.requestId === 'gw-504' && entry.msg === 'request failed');
    expect(line?.level).toBe(50);
    expect(line?.status).toBe(504);
    expect(line?.code).toBe('GATEWAY_TIMEOUT');
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/slow/x');
    expect(typeof line?.durationMs).toBe('number');
    const err = line?.err as { stack?: string } | undefined;
    expect(typeof err?.stack).toBe('string');
  });

  it('maps connection failures to 502 BAD_GATEWAY and keeps serving other routes', async () => {
    const echo = await echoUpstream();
    const dead = await startUpstream((_req, res) => {
      res.end();
    });
    const deadUrl = dead.url;
    await dead.close();

    const { t, base } = await startGateway();
    await addRoute(t, { name: 'dead', prefix: '/dead', upstreams: [deadUrl] });
    await addRoute(t, { name: 'echo', prefix: '/echo', upstreams: [echo.url] });

    const response = await rawHttpRequest(base, {
      path: '/dead/x',
      headers: { 'x-request-id': 'gw-502' },
    });
    expect(response.status).toBe(502);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['x-request-id']).toBe('gw-502');
    const error = errorOf(response);
    expect(error.code).toBe('BAD_GATEWAY');
    expect(error.requestId).toBe('gw-502');
    expect(error.message).toContain('上游');
    // Internal connection details never reach the client.
    expect(response.text).not.toContain('ECONNREFUSED');
    expect(response.text).not.toContain('stack');
    expect(response.text).not.toContain('127.0.0.1');

    const line = t.logs
      .lines()
      .find((entry) => entry.requestId === 'gw-502' && entry.msg === 'request failed');
    expect(line?.level).toBe(50);
    expect(line?.status).toBe(502);
    expect(line?.code).toBe('BAD_GATEWAY');
    expect(typeof (line?.err as { stack?: string } | undefined)?.stack).toBe('string');

    // The gateway is still fully operational afterwards.
    const ok = await rawHttpRequest(base, { path: '/echo/after' });
    expect(ok.status).toBe(200);
  });

  it('passes through non-2xx upstream responses unchanged (status, body, headers)', async () => {
    const upstream = await startUp((_req, res) => {
      res.writeHead(418, { 'content-type': 'application/json', 'x-upstream': 'teapot' });
      res.end(JSON.stringify({ teapot: true }));
    });
    const { t, base } = await startGateway();
    await addRoute(t, { name: 'tea', prefix: '/tea', upstreams: [upstream.url] });

    const response = await rawHttpRequest(base, { path: '/tea/brew' });
    expect(response.status).toBe(418);
    expect(JSON.parse(response.text)).toEqual({ teapot: true });
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['x-upstream']).toBe('teapot');
    expect(response.headers['x-request-id']).toEqual(expect.any(String));
  });

  it('streams SSE incrementally and keeps the stream open longer than the upstream timeout', async () => {
    const sse = await startUp((_req, res) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write('data: first\n\n');
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          res.write('data: second\n\n');
          res.end();
        }
      }, 600);
      timer.unref();
    });
    // Timeout (200ms) is shorter than the gap between SSE events (600ms):
    // once the event-stream response headers arrive, the gateway must disable
    // the idle socket timeout so the stream is not cut.
    const { t, base } = await startGateway({ upstreamTimeoutMs: 200 });
    await addRoute(t, { name: 'sse', prefix: '/events', upstreams: [sse.url] });

    const times: number[] = [];
    const chunks: string[] = [];
    const started = Date.now();
    const result = await new Promise<{
      status: number;
      headers: IncomingHttpHeaders;
      endedAt: number;
    }>((resolve, reject) => {
      const target = new URL(base);
      const req = httpRequest(
        {
          host: target.hostname,
          port: Number(target.port),
          path: '/events/stream',
          method: 'GET',
          headers: { accept: 'text/event-stream', 'x-request-id': 'gw-sse' },
        },
        (res) => {
          const headers = res.headers;
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            times.push(Date.now() - started);
            chunks.push(chunk);
          });
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, headers, endedAt: Date.now() - started }),
          );
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('SSE client timeout')));
      req.end();
    });

    expect(result.status).toBe(200);
    expect(result.headers['content-type']).toBe('text/event-stream');
    expect(String(result.headers['cache-control'])).toContain('no-cache');
    expect(result.headers['x-request-id']).toBe('gw-sse');
    const text = chunks.join('');
    expect(text).toBe('data: first\n\ndata: second\n\n');
    // The first event was delivered well before the upstream finished (600ms).
    expect(times[0]).toBeLessThan(400);
    expect(result.endedAt).toBeGreaterThanOrEqual(550);

    const line = t.logs.lines().find((entry) => entry.requestId === 'gw-sse');
    expect(line?.status).toBe(200);
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/events/stream');
    expect(typeof line?.durationMs).toBe('number');
  });
});

describe('gateway dynamic routing and health', () => {
  it('hot-updates routes without restarting: round robin, update, disable/enable and delete', async () => {
    const a = await makeLabelUpstream('A');
    const b = await makeLabelUpstream('B');
    const { t, base } = await startGateway();

    const route = await addRoute(t, { name: 'pool', prefix: '/pool', upstreams: [a.url, b.url] });
    const labels: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const response = await rawHttpRequest(base, { path: `/pool/x?i=${index}` });
      expect(response.status).toBe(200);
      labels.push((JSON.parse(response.text) as { upstream: string }).upstream);
    }
    expect(labels).toEqual(['A', 'B', 'A', 'B']);

    // Update the prefix and upstream; the registry picks it up immediately.
    t.repo.update(
      route.id,
      proxyRouteCreateSchema.parse({ name: 'pool', prefix: '/pool2', upstreams: [b.url] }),
    );
    t.registry.refresh();
    expect((await rawHttpRequest(base, { path: '/pool/x' })).status).toBe(404);
    const afterUpdate = await rawHttpRequest(base, { path: '/pool2/y' });
    expect(afterUpdate.status).toBe(200);
    expect(JSON.parse(afterUpdate.text)).toMatchObject({ upstream: 'B', url: '/pool2/y' });

    // A disabled route is not matched; enabling it takes effect immediately.
    t.repo.update(
      route.id,
      proxyRouteCreateSchema.parse({
        name: 'pool',
        prefix: '/pool2',
        upstreams: [b.url],
        enabled: false,
      }),
    );
    t.registry.refresh();
    expect((await rawHttpRequest(base, { path: '/pool2/y' })).status).toBe(404);
    t.repo.update(
      route.id,
      proxyRouteCreateSchema.parse({
        name: 'pool',
        prefix: '/pool2',
        upstreams: [b.url],
        enabled: true,
      }),
    );
    t.registry.refresh();
    expect((await rawHttpRequest(base, { path: '/pool2/y' })).status).toBe(200);

    // Deleting the route makes it disappear without a restart.
    t.repo.remove(route.id);
    t.registry.refresh();
    const gone = await rawHttpRequest(base, { path: '/pool2/y' });
    expect(gone.status).toBe(404);
    expect(errorOf(gone).code).toBe('NO_ROUTE');
  });

  it('routes only to healthy upstreams (probe driven) and returns 503 NO_HEALTHY_UPSTREAM when all are excluded', async () => {
    const a = await makeLabelUpstream('A');
    const b = await makeLabelUpstream('B');
    let healthy = new Set<string>([a.url, b.url]);
    const { t, base } = await startGateway({
      probe: (url) => {
        const origin = new URL(url).origin;
        return Promise.resolve(
          healthy.has(origin)
            ? { ok: true, latencyMs: 1 }
            : { ok: false, latencyMs: 1, error: 'probe failed' },
        );
      },
    });
    await addRoute(t, {
      name: 'h',
      prefix: '/h',
      upstreams: [a.url, b.url],
      healthCheck: {
        enabled: true,
        path: '/health',
        intervalMs: 5000,
        timeoutMs: 500,
        failThreshold: 1,
        recoverThreshold: 1,
        removeUnhealthy: true,
      },
    });
    await t.registry.checkNow();

    const first = await rawHttpRequest(base, { path: '/h/x' });
    expect((JSON.parse(first.text) as { upstream: string }).upstream).toBe('A');
    const second = await rawHttpRequest(base, { path: '/h/x' });
    expect((JSON.parse(second.text) as { upstream: string }).upstream).toBe('B');

    // A becomes unhealthy -> all traffic goes to B.
    healthy = new Set([b.url]);
    await t.registry.checkNow();
    for (let index = 0; index < 3; index += 1) {
      const response = await rawHttpRequest(base, { path: '/h/x' });
      expect(response.status).toBe(200);
      expect((JSON.parse(response.text) as { upstream: string }).upstream).toBe('B');
    }

    // All upstreams unhealthy -> 503 NO_HEALTHY_UPSTREAM JSON.
    healthy = new Set();
    await t.registry.checkNow();
    const none = await rawHttpRequest(base, {
      path: '/h/x',
      headers: { 'x-request-id': 'gw-503' },
    });
    expect(none.status).toBe(503);
    expect(none.headers['content-type']).toContain('application/json');
    expect(none.headers['x-request-id']).toBe('gw-503');
    const error = errorOf(none);
    expect(error.code).toBe('NO_HEALTHY_UPSTREAM');
    expect(error.requestId).toBe('gw-503');
    expect(none.text).not.toContain('stack');
    expect(none.text).not.toContain('127.0.0.1');
    // 5xx gateway failures are logged at error level with the AppError attached.
    const line = t.logs
      .lines()
      .find((entry) => entry.requestId === 'gw-503' && entry.msg === 'request failed');
    expect(line?.level).toBe(50);
    expect(line?.status).toBe(503);
    expect(line?.code).toBe('NO_HEALTHY_UPSTREAM');
    expect(typeof (line?.err as { stack?: string } | undefined)?.stack).toBe('string');

    // A recovers -> traffic flows to A again.
    healthy = new Set([a.url]);
    await t.registry.checkNow();
    const recovered = await rawHttpRequest(base, { path: '/h/x' });
    expect(recovered.status).toBe(200);
    expect((JSON.parse(recovered.text) as { upstream: string }).upstream).toBe('A');
  });

  it('prefers a host-specific route over a hostless one and preserves the original Host in X-Forwarded-Host', async () => {
    const generic = await makeLabelUpstream('generic');
    const specific = await startUp((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          upstream: 'specific',
          url: req.url,
          headers: req.headers,
        }),
      );
    });
    const { t, base } = await startGateway();
    await addRoute(t, { name: 'generic', prefix: '/', upstreams: [generic.url] });
    await addRoute(t, {
      name: 'specific',
      host: 'echo.localhost',
      prefix: '/',
      upstreams: [specific.url],
      headers: { 'x-specific': '1' },
    });

    const viaHost = await rawHttpRequest(base, {
      path: '/x',
      headers: { host: 'echo.localhost:9999' },
    });
    const viaHostBody = JSON.parse(viaHost.text) as {
      upstream: string;
      headers: Record<string, string | undefined>;
    };
    expect(viaHostBody.upstream).toBe('specific');
    expect(viaHostBody.headers['x-forwarded-host']).toBe('echo.localhost:9999');
    expect(viaHostBody.headers['x-specific']).toBe('1');
    expect(viaHostBody.headers.host).toBe('echo.localhost:9999');

    const viaOther = await rawHttpRequest(base, { path: '/x' });
    expect((JSON.parse(viaOther.text) as { upstream: string }).upstream).toBe('generic');
  });

  it('rejects routes whose upstream is outside the SSRF allow-list with 403 UPSTREAM_NOT_ALLOWED', async () => {
    const { t, base } = await startGateway();
    // Bypass the API validation on purpose: the gateway's resolve() must still
    // enforce the policy for routes already persisted in the DB.
    t.repo.create(
      proxyRouteCreateSchema.parse({
        name: 'meta',
        prefix: '/meta',
        upstreams: ['http://169.254.169.254'],
      }),
    );
    t.repo.create(
      proxyRouteCreateSchema.parse({
        name: 'public',
        prefix: '/public',
        upstreams: ['http://8.8.8.8'],
      }),
    );
    t.registry.refresh();

    const response = await rawHttpRequest(base, {
      path: '/meta/latest/meta-data',
      headers: { 'x-request-id': 'gw-ssrf' },
    });
    expect(response.status).toBe(403);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['x-request-id']).toBe('gw-ssrf');
    const error = errorOf(response);
    expect(error.code).toBe('UPSTREAM_NOT_ALLOWED');
    expect(error.requestId).toBe('gw-ssrf');
    expect(response.text).not.toContain('stack');

    const pub = await rawHttpRequest(base, { path: '/public/x' });
    expect(pub.status).toBe(403);
    expect(errorOf(pub).code).toBe('UPSTREAM_NOT_ALLOWED');

    const line = t.logs.lines().find((entry) => entry.requestId === 'gw-ssrf');
    expect(line?.level).toBe(40);
    expect(line?.status).toBe(403);
    expect(line?.code).toBe('UPSTREAM_NOT_ALLOWED');
    expect(line?.err).toBeUndefined();
    expect(JSON.stringify(line)).not.toContain('stack');
  });
});
