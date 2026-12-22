import { randomUUID } from 'node:crypto';
import { requestIdSchema } from '@shared/index.js';

/** Check an inbound `x-request-id` value against the shared request id schema. */
export function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string' && requestIdSchema.safeParse(value).success;
}

/**
 * Accept a well-formed inbound request id (first value when the header repeats),
 * otherwise generate a fresh UUID. Invalid input is never echoed back.
 */
export function resolveRequestId(incoming: string | string[] | undefined): string {
  const raw = Array.isArray(incoming) ? incoming[0] : incoming;
  if (typeof raw === 'string' && isValidRequestId(raw)) {
    return raw;
  }
  return randomUUID();
}
