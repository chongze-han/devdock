import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ForbiddenError, UnauthorizedError } from '@server/core/errors/index.js';
import { API_PREFIX } from '@shared/index.js';
import { splitRawUrl } from '../lib/raw-url.js';

const LOOPBACK_ADDRESSES = new Set([
  '127.0.0.1',
  '::1',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::ffff:7f00:0001',
]);

export function isLoopbackAddress(address: string | undefined): boolean {
  return address !== undefined && LOOPBACK_ADDRESSES.has(address);
}

/** Constant-time comparison over fixed-size digests (never leaks token length). */
function safeTokenEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function extractProvidedToken(request: FastifyRequest): string | undefined {
  const headerToken = firstHeader(request.headers['x-api-token']);
  if (headerToken !== undefined && headerToken.trim() !== '') {
    return headerToken.trim();
  }
  const authorization = firstHeader(request.headers.authorization);
  if (authorization !== undefined) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match?.[1] !== undefined && match[1].trim() !== '') {
      return match[1].trim();
    }
  }
  return undefined;
}

export interface LocalOnlyGuardOptions {
  /** When configured, every guarded API route requires this token (even loopback). */
  apiToken?: string;
  prefix?: string;
}

/**
 * Protect the management API:
 *  - with `server.apiToken`: `x-api-token` or `Authorization: Bearer` is required
 *    for every `/api/v1/*` route except `/health` (loopback included);
 *  - without a token: only loopback clients (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`)
 *    are allowed;
 *  - `/api/v1/health` is always exempt so supervisors can poll it.
 * CORS preflight (OPTIONS) is passed through to @fastify/cors; the real request
 * that follows is still authenticated.
 */
export function registerLocalOnlyGuard(
  app: FastifyInstance,
  options: LocalOnlyGuardOptions = {},
): void {
  const prefix = options.prefix ?? API_PREFIX;
  const healthPath = `${prefix}/health`;

  app.addHook('onRequest', (request, _reply, done) => {
    const { pathname } = splitRawUrl(request.raw.url ?? request.url);
    const underPrefix = pathname === prefix || pathname.startsWith(`${prefix}/`);
    if (!underPrefix) {
      done();
      return;
    }
    if (pathname === healthPath || pathname === `${healthPath}/`) {
      done();
      return;
    }
    if (request.method === 'OPTIONS') {
      done();
      return;
    }

    try {
      if (options.apiToken !== undefined && options.apiToken.length > 0) {
        const provided = extractProvidedToken(request);
        if (provided === undefined) {
          throw new UnauthorizedError('缺少 API 令牌，请提供 x-api-token 或 Authorization: Bearer');
        }
        if (!safeTokenEqual(provided, options.apiToken)) {
          throw new ForbiddenError('API 令牌无效');
        }
      } else {
        const address = request.socket.remoteAddress ?? request.ip;
        if (!isLoopbackAddress(address)) {
          throw new ForbiddenError('管理 API 仅允许从本机访问；如需远程访问请配置 server.apiToken');
        }
      }
      done();
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
