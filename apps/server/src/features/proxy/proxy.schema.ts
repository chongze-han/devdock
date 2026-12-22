import {
  proxyDeleteResponseSchema,
  proxyRouteCreateSchema,
  proxyRouteSchema,
  proxyRouteUpdateSchema,
  proxyRouteViewSchema,
  proxyRoutesResponseSchema,
  proxyWhitelistSchema,
} from '@devdock/shared';
import { z } from 'zod';
import { toOpenApiSchema } from '../../lib/openapi.js';

export {
  proxyDeleteResponseSchema,
  proxyRouteCreateSchema,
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
    id: z.string().trim().min(1).max(100),
  })
  .strict();

export const proxyCreateBodyJsonSchema = toOpenApiSchema(proxyRouteCreateSchema);
export const proxyUpdateBodyJsonSchema = toOpenApiSchema(proxyRouteUpdateSchema);
export const proxyRouteIdParamsJsonSchema = toOpenApiSchema(proxyRouteIdParamsSchema);
