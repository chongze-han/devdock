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
  docRepoListQueryJsonSchema,
  docRepoNameParamsJsonSchema,
  docRepoSyncBodyJsonSchema,
  docRepoTagParamsJsonSchema,
  docRepoUpdateBodyJsonSchema,
  reindexBodyJsonSchema,
  repoCategoryCreateBodyJsonSchema,
  repoCategoryListQueryJsonSchema,
  repoCategoryUpdateBodyJsonSchema,
  repoTagCreateBodyJsonSchema,
  repoTagImportBodyJsonSchema,
  repoTagListQueryJsonSchema,
  repoTagUpdateBodyJsonSchema,
  searchQueryJsonSchema,
  taxonomyHistoryQueryJsonSchema,
  taxonomyIdParamsJsonSchema,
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
 *   1. taxonomy static routes (`/docs/repo-categories*`, `/docs/taxonomy/history`)
 *      and `/docs/repos*` (repository sources + per-repo tags) — static routes
 *      MUST come before the `/docs/*` document-detail wildcard so none of them
 *      is ever interpreted as a document id;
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
// `/docs/repo-categories*`, `/docs/taxonomy/history`, `/docs/repos*`
// (all registered first, before `/docs/*`)
// ---------------------------------------------------------------------------

function registerReposEndpoints(app: FastifyInstance, service: ReposService): void {
  const controller = new ReposController({ service });
  const tags = ['repos'];

  // --- Repository category dictionary -------------------------------------

  app.get(
    '/docs/repo-categories',
    {
      schema: routeSchema({
        tags,
        summary: '列出仓库分类字典',
        description:
          '返回仓库分类列表（默认仅未删除项；includeDeleted=true 含软删墓碑），每项带 repoCount。',
        querystring: repoCategoryListQueryJsonSchema,
      }),
    },
    controller.listCategories,
  );

  app.post(
    '/docs/repo-categories',
    {
      schema: routeSchema({
        tags,
        summary: '创建仓库分类',
        description:
          'body: { name, color?, sortOrder? }；名称/slug 冲突（含软删分类）返回 409 CATEGORY_ALREADY_EXISTS。返回 201 RepoCategoryView。',
        body: repoCategoryCreateBodyJsonSchema,
      }),
    },
    controller.createCategory,
  );

  app.patch(
    '/docs/repo-categories/:id',
    {
      schema: routeSchema({
        tags,
        summary: '更新仓库分类',
        description:
          'body: { name?, color?, sortOrder? }；仅未软删分类可更新，不存在或已删除返回 404 CATEGORY_NOT_FOUND。',
        params: taxonomyIdParamsJsonSchema,
        body: repoCategoryUpdateBodyJsonSchema,
      }),
    },
    controller.updateCategory,
  );

  app.delete(
    '/docs/repo-categories/:id',
    {
      schema: routeSchema({
        tags,
        summary: '软删除仓库分类并清空仓库引用',
        description:
          '软删除分类并把所有引用该分类的仓库 categoryId 置空；返回 { id, deleted: true, clearedRepos }。',
        params: taxonomyIdParamsJsonSchema,
      }),
    },
    controller.deleteCategory,
  );

  app.post(
    '/docs/repo-categories/:id/restore',
    {
      schema: routeSchema({
        tags,
        summary: '恢复仓库分类',
        description: '恢复已软删除的仓库分类；之前被清空的仓库引用不会自动恢复。',
        params: taxonomyIdParamsJsonSchema,
      }),
    },
    controller.restoreCategory,
  );

  // --- Taxonomy audit history ---------------------------------------------

  app.get(
    '/docs/taxonomy/history',
    {
      schema: routeSchema({
        tags,
        summary: '查询仓库分类/标签审计历史',
        description:
          '按时间倒序返回 taxonomy_events（仓库增删、分类赋值/清空、分类与标签创建/更新/删除/恢复/导入等）；query: repo?（限定仓库）与 limit?（1-200，默认 50）。',
        querystring: taxonomyHistoryQueryJsonSchema,
      }),
    },
    controller.taxonomyHistory,
  );

  // --- Repository document sources + per-repo tags ------------------------

  app.get(
    '/docs/repos',
    {
      schema: routeSchema({
        tags,
        summary: '列出文档仓库来源',
        description:
          '返回已导入的 GitHub / Gitea 文档仓库卡片数据：来源信息、所选文件夹、文件夹树、分类（category）、标签计数与最近同步状态。query: category? 按分类 slug 过滤（未知/已删除分类返回空列表）。',
        querystring: docRepoListQueryJsonSchema,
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
          'body: { url, folder?, ref?, title?, description?, categoryId?, autoRegisterTags? }。省略 folder 时由 core 自动选择唯一/推荐的 docs 文件夹；categoryId 须为未删除分类；autoRegisterTags 默认 true（索引时自动登记 frontmatter 中的未知标签，false 则忽略未定义标签）；成功后返回 201 DocRepoView。',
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
        description:
          '返回仓库视图：category、autoRegisterTags、counts { docs, folders, tags }、文件夹树与同步状态。',
        params: docRepoNameParamsJsonSchema,
      }),
    },
    controller.get,
  );

  app.patch(
    '/docs/repos/:name',
    {
      schema: routeSchema({
        tags,
        summary: '设置/清空文档仓库分类',
        description:
          'body: { categoryId: string | null }；categoryId=null 清空分类，非 null 须为未删除分类（不存在返回 404 CATEGORY_NOT_FOUND）；仓库不存在返回 404 REPO_NOT_FOUND。返回更新后的 DocRepoView。',
        params: docRepoNameParamsJsonSchema,
        body: docRepoUpdateBodyJsonSchema,
      }),
    },
    controller.setRepoCategory,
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
        description: '标签定义与审计历史保留；返回 { name, deleted: true, removedDocs }。',
        params: docRepoNameParamsJsonSchema,
      }),
    },
    controller.remove,
  );

  app.get(
    '/docs/repos/:name/tags',
    {
      schema: routeSchema({
        tags,
        summary: '列出仓库标签定义',
        description:
          '返回指定仓库的标签定义列表（默认仅未删除项；includeDeleted=true 含软删墓碑），每项带 docCount（引用该标签的文档数）。',
        params: docRepoNameParamsJsonSchema,
        querystring: repoTagListQueryJsonSchema,
      }),
    },
    controller.listTags,
  );

  app.post(
    '/docs/repos/:name/tags/discover',
    {
      schema: routeSchema({
        tags,
        summary: '发现文档中尚未定义的标签',
        description:
          '只读扫描仓库文档的原始标签（raw_tags），返回尚未在 repo_tags 中定义的未知标签及 docCount（{ unknown: [{ name, slug, docCount }] }）；不写入数据。',
        params: docRepoNameParamsJsonSchema,
      }),
    },
    controller.discoverTags,
  );

  app.post(
    '/docs/repos/:name/tags/import',
    {
      schema: routeSchema({
        tags,
        summary: '批量导入仓库标签',
        description:
          'body: { names: string[] }；创建新标签，非法/重复/已存在/墓碑/超限项进入 skipped。导入后按当前标签字典刷新文档标签（未定义标签被忽略）；返回 { created, skipped }。',
        params: docRepoNameParamsJsonSchema,
        body: repoTagImportBodyJsonSchema,
      }),
    },
    controller.importTags,
  );

  app.post(
    '/docs/repos/:name/tags',
    {
      schema: routeSchema({
        tags,
        summary: '创建仓库标签',
        description:
          'body: { name, color? }；同一仓库内 slug 冲突（含软删墓碑）返回 409 TAG_ALREADY_EXISTS；创建后刷新文档标签（未定义标签忽略）。返回 201 RepoTagView。',
        params: docRepoNameParamsJsonSchema,
        body: repoTagCreateBodyJsonSchema,
      }),
    },
    controller.createTag,
  );

  app.patch(
    '/docs/repos/:name/tags/:id',
    {
      schema: routeSchema({
        tags,
        summary: '更新仓库标签',
        description:
          'body: { name?, color? }；重命名会改变 slug 并刷新文档标签（旧名按未定义标签忽略/从文档快照移除）；不存在或已删除返回 404 TAG_NOT_FOUND。',
        params: docRepoTagParamsJsonSchema,
        body: repoTagUpdateBodyJsonSchema,
      }),
    },
    controller.updateTag,
  );

  app.delete(
    '/docs/repos/:name/tags/:id',
    {
      schema: routeSchema({
        tags,
        summary: '软删除仓库标签',
        description:
          '软删除标签（保留墓碑，不自动复活）并刷新文档标签；未定义/已删除标签从文档标签中忽略。返回更新后的 RepoTagView。',
        params: docRepoTagParamsJsonSchema,
      }),
    },
    controller.deleteTag,
  );

  app.post(
    '/docs/repos/:name/tags/:id/restore',
    {
      schema: routeSchema({
        tags,
        summary: '恢复仓库标签',
        description: '恢复已软删除的标签并刷新文档标签；返回更新后的 RepoTagView。',
        params: docRepoTagParamsJsonSchema,
      }),
    },
    controller.restoreTag,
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
        summary: '列出文档（分页 / 仓库 / 文件夹 / 目录 / 标签过滤）',
        description:
          '返回文档摘要列表，不包含 html 正文；按 directory、title、id 稳定排序。repo+folder 为精确目录过滤（folder="" 表示仓库 docs 根，不递归）；folder 必须同时指定 repo。tag 为单标签过滤，tags 为多标签 AND 过滤（支持逗号分隔或重复参数），比较不区分大小写；未在仓库标签字典中定义且未自动登记的标签会在索引时被忽略，因此不会命中。',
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
        description: '文档总数、标签/目录聚合、索引状态与错误、数据库大小与 FTS 配置。',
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
          '调用索引器执行一次增量重扫并等待完成（按仓库 autoRegisterTags 自动登记/忽略未定义标签），返回 indexed/unchanged/removed/errors。',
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
          'q 为空返回 empty；所有 token ≥3 字符走 FTS5 trigram（title/tags/path/body 权重），短 token 走 LIKE 回退。tag 为单标签过滤，tags 为多标签 AND 过滤（逗号分隔或重复参数）；未定义标签在索引时忽略不会命中。snippet 中仅 <mark> 为真实 HTML。',
        querystring: searchQueryJsonSchema,
      }),
    },
    controller.search,
  );
}
