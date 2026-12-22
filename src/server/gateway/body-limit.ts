import { Transform, type TransformCallback } from 'node:stream';

export const BODY_TOO_LARGE_CODE = 'BODY_TOO_LARGE';
/** Marker that survives reply-from's InternalServerError message wrapping. */
export const BODY_TOO_LARGE_MARKER = 'DEVDOCK_BODY_TOO_LARGE';

/**
 * Counting pass-through stream for requests whose body length is unknown
 * (chunked transfer encoding). Bytes are forwarded immediately; as soon as the
 * total exceeds `maxBytes` the stream errors with a recognisable marker so the
 * reply-from onError handler can answer 413 instead of buffering the request.
 */
export function createBodyLimitStream(maxBytes: number): Transform {
  let received = 0;
  return new Transform({
    transform(chunk: Buffer | string, _encoding: BufferEncoding, callback: TransformCallback) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      received += buffer.length;
      if (received > maxBytes) {
        const error = new Error(
          `${BODY_TOO_LARGE_MARKER}: request body exceeds ${maxBytes} bytes`,
        ) as Error & { code?: string };
        error.code = BODY_TOO_LARGE_CODE;
        callback(error);
        return;
      }
      callback(null, buffer);
    },
  });
}
