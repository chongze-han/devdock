import { withBasePath } from './base-path';
import { encodeDocId } from './doc-id';

export const API_BASE_PATH = '/api/v1';
export const DEFAULT_PAGE_SIZE = 20;

export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue>;

export interface DocQueryParams {
  page?: number;
  pageSize?: number;
  /** Repository name (public doc-id root) filter. */
  repo?: string;
  /** Folder path relative to the selected repository docs root; omitted/empty = root. */
  folder?: string;
  /** Multi-tag AND filter (serialised as a single comma-separated query value). */
  tags?: string[];
  directory?: string;
  tag?: string;
}

export interface DocRepoListParams {
  /** Repository category slug. */
  category?: string;
}

export interface TaxonomyHistoryParams {
  repo?: string;
  limit?: number;
}

/** Deterministic querystring builder: skips empty values and keeps insertion order. */
export function buildQueryString(query?: QueryParams): string {
  if (!query) {
    return '';
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') {
      continue;
    }
    params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : '';
}

/**
 * Build an API URL prefixed with the runtime base:
 * `/api/v1` + path + query at the control root, `/sciwork/api/v1` + ...
 * behind the gateway. Queries are appended after the base is applied.
 */
export function buildApiUrl(path: string, query?: QueryParams): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${withBasePath(`${API_BASE_PATH}${normalizedPath}`)}${buildQueryString(query)}`;
}

/**
 * Normalise a tag filter array into the API's comma-separated form. Empty,
 * whitespace-only and duplicate (case-insensitive) entries are ignored; an
 * empty selection yields `undefined` so the parameter is omitted entirely.
 */
export function serializeTags(tags?: readonly string[]): string | undefined {
  if (!tags || tags.length === 0) {
    return undefined;
  }
  const seen = new Set<string>();
  const values: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    values.push(trimmed);
  }
  return values.length > 0 ? values.join(',') : undefined;
}

function docQueryParams(params: DocQueryParams): QueryParams {
  return {
    page: params.page ?? 1,
    pageSize: params.pageSize ?? DEFAULT_PAGE_SIZE,
    repo: params.repo,
    folder: params.folder,
    tags: serializeTags(params.tags),
    directory: params.directory,
    tag: params.tag,
  };
}

/** Search supports `repo` but not `folder` (search is repo-wide). */
function searchQueryParams(params: DocQueryParams): QueryParams {
  return {
    page: params.page ?? 1,
    pageSize: params.pageSize ?? DEFAULT_PAGE_SIZE,
    repo: params.repo,
    tags: serializeTags(params.tags),
    directory: params.directory,
    tag: params.tag,
  };
}

export function healthUrl(): string {
  return buildApiUrl('/health');
}

export function docsListUrl(params: DocQueryParams = {}): string {
  return buildApiUrl('/docs', docQueryParams(params));
}

export function docStatsUrl(): string {
  return buildApiUrl('/docs/stats');
}

export function reindexUrl(): string {
  return buildApiUrl('/docs/reindex');
}

export function docDetailUrl(docId: string): string {
  return buildApiUrl(`/docs/${encodeDocId(docId)}`);
}

export function searchUrl(query: string, params: DocQueryParams = {}): string {
  return buildApiUrl('/search', { q: query, ...searchQueryParams(params) });
}

export function docReposUrl(params?: DocRepoListParams): string {
  return buildApiUrl('/docs/repos', { category: params?.category });
}

export function docRepoDiscoverUrl(): string {
  return buildApiUrl('/docs/repos/discover');
}

export function docRepoUrl(name: string): string {
  return buildApiUrl(`/docs/repos/${encodeURIComponent(name)}`);
}

export function docRepoSyncUrl(name: string): string {
  return buildApiUrl(`/docs/repos/${encodeURIComponent(name)}/sync`);
}

export function repoCategoriesUrl(includeDeleted = false): string {
  return buildApiUrl('/docs/repo-categories', {
    includeDeleted: includeDeleted ? true : undefined,
  });
}

export function repoCategoryUrl(id: string): string {
  return buildApiUrl(`/docs/repo-categories/${encodeURIComponent(id)}`);
}

export function repoCategoryRestoreUrl(id: string): string {
  return buildApiUrl(`/docs/repo-categories/${encodeURIComponent(id)}/restore`);
}

export function repoTagsUrl(name: string, includeDeleted = false): string {
  return buildApiUrl(`/docs/repos/${encodeURIComponent(name)}/tags`, {
    includeDeleted: includeDeleted ? true : undefined,
  });
}

export function repoTagUrl(name: string, id: string): string {
  return buildApiUrl(`/docs/repos/${encodeURIComponent(name)}/tags/${encodeURIComponent(id)}`);
}

export function repoTagRestoreUrl(name: string, id: string): string {
  return buildApiUrl(
    `/docs/repos/${encodeURIComponent(name)}/tags/${encodeURIComponent(id)}/restore`,
  );
}

export function repoTagsDiscoverUrl(name: string): string {
  return buildApiUrl(`/docs/repos/${encodeURIComponent(name)}/tags/discover`);
}

export function repoTagsImportUrl(name: string): string {
  return buildApiUrl(`/docs/repos/${encodeURIComponent(name)}/tags/import`);
}

export function taxonomyHistoryUrl(params: TaxonomyHistoryParams = {}): string {
  return buildApiUrl('/docs/taxonomy/history', {
    repo: params.repo,
    limit: params.limit,
  });
}

export function proxyRoutesUrl(): string {
  return buildApiUrl('/proxy/routes');
}

export function proxyRouteUrl(id: string): string {
  return buildApiUrl(`/proxy/routes/${encodeURIComponent(id)}`);
}
