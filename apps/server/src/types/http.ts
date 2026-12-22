/**
 * Minimal structural shapes used at boundaries where the same helper is called
 * with a strictly typed Fastify request/reply (our routes) and with the looser
 * generic objects exposed by @fastify/reply-from hooks (RawServerBase).
 */

export interface ReplyTarget {
  sent: boolean;
  raw: {
    headersSent: boolean;
    writableEnded: boolean;
    destroyed: boolean;
    destroy(): void;
  };
  header(name: string, value: string): unknown;
  code(statusCode: number): unknown;
  type(contentType: string): unknown;
  send(payload: unknown): unknown;
}
