import {
  docDetailSchema,
  docListQuerySchema,
  docListResponseSchema,
  docRepoAddRequestSchema,
  docRepoDeleteResponseSchema,
  docRepoDiscoverRequestSchema,
  docRepoDiscoverResponseSchema,
  docRepoListResponseSchema,
  docRepoNameSchema,
  docRepoViewSchema,
  docRepoSyncResponseSchema,
  docStatsSchema,
  reindexRequestSchema,
  reindexResponseSchema,
  searchQuerySchema,
  searchResponseSchema,
} from '@shared/index.js';
import { z } from 'zod';
import { toOpenApiSchema } from '../../lib/openapi.js';

/**
 * Shared zod schemas + Swagger/OpenAPI JSON schemas for the merged docs module
 * (document library, repository sources and full-text search).
 */
export {
  docDetailSchema,
  docListQuerySchema,
  docListResponseSchema,
  docRepoAddRequestSchema,
  docRepoDeleteResponseSchema,
  docRepoDiscoverRequestSchema,
  docRepoDiscoverResponseSchema,
  docRepoListResponseSchema,
  docRepoNameSchema,
  docRepoViewSchema,
  docRepoSyncResponseSchema,
  docStatsSchema,
  reindexRequestSchema,
  reindexResponseSchema,
  searchQuerySchema,
  searchResponseSchema,
};

/** Path param for `/docs/repos/:name`; validated with the shared repo name schema. */
export const docRepoNameParamsSchema = z.object({ name: docRepoNameSchema }).strict();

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
