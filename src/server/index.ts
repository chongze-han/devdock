import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from '@server/core/config/index.js';
import { ConfigError, isAppError } from '@server/core/errors/index.js';
import type { DevdockConfig } from '@shared/index.js';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { buildApp } from './app.js';
import {
  applyEnvOverrides,
  loadEnv,
  resolveLogFile,
  resolveWebDistDir,
  type ServerEnv,
} from './config/env.js';
import { createDependencies } from './dependencies.js';
import { createFeatureServices } from './feature-services.js';
import { buildGateway } from './gateway/index.js';
import { createLogger } from './lib/logger.js';
import { defaultWebDistDir } from './lib/web.js';
import type { ServerDependencies, TlsCredentials } from './types/app.js';

/** Load config.yaml and apply DEVDOCK_* overrides + re-validation. */
export function loadServerConfig(
  env: ServerEnv,
  source: NodeJS.ProcessEnv = process.env,
): DevdockConfig {
  const loaded = loadConfig({ configPath: env.DEVDOCK_CONFIG, env: source });
  return applyEnvOverrides(loaded, env);
}

function loadTls(config: DevdockConfig): TlsCredentials | undefined {
  const tls = config.server.tls;
  if (tls === undefined) {
    return undefined;
  }
  try {
    return {
      key: readFileSync(tls.keyFile),
      cert: readFileSync(tls.certFile),
    };
  } catch (error) {
    throw new ConfigError('TLS 证书或私钥读取失败，请检查 server.tls.certFile / keyFile', {
      cause: error,
    });
  }
}

/**
 * Render wildcard bind hosts as something a browser can open. The v0.7 gateway
 * defaults to `0.0.0.0:80`, which is displayed as `http://localhost/...`.
 */
function displayHost(host: string): string {
  if (host === '0.0.0.0') {
    return 'localhost';
  }
  if (host === '::' || host === '[::]') {
    return '[::1]';
  }
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function formatFailure(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Server entry point.
 *
 * Responsibilities kept here (and not in app.ts/buildGateway):
 *  - validate env + load config, create the pino logger (optional DEVDOCK_LOG_FILE);
 *  - build the dependency graph, run the initial reindex (repository sources
 *    from `doc_repos`) and start the proxy registry health timer;
 *  - listen on the control API port and the separate gateway port;
 *  - graceful SIGINT/SIGTERM shutdown of both listeners, WebSocket clients,
 *    registry timer and SQLite handle; non-zero exit on startup errors.
 * Document repositories are added/synced at runtime through `/api/v1/docs/repos`;
 * there is no local docs root and no filesystem watcher.
 */
async function main(): Promise<void> {
  let logger: Logger | undefined;
  let deps: ServerDependencies | undefined;
  let app: FastifyInstance | undefined;
  let gateway: FastifyInstance | undefined;

  const cleanup = async (): Promise<void> => {
    try {
      if (gateway !== undefined) {
        await gateway.close();
      }
    } catch {
      // best-effort cleanup
    }
    try {
      if (app !== undefined) {
        await app.close();
      }
    } catch {
      // best-effort cleanup
    }
    try {
      deps?.registry.stop();
    } catch {
      // best-effort cleanup
    }
    try {
      deps?.dbHandle.close();
    } catch {
      // best-effort cleanup
    }
  };

  try {
    const env = loadEnv(process.env);
    const config = loadServerConfig(env);
    const logFile = resolveLogFile(env);
    logger = createLogger({ level: config.server.logLevel, logFile });
    const https = loadTls(config);
    const webDistDir = resolveWebDistDir(env) ?? defaultWebDistDir();

    deps = await createDependencies(config, { logger });
    // Create the feature services ONCE and share the exact same instances
    // between the HTTP control API and the gateway's built-in MCP endpoint.
    const startedAt = Date.now();
    const services = createFeatureServices({
      config,
      db: deps.db,
      indexer: deps.indexer,
      repoManager: deps.repoManager,
      searchService: deps.searchService,
      proxyRepository: deps.proxyRepository,
      registry: deps.registry,
    });
    app = await buildApp({ ...deps, services, startedAt, webDistDir, https });
    gateway = await buildGateway({
      config,
      registry: deps.registry,
      services,
      startedAt,
      logger,
      https,
    });

    // Initial scan of every imported repository in `doc_repos` so the docs API
    // has content immediately; per-file errors are isolated by the indexer and
    // reported in the result. There is no watcher: repositories change only via
    // the repos API (add/sync/remove) or an explicit full reindex.
    try {
      const result = await deps.indexer.reindex();
      logger.info(
        {
          indexed: result.indexed,
          unchanged: result.unchanged,
          removed: result.removed,
          errors: result.errors.length,
          total: result.total,
          durationMs: result.durationMs,
        },
        'initial reindex completed',
      );
    } catch (error) {
      logger.error(
        { err: error instanceof Error ? error : new Error(String(error)) },
        'initial reindex failed',
      );
    }

    deps.registry.start();

    await app.listen({ host: config.server.host, port: config.server.port });
    await gateway.listen({ host: config.server.gatewayHost, port: config.server.gatewayPort });

    const scheme = https === undefined ? 'http' : 'https';
    const gatewayUrl = `${scheme}://${displayHost(config.server.gatewayHost)}:${config.server.gatewayPort}`;
    logger.info(
      {
        controlUrl: `${scheme}://${displayHost(config.server.host)}:${config.server.port}`,
        gatewayUrl,
        portalUrl: `${gatewayUrl}/`,
        workbenchUrl: `${gatewayUrl}${config.server.workbenchPath}/`,
        workbenchPath: config.server.workbenchPath,
        webDistDir,
        webAvailable: existsSync(resolve(webDistDir, 'index.html')),
      },
      'sciwork server started',
    );

    let shuttingDown = false;
    const shutdown = (signal: NodeJS.Signals): void => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      logger?.info({ signal }, 'received shutdown signal');
      void (async () => {
        await cleanup();
        logger?.info('sciwork server stopped');
        process.exitCode = 0;
      })();
    };
    process.once('SIGINT', () => {
      shutdown('SIGINT');
    });
    process.once('SIGTERM', () => {
      shutdown('SIGTERM');
    });
  } catch (error) {
    const normalizedError = error instanceof Error ? error : new Error(String(error));
    if (logger !== undefined) {
      logger.fatal({ err: normalizedError }, 'sciwork server failed to start');
    }
    process.stderr.write(`[sciwork] 启动失败: ${formatFailure(error)}\n`);
    if (isAppError(error) && error.details !== undefined) {
      try {
        const detailText = JSON.stringify(error.details);
        if (detailText !== undefined && detailText.length <= 2000) {
          process.stderr.write(`[sciwork] 详情: ${detailText}\n`);
        }
      } catch {
        // details are not serialisable; the message above is enough
      }
    }
    await cleanup();
    process.exitCode = 1;
  }
}

// index.ts is the process entry point; tests import app.ts / gateway/index.ts
// directly and spawn the built bundle (or tsx) when they need a real process.
void main();
