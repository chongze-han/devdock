import type { FastifyInstance } from 'fastify';
import { routeSchema } from '../../lib/openapi.js';
import { DocsController } from './docs.controller.js';
import type { DocsService } from './docs.service.js';
import { docListQueryJsonSchema, reindexBodyJsonSchema } from './docs.schema.js';

export interface DocsRoutesOptions {
  service: DocsService;
  /** Configured `server.workbenchPath` for response-only in-doc link prefixing. */
  workbenchPath: string;
}

export function registerDocsRoutes(app: FastifyInstance, options: DocsRoutesOptions): void {
  const controller = new DocsController({
    service: options.service,
    workbenchPath: options.workbenchPath,
  });
  const tags = ['docs'];

  app.get(
    '/docs',
    {
      schema: routeSchema({
        tags,
        summary: '列出文档（分页 / 仓库 / 文件夹 / 目录 / 标签 / 分类过滤）',
        description:
          '返回文档摘要列表，不包含 html 正文；按 directory、title、id 稳定排序。repo+folder 为精确目录过滤（folder="" 表示仓库 docs 根，不递归）；folder 必须同时指定 repo。',
        querystring: docListQueryJsonSchema,
      }),
    },
    controller.list,
  );

  app.get(
    '/docs/stats',
    {
      schema: routeSchema({
        tags,
        summary: '文档索引统计',
        description: '文档总数、标签/目录/分类聚合、索引状态与错误、数据库大小。',
      }),
    },
    controller.stats,
  );

  app.post(
    '/docs/reindex',
    {
      schema: routeSchema({
        tags,
        summary: '重建文档索引',
        description:
          '调用索引器执行一次增量重扫并等待完成，返回 indexed/unchanged/removed/errors。',
        body: reindexBodyJsonSchema,
      }),
    },
    controller.reindex,
  );

  app.get(
    '/docs/*',
    {
      schema: routeSchema({
        tags,
        summary: '获取文档详情',
        description:
          '通配路径为 URL 编码的文档 ID（<仓库 name>/相对路径.md，逐段编码）。返回 html、toc、frontmatter；仓库必须是已导入的文档仓库。',
      }),
    },
    controller.detail,
  );

  app.get(
    '/assets/*',
    {
      schema: routeSchema({
        tags,
        summary: '获取文档根内的相对资源',
        description:
          '通配路径为 URL 编码的 `<仓库 name>/<rel>`，只允许已导入仓库的 docs 根内文件。经 realpath 校验后流式返回允许扩展名的普通文件；拒绝越界与 symlink 逃逸。',
      }),
    },
    controller.asset,
  );
}
