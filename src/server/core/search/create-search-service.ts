import { SearchService } from './search-service.js';
import type { SearchEngineOptions } from './types.js';

export function createSearchService(options: SearchEngineOptions): SearchService {
  return new SearchService(options);
}
