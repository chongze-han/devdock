import type { DevdockDb } from '../db/index.js';

export interface SearchEngineOptions {
  db: DevdockDb;
  now?: () => number;
}
