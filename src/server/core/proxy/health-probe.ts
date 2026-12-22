import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { performance } from 'node:perf_hooks';

export interface HttpProbeResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

/**
 * Default health probe: one GET without following redirects. 2xx/3xx count as
 * healthy; 4xx/5xx, network errors and timeouts count as failures. The
 * request uses its own connection (`agent: false`) so a probe never leaves a
 * keep-alive socket behind.
 */
export function probeHttpUpstream(
  url: string,
  options: { timeoutMs: number },
): Promise<HttpProbeResult> {
  return new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let request: ClientRequest | undefined;

    const settle = (outcome: { ok: boolean; error?: string }): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      const latencyMs = Math.max(0, Math.round(performance.now() - started));
      resolve({
        ok: outcome.ok,
        latencyMs,
        ...(outcome.error === undefined ? {} : { error: outcome.error }),
      });
    };

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      settle({ ok: false, error: '健康检查 URL 无效' });
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      settle({ ok: false, error: '健康检查仅支持 http/https' });
      return;
    }

    const timeoutMs = Math.max(1, Math.round(options.timeoutMs));
    const send = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    try {
      request = send(
        parsed,
        {
          method: 'GET',
          agent: false,
          headers: {
            accept: '*/*',
            connection: 'close',
            'user-agent': 'sciwork-healthcheck/0.1',
          },
        },
        (response: IncomingMessage) => {
          const status = response.statusCode ?? 0;
          response.resume();
          if (status >= 200 && status < 400) {
            settle({ ok: true });
          } else {
            settle({ ok: false, error: `HTTP ${status}` });
          }
        },
      );
    } catch (error) {
      settle({
        ok: false,
        error: error instanceof Error ? error.message : '健康检查请求失败',
      });
      return;
    }

    timer = setTimeout(() => {
      settle({ ok: false, error: '健康检查超时' });
      request?.destroy();
    }, timeoutMs);

    request.on('error', (error: Error) => {
      settle({ ok: false, error: error.message.length > 0 ? error.message : '健康检查请求失败' });
    });
    request.end();
  });
}
