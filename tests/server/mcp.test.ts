import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  APP_VERSION,
  proxyRouteCreateSchema,
  type DocListResponse,
  type DocRepoListResponse,
  type ProxyRouteView,
  type ProxyRoutesResponse,
  type ProxyWhitelist,
  type RepoCategoryListResponse,
  type RepoCategoryView,
  type RepoTagDiscoverResponse,
  type RepoTagImportResponse,
  type RepoTagListResponse,
  type RepoTagView,
  type SearchResponse,
  type TaxonomyHistoryResponse,
} from '@shared/index.js';
import { buildGateway } from '@server/gateway/index.js';
import {
  authorizeMcpRequest,
  extractMcpToken,
  safeTokenEqual,
  MCP_FORBIDDEN_RPC_CODE,
  MCP_UNAUTHORIZED_RPC_CODE,
} from '@server/mcp/auth.js';
import { MCP_TOOL_NAMES } from '@server/mcp/index.js';
import { MCP_MAX_BODY_BYTES } from '@server/mcp/transport.js';
import {
  EMPTY_REINDEX,
  EMPTY_STATS,
  createTestApp,
  makeDocRow,
  makeRepoView,
  rawHttpRequest,
  startUpstream,
  type CreateTestAppOptions,
  type RawHttpResponse,
  type TestApp,
} from './helpers.js';

const TOKEN = 'mcp-test-token-0123456789abcdef';

const EXPECTED_TOOL_NAMES = [
  'search_docs',
  'list_docs',
  'get_doc',
  'get_doc_stats',
  'reindex_docs',
  'list_doc_repos',
  'discover_doc_repo',
  'add_doc_repo',
  'sync_doc_repo',
  'remove_doc_repo',
  'list_repo_categories',
  'create_repo_category',
  'update_repo_category',
  'delete_repo_category',
  'restore_repo_category',
  'set_repo_category',
  'list_repo_tags',
  'create_repo_tag',
  'update_repo_tag',
  'delete_repo_tag',
  'restore_repo_tag',
  'discover_repo_tags',
  'import_repo_tags',
  'list_taxonomy_history',
  'list_proxy_routes',
  'get_proxy_route',
  'create_proxy_route',
  'update_proxy_route',
  'delete_proxy_route',
  'get_proxy_whitelist',
  'get_status',
] as const;

const INITIALIZE_PARAMS = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'vitest-mcp', version: '1.0.0' },
};

interface JsonRpcError {
  code: number;
  message: string;
}

interface JsonRpcEnvelope<T = unknown> {
  jsonrpc?: string;
  id?: unknown;
  result?: T;
  error?: JsonRpcError;
}

interface InitializeResult {
  protocolVersion: string;
  capabilities: { tools?: Record<string, unknown> };
  serverInfo: { name: string; version: string };
  instructions?: string;
}

