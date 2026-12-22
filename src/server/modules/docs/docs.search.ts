import type { SearchQuery, SearchResponse } from '@shared/index.js';
import type { SearchRepository } from './docs.repository.js';

export interface SearchServiceOptions {
  repository: SearchRepository;
}

export class SearchService {
  private readonly repository: SearchRepository;

  constructor(options: SearchServiceOptions) {
    this.repository = options.repository;
  }

  search(query: SearchQuery): SearchResponse {
    return this.repository.search(query);
  }
}
