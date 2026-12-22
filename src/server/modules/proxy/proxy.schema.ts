import {
  proxyDeleteResponseSchema,
  proxyRouteCreateSchema,
  proxyRouteIdSchema,
  proxyRouteSchema,
  proxyRouteUpdateSchema,
  proxyRouteViewSchema,
  proxyRoutesResponseSchema,
  proxyWhitelistSchema,
} from '@shared/index.js';
import { z } from 'zod';
import { toOpenApiSchema } from '../../lib/openapi.js';

export {
  proxyDeleteResponseSchema,
  proxyRouteCreateSchema,
  proxyRouteIdSchema,
  proxyRouteSchema,
  proxyRouteUpdateSchema,
  proxyRouteViewSchema,
  proxyRoutesResponseSchema,
  proxyWhitelistSchema,
};

/** Response DTO for DELETE /proxy/routes/:id (derived from the shared schema). */
export type ProxyDeleteResponse = z.output<typeof proxyDeleteResponseSchema>;

export const proxyRouteIdParamsSchema = z
  .object({
    id: proxyRouteIdSchema,
  })
  .strict();

export const proxyCreateBodyJsonSchema = toOpenApiSchema(proxyRouteCreateSchema);
export const proxyUpdateBodyJsonSchema = toOpenApiSchema(proxyRouteUpdateSchema);
export const proxyRouteIdParamsJsonSchema = toOpenApiSchema(proxyRouteIdParamsSchema);
