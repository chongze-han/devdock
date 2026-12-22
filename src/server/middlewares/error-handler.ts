import type { FastifyInstance } from 'fastify';
import { mapError, sendMappedError } from '../lib/http-errors.js';
import { recordRequestFailure } from '../lib/request-meta.js';

/**
 * Unified error boundary for the control API: every thrown error (AppError,
 * ZodError, Fastify parser/limit errors, unknown failures) becomes
 * `{ error: { code, message, details?, requestId } }`.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const mapped = mapError(error);
    recordRequestFailure(request, {
      code: mapped.code,
      error: mapped.error ?? error,
    });
    sendMappedError(reply, String(request.id), mapped);
  });
}
