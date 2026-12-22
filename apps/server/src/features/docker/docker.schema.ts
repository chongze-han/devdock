import {
  dockerDownRequestSchema,
  dockerLogsQuerySchema,
  dockerLogsResponseSchema,
  dockerOperationResponseSchema,
  dockerRestartRequestSchema,
  dockerStatusSchema,
  dockerUpRequestSchema,
} from '@devdock/shared';
import type { z } from 'zod';
import { toOpenApiSchema } from '../../lib/openapi.js';

export {
  dockerDownRequestSchema,
  dockerLogsQuerySchema,
  dockerLogsResponseSchema,
  dockerOperationResponseSchema,
  dockerRestartRequestSchema,
  dockerStatusSchema,
  dockerUpRequestSchema,
};

/** Response DTO for GET /docker/logs (derived from the shared schema). */
export type DockerLogsResponse = z.output<typeof dockerLogsResponseSchema>;

export const dockerLogsQueryJsonSchema = toOpenApiSchema(dockerLogsQuerySchema);
export const dockerDownBodyJsonSchema = toOpenApiSchema(dockerDownRequestSchema);
export const dockerRestartBodyJsonSchema = toOpenApiSchema(dockerRestartRequestSchema);
export const dockerUpBodyJsonSchema = toOpenApiSchema(dockerUpRequestSchema);
