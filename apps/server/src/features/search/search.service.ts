import type { SearchQuery, SearchResponse } from '@devdock/shared';
import type { SearchRepository } from './search.repository.js';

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
