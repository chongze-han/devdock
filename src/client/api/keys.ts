import type { DocQueryParams } from '../lib/api-url';

/**
 * Query key factory. `docs.all` covers both the list and detail caches;
 * `search.all` covers every search result page. Taxonomy keys live under
 * `repos` (per-repository tags) and `repoCategories` / `taxonomy`.
 */
export const queryKeys = {
  health: ['health'] as const,
  stats: ['stats'] as const,
  repos: {
    all: ['repos'] as const,
    list: (category?: string) => ['repos', 'list', category ?? ''] as const,
    detail: (name: string) => ['repos', 'detail', name] as const,
    tags: (name: string, includeDeleted = false) =>
      ['repos', 'tags', name, includeDeleted ? 'with-deleted' : 'active'] as const,
    tagsDiscover: (name: string) => ['repos', 'tags', name, 'discover'] as const,
  },
  repoCategories: {
    all: ['repo-categories'] as const,
    list: (includeDeleted = false) =>
      ['repo-categories', 'list', includeDeleted ? 'with-deleted' : 'active'] as const,
  },
  taxonomy: {
    all: ['taxonomy'] as const,
    history: (repo?: string, limit = 50) => ['taxonomy', 'history', repo ?? '', limit] as const,
  },
  docs: {
    all: ['docs'] as const,
    list: (params: DocQueryParams) => ['docs', 'list', params] as const,
    detail: (docId: string) => ['docs', 'detail', docId] as const,
  },
  search: {
    all: ['search'] as const,
    results: (query: string, params: DocQueryParams) =>
      ['search', 'results', query, params] as const,
  },
  proxyRoutes: ['proxy-routes'] as const,
} as const;
