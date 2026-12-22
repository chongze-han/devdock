import {
  createServer as createHttpServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
} from 'node:http';
import { createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { proxyRouteCreateSchema } from '@shared/index.js';
import WebSocket, { WebSocketServer } from 'ws';
import { createTestGateway, errorOf, sleep, type TestGateway } from './helpers.js';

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

async function startGateway(
  options: Parameters<typeof createTestGateway>[0] = {},
): Promise<{ t: TestGateway; port: number }> {
  const t = await createTestGateway(options);
  cleanups.push(t.close);
  const base = await t.gateway.listen({ host: '127.0.0.1', port: 0 });
  return { t, port: Number(new URL(base).port) };
}

function addRoute(
  t: TestGateway,
  input: Record<string, unknown>,
): Promise<ReturnType<TestGateway['repo']['create']>> {
  const parsed = proxyRouteCreateSchema.parse({ prefix: '/', ...input });
  const route = t.repo.create(parsed);
  t.registry.refresh();
  return Promise.resolve(route);
}

// ---------------------------------------------------------------------------
// Local WebSocket upstream
// ---------------------------------------------------------------------------

interface WsConnectionRecord {
  url: string;
  headers: IncomingHttpHeaders;
  protocol: string;
  closeCode: number | null;
  closeReason: string;
}

interface WsUpstream {
  url: string;
  host: string;
  port: number;
  records: WsConnectionRecord[];
  close: () => Promise<void>;
}

interface WsUpstreamOptions {
  selectProtocol?: (protocols: Set<string>, req: IncomingMessage) => string | false;
  onConnection?: (ws: WebSocket, req: IncomingMessage) => void;
  welcome?: string;
}

async function startWsUpstream(options: WsUpstreamOptions = {}): Promise<WsUpstream> {
  const records: WsConnectionRecord[] = [];
  const sockets = new Set<WebSocket>();
  const server = createHttpServer((_req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain' });
    res.end('upgrade required');
  });
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    handleProtocols: (protocols, req) => {
      if (options.selectProtocol !== undefined) {
        return options.selectProtocol(protocols, req);
      }
      return false;
    },
  });
  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      const record: WsConnectionRecord = {
        url: req.url ?? '',
        headers: { ...req.headers },
        protocol: ws.protocol,
        closeCode: null,
        closeReason: '',
      };
      records.push(record);
      sockets.add(ws);
      ws.on('close', (code, reason) => {
        record.closeCode = code;
        record.closeReason = reason.toString('utf8');
        sockets.delete(ws);
      });
      ws.on('error', () => undefined);
      if (options.onConnection !== undefined) {
        options.onConnection(ws, req);
      } else {
        ws.on('message', (data, isBinary) => {
          ws.send(data, { binary: isBinary });
        });
      }
      if (options.welcome !== undefined) {
        ws.send(options.welcome);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    host: `127.0.0.1:${address.port}`,
    port: address.port,
    records,
    close: async () => {
      for (const socket of sockets) {
        socket.terminate();
      }
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

// ---------------------------------------------------------------------------
// WebSocket client helper
// ---------------------------------------------------------------------------

class UpgradeRejected extends Error {
  readonly status: number;
  readonly body: string;
  readonly headers: Record<string, unknown>;

  constructor(status: number, body: string, headers: Record<string, unknown>) {
    super(`websocket upgrade rejected with status ${status}`);
    this.name = 'UpgradeRejected';
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}

interface WsMessage {
  data: Buffer;
  isBinary: boolean;
}

interface WsClient {
  ws: WebSocket;
  messages: WsMessage[];
  waitForMessage: (
    predicate: (message: WsMessage) => boolean,
    timeoutMs?: number,
  ) => Promise<WsMessage>;
  waitForClose: (timeoutMs?: number) => Promise<{ code: number; reason: string }>;
}

function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data as Buffer[]);
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  return Buffer.from(String(data));
}

function connectWs(
  url: string,
  protocols?: string | string[],
  headers?: Record<string, string>,
): Promise<WsClient> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(url, protocols, {
      headers,
      handshakeTimeout: 5000,
      perMessageDeflate: false,
    });
    const messages: WsMessage[] = [];
    let closeInfo: { code: number; reason: string } | undefined;
    const closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

    ws.on('message', (data, isBinary) => {
      messages.push({ data: toBuffer(data), isBinary });
    });
    ws.on('close', (code, reason) => {
      closeInfo = { code, reason: reason.toString('utf8') };
      for (const waiter of closeWaiters) {
        waiter(closeInfo);
      }
      closeWaiters.length = 0;
    });
    ws.once('error', (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    ws.once('unexpected-response', (_request, response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        if (!settled) {
          settled = true;
          reject(
            new UpgradeRejected(response.statusCode ?? 0, Buffer.concat(chunks).toString('utf8'), {
              ...response.headers,
            }),
          );
        }
      });
      response.on('error', () => undefined);
    });
    ws.once('open', () => {
      if (settled) {
        ws.terminate();
        return;
      }
      settled = true;
      resolve({
        ws,
        messages,
        waitForMessage: async (predicate, timeoutMs = 4000) => {
          const started = Date.now();
          for (;;) {
            const found = messages.find(predicate);
            if (found !== undefined) {
              return found;
            }
            if (Date.now() - started > timeoutMs) {
              throw new Error('timed out waiting for a websocket message');
            }
            await sleep(10);
          }
        },
        waitForClose: (timeoutMs = 4000) => {
          if (closeInfo !== undefined) {
            return Promise.resolve(closeInfo);
          }
          return new Promise<{ code: number; reason: string }>((resolveClose, rejectClose) => {
            const timer = setTimeout(() => {
              rejectClose(new Error('timed out waiting for websocket close'));
            }, timeoutMs);
            closeWaiters.push((info) => {
              clearTimeout(timer);
              resolveClose(info);
            });
          });
        },
      });
    });
  });
}