interface ToolDescriptor {
  name: string;
  description?: string;
  inputSchema: {
    type?: string;
    properties?: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

interface ToolListResult {
  tools: ToolDescriptor[];
}

interface ToolCallResult {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface RpcOptions {
  id?: number | null;
  token?: string | null;
  path?: string;
  headers?: Record<string, string>;
  accept?: string | null;
  contentType?: string | null;
  rawBody?: string;
  httpMethod?: string;
}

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

interface McpStack {
  t: TestApp;
  gateway: FastifyInstance;
  base: string;
}

/** Build a real gateway backed by the same feature services as the control app. */
async function startMcpStack(options: CreateTestAppOptions = {}): Promise<McpStack> {
  const t = await createTestApp(options);
  const gateway = await buildGateway({
    config: t.config,
    registry: t.registry,
    services: t.services,
    startedAt: t.startedAt,
    logger: t.logs.logger,
  });
  cleanups.push(async () => {
    await gateway.close();
    await t.close();
  });
  const base = await gateway.listen({ host: '127.0.0.1', port: 0 });
  return { t, gateway, base };
}

/** POST a JSON-RPC message to `/mcp` (or `/mcp/`) and parse the response envelope. */
async function rpc<T = unknown>(
  base: string,
  method: string,
  params?: unknown,
  options: RpcOptions = {},
): Promise<{ res: RawHttpResponse; body: JsonRpcEnvelope<T> }> {
  const id = options.id === undefined ? 1 : options.id;
  const message: Record<string, unknown> = { jsonrpc: '2.0', method };
  if (id !== null) {
    message.id = id;
  }
  if (params !== undefined) {
    message.params = params;
  }
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.accept !== null) {
    headers.accept = options.accept ?? 'application/json, text/event-stream';
  }
  if (options.contentType !== null) {
    headers['content-type'] = options.contentType ?? 'application/json';
  }
  if (options.token === undefined) {
    headers['x-api-token'] = TOKEN;
  } else if (options.token !== null) {
    headers['x-api-token'] = options.token;
  }
  const res = await rawHttpRequest(base, {
    method: options.httpMethod ?? 'POST',
    path: options.path ?? '/mcp',
    headers,
    body: options.rawBody ?? JSON.stringify(message),
  });
  let body: JsonRpcEnvelope<T> = {};
  if (res.text.trim() !== '') {
    try {
      body = JSON.parse(res.text) as JsonRpcEnvelope<T>;
    } catch {
      body = {};
    }
  }
  return { res, body };
}

async function callTool(
  base: string,
  name: string,
  args: Record<string, unknown> | undefined,
  options: { token?: string | null; id?: number; headers?: Record<string, string> } = {},
): Promise<{
  res: RawHttpResponse;
  body: JsonRpcEnvelope<ToolCallResult>;
  result: ToolCallResult | undefined;
}> {
  const { res, body } = await rpc<ToolCallResult>(
    base,
    'tools/call',
    { name, ...(args === undefined ? {} : { arguments: args }) },
    { id: options.id ?? 9, token: options.token, headers: options.headers },
  );
  return { res, body, result: body.result };
}

function toolText(result: ToolCallResult | undefined): string {
  return (result?.content ?? []).map((item) => item.text ?? '').join('');
}

function toolPayload(result: ToolCallResult | undefined): unknown {
  const text = result?.content?.[0]?.text;
  if (text === undefined) {
    throw new Error(`missing tool text: ${JSON.stringify(result)}`);
  }
  return JSON.parse(text) as unknown;
}

describe('MCP auth helper', () => {
  it('extracts tokens from x-api-token or Authorization: Bearer (and ignores empty values)', () => {
    expect(extractMcpToken({ 'x-api-token': '  abc  ' })).toBe('abc');
    expect(extractMcpToken({ authorization: 'Bearer xyz' })).toBe('xyz');
    expect(extractMcpToken({ authorization: 'bearer   xyz  ' })).toBe('xyz');
    expect(extractMcpToken({ 'x-api-token': '  ', authorization: 'Bearer fallback' })).toBe(
      'fallback',
    );
    expect(extractMcpToken({})).toBeUndefined();
    expect(extractMcpToken({ authorization: 'Basic abc' })).toBeUndefined();
  });

  it('with apiToken configured: missing or wrong token → 401 UNAUTHORIZED (constant-time digest compare); correct token → ok', () => {
    const missing = authorizeMcpRequest({
      headers: {},
      remoteAddress: '127.0.0.1',
      apiToken: TOKEN,
    });
    expect(missing).toMatchObject({
      ok: false,
      status: 401,
      rpcCode: MCP_UNAUTHORIZED_RPC_CODE,
      code: 'UNAUTHORIZED',
    });

    for (const headers of [
      { 'x-api-token': 'wrong-token-0123456789' },
      { authorization: 'Bearer wrong-token-0123456789' },
      { authorization: 'Basic dXNlcjpwYXNz' },
    ]) {
      const wrong = authorizeMcpRequest({ headers, remoteAddress: '127.0.0.1', apiToken: TOKEN });
      expect(wrong).toMatchObject({ ok: false, status: 401, code: 'UNAUTHORIZED' });
    }

    // Same precedence as the control API guard: a non-empty x-api-token wins
    // over Authorization, so a valid header token is accepted even if the
    // Authorization header contains something else.
    expect(
      authorizeMcpRequest({
        headers: { 'x-api-token': TOKEN, authorization: 'Bearer wrong-token-0123456789' },
        remoteAddress: '10.0.0.5',
        apiToken: TOKEN,
      }),
    ).toEqual({ ok: true });

    expect(
      authorizeMcpRequest({
        headers: { 'x-api-token': TOKEN },
        remoteAddress: '10.0.0.5',
        apiToken: TOKEN,
      }),
    ).toEqual({ ok: true });
    expect(
      authorizeMcpRequest({
        headers: { authorization: `Bearer ${TOKEN}` },
        remoteAddress: '10.0.0.5',
        apiToken: TOKEN,
      }),
    ).toEqual({ ok: true });

    expect(safeTokenEqual(TOKEN, TOKEN)).toBe(true);
    expect(safeTokenEqual(TOKEN, `${TOKEN}x`)).toBe(false);
    expect(safeTokenEqual('short', 'a-much-longer-token')).toBe(false);
  });

  it('without apiToken: only loopback addresses are allowed; remote → 403 FORBIDDEN', () => {
    for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
      expect(
        authorizeMcpRequest({ headers: {}, remoteAddress: address, apiToken: undefined }),
      ).toEqual({
        ok: true,
      });
    }
    for (const address of [
      '10.0.0.5',
      '192.168.1.20',
      '203.0.113.9',
      '::ffff:10.0.0.5',
      undefined,
    ]) {
      expect(
        authorizeMcpRequest({ headers: {}, remoteAddress: address, apiToken: undefined }),
        String(address),
      ).toMatchObject({
        ok: false,
        status: 403,
        rpcCode: MCP_FORBIDDEN_RPC_CODE,
        code: 'FORBIDDEN',
      });
    }
    expect(
      authorizeMcpRequest({
        headers: { 'x-api-token': 'anything' },
        remoteAddress: '10.0.0.5',
        apiToken: '',
      }),
    ).toMatchObject({ ok: false, status: 403 });
  });
});

describe('MCP gateway endpoint: transport and auth', () => {
  it('rejects missing/wrong tokens with 401 JSON-RPC errors (WWW-Authenticate, no token/stack leak) and accepts x-api-token or Bearer', async () => {
    const { t, base } = await startMcpStack({ apiToken: TOKEN });

    const missing = await rpc(base, 'initialize', INITIALIZE_PARAMS, { id: 1, token: null });
    expect(missing.res.status).toBe(401);
    expect(missing.res.headers['content-type']).toContain('application/json');
    expect(missing.res.headers['www-authenticate']).toBe('Bearer');
    expect(missing.res.headers['x-request-id']).toEqual(expect.any(String));
    expect(missing.body).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: MCP_UNAUTHORIZED_RPC_CODE },
    });
    expect(missing.body.error?.message).toContain('令牌');
    expect(missing.res.text).not.toContain(TOKEN);
    expect(missing.res.text).not.toContain('stack');
    expect(missing.res.text).not.toContain(t.ws.dataDir);

    const wrongHeader = await rpc(base, 'initialize', INITIALIZE_PARAMS, {
      id: 2,
      token: 'wrong-token-0123456789',
    });
    expect(wrongHeader.res.status).toBe(401);
    expect(wrongHeader.body.error).toMatchObject({ code: MCP_UNAUTHORIZED_RPC_CODE });
    expect(wrongHeader.body.error?.message).toContain('无效');

    const wrongBearer = await rpc(base, 'initialize', INITIALIZE_PARAMS, {
      id: 3,
      token: null,
      headers: { authorization: 'Bearer wrong-token-0123456789' },
    });
    expect(wrongBearer.res.status).toBe(401);
    expect(wrongBearer.res.headers['www-authenticate']).toBe('Bearer');

    // Correct token via x-api-token.
    const okHeader = await rpc<InitializeResult>(base, 'initialize', INITIALIZE_PARAMS, {
      id: 4,
      token: TOKEN,
    });
    expect(okHeader.res.status).toBe(200);
    expect(okHeader.res.headers['content-type']).toContain('application/json');
    expect(okHeader.body.result?.serverInfo).toEqual({ name: 'sciwork', version: APP_VERSION });

    // Correct token via Authorization: Bearer.
    const okBearer = await rpc(base, 'ping', undefined, {
      id: 5,
      token: null,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(okBearer.res.status).toBe(200);
    expect(okBearer.body.result).toEqual({});

    // Auth failures are logged as warnings with a stable code and no stack.
    const authWarn = t.logs
      .lines()
      .find(
        (line) => line.msg === 'request rejected' && line.path === '/mcp' && line.status === 401,
      );
    expect(authWarn).toMatchObject({ level: 40, code: 'UNAUTHORIZED', status: 401 });
    expect(authWarn?.err).toBeUndefined();
    expect(JSON.stringify(authWarn)).not.toContain(TOKEN);
  });

  it('without apiToken: loopback requests are allowed (initialize/tools/list/ping)', async () => {
    const { base } = await startMcpStack();

    const init = await rpc<InitializeResult>(base, 'initialize', INITIALIZE_PARAMS, {
      id: 1,
      token: null,
    });
    expect(init.res.status).toBe(200);
    expect(init.body.result?.serverInfo.name).toBe('sciwork');

    const list = await rpc<ToolListResult>(base, 'tools/list', {}, { id: 2, token: null });
    expect(list.res.status).toBe(200);
    expect(list.body.result?.tools).toHaveLength(31);

    const ping = await rpc(base, 'ping', undefined, { id: 3, token: null });
    expect(ping.res.status).toBe(200);
    expect(ping.body.result).toEqual({});
  });

  it('initializes, accepts notifications/initialized, lists the 31 tools with JSON Schemas, and answers ping statelessly', async () => {
    const { base } = await startMcpStack({ apiToken: TOKEN });

    const init = await rpc<InitializeResult>(base, 'initialize', INITIALIZE_PARAMS, { id: 1 });
    expect(init.res.status).toBe(200);
    expect(init.res.headers['content-type']).toContain('application/json');
    expect(init.res.headers['mcp-session-id']).toBeUndefined();
    expect(init.body).toMatchObject({ jsonrpc: '2.0', id: 1 });
    expect(init.body.result?.serverInfo).toEqual({ name: 'sciwork', version: APP_VERSION });
    expect(init.body.result?.capabilities.tools).toBeDefined();
    expect(init.body.result?.instructions).toContain('sciwork');
    expect(typeof init.body.result?.protocolVersion).toBe('string');

    // Notifications have no id; the SDK answers 202 with an empty body.
    const notification = await rpc(base, 'notifications/initialized', undefined, { id: null });
    expect(notification.res.status).toBe(202);
    expect(notification.res.body.length).toBe(0);

    // tools/list on a fresh stateless request (no session / no prior initialize).
    const list = await rpc<ToolListResult>(base, 'tools/list', {}, { id: 2 });
    expect(list.res.status).toBe(200);
    const tools = list.body.result?.tools ?? [];
    expect(tools).toHaveLength(31);
    expect(tools.map((tool) => tool.name)).toEqual([...EXPECTED_TOOL_NAMES]);
    expect([...MCP_TOOL_NAMES]).toEqual([...EXPECTED_TOOL_NAMES]);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(31);

    for (const tool of tools) {
      expect(tool.description, tool.name).toEqual(expect.any(String));
      expect(tool.description?.length ?? 0, tool.name).toBeGreaterThan(10);
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(tool.inputSchema.properties, tool.name).toBeTypeOf('object');
    }

    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const searchSchema = byName.get('search_docs')?.inputSchema;
    expect(searchSchema?.properties?.q).toMatchObject({
      type: 'string',
      default: '',
      maxLength: 200,
    });
    expect(searchSchema?.properties?.pageSize).toMatchObject({ type: 'integer', default: 20 });
    const listSchema = byName.get('list_docs')?.inputSchema;
    expect(listSchema?.properties?.folder).toBeDefined();
    expect(listSchema?.properties?.tags).toBeDefined();
    expect(listSchema?.properties?.category).toBeUndefined();
    expect(byName.get('search_docs')?.inputSchema.properties?.tags).toBeDefined();
    expect(byName.get('search_docs')?.inputSchema.properties?.category).toBeUndefined();
    expect(byName.get('list_doc_repos')?.inputSchema.properties?.category).toBeDefined();
    expect(byName.get('get_doc')?.inputSchema.required).toEqual(['id']);
    expect(
      byName.get('list_repo_categories')?.inputSchema.properties?.includeDeleted,
    ).toBeDefined();
    expect(byName.get('create_repo_category')?.inputSchema.required).toEqual(['name']);
    expect(byName.get('update_repo_category')?.inputSchema.required).toEqual(['id']);
    expect(byName.get('delete_repo_category')?.inputSchema.required).toEqual(['id']);
    expect(byName.get('restore_repo_category')?.inputSchema.required).toEqual(['id']);
    expect(byName.get('set_repo_category')?.inputSchema.required).toEqual(['name', 'categoryId']);
    expect(byName.get('list_repo_tags')?.inputSchema.required).toEqual(['repo']);
    expect(byName.get('create_repo_tag')?.inputSchema.required).toEqual(['repo', 'name']);
    expect(byName.get('update_repo_tag')?.inputSchema.required).toEqual(['repo', 'id']);
    expect(byName.get('delete_repo_tag')?.inputSchema.required).toEqual(['repo', 'id']);
    expect(byName.get('restore_repo_tag')?.inputSchema.required).toEqual(['repo', 'id']);
    expect(byName.get('discover_repo_tags')?.inputSchema.required).toEqual(['repo']);
    expect(byName.get('import_repo_tags')?.inputSchema.required).toEqual(['repo', 'names']);
    expect(byName.get('list_taxonomy_history')?.inputSchema.properties?.limit).toBeDefined();
    expect(byName.get('get_proxy_route')?.inputSchema.required).toEqual(['id']);
    const updateSchema = byName.get('update_proxy_route')?.inputSchema;
    expect(updateSchema?.required).toEqual(expect.arrayContaining(['id', 'route']));
    expect(updateSchema?.properties?.route).toBeDefined();
    expect(updateSchema?.properties?.id).toBeDefined();
    const createSchema = byName.get('create_proxy_route')?.inputSchema;
    expect(createSchema?.properties?.upstreams).toBeDefined();
    expect(createSchema?.required).toEqual(expect.arrayContaining(['name', 'upstreams']));
    expect(byName.get('get_status')?.inputSchema.properties).toEqual({});
    expect(byName.get('get_status')?.inputSchema.additionalProperties).toBe(false);

    // ping works on its own stateless request without initialize.
    const ping = await rpc(base, 'ping', undefined, { id: 3 });
    expect(ping.body.result).toEqual({});
    expect(ping.res.headers['x-request-id']).toEqual(expect.any(String));

    // Fresh server per request: a second initialize does not require a session.
    const initAgain = await rpc<InitializeResult>(base, 'initialize', INITIALIZE_PARAMS, { id: 4 });
    expect(initAgain.res.status).toBe(200);
    expect(initAgain.body.result?.serverInfo).toEqual({ name: 'sciwork', version: APP_VERSION });
  });

  it('handles /mcp and /mcp/ itself: non-POST methods return 405 JSON-RPC with Allow: POST and never reach the proxy', async () => {
    const { base, t } = await startMcpStack({ apiToken: TOKEN });
    for (const [method, path] of [
      ['GET', '/mcp'],
      ['GET', '/mcp/'],
      ['PUT', '/mcp'],
      ['PATCH', '/mcp/'],
      ['DELETE', '/mcp'],
      ['OPTIONS', '/mcp/'],
    ] as const) {
      const rid = `mcp-405-${method}`;
      const res = await rawHttpRequest(base, {
        method,
        path,
        headers: { 'x-api-token': TOKEN, 'x-request-id': rid },
      });
      expect(res.status, `${method} ${path}`).toBe(405);
      expect(res.headers.allow, `${method} ${path}`).toBe('POST');
      expect(res.headers['content-type'], `${method} ${path}`).toContain('application/json');
      expect(res.headers['x-request-id'], `${method} ${path}`).toBe(rid);
      const body = JSON.parse(res.text) as JsonRpcEnvelope;
      expect(body.jsonrpc, `${method} ${path}`).toBe('2.0');
      expect(body.id, `${method} ${path}`).toBeNull();
      expect(body.error?.code, `${method} ${path}`).toBe(-32000);
      expect(body.error?.message, `${method} ${path}`).toContain('POST');
    }
    // HEAD carries the same status/headers but no body.
    const head = await rawHttpRequest(base, {
      method: 'HEAD',
      path: '/mcp',
      headers: { 'x-api-token': TOKEN },
    });
    expect(head.status).toBe(405);
    expect(head.headers.allow).toBe('POST');
    expect(head.body.length).toBe(0);

    // Non-POST is answered as 405 even without credentials (auth is for POST calls).
    const getNoToken = await rawHttpRequest(base, { method: 'GET', path: '/mcp' });
    expect(getNoToken.status).toBe(405);

    const logLine = t.logs.lines().find((line) => line.requestId === 'mcp-405-GET');
    expect(logLine).toMatchObject({
      msg: 'request rejected',
      level: 40,
      path: '/mcp',
      status: 405,
      code: 'MCP_METHOD_NOT_ALLOWED',
    });
  });

  it('rejects malformed, empty and oversized JSON bodies with JSON-RPC errors and logs warnings (no stack leak)', async () => {
    const { t, base } = await startMcpStack({ apiToken: TOKEN });

    const badJson = await rpc(base, 'ping', undefined, { id: 1, rawBody: '{bad json' });
    expect(badJson.res.status).toBe(400);
    expect(badJson.body).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700 },
    });
    expect(badJson.res.headers['x-request-id']).toEqual(expect.any(String));
    expect(badJson.res.text).not.toContain('stack');

