import { useQuery } from '@tanstack/react-query';
import type { HealthResponse } from '@devdock/shared';
import { apiRequest } from '../lib/api';
import { healthUrl } from '../lib/api-url';
import { queryKeys } from './keys';

export const HEALTH_POLL_INTERVAL_MS = 30_000;

export function useHealth() {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: ({ signal }) => apiRequest<HealthResponse>(healthUrl(), { signal }),
    refetchInterval: HEALTH_POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
    retry: false,
    staleTime: 10_000,
  });
}
