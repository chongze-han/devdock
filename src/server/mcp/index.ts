import { homedir } from 'node:os';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type ListToolsResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { isAppError } from '@server/core/errors/index.js';
import { APP_NAME, APP_VERSION, MCP_PATH, type SciworkConfig } from '@shared/index.js';
import type { FeatureServices } from '../feature-services.js';
import { logRequestOutcome, recordRequestFailure } from '../lib/request-meta.js';
import { authorizeMcpRequest } from './auth.js';
import {
  MCP_MAX_BODY_BYTES,
  McpHttpError,
  createMcpStreamableTransport,
  normalizeMcpRequestHeaders,
  readMcpJsonBody,
  writeRawJsonRpcError,
  type McpToolContext,
  type McpToolDefinition,
} from './transport.js';
import { DOC_TOOLS } from './tools/docs.js';
import { PROXY_TOOLS } from './tools/proxy.js';
import { SYSTEM_TOOLS } from './tools/system.js';
import { TAXONOMY_TOOLS } from './tools/taxonomy.js';

/** All MCP tools: 10 docs + 14 taxonomy + 6 proxy + 1 system = 31. */
export const MCP_TOOLS: readonly McpToolDefinition[] = [
  ...DOC_TOOLS,
  ...TAXONOMY_TOOLS,
  ...PROXY_TOOLS,
  ...SYSTEM_TOOLS,
];

export const MCP_TOOL_NAMES: readonly string[] = MCP_TOOLS.map((tool) => tool.name);

/** HTTP methods the gateway handles on `/mcp` / `/mcp/` (non-POST → JSON-RPC 405). */
const MCP_HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

export interface McpHttpOptions {
  config: SciworkConfig;
  /** Same unified services used by the HTTP API (undefined only in legacy gateway-only tests). */
  services?: FeatureServices;
  startedAt: number;
  maxBodyBytes?: number;
}

let toolListingCache: Tool[] | undefined;

/** Convert every tool's zod input schema to JSON Schema once for `tools/list`. */
function getToolListing(): Tool[] {
  if (toolListingCache === undefined) {
    toolListingCache = MCP_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: z.toJSONSchema(tool.inputSchema, {
        io: 'input',
        unrepresentable: 'any',
      }) as unknown as Tool['inputSchema'],
    }));
  }
  return toolListingCache;
}

function formatValidationError(error: z.ZodError): string {
  const parts = error.issues.slice(0, 8).map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `${path}: ${issue.message}`;
  });
  const text = parts.join('; ');
  return text.length > 1000 ? `${text.slice(0, 1000)}…` : text;
}

/**
 * Strip internal filesystem paths / stack-like lines from a known AppError
 * message before showing it to an MCP client. Details/cause/stack are never
 * included; only the (sanitized) message and stable error code are returned.
 */
function sanitizeErrorMessage(message: string, config: SciworkConfig): string {
  let out = (message.split(/\r?\n/)[0] ?? '').trim();
  const replacements: Array<[string, string]> = [
    [config.dataDir, '<dataDir>'],
    [process.cwd(), '<cwd>'],
    [homedir(), '<home>'],
  ];
  for (const [needle, replacement] of replacements) {
    if (needle.length > 1) {
      out = out.replaceAll(needle, replacement);
    }
  }
  // Strip absolute filesystem paths under well-known roots. Deliberately
  // preserves short route prefixes such as `/mcp`, `/sciwork`, `/gitea` and
  // URLs (`https://…`) in user-facing business errors.
  out = out.replace(
    /(^|[\s:：,，;；()（）])\/(?:tmp|root|home|data|var|mnt|Users|private|opt|srv)\/[^\s:：,，;；()（）]+/g,
    '$1<path>',
  );
  return out.length > 500 ? `${out.slice(0, 500)}…` : out;
}

function toolSuccess(value: unknown): CallToolResult {
  let text: string;
  try {
    text = JSON.stringify(value) ?? 'null';
  } catch {
    text = 'null';
  }
  const result: CallToolResult = { content: [{ type: 'text', text }] };
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    result.structuredContent = value as Record<string, unknown>;
  }
  return result;
}

function toolError(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/**
 * Dispatch one `tools/call`. Unknown tool, zod validation failure and business
 * errors all become a normal MCP tool result with `isError: true` (not a
 * protocol-level error), without stacks/tokens/internal paths.
 */
async function callTool(
  name: string,
  args: Record<string, unknown> | undefined,
  context: McpToolContext,
  onUnexpectedError: (error: unknown, toolName: string) => void,
): Promise<CallToolResult> {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === name);
  if (tool === undefined) {
    return toolError(`未知工具：${name.slice(0, 80)}`);
  }

  const parsed = tool.inputSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return toolError(`参数校验失败：${formatValidationError(parsed.error)}`);
  }

  try {
    const value = await tool.handler(parsed.data, context);
    return toolSuccess(value);
  } catch (error) {
    if (isAppError(error)) {
      return toolError(
        `工具执行失败 [${error.code}]：${sanitizeErrorMessage(error.message, context.config)}`,
      );
    }
    onUnexpectedError(error, tool.name);
    return toolError('工具执行失败：内部错误');
  }
}

