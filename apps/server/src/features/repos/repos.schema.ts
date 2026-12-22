import {
  docRepoAddRequestSchema,
  docRepoDeleteResponseSchema,
  docRepoDiscoverRequestSchema,
  docRepoDiscoverResponseSchema,
  docRepoListResponseSchema,
  docRepoNameSchema,
  docRepoViewSchema,
  docRepoSyncResponseSchema,
} from '@devdock/shared';
import { reindexRequestSchema } from '@devdock/shared';
import { z } from 'zod';
import { toOpenApiSchema } from '../../lib/openapi.js';

export {
  docRepoAddRequestSchema,
  docRepoDeleteResponseSchema,
  docRepoDiscoverRequestSchema,
  docRepoDiscoverResponseSchema,
  docRepoListResponseSchema,
  docRepoNameSchema,
  docRepoViewSchema,
  docRepoSyncResponseSchema,
};

/** Path param for `/docs/repos/:name`; validated with the shared repo name schema. */
export const docRepoNameParamsSchema = z.object({ name: docRepoNameSchema }).strict();

export const docRepoNameParamsJsonSchema = toOpenApiSchema(docRepoNameParamsSchema);
export const docRepoDiscoverBodyJsonSchema = toOpenApiSchema(docRepoDiscoverRequestSchema);
export const docRepoAddBodyJsonSchema = toOpenApiSchema(docRepoAddRequestSchema);
export const docRepoSyncBodyJsonSchema = toOpenApiSchema(reindexRequestSchema);
