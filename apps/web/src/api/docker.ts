import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { DockerOperationResponse, DockerService, DockerStatus } from '@devdock/shared';
import { apiRequest } from '../lib/api';
import { dockerActionUrl, dockerLogsUrl, dockerStatusUrl } from '../lib/api-url';
import { queryKeys } from './keys';

export const DOCKER_POLL_INTERVAL_MS = 5_000;

/** Mirrors `dockerLogsResponseSchema` in @devdock/shared. */
export interface DockerLogsResponse {
  service: DockerService;
  logs: string;
  tail: number;
}

export function useDockerStatus() {
  return useQuery({
    queryKey: queryKeys.docker.status,
    queryFn: ({ signal }) => apiRequest<DockerStatus>(dockerStatusUrl(), { signal }),
    refetchInterval: DOCKER_POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
    staleTime: 0,
  });
}

export function useDockerLogs(
  service: DockerService,
  tail: number,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: queryKeys.docker.logs(service, tail),
    queryFn: ({ signal }) =>
      apiRequest<DockerLogsResponse>(dockerLogsUrl(service, tail), { signal }),
    enabled: options.enabled ?? true,
    refetchInterval: DOCKER_POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
    staleTime: 0,
  });
}

async function invalidateAfterDockerChange(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.docker.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.stats }),
    queryClient.invalidateQueries({ queryKey: queryKeys.docs.all }),
  ]);
}

function useDockerAction(action: 'up' | 'down' | 'restart', body: unknown) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<DockerOperationResponse>(dockerActionUrl(action), { method: 'POST', body }),
    onSuccess: (data) => {
      queryClient.setQueryData<DockerStatus>(queryKeys.docker.status, data.status);
    },
    onSettled: async () => {
      await invalidateAfterDockerChange(queryClient);
    },
  });
}

export function useDockerUp() {
  return useDockerAction('up', {});
}

export function useDockerDown() {
  return useDockerAction('down', { removeVolumes: false });
}

export function useDockerRestart() {
  return useDockerAction('restart', {});
}