function createMcpServer(
  context: McpToolContext,
  onUnexpectedError: (error: unknown, toolName: string) => void,
): Server {
  const server = new Server(
    { name: APP_NAME, version: APP_VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        'sciwork MCP：文档库、全文搜索、仓库分类与标签、文档仓库来源与热更新代理路由工具。',
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, (): ListToolsResult => ({
    tools: getToolListing(),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> =>
    callTool(request.params.name, request.params.arguments, context, onUnexpectedError),
  );

  // initialize + ping + notifications/initialized are handled by the SDK
  // Server/Protocol defaults; no state is shared between stateless requests.
  return server;
}

function failMcpRequest(request: FastifyRequest, reply: FastifyReply, error: unknown): void {
  const raw = reply.raw;
  try {
    request.log.error({ err: error }, 'mcp request failed');
  } catch {
    // logging must never mask the original failure
  }
  recordRequestFailure(request, {
    code: 'MCP_INTERNAL_ERROR',
    error: error instanceof Error ? error : new Error(String(error)),
  });
  if (!raw.headersSent) {
    writeRawJsonRpcError(reply, 500, -32603, 'MCP 内部错误', { connection: 'close' });
  } else if (!raw.writableEnded) {
    raw.end();
  }
  logRequestOutcome(request, { statusCode: raw.statusCode });
}

async function handleMcpRequest(
  options: McpHttpOptions,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const raw = reply.raw;
  // reply.hijack() was called by the route wrapper: Fastify will not send a
  // response, so set headers/logs on the raw response ourselves.
  raw.setHeader('x-request-id', String(request.id));
  raw.setHeader('cache-control', 'no-store');

  const reject = (
    status: number,
    rpcCode: number,
    message: string,
    headers: Record<string, string>,
    logCode: string,
  ): void => {
    recordRequestFailure(request, { code: logCode });
    writeRawJsonRpcError(reply, status, rpcCode, message, headers);
    logRequestOutcome(request, { statusCode: raw.statusCode });
  };

  // 1) `/mcp` and `/mcp/` are exclusively the built-in JSON-RPC POST endpoint;
  //    every other method is answered here (405 + JSON-RPC error), never proxied.
  if (request.method !== 'POST') {
    reject(
      405,
      -32000,
      'Method not allowed; use POST',
      { allow: 'POST' },
      'MCP_METHOD_NOT_ALLOWED',
    );
    return;
  }

  // 2) Auth before reading the body or touching any service.
  const auth = authorizeMcpRequest({
    headers: request.raw.headers,
    remoteAddress: request.raw.socket?.remoteAddress,
    apiToken: options.config.server.apiToken,
  });
  if (!auth.ok) {
    reject(
      auth.status,
      auth.rpcCode,
      auth.message,
      auth.status === 401 ? { 'www-authenticate': 'Bearer' } : {},
      auth.code,
    );
    return;
  }

  if (options.services === undefined) {
    reject(503, -32000, 'MCP 服务未初始化', {}, 'MCP_UNAVAILABLE');
    return;
  }

  // 3) Read + parse raw JSON ourselves (gateway wildcard parser leaves the raw
  //    stream untouched; this route does not change the global parser).
  let message: unknown;
  try {
    message = await readMcpJsonBody(request, options.maxBodyBytes ?? MCP_MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof McpHttpError) {
      reject(
        error.status,
        error.rpcCode,
        error.message,
        error.status === 413 ? { connection: 'close' } : {},
        'MCP_BAD_REQUEST',
      );
      return;
    }
    throw error;
  }

  // 4) Stateless Streamable HTTP: fresh official Server + transport per POST,
  //    JSON response mode (`enableJsonResponse: true`, no session id).
  normalizeMcpRequestHeaders(request);
  const context: McpToolContext = {
    services: options.services,
    config: options.config,
    startedAt: options.startedAt,
  };
  const server = createMcpServer(context, (error, toolName) => {
    request.log.error({ err: error, tool: toolName }, 'mcp tool failed');
  });
  const transport = createMcpStreamableTransport();
  try {
    await server.connect(transport);
    await transport.handleRequest(request.raw, reply.raw, message);
  } finally {
    try {
      await transport.close();
    } catch {
      // best-effort cleanup of the per-request transport
    }
    try {
      await server.close();
    } catch {
      // best-effort cleanup of the per-request server
    }
  }
  logRequestOutcome(request, { statusCode: raw.statusCode });
}

/**
 * Build a synchronous Fastify route handler for `/mcp` & `/mcp/`. It hijacks
 * the reply immediately and drives the raw response through the official
 * Streamable HTTP transport (or raw JSON-RPC errors on early failures).
 */
export function createMcpHttpHandler(
  options: McpHttpOptions,
): (request: FastifyRequest, reply: FastifyReply) => void {
  return (request: FastifyRequest, reply: FastifyReply): void => {
    reply.hijack();
    void handleMcpRequest(options, request, reply).catch((error: unknown) => {
      failMcpRequest(request, reply, error);
    });
  };
}

/**
 * Register the built-in MCP endpoint on the gateway for `/mcp` and `/mcp/`.
 * Must be called before the catch-all proxy routes (`/` and `/*`) so user proxy
 * routes (including a root `/` route) can never intercept these paths. All
 * gateway HTTP methods are registered so non-POST requests get the explicit
 * 405 JSON-RPC answer instead of falling through to the proxy/404 handler.
 */
export function registerMcpRoutes(app: FastifyInstance, options: McpHttpOptions): void {
  const handler = createMcpHttpHandler(options);
  for (const url of [MCP_PATH, `${MCP_PATH}/`]) {
    app.route({
      method: [...MCP_HTTP_METHODS],
      url,
      handler,
    });
  }
}
