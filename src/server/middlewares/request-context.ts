import type { FastifyInstance } from 'fastify';
import { logRequestOutcome, startRequestTimer } from '../lib/request-meta.js';

/**
 * Request id header + the single structured completion log line.
 *
 * Fastify's built-in request logging is disabled (via LogController) and
 * replaced here: onRequest starts the timer and echoes `x-request-id`; onSend
 * logs requestId (bound on the child logger), method, path, status and
 * durationMs. 4xx are warn without stack, 5xx include the original error so
 * pino serialises the full stack.
 */
export function registerRequestContext(app: FastifyInstance): void {
  app.addHook('onRequest', (request, reply, done) => {
    startRequestTimer(request);
    reply.header('x-request-id', String(request.id));
    done();
  });

  app.addHook('onSend', (request, reply, payload, done) => {
    logRequestOutcome(request, reply);
    done(null, payload);
  });
}
