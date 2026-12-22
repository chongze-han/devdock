import type { FastifyInstance } from 'fastify';
import type { MappedError } from '../lib/http-errors.js';
import { sendMappedError } from '../lib/http-errors.js';
import { recordRequestFailure } from '../lib/request-meta.js';
import { splitRawUrl } from '../lib/raw-url.js';
import { WORKBENCH_PATH_HEADER, indexBaseHref } from '../lib/workbench.js';
import { renderWebIndex, type WebHost } from '../lib/web.js';

export interface NotFoundHandlerOptions {
  web: WebHost;
  /** Configured `server.workbenchPath`; only this exact header value selects the workbench base. */
  workbenchPath: string;
}

/**
 * `/api/*` never returns HTML: unknown API routes get the unified JSON 404.
 *
 * GET/HEAD requests outside `/api` (including `/` and `/index.html`) receive the
 * Web SPA's index.html with a dynamically injected `<base href>`:
 *   - header `x-devdock-workbench-path` equals the configured workbenchPath →
 *     `<base href="${workbenchPath}/">` (loaded through the gateway);
 *   - otherwise (direct control port) → `<base href="/">`.
 * The base is never taken from an arbitrary header value. Any non-API path
 * falls back to index.html (client-side routing), while `/api/*` stays JSON.
 * When apps/web/dist is missing a JSON 404 explains how to build the UI.
 */
export function registerNotFoundHandler(
  app: FastifyInstance,
  options: NotFoundHandlerOptions,
): void {
  app.setNotFoundHandler((request, reply) => {
    const { pathname } = splitRawUrl(request.raw.url ?? request.url);
    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    const isGetLike = request.method === 'GET' || request.method === 'HEAD';

    if (isApi) {
      const mapped: MappedError = {
        status: 404,
        code: 'NOT_FOUND',
        message: '接口不存在',
      };
      recordRequestFailure(request, { code: mapped.code });
      sendMappedError(reply, String(request.id), mapped);
      return;
    }

    if (isGetLike && options.web.available) {
      try {
        const baseHref = indexBaseHref(
          request.headers[WORKBENCH_PATH_HEADER],
          options.workbenchPath,
        );
        const html = renderWebIndex(options.web, baseHref);
        reply
          .code(200)
          .header('content-type', 'text/html; charset=utf-8')
          .header('content-length', String(Buffer.byteLength(html)))
          .header('cache-control', 'no-cache')
          .send(html);
        return;
      } catch {
        // index.html disappeared after startup: fall through to the JSON hint.
      }
    }

    const message = isGetLike
      ? '未找到资源；Web 前端尚未构建，请先运行 pnpm --filter @devdock/web build 构建 apps/web，或使用 Vite 开发服务器 http://localhost:5173'
      : '资源不存在';
    const mapped: MappedError = { status: 404, code: 'NOT_FOUND', message };
    recordRequestFailure(request, { code: mapped.code });
    sendMappedError(reply, String(request.id), mapped);
  });
}
