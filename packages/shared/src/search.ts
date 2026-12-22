import { z } from 'zod';
import { LIMITS } from './constants.js';
import { docCategorySchema, docDirectorySchema, docIdSchema, docTagSchema } from './doc.js';

export const searchModeSchema = z.enum(['fts', 'like', 'empty']);
export type SearchMode = z.infer<typeof searchModeSchema>;

export const searchQuerySchema = z
  .object({
    q: z.string().max(LIMITS.queryMax).default(''),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(LIMITS.pageSizeMax)
      .default(LIMITS.pageSizeDefault),
    repo: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, '仓库名称非法')
      .optional(),
    directory: docDirectorySchema.optional(),
    tag: docTagSchema.optional(),
    category: docCategorySchema.optional(),
  })
  .strict();

export type SearchQuery = z.infer<typeof searchQuerySchema>;

export const searchResultSchema = z.object({
  id: docIdSchema,
  title: z.string(),
  category: docCategorySchema,
  tags: z.array(z.string()),
  date: z.string().nullable(),
  directory: z.string(),
  snippet: z.string(),
  score: z.number(),
});

export type SearchResult = z.infer<typeof searchResultSchema>;

export const searchResponseSchema = z.object({
  query: z.string(),
  mode: searchModeSchema,
  items: z.array(searchResultSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  totalPages: z.number().int().nonnegative(),
  tookMs: z.number().int().nonnegative(),
});

export type SearchResponse = z.infer<typeof searchResponseSchema>;
