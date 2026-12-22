import type { FastifyInstance } from 'fastify';
import { routeSchema } from '../../lib/openapi.js';
import { SearchController } from './search.controller.js';
import type { SearchService } from './search.service.js';
import { searchQueryJsonSchema } from './search.schema.js';

export interface SearchRoutesOptions {
  service: SearchService;
}

export function registerSearchRoutes(app: FastifyInstance, options: SearchRoutesOptions): void {
  const controller = new SearchController({ service: options.service });

  app.get(
    '/search',
    {
      schema: routeSchema({
        tags: ['search'],
        summary: '全文搜索文档',
        description:
          'q 为空返回 empty；所有 token ≥3 字符走 FTS5 trigram（title/tags/path/body 权重），短 token 走 LIKE 回退。snippet 中仅 <mark> 为真实 HTML。',
        querystring: searchQueryJsonSchema,
      }),
    },
    controller.search,
  );
}
