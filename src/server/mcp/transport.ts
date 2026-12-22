import type { FastifyReply, FastifyRequest } from 'fastify';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { SciworkConfig } from '@shared/index.js';
import type { FeatureServices } from '../feature-services.js';
import type { z } from 'zod';

/**
 * Low-level transport helpers for the built-in MCP endpoint: raw JSON body
 * reading with a size cap, JSON-RPC error responses written straight to the
 * Node response (the route calls `reply.hijack()`), Streamable HTTP transport
 * construction and shared tool-definition types.
 */

/** MCP JSON-RPC bodies are tiny; keep a dedicated cap independent of the proxy body limit. */
export const MCP_MAX_BODY_BYTES = 1024 * 1024;

export interface McpToolContext {
  services: FeatureServices;
  config: SciworkConfig;
  startedAt: number;
}

/**
 * A tool registered with the MCP server. `inputSchema` is a shared zod schema;
 * `tools/list` converts it with `z.toJSONSchema`, and `tools/call` validates
 * the arguments with the exact same schema before invoking `handler`.
 */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  handler: (args: unknown, context: McpToolContext) => Promise<unknown>;
}

/**
 * Define a typed MCP tool. The dispatcher validates arguments with
 * `inputSchema.safeParse` before calling the wrapped handler, so the handler can
 * treat its argument as the schema's parsed output.
 */
export function defineTool<S extends z.ZodType>(
  name: string,
  description: string,
  inputSchema: S,
  handler: (args: z.output<S>, context: McpToolContext) => unknown,
): McpToolDefinition {
  return {
    name,
    description,
    inputSchema,
    handler: (args: unknown, context: McpToolContext): Promise<unknown> =>
      Promise.resolve(handler(args as z.output<S>, context)),
  };
}

/** An expected HTTP-level MCP failure (bad body, too large, …), rendered as JSON-RPC error. */
export class McpHttpError extends Error {
  readonly status: number;
  readonly rpcCode: number;

  constructor(status: number, rpcCode: number, message: string) {
    super(message);
    this.name = 'McpHttpError';
    this.status = status;
    this.rpcCode = rpcCode;
  }
}

export interface JsonRpcErrorBody {
  jsonrpc: '2.0';
  id: null;
  error: {
    code: number;
    message: string;
  };
}

export function jsonRpcErrorBody(code: number, message: string): JsonRpcErrorBody {
  return { jsonrpc: '2.0', id: null, error: { code, message } };
}

/**
 * Write a raw JSON response on the hijacked Fastify reply. Never call this after
 * Fastify has already sent (or started sending) a response.
 */
export function writeRawJsonReply(
  reply: FastifyReply,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const raw = reply.raw;
  if (raw.writableEnded) {
    return;
  }
  if (raw.headersSent) {
    raw.end();
    return;
  }
  const payload = JSON.stringify(body);
  raw.statusCode = status;
  raw.setHeader('content-type', 'application/json; charset=utf-8');
  raw.setHeader('content-length', String(Buffer.byteLength(payload)));
  for (const [name, value] of Object.entries(headers)) {
    raw.setHeader(name, value);
  }
  raw.end(payload);
}

/** Write a JSON-RPC 2.0 error object directly (used for auth/405/413/parse/500 failures). */
export function writeRawJsonRpcError(
  reply: FastifyReply,
  status: number,
  code: number,
  message: string,
  headers: Record<string, string> = {},
): void {
  writeRawJsonReply(reply, status, jsonRpcErrorBody(code, message), headers);
}

/**
 * Make the official Streamable HTTP transport tolerant of simple curl clients:
 * it requires `Accept` to list both application/json and text/event-stream,
 * and Content-Type application/json. We only fill in *missing* values; an
 * explicitly wrong Content-Type still reaches the SDK's 415 response. This is a
 * compatibility convenience for the stateless JSON-response mode (`enableJsonResponse`).
 */