    const empty = await rpc(base, 'ping', undefined, { id: 2, rawBody: '' });
    expect(empty.res.status).toBe(400);
    expect(empty.body.error?.code).toBe(-32700);
    expect(empty.res.text).not.toContain('stack');

    // > 1 MiB body is rejected before JSON.parse; the gateway stays healthy.
    const oversizedBody = `{"jsonrpc":"2.0","id":3,"method":"ping","pad":"${'x'.repeat(MCP_MAX_BODY_BYTES)}"}`;
    const oversized = await rpc(base, 'ping', undefined, { id: 3, rawBody: oversizedBody });
    expect(oversized.res.status).toBe(413);
    expect(oversized.body).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
    expect(oversized.body.error?.message).toContain('过大');
    expect(oversized.res.headers['x-request-id']).toEqual(expect.any(String));
    expect(oversized.res.text).not.toContain('stack');

    // Explicitly wrong Content-Type reaches the SDK's 415 JSON-RPC response.
    const wrongType = await rpc(base, 'ping', undefined, { id: 4, contentType: 'text/plain' });
    expect(wrongType.res.status).toBe(415);
    expect(wrongType.body.error?.code).toBe(-32000);

    // Still serving MCP after all rejected requests.
    const ping = await rpc(base, 'ping', undefined, { id: 5 });
    expect(ping.res.status).toBe(200);
    expect(ping.body.result).toEqual({});

