import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  DocDetail,
  DocListResponse,
  DocRepoAddRequest,
  DocRepoDeleteResponse,
  DocRepoDiscoverRequest,
  DocRepoDiscoverResponse,
  DocRepoListResponse,
  DocRepoSyncResponse,
  DocRepoView,
  DocStats,
  ReindexResponse,
  SearchResponse,
} from '@devdock/shared';
import { apiRequest } from '../lib/api';
import {
  DEFAULT_PAGE_SIZE,
  docDetailUrl,
  docRepoDiscoverUrl,
  docRepoUrl,
  docReposUrl,
  docRepoSyncUrl,
  docStatsUrl,
  docsListUrl,
  reindexUrl,
  searchUrl,
  type DocQueryParams,
} from '../lib/api-url';
import { queryKeys } from './keys';

/**
 * Repository mutations (add/sync/remove/reindex) can change the repo list,
 * repo details, document lists, search results and statistics at once.
 */
async function invalidateDocData(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.repos.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.docs.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.search.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.stats }),
  ]);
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

export function useDocRepos(options: { refetchInterval?: number } = {}) {
  return useQuery({
    queryKey: queryKeys.repos.list,
    queryFn: ({ signal }) => apiRequest<DocRepoListResponse>(docReposUrl(), { signal }),
    staleTime: 10_000,
    refetchInterval: options.refetchInterval,
    refetchIntervalInBackground: false,
  });
}

export function useDocRepo(name: string | null) {
  return useQuery({
    queryKey: queryKeys.repos.detail(name ?? ''),
    queryFn: ({ signal }) => apiRequest<DocRepoView>(docRepoUrl(name ?? ''), { signal }),
    enabled: Boolean(name),
    staleTime: 5_000,
  });
}

export interface RepoDocsQueryOptions {
  enabled?: boolean;
}

/**
 * Direct documents of one folder inside a repository. The server does not
 * recurse: subfolders are represented by `repo.folders` / the folder tree.
 */
export function useRepoDocs(
  repo: string | null,
  folder: string,
  page: number,
  options: RepoDocsQueryOptions = {},
) {
  const params: DocQueryParams = {
    page,
    pageSize: DEFAULT_PAGE_SIZE,
    repo: repo ?? undefined,
    folder: folder || undefined,
  };
  return useQuery({
    queryKey: queryKeys.docs.list(params),
    queryFn: ({ signal }) => apiRequest<DocListResponse>(docsListUrl(params), { signal }),
    enabled: Boolean(repo) && (options.enabled ?? true),
    placeholderData: keepPreviousData,
    staleTime: 5_000,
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

export interface SearchDocsParams {
  page: number;
  pageSize?: number;
  repo?: string;
}

/**
 * Full-text search. Disabled for empty/whitespace-only queries: the library
 * page shows repository cards in that case and never calls `/search`.
 */
export function useSearchDocs(query: string, params: SearchDocsParams) {
  const trimmed = query.trim();
  const queryParams: DocQueryParams = {
    page: params.page,
    pageSize: params.pageSize ?? DEFAULT_PAGE_SIZE,
    repo: params.repo,
  };
  return useQuery({
    queryKey: queryKeys.search.results(trimmed, queryParams),
    queryFn: ({ signal }) =>
      apiRequest<SearchResponse>(searchUrl(trimmed, queryParams), { signal }),
    enabled: trimmed.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 5_000,
  });
}

export function useDiscoverRepo() {
  return useMutation({
    mutationFn: (payload: DocRepoDiscoverRequest) =>
      apiRequest<DocRepoDiscoverResponse>(docRepoDiscoverUrl(), {
        method: 'POST',
        body: payload,
      }),
  });
}

export function useAddRepo() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: DocRepoAddRequest) =>
      apiRequest<DocRepoView>(docReposUrl(), { method: 'POST', body: payload }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

export function useSyncRepo() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      apiRequest<DocRepoSyncResponse>(docRepoSyncUrl(name), { method: 'POST', body: {} }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.repos.detail(data.repo.name), data.repo);
    },
    onSettled: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

export function useRemoveRepo() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      apiRequest<DocRepoDeleteResponse>(docRepoUrl(name), { method: 'DELETE' }),
    onSuccess: async (data) => {
      queryClient.removeQueries({ queryKey: queryKeys.repos.detail(data.name) });
      await invalidateDocData(queryClient);
    },
  });
}

export function useReindex() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<ReindexResponse>(reindexUrl(), { method: 'POST', body: {} }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}
