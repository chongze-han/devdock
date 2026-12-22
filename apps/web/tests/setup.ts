import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined';

/**
 * Node 26 ships an experimental `localStorage` global that resolves to
 * `undefined` without `--localstorage-file`; Vitest's jsdom environment copies
 * window keys onto globalThis but leaves that Node getter in place, shadowing
 * jsdom's real Storage. Install a small in-memory Storage shim so tests can
 * exercise the `devdock.apiToken` flows (production browsers use real Storage).
 */
function createMemoryStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
    getItem(key: string) {
      return entries.has(key) ? (entries.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(entries.keys())[index] ?? null;
    },
    removeItem(key: string) {
      entries.delete(key);
    },
    setItem(key: string, value: string) {
      entries.set(String(key), String(value));
    },
  };
}

if (hasDom) {
  const memoryStorage = createMemoryStorage();
  Object.defineProperty(window, 'localStorage', {
    value: memoryStorage,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage,
    writable: true,
    configurable: true,
  });

  // jsdom does not implement layout/scroll/clipboard-object-URL APIs that the
  // console uses; provide deterministic no-op mocks for component tests.
  Object.defineProperty(window, 'scrollTo', { value: vi.fn(), writable: true, configurable: true });
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: vi.fn(),
    writable: true,
    configurable: true,
  });
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:mock-url'),
    writable: true,
    configurable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(),
    writable: true,
    configurable: true,
  });
}

afterEach(() => {
  if (hasDom) {
    cleanup();
    window.localStorage.clear();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