    const warns = t.logs.lines().filter((line) => line.path === '/mcp' && line.level === 40);
    expect(warns.some((line) => line.code === 'MCP_BAD_REQUEST' && line.status === 400)).toBe(true);
    expect(warns.some((line) => line.code === 'MCP_BAD_REQUEST' && line.status === 413)).toBe(true);
    expect(warns.every((line) => line.err === undefined)).toBe(true);
  });

  it('accepts simple clients without Accept (or Content-Type) headers for JSON-RPC POSTs', async () => {
    const { base } = await startMcpStack({ apiToken: TOKEN });
    const noAccept = await rpc(base, 'ping', undefined, { id: 1, accept: null });
    expect(noAccept.res.status).toBe(200);
    expect(noAccept.body.result).toEqual({});

    const noContentType = await rpc(base, 'ping', undefined, { id: 2, contentType: null });
    expect(noContentType.res.status).toBe(200);
    expect(noContentType.body.result).toEqual({});
  });
});

describe('MCP docs tools (tools/call)', () => {
  it('search_docs, list_docs, get_doc, get_doc_stats, reindex_docs and list_doc_repos call the shared services and return JSON text', async () => {
    const docs = [
      makeDocRow({ id: 'sample/guide.md', title: 'Guide', html: '<h1>Guide</h1>' }),
      makeDocRow({ id: 'sample/other.md', title: 'Other', html: '<h1>Other</h1>' }),
    ];
    const { t, base } = await startMcpStack({ apiToken: TOKEN, seed: docs });

    t.search.respond = (input) => ({
      query: input.q,
      mode: 'like',
      items: [
        {
          id: 'sample/guide.md',
          title: 'Guide',
          tags: [],
          date: null,
          directory: 'sample',
          snippet: 'a <mark>guide</mark> snippet',
          score: 1,
        },
      ],
      total: 1,
      page: input.page,
      pageSize: input.pageSize,
      totalPages: 1,
      tookMs: 2,
    });

    // search_docs: defaults from searchQuerySchema are applied, then Service is called directly.
    const search = await callTool(base, 'search_docs', { q: 'guide', pageSize: 5 }, { id: 11 });
    expect(search.res.status).toBe(200);
    expect(search.result?.isError).toBeUndefined();
    expect(t.search.calls).toHaveLength(1);
    expect(t.search.calls[0]).toMatchObject({ q: 'guide', page: 1, pageSize: 5 });
    const searchPayload = toolPayload(search.result) as SearchResponse;
    expect(searchPayload).toMatchObject({ query: 'guide', total: 1, page: 1, pageSize: 5 });
    expect(searchPayload.items[0]?.snippet).toContain('<mark>guide</mark>');
    expect(search.result?.structuredContent).toEqual(searchPayload);
    expect(toolText(search.result)).toBe(JSON.stringify(searchPayload));

    // list_docs (repo filter; no html in summaries).
    const list = await callTool(base, 'list_docs', { repo: 'sample' }, { id: 12 });
    expect(list.result?.isError).toBeUndefined();
    const listPayload = toolPayload(list.result) as DocListResponse;
    expect(listPayload.total).toBe(2);
    expect(listPayload.items.map((item) => item.id).sort()).toEqual([
      'sample/guide.md',
      'sample/other.md',
    ]);
    expect(listPayload.items.every((item) => !('html' in item))).toBe(true);
    expect(list.result?.structuredContent).toEqual(listPayload);

    // get_doc.
    const detail = await callTool(base, 'get_doc', { id: 'sample/guide.md' }, { id: 13 });
    expect(detail.result?.isError).toBeUndefined();
    const detailPayload = toolPayload(detail.result) as { id: string; html: string; title: string };
    expect(detailPayload).toMatchObject({ id: 'sample/guide.md', title: 'Guide' });
    expect(detailPayload.html).toContain('<h1>Guide</h1>');

    // get_doc_stats: uses the injected indexer fake.
    t.indexer.stats = { ...EMPTY_STATS, totalDocs: 2, totalTags: 3 };
    const stats = await callTool(base, 'get_doc_stats', {}, { id: 14 });
    expect(stats.result?.isError).toBeUndefined();
    expect(t.indexer.calls).toContain('getStats');
    const statsPayload = toolPayload(stats.result) as { totalDocs: number; totalTags: number };
    expect(statsPayload).toMatchObject({ totalDocs: 2, totalTags: 3 });

    // reindex_docs (empty object args).
    t.indexer.reindexResult = { ...EMPTY_REINDEX, indexed: 2, total: 2 };
    const reindex = await callTool(base, 'reindex_docs', {}, { id: 15 });
    expect(reindex.result?.isError).toBeUndefined();
    expect(t.indexer.calls).toContain('reindex');
    expect(toolPayload(reindex.result)).toMatchObject({ indexed: 2, total: 2 });

    // list_doc_repos: the manager fake's list() is called directly.
    t.repoManager.repos = [makeRepoView({ name: 'sample', title: 'Sample Docs' })];
    const repos = await callTool(base, 'list_doc_repos', {}, { id: 16 });
    expect(repos.result?.isError).toBeUndefined();
    expect(t.repoManager.calls.some((call) => call.method === 'list')).toBe(true);
    const reposPayload = toolPayload(repos.result) as { items: Array<{ name: string }> };
    expect(reposPayload.items).toHaveLength(1);
    expect(reposPayload.items[0]?.name).toBe('sample');
  });

  it('discover_doc_repo, add_doc_repo, sync_doc_repo and remove_doc_repo work without internal HTTP', async () => {
    const { t, base } = await startMcpStack({ apiToken: TOKEN });

    const discover = await callTool(
      base,
      'discover_doc_repo',
      { url: 'https://github.com/octo/notes' },
      { id: 21 },
    );
    expect(discover.result?.isError).toBeUndefined();
    expect(toolPayload(discover.result)).toMatchObject({ provider: 'github', repo: 'notes' });
    expect(t.repoManager.calls.some((call) => call.method === 'discover')).toBe(true);

    const added = await callTool(
      base,
      'add_doc_repo',
      { url: 'https://github.com/octo/notes', folder: 'docs', title: 'Notes' },
      { id: 22 },
    );
    expect(added.result?.isError).toBeUndefined();
    expect(toolPayload(added.result)).toMatchObject({ name: 'notes', title: 'Notes' });
    expect(t.repoManager.calls.some((call) => call.method === 'add')).toBe(true);

    const sync = await callTool(base, 'sync_doc_repo', { name: 'notes' }, { id: 23 });
    expect(sync.result?.isError).toBeUndefined();
    expect(toolPayload(sync.result)).toMatchObject({ repo: { name: 'notes' } });
    expect(t.repoManager.calls.some((call) => call.method === 'sync')).toBe(true);

    const removed = await callTool(base, 'remove_doc_repo', { name: 'notes' }, { id: 24 });
    expect(removed.result?.isError).toBeUndefined();
    expect(toolPayload(removed.result)).toMatchObject({ name: 'notes', deleted: true });
    expect(t.repoManager.calls.some((call) => call.method === 'remove')).toBe(true);

    // Default fake rejects unknown repos with REPO_NOT_FOUND → isError result.
    const missing = await callTool(base, 'sync_doc_repo', { name: 'nope' }, { id: 25 });
    expect(missing.res.status).toBe(200);
    expect(missing.result?.isError).toBe(true);
    expect(toolText(missing.result)).toContain('REPO_NOT_FOUND');
    expect(toolText(missing.result)).not.toContain('stack');
  });

  it('list_docs/search_docs filter by tags AND (no category) and list_doc_repos filters by category', async () => {
    const { t, base } = await startMcpStack({
      apiToken: TOKEN,
      seed: [
        makeDocRow({ id: 'sample/guide.md', title: 'Guide', tags: ['ai', 'ml'] }),
        makeDocRow({ id: 'sample/other.md', title: 'Other', tags: ['ai'] }),
        makeDocRow({ id: 'sample/math.md', title: 'Math', tags: ['ai', 'math'] }),
      ],
    });

    const listBoth = await callTool(base, 'list_docs', { tags: ['ai', 'ml'] }, { id: 26 });
    expect(listBoth.result?.isError).toBeUndefined();
    expect((toolPayload(listBoth.result) as DocListResponse).items.map((item) => item.id)).toEqual([
      'sample/guide.md',
    ]);

    const listComma = await callTool(base, 'list_docs', { tags: 'ai,math' }, { id: 27 });
    expect(listComma.result?.isError).toBeUndefined();
    expect((toolPayload(listComma.result) as DocListResponse).items.map((item) => item.id)).toEqual(
      ['sample/math.md'],
    );

    const listNone = await callTool(base, 'list_docs', { tags: ['ai', 'reading'] }, { id: 28 });
    expect(listNone.result?.isError).toBeUndefined();
    expect((toolPayload(listNone.result) as DocListResponse).total).toBe(0);

    const removedCategoryFilter = await callTool(
      base,
      'list_docs',
      { category: 'research' },
      { id: 29 },
    );
    expect(removedCategoryFilter.result?.isError).toBe(true);
    expect(toolText(removedCategoryFilter.result)).toContain('参数校验失败');
    expect(toolText(removedCategoryFilter.result)).toContain('category');

    const searchTags = await callTool(
      base,
      'search_docs',
      { q: 'guide', tags: ['AI', 'ml'] },
      { id: 30 },
    );
    expect(searchTags.result?.isError).toBeUndefined();
    expect(t.search.calls.at(-1)).toMatchObject({ q: 'guide', tags: ['AI', 'ml'] });

    const searchComma = await callTool(
      base,
      'search_docs',
      { q: 'x', tags: 'ai,math' },
      { id: 31 },
    );
    expect(searchComma.result?.isError).toBeUndefined();
    expect(t.search.calls.at(-1)).toMatchObject({ tags: ['ai', 'math'] });

    const searchRemovedCategory = await callTool(
      base,
      'search_docs',
      { q: 'x', category: 'research' },
      { id: 32 },
    );
    expect(searchRemovedCategory.result?.isError).toBe(true);
    expect(toolText(searchRemovedCategory.result)).toContain('参数校验失败');

    const software = t.repoManager.categories.find((category) => category.slug === 'software')!;
    t.repoManager.repos = [
      makeRepoView({ name: 'alpha', title: 'Alpha', category: software }),
      makeRepoView({ name: 'beta', title: 'Beta' }),
    ];
    const filteredRepos = await callTool(
      base,
      'list_doc_repos',
      { category: 'software' },
      { id: 33 },
    );
    expect(filteredRepos.result?.isError).toBeUndefined();
    expect(
      (toolPayload(filteredRepos.result) as DocRepoListResponse).items.map((repo) => repo.name),
    ).toEqual(['alpha']);

    const unknownCategory = await callTool(
      base,
      'list_doc_repos',
      { category: 'unknown' },
      { id: 34 },
    );
    expect(unknownCategory.result?.isError).toBeUndefined();
    expect(toolPayload(unknownCategory.result)).toEqual({ items: [] });

    const badCategoryQuery = await callTool(base, 'list_doc_repos', { category: '' }, { id: 35 });
    expect(badCategoryQuery.result?.isError).toBe(true);
    expect(toolText(badCategoryQuery.result)).toContain('参数校验失败');
  });
});

