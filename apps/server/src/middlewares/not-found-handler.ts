import type { FastifyInstance } from 'fastify';
import type { MappedError } from '../lib/http-errors.js';
import { sendMappedError } from '../lib/http-errors.js';
import { recordRequestFailure } from '../lib/request-meta.js';
import { splitRawUrl } from '../lib/raw-url.js';
import type { WebHost } from '../lib/web.js';

export interface NotFoundHandlerOptions {
  web: WebHost;
}

/**
 * `/api/*` never returns HTML: unknown API routes get the unified JSON 404.
 * GET/HEAD requests outside `/api` fall back to the Web SPA's index.html when
 * apps/web/dist exists; otherwise a JSON 404 explains how to build the UI.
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

    if (isGetLike && options.web.available && typeof reply.sendFile === 'function') {
      void reply.header('cache-control', 'no-cache').sendFile('index.html');
      return;
    }

    const message = isGetLike
      ? '未找到资源；Web 前端尚未构建，请先运行 pnpm --filter @devdock/web build 构建 apps/web，或使用 Vite 开发服务器 http://localhost:5173'
      : '资源不存在';
    const mapped: MappedError = { status: 404, code: 'NOT_FOUND', message };
    recordRequestFailure(request, { code: mapped.code });
    sendMappedError(reply, String(request.id), mapped);
  });
}