export function normalizeMcpRequestHeaders(request: FastifyRequest): void {
  const raw = request.raw;
  const accept = typeof raw.headers.accept === 'string' ? raw.headers.accept : '';
  const parts = accept
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  let changed = false;
  if (!accept.includes('application/json')) {
    parts.push('application/json');
    changed = true;
  }
  if (!accept.includes('text/event-stream')) {
    parts.push('text/event-stream');
    changed = true;
  }
  if (changed) {
    raw.headers.accept = parts.join(', ');
  }
  const contentType = raw.headers['content-type'];
  if (contentType === undefined || String(contentType).trim() === '') {
    raw.headers['content-type'] = 'application/json';
    // @hono/node-server (used by the official transport) treats Content-Type as
    // a non-joined header and reads it from rawHeaders, so keep both in sync.
    const hasRawContentType = raw.rawHeaders.some(
      (part, index) => index % 2 === 0 && part.toLowerCase() === 'content-type',
    );
    if (!hasRawContentType) {
      raw.rawHeaders.push('content-type', 'application/json');
    }
  }
}

/**
 * Read and parse the JSON body from the raw request stream (gateway's global
 * wildcard content-type parser leaves the raw stream untouched; we do not
 * change that parser). Enforces `maxBytes` for declared and actual sizes and
 * returns JSON-RPC-compatible HTTP errors for empty/invalid bodies.
 */
export async function readMcpJsonBody(
  request: FastifyRequest,
  maxBytes: number = MCP_MAX_BODY_BYTES,
): Promise<unknown> {
  const raw = request.raw;
  const parsed = request.body;

  // Support callers/tests that supplied a pre-parsed body (never the gateway path).
  if (parsed !== undefined && parsed !== null && parsed !== raw && !Buffer.isBuffer(parsed)) {
    const serialized = JSON.stringify(parsed);
    if (serialized !== undefined && Buffer.byteLength(serialized) > maxBytes) {
      throw new McpHttpError(413, -32600, '请求体过大');
    }
    return parsed;
  }

  let text: string;
  if (Buffer.isBuffer(parsed)) {
    if (parsed.length > maxBytes) {
      throw new McpHttpError(413, -32600, '请求体过大');
    }
    text = parsed.toString('utf8');
  } else {
    const declaredHeader = raw.headers['content-length'];
    if (declaredHeader !== undefined) {
      const declared = Number(declaredHeader);
      if (!Number.isFinite(declared) || declared < 0) {
        throw new McpHttpError(400, -32600, 'Content-Length 请求头非法');
      }
      if (declared > maxBytes) {
        // Drain asynchronously so the client can receive the 413 response.
        raw.resume();
        throw new McpHttpError(413, -32600, '请求体过大');
      }
    }
    if (raw.readableEnded) {
      text = '';
    } else {
      const chunks: Buffer[] = [];
      let total = 0;
      await new Promise<void>((resolve, reject) => {
        const onData = (chunk: Buffer | string): void => {
          const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          total += buffer.length;
          if (total <= maxBytes) {
            chunks.push(buffer);
          }
        };
        const cleanup = (): void => {
          raw.off('data', onData);
          raw.off('end', onEnd);
          raw.off('error', onError);
        };
        const onEnd = (): void => {
          cleanup();
          resolve();
        };
        const onError = (error: Error): void => {
          cleanup();
          reject(error);
        };
        raw.on('data', onData);
        raw.once('end', onEnd);
        raw.once('error', onError);
        raw.resume();
      });
      if (total > maxBytes) {
        throw new McpHttpError(413, -32600, '请求体过大');
      }
      text = Buffer.concat(chunks).toString('utf8');
    }
  }

  if (text.trim() === '') {
    throw new McpHttpError(400, -32700, '请求体为空');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new McpHttpError(400, -32700, 'JSON 解析失败');
  }
}

/** Create the stateless Streamable HTTP transport used per POST request. */
export function createMcpStreamableTransport(): StreamableHTTPServerTransport {
  return new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: MCP_MAX_BODY_BYTES,
  });
}
