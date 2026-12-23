import {
  docDetailSchema,
  docListQuerySchema,
  docListResponseSchema,
  docRepoAddRequestSchema,
  docRepoDeleteResponseSchema,
  docRepoDiscoverRequestSchema,
  docRepoDiscoverResponseSchema,
  docRepoListQuerySchema,
  docRepoListResponseSchema,
  docRepoNameSchema,
  docRepoUpdateRequestSchema,
  docRepoViewSchema,
  docRepoSyncResponseSchema,
  docStatsSchema,
  reindexRequestSchema,
  reindexResponseSchema,
  repoCategoryCreateSchema,
  repoCategoryDeleteResponseSchema,
  repoCategoryListQuerySchema,
  repoCategoryListResponseSchema,
  repoCategoryUpdateSchema,
  repoCategoryViewSchema,
  repoTagCreateSchema,
  repoTagDiscoverResponseSchema,
  repoTagImportRequestSchema,
  repoTagImportResponseSchema,
  repoTagListQuerySchema,
  repoTagListResponseSchema,
  repoTagUpdateSchema,
  repoTagViewSchema,
  searchQuerySchema,
  searchResponseSchema,
  taxonomyHistoryQuerySchema,
  taxonomyHistoryResponseSchema,
  taxonomyEventSchema,
} from '@shared/index.js';
import { z } from 'zod';
import { toOpenApiSchema } from '../../lib/openapi.js';

/**
 * Shared zod schemas + Swagger/OpenAPI JSON schemas for the merged docs module
 * (document library, repository sources + repo taxonomy and full-text search).
 */
export {
  docDetailSchema,
  docListQuerySchema,
  docListResponseSchema,
  docRepoAddRequestSchema,
  docRepoDeleteResponseSchema,
  docRepoDiscoverRequestSchema,
  docRepoDiscoverResponseSchema,
  docRepoListQuerySchema,
  docRepoListResponseSchema,
  docRepoNameSchema,
  docRepoUpdateRequestSchema,
  docRepoViewSchema,
  docRepoSyncResponseSchema,
  docStatsSchema,
  reindexRequestSchema,
  reindexResponseSchema,
  repoCategoryCreateSchema,
  repoCategoryDeleteResponseSchema,
  repoCategoryListQuerySchema,
  repoCategoryListResponseSchema,
  repoCategoryUpdateSchema,
  repoCategoryViewSchema,
  repoTagCreateSchema,
  repoTagDiscoverResponseSchema,
  repoTagImportRequestSchema,
  repoTagImportResponseSchema,
  repoTagListQuerySchema,
  repoTagListResponseSchema,
  repoTagUpdateSchema,
  repoTagViewSchema,
  searchQuerySchema,
  searchResponseSchema,
  taxonomyEventSchema,
  taxonomyHistoryQuerySchema,
  taxonomyHistoryResponseSchema,
};

const taxonomyIdSchema = z.string().trim().min(1).max(100);

/** Path param for `/docs/repos/:name`; validated with the shared repo name schema. */
export const docRepoNameParamsSchema = z.object({ name: docRepoNameSchema }).strict();

/** Path param for taxonomy ids (`repo-categories/:id`, `tags/:id`). */
export const taxonomyIdParamsSchema = z.object({ id: taxonomyIdSchema }).strict();

/** Path params for `/docs/repos/:name/tags/:id`. */
export const docRepoTagParamsSchema = z
  .object({ name: docRepoNameSchema, id: taxonomyIdSchema })
  .strict();

/** Query schema for `GET /api/v1/docs` (docs-only, for Swagger). */
export const docListQueryJsonSchema = toOpenApiSchema(docListQuerySchema);

/** Body schema for `POST /api/v1/docs/reindex` (docs-only, for Swagger). */
export const reindexBodyJsonSchema = toOpenApiSchema(reindexRequestSchema);

/** Query schema for `GET /api/v1/search` (docs-only, for Swagger). */
export const searchQueryJsonSchema = toOpenApiSchema(searchQuerySchema);

export const docRepoNameParamsJsonSchema = toOpenApiSchema(docRepoNameParamsSchema);
export const docRepoDiscoverBodyJsonSchema = toOpenApiSchema(docRepoDiscoverRequestSchema);
export const docRepoAddBodyJsonSchema = toOpenApiSchema(docRepoAddRequestSchema);
export const docRepoSyncBodyJsonSchema = toOpenApiSchema(reindexRequestSchema);
export const docRepoListQueryJsonSchema = toOpenApiSchema(docRepoListQuerySchema);
export const docRepoUpdateBodyJsonSchema = toOpenApiSchema(docRepoUpdateRequestSchema);

export const taxonomyIdParamsJsonSchema = toOpenApiSchema(taxonomyIdParamsSchema);
export const docRepoTagParamsJsonSchema = toOpenApiSchema(docRepoTagParamsSchema);
export const taxonomyHistoryQueryJsonSchema = toOpenApiSchema(taxonomyHistoryQuerySchema);

export const repoCategoryListQueryJsonSchema = toOpenApiSchema(repoCategoryListQuerySchema);
export const repoCategoryCreateBodyJsonSchema = toOpenApiSchema(repoCategoryCreateSchema);
export const repoCategoryUpdateBodyJsonSchema = toOpenApiSchema(repoCategoryUpdateSchema);

export const repoTagListQueryJsonSchema = toOpenApiSchema(repoTagListQuerySchema);
export const repoTagCreateBodyJsonSchema = toOpenApiSchema(repoTagCreateSchema);
export const repoTagUpdateBodyJsonSchema = toOpenApiSchema(repoTagUpdateSchema);
export const repoTagImportBodyJsonSchema = toOpenApiSchema(repoTagImportRequestSchema);
