import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export interface HttpProbeOptions {
  method?: string;
  headers?: Record<string, string>;
  /** Override the Host header (used for subdomain gateway checks). */
  hostHeader?: string;
  timeoutMs?: number;
  /** Maximum response body bytes to keep (default 64 KiB). */
  maxBodyBytes?: number;
}

export interface HttpProbeResult {
  ok: boolean;
  status: number | null;
  body: string;
  error?: string;
  url: string;
}

/**
 * Minimal raw HTTP(S) probe on top of node:http(s) so we can send a custom
 * Host header (Node's fetch forbids overriding Host). No redirects followed.
 */
export function probeHttp(url: string, options: HttpProbeOptions = {}): Promise<HttpProbeResult> {
  return new Promise((resolvePromise) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      resolvePromise({ ok: false, status: null, body: '', error: `URL 无效: ${url}`, url });
      return;
    }
    const isHttps = target.protocol === 'https:';
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(options.headers ?? {}),
    };
    headers.host = options.hostHeader ?? target.host;
    const timeoutMs = options.timeoutMs ?? 4000;
    const maxBodyBytes = options.maxBodyBytes ?? 64 * 1024;
    let settled = false;
    let body = '';
    const finish = (result: HttpProbeResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolvePromise(result);
    };
    const transport = isHttps ? httpsRequest : httpRequest;
    let request: ReturnType<typeof httpRequest>;
    try {
      request = transport(
        {
          protocol: target.protocol,
          hostname: target.hostname.replace(/^\[|\]$/g, ''),
          port: target.port.length > 0 ? Number(target.port) : undefined,
          path: `${target.pathname}${target.search}`,
          method: options.method ?? 'GET',
          headers,
          timeout: timeoutMs,
        },
        (response) => {
          const status = response.statusCode ?? null;
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            if (body.length < maxBodyBytes) {
              body += chunk.slice(0, maxBodyBytes - body.length);
            }
          });
          response.on('end', () => {
            const ok = status !== null && status >= 200 && status < 400;
            finish({ ok, status, body, url });
          });
          response.on('error', (error) => {
            finish({ ok: false, status, body, error: error.message, url });
          });
        },
      );
    } catch (error) {
      finish({
        ok: false,
        status: null,
        body: '',
        error: error instanceof Error ? error.message : String(error),
        url,
      });
      return;
    }
    request.on('timeout', () => {
      request.destroy(new Error(`请求超时（${timeoutMs}ms）`));
    });
    request.on('error', (error) => {
      finish({ ok: false, status: null, body, error: error.message, url });
    });
    request.end();
  });
}
