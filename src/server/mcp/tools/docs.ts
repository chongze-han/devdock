import { z } from 'zod';
import {
  docIdSchema,
  docListQuerySchema,
  docRepoAddRequestSchema,
  docRepoDiscoverRequestSchema,
  docRepoListQuerySchema,
  docRepoNameSchema,
  reindexRequestSchema,
  searchQuerySchema,
} from '@shared/index.js';
import { defineTool, type McpToolDefinition } from '../transport.js';

const emptyArgsSchema = z.object({}).strict();
const docIdArgsSchema = z.object({ id: docIdSchema }).strict();
const docRepoNameArgsSchema = z.object({ name: docRepoNameSchema }).strict();

/**
 * Docs-module MCP tools (10): search, list/detail/statistics, reindex and the
 * repository source lifecycle. Every tool calls the same unified services the
 * HTTP API uses — never an internal HTTP request.
 */
export const DOC_TOOLS: McpToolDefinition[] = [
  defineTool(
    'search_docs',
    '全文搜索已索引文档。支持 q（≥3 字符走 FTS5 trigram，短 token 走 LIKE）、page/pageSize，以及 repo/directory/tag/tags 过滤；tags 为多标签 AND，未在标签字典中定义的标签在索引时忽略。',
    searchQuerySchema,
    (input, context) => context.services.search.search(input),
  ),
  defineTool(
    'list_docs',
    '分页列出已索引文档摘要（不含 html 正文）。支持 repo+folder 精确目录过滤、directory 前缀、tag/tags 过滤（tags 多标签 AND；未定义标签索引时忽略）。',
    docListQuerySchema,
    (input, context) => context.services.docs.list(input),
  ),
  defineTool(
    'get_doc',
    '按文档 ID（<仓库 name>/相对路径.md）获取文档详情，包括 html、toc 与 frontmatter。仓库必须已导入。',
    docIdArgsSchema,
    (input, context) => context.services.docs.get(input.id),
  ),
  defineTool(
    'get_doc_stats',
    '获取文档索引统计：文档总数、标签/目录聚合、索引状态、错误、数据库大小与 FTS 配置。',
    emptyArgsSchema,
    (_input, context) => context.services.docs.stats(),
  ),
  defineTool(
    'reindex_docs',
    '对全部已导入文档仓库执行一次增量重扫并等待完成，返回 indexed/unchanged/removed/errors。无参数（空对象）。',
    reindexRequestSchema,
    (_input, context) => context.services.docs.reindex(),
  ),
  defineTool(
    'list_doc_repos',
    '列出已导入的 GitHub / Gitea 文档仓库来源，包括所选文件夹、文件夹树、分类、计数与最近同步状态；可传 category（分类 slug）过滤。',
    docRepoListQuerySchema,
    (input, context) => context.services.repos.list(input),
  ),
  defineTool(
    'discover_doc_repo',
    '只读探测给定 GitHub/Gitea 仓库中的 docs 文件夹候选（可带链接中的路径提示/ref），不会写入数据。',
    docRepoDiscoverRequestSchema,
    (input, context) => context.services.repos.discover(input),
  ),
  defineTool(
    'add_doc_repo',
    '添加一个文档仓库来源：sparse clone、写入 doc_repos 并触发索引。省略 folder 时由系统自动选择候选；支持 categoryId 与 autoRegisterTags（默认 true，自动登记 frontmatter 标签，false 忽略未定义标签）；返回完整仓库视图。',
    docRepoAddRequestSchema,
    (input, context) => context.services.repos.add(input),
  ),
  defineTool(
    'sync_doc_repo',
    '同步指定名称的文档仓库（fetch + 重置 + 重新索引），返回 { repo, reindex }。',
    docRepoNameArgsSchema,
    (input, context) => context.services.repos.sync(input.name),
  ),
  defineTool(
    'remove_doc_repo',
    '移除指定名称的文档仓库：清理文档、索引错误、登记与本地 checkout，返回删除摘要。',
    docRepoNameArgsSchema,
    (input, context) => context.services.repos.remove(input.name),
  ),
];
