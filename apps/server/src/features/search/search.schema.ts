import { searchQuerySchema, searchResponseSchema } from '@devdock/shared';
import { toOpenApiSchema } from '../../lib/openapi.js';

export { searchQuerySchema, searchResponseSchema };

/** Query schema for `GET /api/v1/search` (docs-only, for Swagger). */
export const searchQueryJsonSchema = toOpenApiSchema(searchQuerySchema);