async function expectUpgradeRejected(promise: Promise<WsClient>): Promise<UpgradeRejected> {
  try {
    const client = await promise;
    client.ws.terminate();
  } catch (error) {
    if (error instanceof UpgradeRejected) {
      return error;
    }
    throw error;
  }
  throw new Error('expected the WebSocket upgrade to be rejected, but it connected');
}

function deterministicBytes(length: number): Buffer {
  const buffer = Buffer.allocUnsafe(length);
  for (let index = 0; index < length; index += 1) {
    buffer[index] = index % 251;
  }
  return buffer;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('WebSocket upgrade proxy', () => {
  it('echoes text, binary and 64KiB messages; forwards path+query, headers, subprotocols and close code', async () => {
    const upstream = await startWsUpstream({
      // Select a non-first protocol to prove the upstream choice is echoed.
      selectProtocol: (protocols) => (protocols.has('superchat') ? 'superchat' : false),
      welcome: 'welcome',
    });
    cleanups.push(upstream.close);
    const { t, port } = await startGateway();
    await addRoute(t, {
      name: 'ws-echo',
      prefix: '/ws',
      upstreams: [upstream.url],
      headers: { 'X-Ws-Route': 'yes' },
    });

    const client = await connectWs(
      `ws://127.0.0.1:${port}/ws/echo?room=1&x=%E4%B8%AD`,
      ['chat', 'superchat'],
      {
        'x-request-id': 'ws-1',
        'x-custom-client': 'abc',
        'x-forwarded-for': '203.0.113.5',
        authorization: 'Bearer abc',
      },
    );
    cleanups.push(() => {
      client.ws.terminate();
    });

    // Upstream selected the second offered protocol; the downstream handshake
    // must echo that same selection.
    expect(client.ws.protocol).toBe('superchat');

    // A message the upstream sends right after connecting is queued and delivered.
    const welcome = await client.waitForMessage((message) => message.data.toString() === 'welcome');
    expect(welcome.isBinary).toBe(false);

    client.ws.send('hello');
    const textEcho = await client.waitForMessage(
      (message) => !message.isBinary && message.data.toString() === 'hello',
    );
    expect(textEcho.data.toString()).toBe('hello');

    const big = deterministicBytes(64 * 1024);
    client.ws.send(big);
    const binaryEcho = await client.waitForMessage(
      (message) =>
        message.isBinary && message.data.length === big.length && message.data.equals(big),
    );
    expect(binaryEcho.data.equals(big)).toBe(true);

    // Inspect what the upstream handshake received.
    const record = upstream.records[0];
    expect(record).toBeDefined();
    expect(record?.url).toBe('/ws/echo?room=1&x=%E4%B8%AD');
    expect(record?.protocol).toBe('superchat');
    const offered = String(record?.headers['sec-websocket-protocol'] ?? '');
    expect(offered).toContain('chat');
    expect(offered).toContain('superchat');
    expect(record?.headers['x-request-id']).toBe('ws-1');
    expect(record?.headers['x-ws-route']).toBe('yes');
    expect(record?.headers['x-custom-client']).toBe('abc');
    expect(record?.headers['x-forwarded-for']).toBe('203.0.113.5, 127.0.0.1');
    expect(record?.headers['x-forwarded-proto']).toBe('http');
    expect(record?.headers['x-forwarded-host']).toBe(`127.0.0.1:${port}`);
    expect(record?.headers.host).toBe(`127.0.0.1:${port}`);
    expect(record?.headers.authorization).toBe('Bearer abc');

    // Client-initiated close code/reason reaches the upstream.
    client.ws.close(1000, 'bye');
    const closed = await client.waitForClose();
    expect(closed.code).toBe(1000);
    await sleep(120);
    expect(record?.closeCode).toBe(1000);
    expect(record?.closeReason).toBe('bye');

    // The connection is logged with requestId/method/path/status/durationMs.
    const line = t.logs.lines().find((entry) => entry.requestId === 'ws-1');
    expect(line).toBeDefined();
    expect(line?.msg).toBe('websocket proxy connected');
    expect(line?.method).toBe('GET');
    expect(line?.path).toBe('/ws/echo');
    expect(line?.status).toBe(101);
    expect(typeof line?.durationMs).toBe('number');
  });

  it('propagates an upstream-initiated close code/reason to the client', async () => {
    const upstream = await startWsUpstream({
      onConnection: (ws) => {
        ws.send('bye');
        const timer = setTimeout(() => {
          ws.close(4001, 'upstream done');
        }, 40);
        timer.unref();
      },
    });
    cleanups.push(upstream.close);
    const { t, port } = await startGateway();
    await addRoute(t, { name: 'ws-close', prefix: '/wsclose', upstreams: [upstream.url] });

    const client = await connectWs(`ws://127.0.0.1:${port}/wsclose/socket`);
    cleanups.push(() => {
      client.ws.terminate();
    });
    const message = await client.waitForMessage((entry) => entry.data.toString() === 'bye');
    expect(message.isBinary).toBe(false);
    const closed = await client.waitForClose();
    expect(closed.code).toBe(4001);
    expect(closed.reason).toBe('upstream done');
  });

  it('rejects upgrades with JSON errors: 404 NO_ROUTE, 400 INVALID_PATH, 403 UPSTREAM_NOT_ALLOWED, 503 NO_HEALTHY_UPSTREAM', async () => {
    const wsUpstream = await startWsUpstream();
    cleanups.push(wsUpstream.close);
    let healthy = true;
    const { t, port } = await startGateway({
      probe: () =>
        Promise.resolve(
          healthy ? { ok: true, latencyMs: 1 } : { ok: false, latencyMs: 1, error: 'probe failed' },
        ),
    });

    // No route -> 404 NO_ROUTE
    const noRoute = await expectUpgradeRejected(connectWs(`ws://127.0.0.1:${port}/nope`));
    expect(noRoute.status).toBe(404);
    expect(noRoute.headers['content-type']).toContain('application/json');
    const noRouteError = errorOf({ text: noRoute.body });
    expect(noRouteError.code).toBe('NO_ROUTE');
    expect(noRouteError.requestId).toEqual(expect.any(String));
    expect(noRoute.headers['x-request-id']).toBe(noRouteError.requestId);

    // Invalid path (%5C = backslash) -> 400 INVALID_PATH
    const invalid = await expectUpgradeRejected(connectWs(`ws://127.0.0.1:${port}/a%5Cb`));
    expect(invalid.status).toBe(400);
    expect(errorOf({ text: invalid.body }).code).toBe('INVALID_PATH');

    // Route persisted with a disallowed upstream (bypassing API validation):
    // the WS resolve path must enforce the SSRF policy too -> 403.
    t.repo.create(
      proxyRouteCreateSchema.parse({
        name: 'meta',
        prefix: '/meta',
        upstreams: ['http://169.254.169.254'],
      }),
    );
    t.registry.refresh();
    const ssrf = await expectUpgradeRejected(connectWs(`ws://127.0.0.1:${port}/meta/socket`));
    expect(ssrf.status).toBe(403);
    expect(errorOf({ text: ssrf.body }).code).toBe('UPSTREAM_NOT_ALLOWED');

    // All upstreams unhealthy -> 503 NO_HEALTHY_UPSTREAM.
    await addRoute(t, {
      name: 'ws-health',
      prefix: '/wshealth',
      upstreams: [wsUpstream.url],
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
    healthy = false;
    await t.registry.checkNow();
    const unhealthy = await expectUpgradeRejected(
      connectWs(`ws://127.0.0.1:${port}/wshealth/socket`),
    );
    expect(unhealthy.status).toBe(503);
    expect(errorOf({ text: unhealthy.body }).code).toBe('NO_HEALTHY_UPSTREAM');

    // Once the upstream recovers the same route accepts the upgrade again.
    healthy = true;
    await t.registry.checkNow();
    const good = await connectWs(`ws://127.0.0.1:${port}/wshealth/socket`);
    expect(good.ws.readyState).toBe(WebSocket.OPEN);
    good.ws.close(1000, 'done');
    await good.waitForClose();
  });

  it('rejects with 502 BAD_GATEWAY when the upstream is unreachable or never completes the handshake', async () => {
    // 1) Upstream port is closed -> connection refused.
    const dead = await startWsUpstream();
    const deadUrl = dead.url;
    await dead.close();

    const { t, port } = await startGateway({ upstreamTimeoutMs: 150 });
    await addRoute(t, { name: 'dead-ws', prefix: '/deadws', upstreams: [deadUrl] });
    const refused = await expectUpgradeRejected(connectWs(`ws://127.0.0.1:${port}/deadws/socket`));
    expect(refused.status).toBe(502);
    expect(refused.headers['content-type']).toContain('application/json');
    const refusedError = errorOf({ text: refused.body });
    expect(refusedError.code).toBe('BAD_GATEWAY');
    expect(refusedError.requestId).toEqual(expect.any(String));
    expect(refused.body).not.toContain('ECONNREFUSED');
    expect(refused.body).not.toContain('stack');

    // 2) Upstream accepts TCP but never answers the HTTP upgrade request; the
    //    ws handshakeTimeout (from gateway.upstreamTimeoutMs) aborts it -> 502.
    const hangingSockets = new Set<Socket>();
    const hanging = createNetServer((socket) => {
      hangingSockets.add(socket);
      socket.on('data', () => undefined);
      socket.on('error', () => undefined);
      socket.on('close', () => hangingSockets.delete(socket));
    });
    await new Promise<void>((resolve) => {
      hanging.listen(0, '127.0.0.1', () => resolve());
    });
    cleanups.push(async () => {
      for (const socket of hangingSockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => {
        hanging.close(() => resolve());
      });
    });
    const hangingPort = (hanging.address() as AddressInfo).port;
    await addRoute(t, {
      name: 'hang-ws',
      prefix: '/hang',
      upstreams: [`http://127.0.0.1:${hangingPort}`],
    });
    const started = Date.now();
    const timedOut = await expectUpgradeRejected(connectWs(`ws://127.0.0.1:${port}/hang/socket`));
    const elapsed = Date.now() - started;
    expect(timedOut.status).toBe(502);
    const timedOutError = errorOf({ text: timedOut.body });
    expect(timedOutError.code).toBe('BAD_GATEWAY');
    // handshakeTimeout is config.gateway.upstreamTimeoutMs (150ms), not the 5s client timeout.
    expect(elapsed).toBeLessThan(2500);

    // The gateway still serves after these failures (HTTP route lookup is alive).
    const after = await fetch(`http://127.0.0.1:${port}/after`);
    expect(after.status).toBe(404);
    expect(after.headers.get('content-type')).toContain('application/json');
    void t;
  });
});
