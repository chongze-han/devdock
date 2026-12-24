import { z } from 'zod';
import { docIdSchema, reindexResponseSchema } from './doc.js';
import { repoCategoryViewSchema, taxonomySlugSchema } from './taxonomy.js';

export const docRepoProviderSchema = z.enum(['github', 'gitea']);
export type DocRepoProvider = z.infer<typeof docRepoProviderSchema>;

export const docRepoNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, '仓库名称非法')
  .max(40);

export const docRepoUrlInputSchema = z.string().trim().min(1).max(2048);

export const docRepoRefInputSchema = z.string().trim().min(1).max(200);

export const docRepoCategoryIdSchema = z.string().trim().min(1).max(100);

export const docRepoDiscoverRequestSchema = z
  .object({
    url: docRepoUrlInputSchema,
    ref: docRepoRefInputSchema.optional(),
  })
  .strict();

export type DocRepoDiscoverRequest = z.infer<typeof docRepoDiscoverRequestSchema>;

export const docRepoFolderCandidateSchema = z.object({
  path: z.string().min(1).max(512),
  title: z.string().min(1).max(120),
  markdownCount: z.number().int().nonnegative(),
  recommended: z.boolean(),
});

export type DocRepoFolderCandidate = z.infer<typeof docRepoFolderCandidateSchema>;

export const docRepoDiscoverResponseSchema = z.object({
  provider: docRepoProviderSchema,
  host: z.string(),
  owner: z.string(),
  repo: z.string(),
  sourceUrl: z.string(),
  ref: z.string().nullable(),
  candidates: z.array(docRepoFolderCandidateSchema),
});

export type DocRepoDiscoverResponse = z.infer<typeof docRepoDiscoverResponseSchema>;

export const docRepoAddRequestSchema = z
  .object({
    url: docRepoUrlInputSchema,
    folder: z.string().trim().min(1).max(512).optional(),
    ref: docRepoRefInputSchema.optional(),
    title: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    categoryId: docRepoCategoryIdSchema.nullable().optional(),
    autoRegisterTags: z.boolean().optional(),
  })
  .strict();

export type DocRepoAddRequest = z.infer<typeof docRepoAddRequestSchema>;

export const docRepoUpdateRequestSchema = z
  .object({
    categoryId: docRepoCategoryIdSchema.nullable(),
  })
  .strict();

export type DocRepoUpdateRequest = z.infer<typeof docRepoUpdateRequestSchema>;

export const docRepoListQuerySchema = z
  .object({
    category: taxonomySlugSchema.optional(),
  })
  .strict();

export type DocRepoListQuery = z.infer<typeof docRepoListQuerySchema>;

export const docRepoFolderSchema = z.object({
  /** Relative folder path within the selected docs root. */
  path: z.string().min(1).max(1024),
  name: z.string().min(1).max(255),
  parent: z.string().max(1024).nullable(),
  /** Number of documents in this folder and all descendants. */
  docCount: z.number().int().nonnegative(),
  /** Number of documents directly in this folder. */
  directDocs: z.number().int().nonnegative(),
});

export type DocRepoFolder = z.infer<typeof docRepoFolderSchema>;

/** One indexed Markdown document exposed in the repository detail file tree. */
export const docRepoFileSchema = z.object({
  id: docIdSchema,
  /** Path relative to the selected repository docs root. */
  path: z.string().min(1).max(1024),
  title: z.string().min(1).max(200),
});

export type DocRepoFile = z.infer<typeof docRepoFileSchema>;

export const docRepoViewSchema = z.object({
  name: docRepoNameSchema,
  title: z.string().min(1).max(120),
  description: z.string().max(500),
  provider: docRepoProviderSchema,
  host: z.string(),
  owner: z.string(),
  repo: z.string(),
  folder: z.string().min(1).max(512),
  sourceUrl: z.string(),
  ref: z.string().nullable(),
  addedAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  lastSyncedAt: z.number().int().nonnegative().nullable(),
  lastCommit: z.string().nullable(),
  syncError: z.string().nullable(),
  category: repoCategoryViewSchema.nullable(),
  autoRegisterTags: z.boolean(),
  counts: z.object({
    docs: z.number().int().nonnegative(),
    folders: z.number().int().nonnegative(),
    tags: z.number().int().nonnegative(),
  }),
  folders: z.array(docRepoFolderSchema).max(5000),
  rootDocs: z.number().int().nonnegative(),
  /** Indexed Markdown files for the detail tree; omitted from repository list cards. */
  files: z.array(docRepoFileSchema).max(20000).optional(),
});

export type DocRepoView = z.infer<typeof docRepoViewSchema>;

export const docRepoListResponseSchema = z.object({
  items: z.array(docRepoViewSchema),
});

export type DocRepoListResponse = z.infer<typeof docRepoListResponseSchema>;

export const docRepoSyncResponseSchema = z.object({
  repo: docRepoViewSchema,
  reindex: reindexResponseSchema,
});

export type DocRepoSyncResponse = z.infer<typeof docRepoSyncResponseSchema>;

export const docRepoDeleteResponseSchema = z.object({
  name: docRepoNameSchema,
  deleted: z.literal(true),
  removedDocs: z.number().int().nonnegative(),
});

export type DocRepoDeleteResponse = z.infer<typeof docRepoDeleteResponseSchema>;
