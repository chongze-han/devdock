import type { FastifyInstance } from 'fastify';
import { routeSchema } from '../../lib/openapi.js';
import { ReposController } from './repos.controller.js';
import type { ReposService } from './repos.service.js';
import {
  docRepoAddBodyJsonSchema,
  docRepoDiscoverBodyJsonSchema,
  docRepoNameParamsJsonSchema,
  docRepoSyncBodyJsonSchema,
} from './repos.schema.js';

export interface ReposRoutesOptions {
  service: ReposService;
}

/**
 * GitHub / Gitea repository document sources. These static routes live under
 * `/docs/repos` and are registered before the `/docs/*` document-detail
 * wildcard, so they are never interpreted as a doc id.
 */
export function registerReposRoutes(app: FastifyInstance, options: ReposRoutesOptions): void {
  const controller = new ReposController({ service: options.service });
  const tags = ['repos'];

  app.get(
    '/docs/repos',
    {
      schema: routeSchema({
        tags,
        summary: '列出文档仓库来源',
        description:
          '返回已导入的 GitHub / Gitea 文档仓库卡片数据：来源信息、所选文件夹、文件夹树、计数与最近同步状态。',
      }),
    },
    controller.list,
  );

  app.post(
    '/docs/repos/discover',
    {
      schema: routeSchema({
        tags,
        summary: '自动发现仓库中的 docs 文件夹候选',
        description:
          '只读探测给定 GitHub/Gitea 仓库（可带链接中的路径提示/ref），返回候选 docs 文件夹、Markdown 数量与推荐项。',
        body: docRepoDiscoverBodyJsonSchema,
      }),
    },
    controller.discover,
  );

  app.post(
    '/docs/repos',
    {
      schema: routeSchema({
        tags,
        summary: '添加文档仓库（sparse clone + 写入来源 + 索引）',
        description:
          'body: { url, folder?, ref?, title?, description? }。省略 folder 时由 core 自动选择唯一/推荐的 docs 文件夹；成功后返回 201 DocRepoView。',
        body: docRepoAddBodyJsonSchema,
      }),
    },
    controller.add,
  );

  app.get(
    '/docs/repos/:name',
    {
      schema: routeSchema({
        tags,
        summary: '获取单个文档仓库（含文件夹树与计数）',
        params: docRepoNameParamsJsonSchema,
      }),
    },
    controller.get,
  );

  app.post(
    '/docs/repos/:name/sync',
    {
      schema: routeSchema({
        tags,
        summary: '同步文档仓库（fetch + 重置 + 重索引）',
        description: 'body 可选 `{}`；返回 `{ repo, reindex }`。',
        params: docRepoNameParamsJsonSchema,
        body: docRepoSyncBodyJsonSchema,
      }),
    },
    controller.sync,
  );

  app.delete(
    '/docs/repos/:name',
    {
      schema: routeSchema({
        tags,
        summary: '移除文档仓库（清理文档、索引错误、登记与本地 checkout）',
        params: docRepoNameParamsJsonSchema,
      }),
    },
    controller.remove,
  );
}
