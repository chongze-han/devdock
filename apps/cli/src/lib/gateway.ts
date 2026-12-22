import type { DevdockConfig } from '@devdock/shared';
import {
  connectHost,
  formatHostForUrl,
  normalizePathPrefix,
  publicHost,
  type GiteaExposureMode,
} from '../prompts/wizard.js';
import { probeHttp, type HttpProbeResult } from './http.js';

export interface GiteaConnectivityTarget {
  /** URL actually requested (loopback-reachable host). */
  requestUrl: string;
  /** Host header override required for subdomain routes. */
  hostHeader?: string;
  /** URL shown to the user. */
  displayUrl: string;
  mode: GiteaExposureMode;
}

/**
 * Compute the URL used to verify that Gitea is reachable through the gateway
 * (path/subdomain) or directly. Mirrors the automatic route derivation:
 * path mode -> <gateway>/<prefix>/api/healthz; subdomain -> Host gitea.<domain>.
 */
export function giteaConnectivityTarget(config: DevdockConfig): GiteaConnectivityTarget {
  const mode = config.gitea.exposure.mode;
  const gatewayHost = config.server.gatewayHost;
  const gatewayPort = config.server.gatewayPort;
  const connect = connectHost(gatewayHost);
  if (mode === 'direct') {
    const host = connectHost(config.gitea.bindHost);
    const requestUrl = `http://${formatHostForUrl(host)}:${config.gitea.webPort}/api/healthz`;
    const displayHost = publicHost(config.gitea.bindHost);
    return {
      requestUrl,
      displayUrl: `http://${formatHostForUrl(displayHost)}:${config.gitea.webPort}/api/healthz`,
      mode,
    };
  }
  if (mode === 'subdomain') {
    const hostName = `gitea.${config.gitea.domain}`;
    return {
      requestUrl: `http://${formatHostForUrl(connect)}:${gatewayPort}/api/healthz`,
      hostHeader: `${hostName}:${gatewayPort}`,
      displayUrl: `http://${hostName}:${gatewayPort}/api/healthz`,
      mode,
    };
  }
  const prefix = normalizePathPrefix(config.gitea.exposure.pathPrefix);
  const path = `${prefix === '/' ? '' : prefix}/api/healthz`;
  return {
    requestUrl: `http://${formatHostForUrl(connect)}:${gatewayPort}${path}`,
    displayUrl: `http://${formatHostForUrl(publicHost(gatewayHost))}:${gatewayPort}${path}`,
    mode,
  };
}

export interface GiteaConnectivityOptions {
  probe?: (
    url: string,
    options: { hostHeader?: string; timeoutMs?: number },
  ) => Promise<HttpProbeResult>;
  sleep?: (ms: number) => Promise<void>;
  attempts?: number;
  delayMs?: number;
  timeoutMs?: number;
}

export interface GiteaConnectivityResult {
  ok: boolean;
  mode: GiteaExposureMode;
  url: string;
  status: number | null;
  attempts: number;
  error?: string;
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

/**
 * Poll Gitea (through the gateway for proxy modes) until /api/healthz answers
 * 2xx/3xx. Gives the registry/server a few brief retries after startup.
 */
export async function verifyGiteaConnectivity(
  config: DevdockConfig,
  options: GiteaConnectivityOptions = {},
): Promise<GiteaConnectivityResult> {
  const target = giteaConnectivityTarget(config);
  const attempts = Math.max(1, options.attempts ?? 6);
  const delayMs = options.delayMs ?? 500;
  const timeoutMs = options.timeoutMs ?? 4000;
  const sleep = options.sleep ?? sleepDefault;
  const probe =
    options.probe ??
    ((
      url: string,
      probeOptions: { hostHeader?: string; timeoutMs?: number },
    ): Promise<HttpProbeResult> =>
      probeHttp(url, {
        timeoutMs: probeOptions.timeoutMs ?? timeoutMs,
        ...(probeOptions.hostHeader !== undefined ? { hostHeader: probeOptions.hostHeader } : {}),
      }));

  let lastStatus: number | null = null;
  let lastError: string | undefined;
  let used = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    used = attempt;
    let result: HttpProbeResult;
    try {
      result = await probe(target.requestUrl, {
        timeoutMs,
        ...(target.hostHeader !== undefined ? { hostHeader: target.hostHeader } : {}),
      });
    } catch (error) {
      result = {
        ok: false,
        status: null,
        body: '',
        error: error instanceof Error ? error.message : String(error),
        url: target.requestUrl,
      };
    }
    lastStatus = result.status;
    if (result.ok) {
      return {
        ok: true,
        mode: target.mode,
        url: target.displayUrl,
        status: result.status,
        attempts: attempt,
      };
    }
    lastError = result.error ?? (result.status !== null ? `HTTP ${result.status}` : '无法连接');
    if (attempt < attempts) {
      await sleep(delayMs);
    }
  }
  return {
    ok: false,
    mode: target.mode,
    url: target.displayUrl,
    status: lastStatus,
    attempts: used,
    error: lastError ?? '未知错误',
  };
}
