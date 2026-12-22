import type { DatabaseHandle, DevdockDb } from '@devdock/core/db';
import type {
  DevdockConfig,
  DocStats,
  DockerService as DockerServiceName,
  DockerStatus,
  ProxyRoute,
  ProxyRouteCreate,
  ProxyRouteView,
  ReindexResponse,
  SearchQuery,
  SearchResponse,
} from '@devdock/shared';
import type { Logger } from 'pino';

/**
 * Structural ports for the core services used by the HTTP layer. Keeping them
 * narrow makes it easy to inject fakes in tests while the real core
 * implementations satisfy these shapes structurally.
 */

export interface IndexerLike {
  reindex(): Promise<ReindexResponse>;
  startWatching(): Promise<void>;
  stopWatching(): Promise<void>;
  getStats(): Promise<DocStats>;
}

export interface SearchEngineLike {
  search(input: SearchQuery): SearchResponse;
}

export interface ResolvedProxyTarget {
  route: ProxyRoute;
  upstream: string;
  targetUrl: string;
}

export interface ProxyRegistryLike {
  start(): void;
  stop(): void;
  refresh(): void;
  checkNow(routeId?: string): Promise<void>;
  resolve(request: {
    host?: string;
    path: string;
    search?: string;
  }): Promise<ResolvedProxyTarget | null>;
  listViews(): ProxyRouteView[];
  getView(id: string): ProxyRouteView | undefined;
}

export interface ProxyRepositoryLike {
  list(): ProxyRoute[];
  get(id: string): ProxyRoute | undefined;
  getByName(name: string): ProxyRoute | undefined;
  create(input: ProxyRouteCreate, now?: number): ProxyRoute;
  update(id: string, input: ProxyRouteCreate, now?: number): ProxyRoute;
  remove(id: string): boolean;
}

export interface DockerServiceLike {
  status(): Promise<DockerStatus>;
  up(): Promise<{ status: DockerStatus; notes: string[] }>;
  down(options?: { removeVolumes?: boolean }): Promise<void>;
  restart(services?: DockerServiceName[]): Promise<void>;
  logs(service: DockerServiceName, tail?: number): Promise<string>;
}

/** TLS credentials shared by both listeners (from config.server.tls). */
export interface TlsCredentials {
  key: Buffer | string;
  cert: Buffer | string;
}

/** Dependencies required to build the control API Fastify instance. */
export interface AppDeps {
  config: DevdockConfig;
  db: DevdockDb;
  indexer: IndexerLike;
  searchService: SearchEngineLike;
  proxyRepository: ProxyRepositoryLike;
  registry: ProxyRegistryLike;
  dockerService: DockerServiceLike;
  /** Built Web assets directory (apps/web/dist). Defaults to auto-detection. */
  webDistDir?: string;
  /** Injected pino logger (tests capture logs with this). */
  logger?: Logger;
  /** Timestamp used for health.uptimeSeconds (defaults to Date.now()). */
  startedAt?: number;
  /** When set, the Fastify server is created with HTTPS (key + cert). */
  https?: TlsCredentials;
}

/** Dependencies returned by createDependencies(): AppDeps plus the DB handle. */
export interface ServerDependencies extends AppDeps {
  dbHandle: DatabaseHandle;
  logger: Logger;
}

/** Dependencies required to build the transparent gateway Fastify instance. */
export interface GatewayDeps {
  config: DevdockConfig;
  registry: ProxyRegistryLike;
  logger?: Logger;
  startedAt?: number;
  /** Same TLS credentials as the control API when config.server.tls is set. */
  https?: TlsCredentials;
}
