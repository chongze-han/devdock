import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../lib/errors';

/**
 * Shared QueryClient configuration: no retries for 4xx (auth/validation/404),
 * a single quick retry for network flakiness, and no focus refetch storms.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 5_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
        retry: (failureCount, error) => {
          if (error instanceof ApiError) {
            if (error.status >= 400 && error.status < 500) {
              return false;
            }
            if (error.status === 0) {
              return failureCount < 1;
            }
          }
          return failureCount < 2;
        },
      },
      mutations: {
        retry: false,
      },
    },
  });
}