describe('MCP taxonomy tools (tools/call)', () => {
  it('calls the shared services for categories, repo assignment, tags, discover/import and history', async () => {
    const { t, base } = await startMcpStack({ apiToken: TOKEN });
    t.repoManager.repos = [makeRepoView({ name: 'sample', title: 'Sample' })];

    const initialCategories = await callTool(base, 'list_repo_categories', {}, { id: 41 });
    expect(initialCategories.result?.isError).toBeUndefined();
    const initialPayload = toolPayload(initialCategories.result) as RepoCategoryListResponse;
    expect(initialPayload.items.map((category) => category.id)).toEqual([
      'repo-cat-research',
      'repo-cat-software',
      'repo-cat-course',
    ]);
    expect(t.repoManager.calls).toContainEqual({ method: 'listCategories', args: [{}] });

    const createdCategory = await callTool(
      base,
      'create_repo_category',
      { name: ' 实验室 文档 ', color: '#ABCDEF', sortOrder: 5 },
      { id: 42 },
    );
    expect(createdCategory.result?.isError).toBeUndefined();
    const category = toolPayload(createdCategory.result) as RepoCategoryView;
    expect(category).toMatchObject({
      slug: '实验室 文档',
      name: '实验室 文档',
      color: '#ABCDEF',
      sortOrder: 5,
      repoCount: 0,
    });

    const updatedCategory = await callTool(
      base,
      'update_repo_category',
      { id: category.id, name: '实验室 笔记', color: null, sortOrder: 1 },
      { id: 43 },
    );
    expect(updatedCategory.result?.isError).toBeUndefined();
    expect(toolPayload(updatedCategory.result)).toMatchObject({
      id: category.id,
      slug: '实验室 笔记',
      name: '实验室 笔记',
      color: null,
      sortOrder: 1,
    });

    const assigned = await callTool(
      base,
      'set_repo_category',
      { name: 'sample', categoryId: category.id },
      { id: 44 },
    );
    expect(assigned.result?.isError).toBeUndefined();
    expect(toolPayload(assigned.result)).toMatchObject({
      name: 'sample',
      category: { id: category.id, name: '实验室 笔记', repoCount: 1 },
    });
    expect(t.repoManager.calls).toContainEqual({
      method: 'updateCategory',
      args: ['sample', category.id],
    });

    const filteredRepos = await callTool(
      base,
      'list_doc_repos',
      { category: '实验室 笔记' },
      { id: 45 },
    );
    expect(filteredRepos.result?.isError).toBeUndefined();
    expect(
      (toolPayload(filteredRepos.result) as DocRepoListResponse).items.map((repo) => repo.name),
    ).toEqual(['sample']);

    const cleared = await callTool(
      base,
      'set_repo_category',
      { name: 'sample', categoryId: null },
      { id: 46 },
    );
    expect(cleared.result?.isError).toBeUndefined();
    expect(toolPayload(cleared.result)).toMatchObject({ name: 'sample', category: null });

    // Re-assign so delete reports clearedRepos: 1.
    await callTool(
      base,
      'set_repo_category',
      { name: 'sample', categoryId: category.id },
      { id: 47 },
    );
    const deletedCategory = await callTool(
      base,
      'delete_repo_category',
      { id: category.id },
      { id: 48 },
    );
    expect(deletedCategory.result?.isError).toBeUndefined();
    expect(toolPayload(deletedCategory.result)).toEqual({
      id: category.id,
      deleted: true,
      clearedRepos: 1,
    });
    expect(t.repoManager.repos[0]?.category).toBeNull();

    const activeCategories = await callTool(base, 'list_repo_categories', {}, { id: 50 });
    expect(
      (toolPayload(activeCategories.result) as RepoCategoryListResponse).items.some(
        (item) => item.id === category.id,
      ),
    ).toBe(false);
    const allCategories = await callTool(
      base,
      'list_repo_categories',
      { includeDeleted: true },
      { id: 51 },
    );
    expect(
      (toolPayload(allCategories.result) as RepoCategoryListResponse).items.find(
        (item) => item.id === category.id,
      )?.deletedAt,
    ).toEqual(expect.any(Number));

    const restoredCategory = await callTool(
      base,
      'restore_repo_category',
      { id: category.id },
      { id: 52 },
    );
    expect(restoredCategory.result?.isError).toBeUndefined();
    expect(toolPayload(restoredCategory.result)).toMatchObject({
      id: category.id,
      deletedAt: null,
    });

    // --- Tags ---
    t.repoManager.discoverTagsResult = {
      unknown: [{ name: 'Alpha', slug: 'alpha', docCount: 2 }],
    };
    const emptyTags = await callTool(base, 'list_repo_tags', { repo: 'sample' }, { id: 53 });
    expect(emptyTags.result?.isError).toBeUndefined();
    expect(toolPayload(emptyTags.result)).toEqual({ items: [] });

    const createdTag = await callTool(
      base,
      'create_repo_tag',
      { repo: 'sample', name: 'AI', color: '#0969da' },
      { id: 54 },
    );
    expect(createdTag.result?.isError).toBeUndefined();
    const tag = toolPayload(createdTag.result) as RepoTagView;
    expect(tag).toMatchObject({
      repoName: 'sample',
      slug: 'ai',
      name: 'AI',
      color: '#0969da',
      deletedAt: null,
    });

    const updatedTag = await callTool(
      base,
      'update_repo_tag',
      { repo: 'sample', id: tag.id, name: '人工智能', color: null },
      { id: 55 },
    );
    expect(updatedTag.result?.isError).toBeUndefined();
    expect(toolPayload(updatedTag.result)).toMatchObject({
      id: tag.id,
      slug: '人工智能',
      name: '人工智能',
      color: null,
    });

    const discovered = await callTool(base, 'discover_repo_tags', { repo: 'sample' }, { id: 56 });
    expect(discovered.result?.isError).toBeUndefined();
    expect(toolPayload(discovered.result)).toEqual({
      unknown: [{ name: 'Alpha', slug: 'alpha', docCount: 2 }],
    } satisfies RepoTagDiscoverResponse);

    const imported = await callTool(
      base,
      'import_repo_tags',
      { repo: 'sample', names: ['ML', 'ml', 'bad,name'] },
      { id: 57 },
    );
    expect(imported.result?.isError).toBeUndefined();
    const importedPayload = toolPayload(imported.result) as RepoTagImportResponse;
    expect(importedPayload.created.map((item) => item.name)).toEqual(['ML']);
    expect(importedPayload.skipped).toEqual([
      { name: 'ml', reason: 'duplicate' },
      { name: 'bad,name', reason: 'invalid_name' },
    ]);

    const deletedTag = await callTool(
      base,
      'delete_repo_tag',
      { repo: 'sample', id: tag.id },
      { id: 58 },
    );
    expect(deletedTag.result?.isError).toBeUndefined();
    expect(toolPayload(deletedTag.result)).toMatchObject({
      id: tag.id,
      deletedAt: expect.any(Number),
    });

    const activeTags = await callTool(base, 'list_repo_tags', { repo: 'sample' }, { id: 59 });
    expect(
      (toolPayload(activeTags.result) as RepoTagListResponse).items.some(
        (item) => item.id === tag.id,
      ),
    ).toBe(false);
    const allTags = await callTool(
      base,
      'list_repo_tags',
      { repo: 'sample', includeDeleted: true },
      { id: 60 },
    );
    expect(
      (toolPayload(allTags.result) as RepoTagListResponse).items.find((item) => item.id === tag.id)
        ?.deletedAt,
    ).toEqual(expect.any(Number));

    const restoredTag = await callTool(
      base,
      'restore_repo_tag',
      { repo: 'sample', id: tag.id },
      { id: 61 },
    );
    expect(restoredTag.result?.isError).toBeUndefined();
    expect(toolPayload(restoredTag.result)).toMatchObject({ id: tag.id, deletedAt: null });

    // --- History ---
    const history = await callTool(
      base,
      'list_taxonomy_history',
      { repo: 'sample', limit: 2 },
      { id: 62 },
    );
    expect(history.result?.isError).toBeUndefined();
    const historyPayload = toolPayload(history.result) as TaxonomyHistoryResponse;
    expect(historyPayload.items).toHaveLength(2);
    expect(historyPayload.items.every((event) => event.repoName === 'sample')).toBe(true);
    expect(t.repoManager.calls).toContainEqual({ method: 'history', args: ['sample', 2] });
  });

  it('returns isError for invalid taxonomy arguments and business errors without leaking internals', async () => {
    const { t, base } = await startMcpStack({ apiToken: TOKEN });
    t.repoManager.repos = [makeRepoView({ name: 'sample', title: 'Sample' })];

    const validationCases: Array<{ name: string; args: Record<string, unknown> }> = [
      { name: 'create_repo_category', args: { name: '' } },
      { name: 'create_repo_category', args: { name: 'bad,name' } },
      { name: 'create_repo_category', args: { name: 'ok', extra: 1 } },
      { name: 'update_repo_category', args: { name: 'x' } },
      { name: 'delete_repo_category', args: {} },
      { name: 'restore_repo_category', args: {} },
      { name: 'set_repo_category', args: { name: 'sample' } },
      { name: 'set_repo_category', args: { name: 'bad name', categoryId: null } },
      { name: 'list_repo_tags', args: { repo: 'bad name' } },
      { name: 'list_repo_tags', args: { repo: 'sample', includeDeleted: 'maybe' } },
      { name: 'create_repo_tag', args: { repo: 'sample', name: 'bad,name' } },
      { name: 'update_repo_tag', args: { repo: 'sample', id: 'x'.repeat(101) } },
      { name: 'delete_repo_tag', args: { repo: 'sample' } },
      { name: 'restore_repo_tag', args: { repo: 'sample', id: '' } },
      { name: 'discover_repo_tags', args: {} },
      { name: 'import_repo_tags', args: { repo: 'sample', names: [] } },
      { name: 'list_taxonomy_history', args: { limit: 0 } },
      { name: 'list_taxonomy_history', args: { repo: 'bad name' } },
    ];

    for (const entry of validationCases) {
      const result = await callTool(base, entry.name, entry.args, { id: 70 });
      expect(result.res.status, entry.name).toBe(200);
      expect(result.result?.isError, `${entry.name} ${JSON.stringify(entry.args)}`).toBe(true);
      expect(toolText(result.result), entry.name).toContain('参数校验失败');
      expect(toolText(result.result), entry.name).not.toContain('stack');
    }

    const created = await callTool(
      base,
      'create_repo_tag',
      { repo: 'sample', name: 'AI' },
      { id: 71 },
    );
    expect(created.result?.isError).toBeUndefined();
    const duplicateTag = await callTool(
      base,
      'create_repo_tag',
      { repo: 'sample', name: 'ai' },
      { id: 72 },
    );
    expect(duplicateTag.result?.isError).toBe(true);
    expect(toolText(duplicateTag.result)).toContain('TAG_ALREADY_EXISTS');

    const businessCases: Array<{ name: string; args: Record<string, unknown>; code: string }> = [
      {
        name: 'set_repo_category',
        args: { name: 'missing', categoryId: null },
        code: 'REPO_NOT_FOUND',
      },
      {
        name: 'delete_repo_category',
        args: { id: 'missing-id' },
        code: 'CATEGORY_NOT_FOUND',
      },
      { name: 'list_repo_tags', args: { repo: 'missing' }, code: 'REPO_NOT_FOUND' },
      {
        name: 'delete_repo_tag',
        args: { repo: 'sample', id: 'missing-id' },
        code: 'TAG_NOT_FOUND',
      },
      {
        name: 'restore_repo_tag',
        args: { repo: 'sample', id: 'missing-id' },
        code: 'TAG_NOT_FOUND',
      },
      {
        name: 'discover_repo_tags',
        args: { repo: 'missing' },
        code: 'REPO_NOT_FOUND',
      },
      {
        name: 'import_repo_tags',
        args: { repo: 'missing', names: ['X'] },
        code: 'REPO_NOT_FOUND',
      },
    ];
    for (const entry of businessCases) {
      const result = await callTool(base, entry.name, entry.args, { id: 73 });
      expect(result.res.status, entry.name).toBe(200);
      expect(result.result?.isError, entry.name).toBe(true);
      expect(toolText(result.result), entry.name).toContain(entry.code);
      expect(toolText(result.result), entry.name).not.toContain('stack');
      expect(toolText(result.result), entry.name).not.toContain(t.ws.dataDir);
      expect(toolText(result.result), entry.name).not.toContain(TOKEN);
    }
  });
});

