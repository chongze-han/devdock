import type { SearchQuery, SearchResponse } from '@devdock/shared';
import type { SearchEngineLike } from '../../types/app.js';

/**
 * Thin adapter around the core search engine (FTS5 trigram + LIKE fallback).
 * Keeping the engine behind a repository port lets the HTTP feature be tested
 * with a deterministic fake while production wires the real SQLite engine.
 */
export class SearchRepository {
  private readonly engine: SearchEngineLike;

  constructor(engine: SearchEngineLike) {
    this.engine = engine;
  }

  search(input: SearchQuery): SearchResponse {
    return this.engine.search(input);
  }
}
