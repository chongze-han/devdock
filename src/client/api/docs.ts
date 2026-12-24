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
  RepoCategoryCreateInput,
  RepoCategoryDeleteResponse,
  RepoCategoryListResponse,
  RepoCategoryUpdateInput,
  RepoCategoryView,
  RepoTagCreateInput,
  RepoTagDiscoverResponse,
  RepoTagImportResponse,
  RepoTagListResponse,
  RepoTagUpdateInput,
  RepoTagView,
  SearchResponse,
  TaxonomyHistoryResponse,
} from '@shared/index.js';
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
  repoCategoriesUrl,
  repoCategoryRestoreUrl,
  repoCategoryUrl,
  repoTagRestoreUrl,
  repoTagUrl,
  repoTagsDiscoverUrl,
  repoTagsImportUrl,
  repoTagsUrl,
  searchUrl,
  taxonomyHistoryUrl,
  type DocQueryParams,
} from '../lib/api-url';
import { queryKeys } from './keys';

/**
 * Repository/taxonomy mutations can change the repo list, repo details,
 * document lists, search results, statistics, category/tag dictionaries and
 * audit history at once. Every mutation invalidates this shared prefix set so
 * no screen shows stale taxonomy data; nothing polls in the background.
 */
async function invalidateDocData(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.repos.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.docs.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.search.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.stats }),
    queryClient.invalidateQueries({ queryKey: queryKeys.repoCategories.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.taxonomy.all }),
  ]);
}

export function useDocStats() {
  return useQuery({
    queryKey: queryKeys.stats,
    queryFn: ({ signal }) => apiRequest<DocStats>(docStatsUrl(), { signal }),
    staleTime: 10_000,
  });
}

/** Repository sources; an optional category slug filters server-side. */
export function useDocRepos(category?: string) {
  const normalizedCategory = category?.trim() || undefined;
  return useQuery({
    queryKey: queryKeys.repos.list(normalizedCategory),
    queryFn: ({ signal }) =>
      apiRequest<DocRepoListResponse>(
        docReposUrl(normalizedCategory ? { category: normalizedCategory } : undefined),
        { signal },
      ),
    staleTime: 10_000,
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
 * `tags` applies AND semantics (documents must contain all selected tags).
 */
export function useRepoDocs(
  repo: string | null,
  folder: string,
  page: number,
  tags: string[] = [],
  options: RepoDocsQueryOptions = {},
) {
  const params: DocQueryParams = {
    page,
    pageSize: DEFAULT_PAGE_SIZE,
    repo: repo ?? undefined,
    folder: folder || undefined,
    tags: tags.length > 0 ? tags : undefined,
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
  tags?: string[];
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
    tags: params.tags && params.tags.length > 0 ? params.tags : undefined,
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

// ---------------------------------------------------------------------------
// Repository category dictionary
// ---------------------------------------------------------------------------

export function useRepoCategories(includeDeleted = false) {
  return useQuery({
    queryKey: queryKeys.repoCategories.list(includeDeleted),
    queryFn: ({ signal }) =>
      apiRequest<RepoCategoryListResponse>(repoCategoriesUrl(includeDeleted), { signal }),
    staleTime: 10_000,
  });
}

export function useCreateRepoCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RepoCategoryCreateInput) =>
      apiRequest<RepoCategoryView>(repoCategoriesUrl(), { method: 'POST', body: input }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

export function useUpdateRepoCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: RepoCategoryUpdateInput }) =>
      apiRequest<RepoCategoryView>(repoCategoryUrl(id), { method: 'PATCH', body: input }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

export function useDeleteRepoCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<RepoCategoryDeleteResponse>(repoCategoryUrl(id), { method: 'DELETE' }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

export function useRestoreRepoCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<RepoCategoryView>(repoCategoryRestoreUrl(id), { method: 'POST' }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

/** Assign a repository to a category (or clear it with `categoryId: null`). */
export function useSetRepoCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name, categoryId }: { name: string; categoryId: string | null }) =>
      apiRequest<DocRepoView>(docRepoUrl(name), {
        method: 'PATCH',
        body: { categoryId },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.repos.detail(data.name), data);
    },
    onSettled: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

// ---------------------------------------------------------------------------
// Per-repository tag definitions
// ---------------------------------------------------------------------------

export function useRepoTags(repo: string | null, includeDeleted = false) {
  return useQuery({
    queryKey: queryKeys.repos.tags(repo ?? '', includeDeleted),
    queryFn: ({ signal }) =>
      apiRequest<RepoTagListResponse>(repoTagsUrl(repo ?? '', includeDeleted), { signal }),
    enabled: Boolean(repo),
    staleTime: 5_000,
  });
}

export function useCreateRepoTag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ repo, input }: { repo: string; input: RepoTagCreateInput }) =>
      apiRequest<RepoTagView>(repoTagsUrl(repo), { method: 'POST', body: input }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

export function useUpdateRepoTag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ repo, id, input }: { repo: string; id: string; input: RepoTagUpdateInput }) =>
      apiRequest<RepoTagView>(repoTagUrl(repo, id), { method: 'PATCH', body: input }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

export function useDeleteRepoTag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ repo, id }: { repo: string; id: string }) =>
      apiRequest<RepoTagView>(repoTagUrl(repo, id), { method: 'DELETE' }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

export function useRestoreRepoTag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ repo, id }: { repo: string; id: string }) =>
      apiRequest<RepoTagView>(repoTagRestoreUrl(repo, id), { method: 'POST' }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

export function useDiscoverRepoTags() {
  return useMutation({
    mutationFn: (repo: string) =>
      apiRequest<RepoTagDiscoverResponse>(repoTagsDiscoverUrl(repo), { method: 'POST' }),
  });
}

/** Read-only scan of raw document tags; used to show all repository tags in the manager. */
export function useDiscoveredRepoTags(repo: string | null) {
  return useQuery({
    queryKey: queryKeys.repos.tagsDiscover(repo ?? ''),
    queryFn: ({ signal }) =>
      apiRequest<RepoTagDiscoverResponse>(repoTagsDiscoverUrl(repo ?? ''), {
        method: 'POST',
        signal,
      }),
    enabled: Boolean(repo),
    staleTime: 5_000,
  });
}

export function useImportRepoTags() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ repo, names }: { repo: string; names: string[] }) =>
      apiRequest<RepoTagImportResponse>(repoTagsImportUrl(repo), {
        method: 'POST',
        body: { names },
      }),
    onSuccess: async () => {
      await invalidateDocData(queryClient);
    },
  });
}

// ---------------------------------------------------------------------------
// Taxonomy audit history
// ---------------------------------------------------------------------------

export function useTaxonomyHistory(repo?: string | null, limit = 50) {
  const normalizedRepo = repo?.trim() || undefined;
  return useQuery({
    queryKey: queryKeys.taxonomy.history(normalizedRepo, limit),
    queryFn: ({ signal }) =>
      apiRequest<TaxonomyHistoryResponse>(taxonomyHistoryUrl({ repo: normalizedRepo, limit }), {
        signal,
      }),
    staleTime: 5_000,
  });
}
