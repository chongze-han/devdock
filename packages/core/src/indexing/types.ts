import type { DevdockConfig } from '@devdock/shared';
import type { DevdockDb } from '../db/index.js';

export interface IndexerLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface IndexerOptions {
  config: DevdockConfig;
  db: DevdockDb;
  logger?: IndexerLogger;
  now?: () => number;
  /** Optional clock alias (a function or an object exposing `now()`). */
  clock?: (() => number) | { now(): number };
}

export interface IndexerStatus {
  watching: boolean;
  indexing: boolean;
  lastIndexedAt: number | null;
  roots: Array<{ name: string; path: string }>;
}

export interface ScanRootOptions {
  ignore: readonly string[];
  maxFileBytes: number;
}

export interface ScannedFile {
  relPath: string;
  absPath: string;
  mtimeMs: number;
  size: number;
}
