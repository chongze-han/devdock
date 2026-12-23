import { z } from 'zod';
import { LIMITS } from './constants.js';

const TAXONOMY_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/u;

/** Allowed characters that would make tag/category names ambiguous in query strings. */
const NAME_FORBIDDEN_PATTERN = /[,;，；]/u;

/**
 * Normalize a taxonomy display name into its stable slug: NFKC, trim, collapse
 * whitespace runs to a single space, and lowercase. CJK text is preserved as-is.
 */
export function normalizeTaxonomySlug(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export const taxonomyColorSchema = z
  .string()
  .trim()
  .regex(TAXONOMY_COLOR_PATTERN, '颜色必须是 #RRGGBB 格式')
  .nullable();

export const taxonomySlugSchema = z.string().trim().min(1).max(300);

/** Name accepted by create/update/import endpoints. */
export const taxonomyNameSchema = z
  .string()
  .trim()
  .min(1, '名称不能为空')
  .max(LIMITS.taxonomyNameMax, `名称不能超过 ${LIMITS.taxonomyNameMax} 个字符`)
  .refine((value) => !NAME_FORBIDDEN_PATTERN.test(value), '名称不能包含逗号或分号');

/** Read-side name: legacy migrated rows may predate the punctuation restriction. */
export const taxonomyDisplayNameSchema = z.string().trim().min(1).max(LIMITS.taxonomyNameMax);

// ---------------------------------------------------------------------------
// Repository categories (global dictionary, one category per repository)
// ---------------------------------------------------------------------------

export const repoCategorySchema = z.object({
  id: z.string().min(1).max(100),
  slug: taxonomySlugSchema,
  name: taxonomyDisplayNameSchema,
  color: taxonomyColorSchema,
  sortOrder: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  deletedAt: z.number().int().nonnegative().nullable(),
  repoCount: z.number().int().nonnegative(),
});

export const repoCategoryViewSchema = repoCategorySchema;
export type RepoCategoryView = z.infer<typeof repoCategorySchema>;

export const repoCategoryCreateSchema = z
  .object({
    name: taxonomyNameSchema,
    color: taxonomyColorSchema.optional(),
    sortOrder: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();

export type RepoCategoryCreateInput = z.infer<typeof repoCategoryCreateSchema>;

export const repoCategoryUpdateSchema = z
  .object({
    name: taxonomyNameSchema.optional(),
    color: taxonomyColorSchema.optional(),
    sortOrder: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();

export type RepoCategoryUpdateInput = z.infer<typeof repoCategoryUpdateSchema>;

export const repoCategoryListResponseSchema = z.object({
  items: z.array(repoCategorySchema),
});

export type RepoCategoryListResponse = z.infer<typeof repoCategoryListResponseSchema>;

export const repoCategoryDeleteResponseSchema = z.object({
  id: z.string().min(1).max(100),
  deleted: z.literal(true),
  clearedRepos: z.number().int().nonnegative(),
});

export type RepoCategoryDeleteResponse = z.infer<typeof repoCategoryDeleteResponseSchema>;

// ---------------------------------------------------------------------------
// Repository tags (per-repository definitions; document tags resolved on index)
// ---------------------------------------------------------------------------

export const repoTagSchema = z.object({
  id: z.string().min(1).max(100),
  repoName: z.string().min(1).max(40),
  slug: taxonomySlugSchema,
  name: taxonomyDisplayNameSchema,
  color: taxonomyColorSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  deletedAt: z.number().int().nonnegative().nullable(),
  docCount: z.number().int().nonnegative(),
});

export const repoTagViewSchema = repoTagSchema;
export type RepoTagView = z.infer<typeof repoTagSchema>;

export const repoTagCreateSchema = z
  .object({
    name: taxonomyNameSchema,
    color: taxonomyColorSchema.optional(),
  })
  .strict();

export type RepoTagCreateInput = z.infer<typeof repoTagCreateSchema>;

export const repoTagUpdateSchema = z
  .object({
    name: taxonomyNameSchema.optional(),
    color: taxonomyColorSchema.optional(),
  })
  .strict();

export type RepoTagUpdateInput = z.infer<typeof repoTagUpdateSchema>;

export const repoTagListResponseSchema = z.object({
  items: z.array(repoTagSchema),
});

export type RepoTagListResponse = z.infer<typeof repoTagListResponseSchema>;

export const repoTagDiscoverItemSchema = z.object({
  name: z.string().min(1).max(300),
  slug: taxonomySlugSchema,
  docCount: z.number().int().nonnegative(),
});

export type RepoTagDiscoverItem = z.infer<typeof repoTagDiscoverItemSchema>;

export const repoTagDiscoverResponseSchema = z.object({
  unknown: z.array(repoTagDiscoverItemSchema),
});

export type RepoTagDiscoverResponse = z.infer<typeof repoTagDiscoverResponseSchema>;

export const repoTagImportRequestSchema = z
  .object({
    names: z.array(z.string().max(500)).min(1).max(LIMITS.repoTagsMax),
  })
  .strict();

export type RepoTagImportRequest = z.infer<typeof repoTagImportRequestSchema>;

export const repoTagImportSkippedSchema = z.object({
  name: z.string(),
  reason: z.string().min(1).max(120),
});

export type RepoTagImportSkipped = z.infer<typeof repoTagImportSkippedSchema>;

export const repoTagImportResponseSchema = z.object({
  created: z.array(repoTagSchema),
  skipped: z.array(repoTagImportSkippedSchema),
});

export type RepoTagImportResponse = z.infer<typeof repoTagImportResponseSchema>;

const queryBooleanSchema = z.preprocess((value) => {
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === '1') {
      return true;
    }
    if (lower === 'false' || lower === '0' || lower === '') {
      return false;
    }
  }
  return value;
}, z.boolean());

export const repoTagListQuerySchema = z
  .object({
    includeDeleted: queryBooleanSchema.optional(),
  })
  .strict();

export type RepoTagListQuery = z.infer<typeof repoTagListQuerySchema>;

export const repoCategoryListQuerySchema = z
  .object({
    includeDeleted: queryBooleanSchema.optional(),
  })
  .strict();

export type RepoCategoryListQuery = z.infer<typeof repoCategoryListQuerySchema>;

// ---------------------------------------------------------------------------
// Taxonomy audit history
// ---------------------------------------------------------------------------

export const taxonomyEventEntityTypeSchema = z.enum(['repo', 'repo_category', 'repo_tag', 'doc']);
export type TaxonomyEventEntityType = z.infer<typeof taxonomyEventEntityTypeSchema>;

export const taxonomyEventActionSchema = z.enum([
  'repo_added',
  'repo_removed',
  'repo_category_assigned',
  'repo_category_cleared',
  'repo_category_created',
  'repo_category_updated',
  'repo_category_deleted',
  'repo_category_restored',
  'repo_tag_created',
  'repo_tag_updated',
  'repo_tag_deleted',
  'repo_tag_restored',
  'repo_tag_auto_registered',
  'repo_tag_imported',
  'legacy_doc_categories',
]);
export type TaxonomyEventAction = z.infer<typeof taxonomyEventActionSchema>;

export const taxonomyEventSchema = z.object({
  id: z.string().min(1).max(120),
  repoName: z.string().min(1).max(40).nullable(),
  entityType: taxonomyEventEntityTypeSchema,
  entityId: z.string().max(300).nullable(),
  action: taxonomyEventActionSchema,
  summary: z.string().min(1).max(500),
  details: z.record(z.string(), z.unknown()),
  createdAt: z.number().int().nonnegative(),
});

export type TaxonomyEvent = z.infer<typeof taxonomyEventSchema>;

export const taxonomyHistoryQuerySchema = z
  .object({
    repo: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u, '仓库名称非法')
      .optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export type TaxonomyHistoryQuery = z.infer<typeof taxonomyHistoryQuerySchema>;

export const taxonomyHistoryResponseSchema = z.object({
  items: z.array(taxonomyEventSchema),
});

export type TaxonomyHistoryResponse = z.infer<typeof taxonomyHistoryResponseSchema>;
