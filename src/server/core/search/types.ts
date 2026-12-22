import type { SciworkDb } from '../db/index.js';

export interface SearchEngineOptions {
  db: SciworkDb;
  now?: () => number;
}
