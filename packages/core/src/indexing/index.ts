export type {
  IndexerLogger,
  IndexerOptions,
  IndexerStatus,
  ScannedFile,
  ScanRootOptions,
  ScanRootTarget,
} from './types.js';
export { DocIndexer } from './doc-indexer.js';
export { createDocIndexer } from './create-doc-indexer.js';
export { scanRoot } from './scan.js';
export { collectDocStats, type CollectDocStatsInput } from './stats.js';
