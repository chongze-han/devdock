import { z } from 'zod';

/**
 * Convert a shared zod schema into a JSON Schema that @fastify/swagger can
 * publish as an OpenAPI document. Runtime validation is still performed by zod
 * in the controllers (Fastify's AJV/serializer compilers are disabled), so the
 * generated schema is documentation only.
 */
export function toOpenApiSchema(
  schema: z.ZodType,
  io: 'input' | 'output' = 'input',
): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, {
    target: 'draft-7',
    io,
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  const cleaned: Record<string, unknown> = { ...raw };
  delete cleaned.$schema;
  delete cleaned.$id;
  return cleaned;
}

export interface RouteDocMeta {
  tags: string[];
  summary: string;
  description?: string;
  querystring?: Record<string, unknown>;
  params?: Record<string, unknown>;
  body?: Record<string, unknown>;
}

/** Build a Fastify route `schema` block used purely to feed Swagger. */
export function routeSchema(meta: RouteDocMeta): Record<string, unknown> {
  return {
    tags: meta.tags,
    summary: meta.summary,
    ...(meta.description === undefined ? {} : { description: meta.description }),
    ...(meta.querystring === undefined ? {} : { querystring: meta.querystring }),
    ...(meta.params === undefined ? {} : { params: meta.params }),
    ...(meta.body === undefined ? {} : { body: meta.body }),
  };
}
