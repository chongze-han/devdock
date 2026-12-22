import { z } from 'zod';
import { APP_NAME, APP_VERSION, LIMITS } from './constants.js';

export const apiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string().optional(),
  }),
});

export type ApiErrorEnvelope = z.infer<typeof apiErrorEnvelopeSchema>;

export const requestIdSchema = z
  .string()
  .min(1)
  .max(LIMITS.requestIdMax)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  name: z.literal(APP_NAME),
  version: z.literal(APP_VERSION),
  uptimeSeconds: z.number().nonnegative(),
  timestamp: z.number().int().nonnegative(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
