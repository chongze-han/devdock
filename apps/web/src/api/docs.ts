import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DocDetail,
  DocListResponse,
  DocStats,
  ReindexResponse,
  SearchResponse,
} from '@devdock/shared';
import { apiRequest } from '../lib/api';
import {
  docDetailUrl,
  docsListUrl,
  docStatsUrl,
  reindexUrl,
  searchUrl,
  type DocQueryParams,
} from '../lib/api-url';
import { queryKeys } from './keys';

export interface DocListParams extends DocQueryParams {
  page: number;
  pageSize: number;
}

export interface DocListQueryOptions {
  enabled?: boolean;
}

export function useDocStats(options: { refetchInterval?: number } = {}) {
  return useQuery({
    queryKey: queryKeys.stats,
    queryFn: ({ signal }) => apiRequest<DocStats>(docStatsUrl(), { signal }),
    staleTime: 10_000,
    refetchInterval: options.refetchInterval,
    refetchIntervalInBackground: false,
  });
}

export function useDocList(params: DocListParams, options: DocListQueryOptions = {}) {
  return useQuery({
    queryKey: queryKeys.docs.list(params),
    queryFn: ({ signal }) => apiRequest<DocListResponse>(docsListUrl(params), { signal }),
    enabled: options.enabled ?? true,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
}

export function useDocDetail(docId: string | null) {
  return useQuery({
    queryKey: queryKeys.docs.detail(docId ?? ''),
    queryFn: ({ signal }) => apiRequest<DocDetail>(docDetailUrl(docId ?? ''), { signal }),
    enabled: docId !== null,
    staleTime: 30_000,
  });
}

/**
 * Full-text search. Disabled for empty/whitespace-only queries: the library
 * page shows the regular document list in that case and never calls `/search`.
 */
export function useSearchDocs(query: string, params: DocListParams) {
  const trimmed = query.trim();
  return useQuery({
    queryKey: queryKeys.search.results(trimmed, params),
    queryFn: ({ signal }) => apiRequest<SearchResponse>(searchUrl(trimmed, params), { signal }),
    enabled: trimmed.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 5_000,
  });
}

export function useReindex() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<ReindexResponse>(reindexUrl(), { method: 'POST', body: {} }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.docs.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.search.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.stats }),
      ]);
    },
  });
}
