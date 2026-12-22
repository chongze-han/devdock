import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { isLoopbackAddress } from '../middlewares/local-only-guard.js';

/**
 * Authentication for the built-in gateway MCP endpoint (`/mcp`).
 *
 * Reuses `server.apiToken` semantics:
 *  - when `server.apiToken` is configured, every request must present it via
 *    `Authorization: Bearer <token>` or `x-api-token` (missing or wrong → 401);
 *  - when no token is configured, only loopback clients are allowed (remote →
 *    403), matching the control API's local-only guard;
 *  - comparisons are constant-time over fixed-size SHA-256 digests, so neither
 *    timing nor length leaks token information.
 */

export const MCP_UNAUTHORIZED_RPC_CODE = -32001;
export const MCP_FORBIDDEN_RPC_CODE = -32003;

export type McpAuthFailureCode = 'UNAUTHORIZED' | 'FORBIDDEN';

export interface McpAuthInput {
  headers: IncomingHttpHeaders;
  remoteAddress: string | undefined;
  /** Configured `server.apiToken`; undefined/empty means "not configured". */
  apiToken: string | undefined;
}

export type McpAuthResult =
  | { ok: true }
  | {
      ok: false;
      status: 401 | 403;
      rpcCode: number;
      code: McpAuthFailureCode;
      message: string;
    };

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Extract a token from `x-api-token` or `Authorization: Bearer` (same rules as the control guard). */
export function extractMcpToken(headers: IncomingHttpHeaders): string | undefined {
  const headerToken = firstHeader(headers['x-api-token']);
  if (headerToken !== undefined && headerToken.trim() !== '') {
    return headerToken.trim();
  }
  const authorization = firstHeader(headers.authorization);
  if (authorization !== undefined) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match?.[1] !== undefined && match[1].trim() !== '') {
      return match[1].trim();
    }
  }
  return undefined;
}

/** Constant-time comparison over fixed-size digests (never leaks token length). */
export function safeTokenEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/** Authorize one MCP HTTP request. */
export function authorizeMcpRequest(input: McpAuthInput): McpAuthResult {
  const apiToken = input.apiToken;
  if (apiToken !== undefined && apiToken.length > 0) {
    const provided = extractMcpToken(input.headers);
    if (provided === undefined) {
      return {
        ok: false,
        status: 401,
        rpcCode: MCP_UNAUTHORIZED_RPC_CODE,
        code: 'UNAUTHORIZED',
        message: '缺少 API 令牌，请提供 Authorization: Bearer 或 x-api-token',
      };
    }
    if (!safeTokenEqual(provided, apiToken)) {
      return {
        ok: false,
        status: 401,
        rpcCode: MCP_UNAUTHORIZED_RPC_CODE,
        code: 'UNAUTHORIZED',
        message: 'API 令牌无效',
      };
    }
    return { ok: true };
  }

  if (!isLoopbackAddress(input.remoteAddress)) {
    return {
      ok: false,
      status: 403,
      rpcCode: MCP_FORBIDDEN_RPC_CODE,
      code: 'FORBIDDEN',
      message: 'MCP 仅允许从本机访问；如需远程访问请配置 server.apiToken',
    };
  }
  return { ok: true };
}
