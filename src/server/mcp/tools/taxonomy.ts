import { z } from 'zod';
import {
  docRepoCategoryIdSchema,
  docRepoNameSchema,
  repoCategoryCreateSchema,
  repoCategoryListQuerySchema,
  repoCategoryUpdateSchema,
  repoTagCreateSchema,
  repoTagImportRequestSchema,
  repoTagListQuerySchema,
  repoTagUpdateSchema,
  taxonomyHistoryQuerySchema,
} from '@shared/index.js';
import { defineTool, type McpToolDefinition } from '../transport.js';

const taxonomyIdSchema = z.string().trim().min(1).max(100);

const taxonomyIdArgsSchema = z.object({ id: taxonomyIdSchema }).strict();

const updateRepoCategoryArgsSchema = z
  .object({
    id: taxonomyIdSchema,
    ...repoCategoryUpdateSchema.shape,
  })
  .strict();

const setRepoCategoryArgsSchema = z
  .object({
    name: docRepoNameSchema,
    categoryId: docRepoCategoryIdSchema.nullable(),
  })
  .strict();

const listRepoTagsArgsSchema = z
  .object({
    repo: docRepoNameSchema,
    ...repoTagListQuerySchema.shape,
  })
  .strict();

const createRepoTagArgsSchema = z
  .object({
    repo: docRepoNameSchema,
    ...repoTagCreateSchema.shape,
  })
  .strict();

const updateRepoTagArgsSchema = z
  .object({
    repo: docRepoNameSchema,
    id: taxonomyIdSchema,
    ...repoTagUpdateSchema.shape,
  })
  .strict();

const repoTaxonomyIdArgsSchema = z
  .object({
    repo: docRepoNameSchema,
    id: taxonomyIdSchema,
  })
  .strict();

const repoTagsDiscoverArgsSchema = z.object({ repo: docRepoNameSchema }).strict();

const importRepoTagsArgsSchema = z
  .object({
    repo: docRepoNameSchema,
    ...repoTagImportRequestSchema.shape,
  })
  .strict();

/**
 * Taxonomy MCP tools (14): repository category dictionary CRUD, repository
 * category assignment, per-repository tag definitions (CRUD, discover, import)
 * and taxonomy audit history. Every tool calls the same unified ReposService as
 * the HTTP API — never an internal HTTP request.
 */
export const TAXONOMY_TOOLS: McpToolDefinition[] = [
  defineTool(
    'list_repo_categories',
    '列出仓库分类字典（默认仅未删除项；includeDeleted=true 含软删墓碑），返回 { items: RepoCategoryView[] }，每项带 repoCount。',
    repoCategoryListQuerySchema,
    (input, context) => context.services.repos.listCategories(input),
  ),
  defineTool(
    'create_repo_category',
    '创建仓库分类。参数：{ name, color?, sortOrder? }；名称/slug 冲突（含软删分类）返回业务错误 CATEGORY_ALREADY_EXISTS。返回 RepoCategoryView。',
    repoCategoryCreateSchema,
    (input, context) => context.services.repos.createCategory(input),
  ),
  defineTool(
    'update_repo_category',
    '更新仓库分类。参数：{ id, name?, color?, sortOrder? }；仅未软删分类可更新，不存在/已删除返回 CATEGORY_NOT_FOUND。返回 RepoCategoryView。',
    updateRepoCategoryArgsSchema,
    (input, context) => {
      const { id, ...fields } = input;
      return context.services.repos.updateCategoryDef(id, fields);
    },
  ),
  defineTool(
    'delete_repo_category',
    '软删除仓库分类并清空引用该分类的仓库 categoryId。参数：{ id }；返回 { id, deleted: true, clearedRepos }。',
    taxonomyIdArgsSchema,
    (input, context) => context.services.repos.deleteCategory(input.id),
  ),
  defineTool(
    'restore_repo_category',
    '恢复已软删除的仓库分类（不会自动恢复已清空的仓库引用）。参数：{ id }；返回 RepoCategoryView。',
    taxonomyIdArgsSchema,
    (input, context) => context.services.repos.restoreCategory(input.id),
  ),
  defineTool(
    'set_repo_category',
    '设置或清空文档仓库的仓库分类。参数：{ name, categoryId: string | null }；categoryId=null 清空，非 null 须为未删除分类。返回更新后的 DocRepoView。',
    setRepoCategoryArgsSchema,
    (input, context) => context.services.repos.setRepoCategory(input.name, input.categoryId),
  ),
  defineTool(
    'list_repo_tags',
    '列出指定仓库的标签定义（默认仅未删除项；includeDeleted=true 含软删墓碑）。参数：{ repo, includeDeleted? }；返回 { items: RepoTagView[] }，每项带 docCount。',
    listRepoTagsArgsSchema,
    (input, context) => {
      const { repo, ...query } = input;
      return context.services.repos.listTags(repo, query);
    },
  ),
  defineTool(
    'create_repo_tag',
    '在指定仓库创建标签定义。参数：{ repo, name, color? }；同一仓库内 slug 冲突（含墓碑）返回 TAG_ALREADY_EXISTS；创建后刷新文档标签（未定义标签忽略）。返回 RepoTagView。',
    createRepoTagArgsSchema,
    (input, context) => {
      const { repo, ...tag } = input;
      return context.services.repos.createTag(repo, tag);
    },
  ),
  defineTool(
    'update_repo_tag',
    '更新指定仓库的标签定义。参数：{ repo, id, name?, color? }；重命名会改变 slug 并刷新文档标签。返回 RepoTagView。',
    updateRepoTagArgsSchema,
    (input, context) => {
      const { repo, id, ...fields } = input;
      return context.services.repos.updateTag(repo, id, fields);
    },
  ),
  defineTool(
    'delete_repo_tag',
    '软删除指定仓库的标签（保留墓碑，不自动复活）并刷新文档标签。参数：{ repo, id }；返回更新后的 RepoTagView。',
    repoTaxonomyIdArgsSchema,
    (input, context) => context.services.repos.deleteTag(input.repo, input.id),
  ),
  defineTool(
    'restore_repo_tag',
    '恢复指定仓库已软删除的标签并刷新文档标签。参数：{ repo, id }；返回更新后的 RepoTagView。',
    repoTaxonomyIdArgsSchema,
    (input, context) => context.services.repos.restoreTag(input.repo, input.id),
  ),
  defineTool(
    'discover_repo_tags',
    '只读扫描指定仓库文档的原始标签，返回尚未定义的未知标签及 docCount（{ unknown: [{ name, slug, docCount }] }）；不写入数据。参数：{ repo }。',
    repoTagsDiscoverArgsSchema,
    (input, context) => context.services.repos.discoverTags(input.repo),
  ),
  defineTool(
    'import_repo_tags',
    '批量导入指定仓库的标签定义。参数：{ repo, names: string[] }；忽略非法/重复/已存在/墓碑/超限项，返回 { created, skipped }，并刷新文档标签。',
    importRepoTagsArgsSchema,
    (input, context) => {
      const { repo, names } = input;
      return context.services.repos.importTags(repo, { names });
    },
  ),
  defineTool(
    'list_taxonomy_history',
    '按时间倒序查询仓库分类/标签/仓库生命周期审计历史。参数：{ repo?, limit? }（limit 1-200，默认 50）；返回 { items: TaxonomyEvent[] }。',
    taxonomyHistoryQuerySchema,
    (input, context) => context.services.repos.history(input),
  ),
];
