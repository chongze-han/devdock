import { z } from 'zod';
import {
  DOC_CATEGORIES,
  DOC_CATEGORY_ALIASES,
  FTS_FALLBACK,
  FTS_MIN_MATCH_LENGTH,
  FTS_TOKENIZER,
  LIMITS,
  type DocCategory,
} from './constants.js';

export const docCategorySchema = z.enum(DOC_CATEGORIES);

export function normalizeCategory(value: string | null | undefined): DocCategory | undefined {
  if (!value) {
    return undefined;
  }
  const key = value.trim().toLowerCase();
  return DOC_CATEGORY_ALIASES[key];
}

const CATEGORY_MATCHERS: ReadonlyArray<readonly [string, DocCategory]> = [
  ['文献', 'literature'],
  ['literature', 'literature'],
  ['科研', 'research'],
  ['research', 'research'],
  ['课程', 'course'],
  ['course', 'course'],
  ['本科', 'course'],
  ['研究生', 'course'],
  ['图书', 'book'],
  ['书籍', 'book'],
  ['book', 'book'],
];

/** Infer a category from the directory segments of a root-relative path. */
export function categoryFromPath(relPath: string): DocCategory {
  const segments = relPath.split('/').slice(0, -1);
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    const exact = DOC_CATEGORY_ALIASES[lower];
    if (exact) {
      return exact;
    }
    for (const [keyword, category] of CATEGORY_MATCHERS) {
      if (lower.includes(keyword)) {
        return category;
      }
    }
  }
  return 'other';
}

export const docTagSchema = z.string().trim().min(1).max(LIMITS.tagLengthMax);
export const docTagsSchema = z
  .array(docTagSchema)
  .max(LIMITS.tagsPerDocMax)
  .refine((tags) => new Set(tags.map((t) => t.toLowerCase())).size === tags.length, {
    message: '标签不能重复（不区分大小写）',
  });

export const docFrontmatterInputSchema = z
  .object({
    title: z.string().trim().min(1).max(LIMITS.docTitleMax).optional(),
    tags: z.union([z.string().trim().max(2000), z.array(z.string().max(200)).max(100)]).optional(),
    date: z.union([z.string().trim().max(50), z.date()]).optional(),
    category: z.string().trim().max(30).optional(),
    description: z.string().trim().max(4000).optional(),
  })
  .strip();

export type DocFrontmatterInput = z.infer<typeof docFrontmatterInputSchema>;

export const docFrontmatterSchema = z.object({
  title: z.string().min(1).max(LIMITS.docTitleMax).optional(),
  tags: docTagsSchema,
  date: z.string().max(50).nullable(),
  category: docCategorySchema,
  description: z.string().max(4000).nullable(),
});

export type DocFrontmatter = z.infer<typeof docFrontmatterSchema>;

export const tocItemSchema = z.object({
  id: z.string().min(1).max(300),
  text: z.string().min(1).max(500),
  level: z.number().int().min(1).max(6),
});

export type TocItem = z.infer<typeof tocItemSchema>;

export const docIdSchema = z
  .string()
  .min(3)
  .max(LIMITS.docIdMax)
  .refine((id) => {
    if (id.startsWith('/') || id.endsWith('/') || id.includes('\\') || id.includes('\0')) {
      return false;
    }
    const segments = id.split('/');
    return segments.length >= 2 && segments.every((s) => s !== '' && s !== '.' && s !== '..');
  }, '文档 ID 非法');

/** Encode a public doc id (rootName/relative/path.md) for use in URL paths. */
export function encodeDocId(id: string): string {
  return id.split('/').map(encodeURIComponent).join('/');
}

/** Decode a URL-encoded public doc id. Throws URIError on malformed escapes. */
export function decodeDocId(encoded: string): string {
  return encoded.split('/').map(decodeURIComponent).join('/');
}

export function docDirectoryFromId(id: string): string {
  const index = id.lastIndexOf('/');
  return index <= 0 ? id : id.slice(0, index);
}

