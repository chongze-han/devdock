import { resolve } from 'node:path';
import { openDatabase } from '@server/core/db/index.js';
import { createDocIndexer } from '@server/core/indexing/index.js';
import { ProxyRegistry, ProxyRouteRepository } from '@server/core/proxy/index.js';
import { createDocRepoManager } from '@server/core/repos/index.js';
import { createSearchService } from '@server/core/search/index.js';
import type { SciworkConfig } from '@shared/index.js';
import type { Logger } from 'pino';
import { createLogger } from './lib/logger.js';
import type { ServerDependencies } from './types/app.js';

export interface CreateDependenciesOptions {
  /** Reuse the server's pino logger (defaults to a new logger at the config level). */
  logger?: Logger;
  /** Override the SQLite path; defaults to `<dataDir>/sciwork.db`. */
  dbPath?: string;
}

interface CoreIndexerLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** Adapt pino's `(fields, message)` order to the core indexer's logger shape. */
function toIndexerLogger(logger: Logger): CoreIndexerLogger {
  return {
    info: (message, fields) => {
      logger.info(fields ?? {}, message);
    },
    warn: (message, fields) => {
      logger.warn(fields ?? {}, message);
    },
    error: (message, fields) => {
      logger.error(fields ?? {}, message);
    },
  };
}

type RegistryLogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Adapt the core registry's `(level, message, fields)` callback to pino. */
function toRegistryLogger(
  logger: Logger,
): (level: RegistryLogLevel, message: string, fields?: Record<string, unknown>) => void {
  return (level, message, fields) => {
    const payload = fields ?? {};
    switch (level) {
      case 'debug':
        logger.debug(payload, message);
        break;
      case 'info':
        logger.info(payload, message);
        break;
      case 'warn':
        logger.warn(payload, message);
        break;
      case 'error':
        logger.error(payload, message);
        break;
    }
  };
}

/**
 * Production dependency graph: every server process opens its own SQLite
 * connection (WAL + busy_timeout), and owns a DocIndexer, the DocRepoManager
 * (GitHub/Gitea repository document sources in `doc_repos`), SearchService and
 * a ProxyRouteRepository + ProxyRegistry. Nothing is started here; server.ts
 * explicitly runs the initial reindex, starts the registry health timer and
 * then opens both listeners. There is no local docs root configuration and no
 * filesystem watcher: repositories are added/synced through the repos API.
 */
export function createDependencies(
  config: SciworkConfig,
  options: CreateDependenciesOptions = {},
): Promise<ServerDependencies> {
  const logger = options.logger ?? createLogger({ level: config.server.logLevel });
  const dbPath = options.dbPath ?? resolve(config.dataDir, 'sciwork.db');
  const dbHandle = openDatabase({ path: dbPath });

  try {
    const indexer = createDocIndexer({
      config,
      db: dbHandle.db,
      logger: toIndexerLogger(logger),
    });
    const repoManager = createDocRepoManager({
      config,
      db: dbHandle.db,
      indexer,
      logger: toIndexerLogger(logger),
    });
    const searchService = createSearchService({ db: dbHandle.db });
    const proxyRepository = new ProxyRouteRepository(dbHandle.db);
    const registry = new ProxyRegistry({
      store: proxyRepository,
      policy: { allowedHosts: config.security.allowedUpstreamHosts },
      logger: toRegistryLogger(logger),
      autoStart: false,
    });

    return Promise.resolve({
      config,
      db: dbHandle.db,
      dbHandle,
      indexer,
      repoManager,
      searchService,
      proxyRepository,
      registry,
      logger,
    });
  } catch (error) {
    dbHandle.close();
    throw error;
  }
}
