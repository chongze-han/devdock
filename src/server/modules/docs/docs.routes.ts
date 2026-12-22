import type { FastifyInstance } from 'fastify';
import { routeSchema } from '../../lib/openapi.js';
import { DocsController, ReposController, SearchController } from './docs.controller.js';
import type { DocsService } from './docs.service.js';
import type { ReposService } from './docs.repos.js';
import type { SearchService } from './docs.search.js';
import {
  docListQueryJsonSchema,
  docRepoAddBodyJsonSchema,
  docRepoDiscoverBodyJsonSchema,
  docRepoNameParamsJsonSchema,
  docRepoSyncBodyJsonSchema,
  reindexBodyJsonSchema,
  searchQueryJsonSchema,
} from './docs.schema.js';

export interface DocsRoutesOptions {
  docs: DocsService;
  repos: ReposService;
  search: SearchService;
  /** Configured `server.workbenchPath` for response-only in-doc link prefixing. */
  workbenchPath: string;
}

/**
 * Register the whole merged docs module in the required order:
 *   1. `/docs/repos*` (repository sources) — static routes MUST come before the
 *      `/docs/*` document-detail wildcard so `/docs/repos/...` is never
 *      interpreted as a document id;
 *   2. document library routes (`/docs`, `/docs/stats`, `/docs/reindex`,
 *      `/docs/*`, `/assets/*`);
 *   3. full-text search (`/search`).
 *
 * Paths, response shapes and auth/middleware behavior are unchanged from the
 * pre-merge docs/repos/search features.
 */
export function registerDocsRoutes(app: FastifyInstance, options: DocsRoutesOptions): void {
  registerReposEndpoints(app, options.repos);
  registerDocumentEndpoints(app, options.docs, options.workbenchPath);
  registerSearchEndpoints(app, options.search);
}

// ---------------------------------------------------------------------------
// `/docs/repos*` (registered first, before `/docs/*`)
// ---------------------------------------------------------------------------

function registerReposEndpoints(app: FastifyInstance, service: ReposService): void {
  const controller = new ReposController({ service });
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

// ---------------------------------------------------------------------------
// `/docs*` + `/assets/*`
// ---------------------------------------------------------------------------

function registerDocumentEndpoints(
  app: FastifyInstance,
  service: DocsService,
  workbenchPath: string,
): void {
  const controller = new DocsController({ service, workbenchPath });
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

// ---------------------------------------------------------------------------
// `/search`
// ---------------------------------------------------------------------------

function registerSearchEndpoints(app: FastifyInstance, service: SearchService): void {
  const controller = new SearchController({ service });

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