export const docDirectorySchema = z
  .string()
  .min(1)
  .max(LIMITS.docIdMax)
  .refine((dir) => {
    if (dir.startsWith('/') || dir.endsWith('/') || dir.includes('\\') || dir.includes('\0')) {
      return false;
    }
    return dir.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
  }, '目录过滤参数非法');

export const docSummarySchema = z.object({
  id: docIdSchema,
  root: z.string().min(1).max(40),
  path: z.string().min(1).max(1024),
  directory: z.string().min(1).max(1024),
  title: z.string().min(1).max(LIMITS.docTitleMax),
  category: docCategorySchema,
  tags: z.array(docTagSchema).max(LIMITS.tagsPerDocMax),
  date: z.string().max(50).nullable(),
  description: z.string().max(4000).nullable(),
  excerpt: z.string().max(1000),
  size: z.number().int().nonnegative(),
  mtimeMs: z.number().nonnegative(),
  indexedAt: z.number().int().nonnegative(),
});

export type DocSummary = z.infer<typeof docSummarySchema>;

export const docDetailSchema = docSummarySchema.extend({
  html: z.string(),
  toc: z.array(tocItemSchema).max(500),
  frontmatter: docFrontmatterSchema,
});

export type DocDetail = z.infer<typeof docDetailSchema>;

export const docListQuerySchema = z
  .object({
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
    folder: z
      .string()
      .max(LIMITS.docIdMax)
      .refine((folder) => {
        if (folder === '') {
          return true;
        }
        if (
          folder.startsWith('/') ||
          folder.endsWith('/') ||
          folder.includes('\\') ||
          folder.includes('\0')
        ) {
          return false;
        }
        return folder.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
      }, '目录参数非法')
      .optional(),
    directory: docDirectorySchema.optional(),
    tag: docTagSchema.optional(),
    category: docCategorySchema.optional(),
  })
  .strict()
  .superRefine((query, ctx) => {
    if (query.folder !== undefined && query.repo === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['folder'],
        message: '使用 folder 过滤时必须同时指定 repo',
      });
    }
  });

export type DocListQuery = z.infer<typeof docListQuerySchema>;

export const docListResponseSchema = z.object({
  items: z.array(docSummarySchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  totalPages: z.number().int().nonnegative(),
});

export type DocListResponse = z.infer<typeof docListResponseSchema>;

export const reindexRequestSchema = z.object({}).strict();

export const reindexErrorSchema = z.object({
  id: z.string(),
  error: z.string(),
  failedAt: z.number().int().nonnegative(),
});

export type ReindexError = z.infer<typeof reindexErrorSchema>;

export const reindexResponseSchema = z.object({
  indexed: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  errors: z.array(reindexErrorSchema),
  total: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative(),
});

export type ReindexResponse = z.infer<typeof reindexResponseSchema>;

export const docCategoryCountsSchema = z.object({
  research: z.number().int().nonnegative(),
  course: z.number().int().nonnegative(),
  literature: z.number().int().nonnegative(),
  book: z.number().int().nonnegative(),
  other: z.number().int().nonnegative(),
});

export const docFacetSchema = z.object({
  value: z.string(),
  count: z.number().int().nonnegative(),
});

export const docStatsSchema = z.object({
  totalDocs: z.number().int().nonnegative(),
  totalTags: z.number().int().nonnegative(),
  byCategory: docCategoryCountsSchema,
  byDirectory: z.array(docFacetSchema),
  tags: z.array(docFacetSchema),
  lastIndexedAt: z.number().int().nonnegative().nullable(),
  indexing: z.boolean(),
  errors: z.array(reindexErrorSchema),
  repos: z.array(
    z.object({
      name: z.string(),
      title: z.string(),
      docCount: z.number().int().nonnegative(),
    }),
  ),
  dbSizeBytes: z.number().int().nonnegative(),
  fts: z.object({
    tokenizer: z.literal(FTS_TOKENIZER),
    minMatchLength: z.literal(FTS_MIN_MATCH_LENGTH),
    fallback: z.literal(FTS_FALLBACK),
  }),
});

export type DocStats = z.infer<typeof docStatsSchema>;
