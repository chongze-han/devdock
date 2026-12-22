export type { SearchEngineOptions } from './types.js';
export { SearchService, SEARCH_FTS_CONFIG } from './search-service.js';
export { createSearchService } from './create-search-service.js';
export {
  analyzeSearchQuery,
  buildLikePattern,
  escapeLikeToken,
  quoteFtsToken,
  type SearchAnalysis,
  type SearchMode,
} from './query.js';
export {
  buildTextSnippet,
  countTokenHits,
  escapeHtml,
  escapeRegExp,
  highlightText,
  sanitizeFtsSnippet,
} from './snippet.js';
