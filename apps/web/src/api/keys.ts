import type { DockerService } from '@devdock/shared';
import type { DocQueryParams } from '../lib/api-url';

/**
 * Query key factory. `docs.all` covers both the list and detail caches;
 * `search.all` covers every search result page.
 */
export const queryKeys = {
  health: ['health'] as const,
  stats: ['stats'] as const,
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
  docker: {
    all: ['docker'] as const,
    status: ['docker', 'status'] as const,
    logs: (service: DockerService, tail: number) => ['docker', 'logs', service, tail] as const,
  },
} as const;