describe('MCP proxy/system tools (tools/call)', () => {
  it('creates/gets/updates/lists/deletes routes and reads whitelist/status through the shared services; HTTP sees MCP mutations and vice versa', async () => {
    const { t, base } = await startMcpStack({
      apiToken: TOKEN,
      seed: [makeDocRow({ id: 'sample/guide.md', title: 'Guide' })],
    });
    t.indexer.stats = { ...EMPTY_STATS, totalDocs: 1 };

    // create_proxy_route (input = shared proxyRouteCreateSchema shape).
    const created = await callTool(
      base,
      'create_proxy_route',
      {
        name: 'myapp',
        prefix: '/gitea',
        upstreams: ['http://127.0.0.1:4100'],
        stripPrefix: true,
      },
      { id: 31 },
    );
    expect(created.result?.isError).toBeUndefined();
    const createdView = toolPayload(created.result) as ProxyRouteView;
    expect(createdView).toMatchObject({
      name: 'myapp',
      prefix: '/gitea',
      upstreams: ['http://127.0.0.1:4100'],
      stripPrefix: true,
      enabled: true,
    });
    expect(t.repo.list()).toHaveLength(1);

    // The HTTP API (same ProxyService/registry) sees the MCP-created route.
    const httpList = await t.app.inject({
      method: 'GET',
      url: '/api/v1/proxy/routes',
      headers: { 'x-api-token': TOKEN },
    });
    expect(httpList.statusCode).toBe(200);
    expect(
      (JSON.parse(httpList.body) as ProxyRoutesResponse).items.map((route) => route.name),
    ).toEqual(['myapp']);

    // list_proxy_routes.
    const list = await callTool(base, 'list_proxy_routes', {}, { id: 32 });
    expect(list.result?.isError).toBeUndefined();
    const listPayload = toolPayload(list.result) as ProxyRoutesResponse;
    expect(listPayload.items).toHaveLength(1);
    expect(listPayload.gateway).toMatchObject({
      host: '127.0.0.1',
      port: 39002,
      baseUrl: 'http://127.0.0.1:39002',
    });

    // get_proxy_route.
    const got = await callTool(base, 'get_proxy_route', { id: createdView.id }, { id: 33 });
    expect(toolPayload(got.result)).toMatchObject({ id: createdView.id, name: 'myapp' });

    // update_proxy_route: { id, route }.
    const updated = await callTool(
      base,
      'update_proxy_route',
      {
        id: createdView.id,
        route: {
          name: 'myapp',
          prefix: '/gitea',
          upstreams: ['http://127.0.0.1:4101'],
          stripPrefix: false,
        },
      },
      { id: 34 },
    );
    expect(updated.result?.isError).toBeUndefined();
    expect(toolPayload(updated.result)).toMatchObject({
      id: createdView.id,
      upstreams: ['http://127.0.0.1:4101'],
      stripPrefix: false,
    });
    expect(t.registry.listViews()[0]?.upstreams).toEqual(['http://127.0.0.1:4101']);

    // A route created through HTTP is visible to MCP list (shared instances).
    const httpCreate = await t.app.inject({
      method: 'POST',
      url: '/api/v1/proxy/routes',
      headers: { 'x-api-token': TOKEN, 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'httpapp',
        prefix: '/httpapp',
        upstreams: ['http://127.0.0.1:4102'],
      }),
    });
    expect(httpCreate.statusCode).toBe(201);
    const listAfterHttp = await callTool(base, 'list_proxy_routes', {}, { id: 35 });
    const afterHttpPayload = toolPayload(listAfterHttp.result) as ProxyRoutesResponse;
    expect(afterHttpPayload.items.map((route) => route.name).sort()).toEqual(['httpapp', 'myapp']);

    // get_proxy_whitelist.
    const whitelist = await callTool(base, 'get_proxy_whitelist', {}, { id: 36 });
    expect(whitelist.result?.isError).toBeUndefined();
    const whitelistPayload = toolPayload(whitelist.result) as ProxyWhitelist;
    expect(whitelistPayload.allowedUpstreamHosts).toEqual([]);
    expect(whitelistPayload.defaults.length).toBeGreaterThan(0);
    expect(toolPayload(whitelist.result)).toEqual(t.services.proxy.whitelist());

    // get_status: health identity + uptime + docs stats + proxy summary.
    const status = await callTool(base, 'get_status', {}, { id: 37 });
    expect(status.result?.isError).toBeUndefined();
    const statusPayload = toolPayload(status.result) as {
      status: string;
      name: string;
      version: string;
      uptimeSeconds: number;
      timestamp: number;
      docs: { totalDocs: number };
      proxy: { gateway: { host: string; port: number; baseUrl: string }; routeCount: number };
    };
    expect(statusPayload).toMatchObject({
      status: 'ok',
      name: 'sciwork',
      version: APP_VERSION,
      docs: { totalDocs: 1 },
      proxy: {
        gateway: { host: '127.0.0.1', port: 39002, baseUrl: 'http://127.0.0.1:39002' },
        routeCount: 2,
      },
    });
    expect(statusPayload.uptimeSeconds).toBeGreaterThanOrEqual(4);
    expect(typeof statusPayload.timestamp).toBe('number');

    // `/mcp` prefix is reserved by the same ProxyService used over HTTP/MCP.
    const reservedMcp = await callTool(
      base,
      'create_proxy_route',
      { name: 'bad-mcp', prefix: '/mcp', upstreams: ['http://127.0.0.1:4103'] },
      { id: 38 },
    );
    expect(reservedMcp.res.status).toBe(200);
    expect(reservedMcp.result?.isError).toBe(true);
    expect(toolText(reservedMcp.result)).toContain('ROUTE_PREFIX_RESERVED');
    expect(toolText(reservedMcp.result)).toContain('/mcp');
    expect(t.repo.list()).toHaveLength(2);

    // delete_proxy_route; HTTP list shrinks accordingly.
    const deleted = await callTool(base, 'delete_proxy_route', { id: createdView.id }, { id: 39 });
    expect(deleted.result?.isError).toBeUndefined();
    expect(toolPayload(deleted.result)).toEqual({ id: createdView.id, deleted: true });
    expect(t.repo.get(createdView.id)).toBeUndefined();
    expect(t.registry.listViews().map((route) => route.name)).toEqual(['httpapp']);

    // Business error: unknown route id → isError with ROUTE_NOT_FOUND, no stack.
    const missingRoute = await callTool(
      base,
      'delete_proxy_route',
      { id: 'missing-id' },
      { id: 40 },
    );
    expect(missingRoute.result?.isError).toBe(true);
    expect(toolText(missingRoute.result)).toContain('ROUTE_NOT_FOUND');
    expect(toolText(missingRoute.result)).not.toContain('stack');
  });
});

