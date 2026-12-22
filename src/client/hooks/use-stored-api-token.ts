import { useSyncExternalStore } from 'react';
import { getStoredApiToken, subscribeApiToken } from '../lib/api';

/**
 * Reactive view of the optional API token in localStorage. Implemented with
 * `useSyncExternalStore` so the value stays in sync across tabs and after the
 * token dialog saves or clears it.
 */
export function useStoredApiToken(): string {
  return useSyncExternalStore(subscribeApiToken, getStoredApiToken, () => '');
}
