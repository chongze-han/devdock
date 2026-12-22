import type { SciworkConfig } from '@shared/index.js';
import type { SciworkDb } from '../db/index.js';

export interface IndexerLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface IndexerOptions {
  config: SciworkConfig;
  db: SciworkDb;
  logger?: IndexerLogger;
  now?: () => number;
  /** Optional clock alias (a function or an object exposing `now()`). */
  clock?: (() => number) | { now(): number };
}

export interface IndexerStatus {
  indexing: boolean;
  lastIndexedAt: number | null;
}

export interface ScanRootOptions {
  ignore: readonly string[];
  maxFileBytes: number;
}

/** A document root to scan: repository name (doc-id namespace) + absolute docs root path. */
export interface ScanRootTarget {
  name: string;
  path: string;
}

export interface ScannedFile {
  relPath: string;
  absPath: string;
  mtimeMs: number;
  size: number;
}