describe('MCP tool error handling (no leaks)', () => {
  it('returns isError tool results for unknown tools, zod validation failures, business errors and unexpected errors (without stack/token/internal paths)', async () => {
    const { t, base } = await startMcpStack({
      apiToken: TOKEN,
      seed: [makeDocRow({ id: 'sample/guide.md', title: 'Guide' })],
    });

    // Unknown tool → 200 + CallToolResult isError (not a protocol error).
    const unknown = await callTool(base, 'not_a_tool', {}, { id: 51 });
    expect(unknown.res.status).toBe(200);
    expect(unknown.result?.isError).toBe(true);
    expect(toolText(unknown.result)).toContain('未知工具');
    expect(toolText(unknown.result)).not.toContain('stack');

    // Invalid arguments → validation error before calling the service.
    const badSearch = await callTool(base, 'search_docs', { q: 123 }, { id: 52 });
    expect(badSearch.result?.isError).toBe(true);
    expect(toolText(badSearch.result)).toContain('参数校验失败');
    expect(toolText(badSearch.result)).toContain('q');
    expect(t.search.calls).toHaveLength(0);

    const badDocId = await callTool(base, 'get_doc', { id: 'invalid' }, { id: 53 });
    expect(badDocId.result?.isError).toBe(true);
    expect(toolText(badDocId.result)).toContain('参数校验失败');

    const badUpdate = await callTool(base, 'update_proxy_route', { id: 'route-id' }, { id: 54 });
    expect(badUpdate.result?.isError).toBe(true);
    expect(toolText(badUpdate.result)).toContain('参数校验失败');
    expect(toolText(badUpdate.result)).toContain('route');

    // Business error from the shared service: missing doc → AppError DOC_NOT_FOUND.
    const missingDoc = await callTool(base, 'get_doc', { id: 'sample/missing.md' }, { id: 55 });
    expect(missingDoc.res.status).toBe(200);
    expect(missingDoc.result?.isError).toBe(true);
    expect(toolText(missingDoc.result)).toContain('DOC_NOT_FOUND');
    expect(toolText(missingDoc.result)).toContain('文档不存在');
    expect(toolText(missingDoc.result)).not.toContain(t.ws.dataDir);
    expect(toolText(missingDoc.result)).not.toContain('stack');

    // Business error: missing repo / route.
    const missingRepo = await callTool(base, 'remove_doc_repo', { name: 'nope' }, { id: 56 });
    expect(missingRepo.result?.isError).toBe(true);
    expect(toolText(missingRepo.result)).toContain('REPO_NOT_FOUND');

    const missingRoute = await callTool(base, 'get_proxy_route', { id: 'no-such-id' }, { id: 57 });
    expect(missingRoute.result?.isError).toBe(true);
    expect(toolText(missingRoute.result)).toContain('ROUTE_NOT_FOUND');

    // Unexpected (non-AppError) errors → generic message; details only in server logs.
    t.indexer.failStats = new Error(`boom ${t.ws.dataDir}/secret token=${TOKEN}`);
    const failed = await callTool(base, 'get_doc_stats', {}, { id: 58 });
    expect(failed.res.status).toBe(200);
    expect(failed.result?.isError).toBe(true);
    expect(toolText(failed.result)).toBe('工具执行失败：内部错误');
    expect(toolText(failed.result)).not.toContain('boom');
    expect(toolText(failed.result)).not.toContain(t.ws.dataDir);
    expect(toolText(failed.result)).not.toContain(TOKEN);
    expect(toolText(failed.result)).not.toContain('stack');

    const failedLog = t.logs.lines().find((line) => line.msg === 'mcp tool failed');
    expect(failedLog).toMatchObject({ tool: 'get_doc_stats' });
    expect(failedLog?.err).toBeDefined();
    expect(JSON.stringify(failedLog)).toContain('boom');

    // Every error result still carries standard MCP content/isError fields.
    for (const result of [
      unknown.result,
      badSearch.result,
      badDocId.result,
      badUpdate.result,
      missingDoc.result,
      missingRepo.result,
      missingRoute.result,
      failed.result,
    ]) {
      expect(result?.content?.[0]?.type).toBe('text');
      expect(result?.isError).toBe(true);
    }
  });
});

