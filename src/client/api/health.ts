import { useQuery } from '@tanstack/react-query';
import type { HealthResponse } from '@shared/index.js';
import { apiRequest } from '../lib/api';
import { healthUrl } from '../lib/api-url';
import { queryKeys } from './keys';

export function useHealth() {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: ({ signal }) => apiRequest<HealthResponse>(healthUrl(), { signal }),
    retry: false,
    staleTime: 10_000,
  });
}
