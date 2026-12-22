/**
 * Compatibility barrel. Runtime command code imports the focused modules
 * (`docker-ops` / `indexer-ops`) directly so a command never loads Docker and
 * the Markdown indexer at the same time. Type-only imports here are erased.
 */
export type { DockerFactory, DockerLike } from './docker-ops.js';
export { createDockerFor, defaultDockerFactory } from './docker-ops.js';
export type { IndexerFactory, IndexerLike, IndexerLogger } from './indexer-ops.js';
export { createIndexerFor } from './indexer-ops.js';
