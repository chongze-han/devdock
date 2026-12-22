import { DocIndexer } from './doc-indexer.js';
import type { IndexerOptions } from './types.js';

export function createDocIndexer(options: IndexerOptions): DocIndexer {
  return new DocIndexer(options);
}