describe('MCP routing priority and prefix reservation', () => {
  it('/mcp and /mcp/ are never intercepted by user routes (including a root / route); /mcp routes are rejected via HTTP while /mcp-extra is allowed', async () => {
    const upstream = await startUpstream((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ upstream: 'user', path: req.url }));
    });
    cleanups.push(upstream.close);
    const { t, base } = await startMcpStack({ apiToken: TOKEN });

    // A hostless root route would catch every path at the dynamic proxy stage.
    const rootRoute = t.repo.create(
      proxyRouteCreateSchema.parse({ name: 'root', prefix: '/', upstreams: [upstream.url] }),
    );
    t.registry.refresh();

    // POST /mcp and /mcp/ still hit MCP, never the root route.
    const ping = await rpc(base, 'ping', undefined, { id: 61 });
    expect(ping.res.status).toBe(200);
    expect(ping.body.result).toEqual({});
    const pingSlash = await rpc(base, 'ping', undefined, { id: 62, path: '/mcp/' });
    expect(pingSlash.res.status).toBe(200);
    expect(pingSlash.body.result).toEqual({});

    const list = await rpc<ToolListResult>(base, 'tools/list', {}, { id: 63 });
    expect(list.body.result?.tools).toHaveLength(31);

    // Even non-POST /mcp is answered by MCP (405), not by the root user route.
    const getMcp = await rawHttpRequest(base, {
      method: 'GET',
      path: '/mcp',
      headers: { 'x-api-token': TOKEN },
    });
    expect(getMcp.status).toBe(405);
    expect(getMcp.headers.allow).toBe('POST');
    expect(upstream.requests).toHaveLength(0);

    // The root user route still serves `/` normally (not the portal).
    const home = await rawHttpRequest(base, { path: '/' });
    expect(home.status).toBe(200);
    expect(JSON.parse(home.text)).toMatchObject({ upstream: 'user', path: '/' });
    expect(upstream.requests).toHaveLength(1);

    // HTTP API rejects /mcp, /mcp/ and /mcp/* prefixes with 400 ROUTE_PREFIX_RESERVED.
    for (const prefix of ['/mcp', '/mcp/', '/mcp/x', '/mcp/tools/list']) {
      const response = await t.app.inject({
        method: 'POST',
        url: '/api/v1/proxy/routes',
        headers: { 'x-api-token': TOKEN, 'content-type': 'application/json' },
        payload: JSON.stringify({
          name: 'bad-route',
          prefix,
          upstreams: ['http://127.0.0.1:4100'],
        }),
      });
      expect(response.statusCode, prefix).toBe(400);
      const error = (JSON.parse(response.body) as { error: { code: string; message: string } })
        .error;
      expect(error.code, prefix).toBe('ROUTE_PREFIX_RESERVED');
      expect(error.message, prefix).toContain('/mcp');
    }

    // /mcp-extra is a normal, allowed prefix.
    const allowed = await t.app.inject({
      method: 'POST',
      url: '/api/v1/proxy/routes',
      headers: { 'x-api-token': TOKEN, 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'mcp-extra',
        prefix: '/mcp-extra',
        upstreams: ['http://127.0.0.1:4100'],
      }),
    });
    expect(allowed.statusCode).toBe(201);
    expect(
      t.repo
        .list()
        .map((route) => route.prefix)
        .sort(),
    ).toEqual(['/', '/mcp-extra']);

    t.repo.remove(rootRoute.id);
    t.registry.refresh();
  });
});
