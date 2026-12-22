import {
  docDetailSchema,
  docListQuerySchema,
  docListResponseSchema,
  docStatsSchema,
  reindexRequestSchema,
  reindexResponseSchema,
} from '@devdock/shared';
import { toOpenApiSchema } from '../../lib/openapi.js';

export {
  docDetailSchema,
  docListQuerySchema,
  docListResponseSchema,
  docStatsSchema,
  reindexRequestSchema,
  reindexResponseSchema,
};

/** Query schema for `GET /api/v1/docs` (docs-only, for Swagger). */
export const docListQueryJsonSchema = toOpenApiSchema(docListQuerySchema);

/** Body schema for `POST /api/v1/docs/reindex` (docs-only, for Swagger). */
export const reindexBodyJsonSchema = toOpenApiSchema(reindexRequestSchema);
