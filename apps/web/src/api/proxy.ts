import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProxyRouteCreate, ProxyRouteView, ProxyRoutesResponse } from '@devdock/shared';
import { apiRequest } from '../lib/api';
import { proxyRouteUrl, proxyRoutesUrl } from '../lib/api-url';
import { queryKeys } from './keys';

export const PROXY_POLL_INTERVAL_MS = 5_000;

/** Mirrors `proxyDeleteResponseSchema` in @devdock/shared. */
export interface ProxyDeleteResponse {
  id: string;
  deleted: true;
}

export function useProxyRoutes() {
  return useQuery({
    queryKey: queryKeys.proxyRoutes,
    queryFn: ({ signal }) => apiRequest<ProxyRoutesResponse>(proxyRoutesUrl(), { signal }),
    refetchInterval: PROXY_POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
    staleTime: 0,
  });
}

export interface UpdateRouteVariables {
  id: string;
  payload: ProxyRouteCreate;
}

export function useCreateRoute() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: ProxyRouteCreate) =>
      apiRequest<ProxyRouteView>(proxyRoutesUrl(), { method: 'POST', body: payload }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.proxyRoutes });
    },
  });
}

export function useUpdateRoute() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: UpdateRouteVariables) =>
      apiRequest<ProxyRouteView>(proxyRouteUrl(id), { method: 'PUT', body: payload }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.proxyRoutes });
    },
  });
}

export function useDeleteRoute() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<ProxyDeleteResponse>(proxyRouteUrl(id), { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.proxyRoutes });
    },
  });
}
