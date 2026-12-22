import type { DocCategory, DockerService } from '@devdock/shared';
import { encodeDocId } from './doc-id';

export const API_BASE_PATH = '/api/v1';
export const DEFAULT_PAGE_SIZE = 20;

export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue>;

export interface DocQueryParams {
  page?: number;
  pageSize?: number;
  category?: DocCategory;
  directory?: string;
  tag?: string;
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

/** Build an absolute (origin-relative) API URL: `/api/v1` + path + query. */
export function buildApiUrl(path: string, query?: QueryParams): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_PATH}${normalizedPath}${buildQueryString(query)}`;
}

function docQueryParams(params: DocQueryParams): QueryParams {
  return {
    page: params.page ?? 1,
    pageSize: params.pageSize ?? DEFAULT_PAGE_SIZE,
    category: params.category,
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
  return buildApiUrl('/search', { q: query, ...docQueryParams(params) });
}

export function proxyRoutesUrl(): string {
  return buildApiUrl('/proxy/routes');
}

export function proxyRouteUrl(id: string): string {
  return buildApiUrl(`/proxy/routes/${encodeURIComponent(id)}`);
}

export function dockerStatusUrl(): string {
  return buildApiUrl('/docker/status');
}

export function dockerLogsUrl(service: DockerService, tail = 100): string {
  return buildApiUrl('/docker/logs', { service, tail });
}

export type DockerAction = 'up' | 'down' | 'restart';

export function dockerActionUrl(action: DockerAction): string {
  return buildApiUrl(`/docker/${action}`);
}
