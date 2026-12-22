/**
 * Theme preference model and DOM application helpers.
 *
 * Pure-ish state logic lives here so it can be unit tested without React:
 * - preference (`light` | `dark` | `system`, default `system`) is persisted under
 *   `devdock.theme`; every storage access is guarded (private mode / blocked
 *   storage / invalid values fall back to `system`)
 * - `resolveTheme` maps preference + OS flag to the concrete `light` | `dark`
 *   value that is written to `html[data-theme]`
 * - `getSystemPrefersDark` / `subscribeSystemTheme` wrap `matchMedia` with
 *   guards for old browsers and jsdom (no matchMedia → light)
 * - `applyThemeToDocument` syncs `data-theme`, `data-theme-preference`,
 *   `style.colorScheme` and `<meta name="theme-color">`
 */

export const THEME_STORAGE_KEY = 'devdock.theme';
export const THEME_PREFERENCES = ['light', 'dark', 'system'] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = 'light' | 'dark';

export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system';
export const SYSTEM_THEME_QUERY = '(prefers-color-scheme: dark)';

/** Browser chrome colors, mirrored by public/theme-boot.js (kept in sync by tests). */
export const THEME_META_COLORS: Record<ResolvedTheme, string> = {
  light: '#f3f5f8',
  dark: '#0a1019',
};

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Minimal MediaQueryList surface used by the theme store (legacy addListener included). */
export interface MediaQueryListLike {
  matches: boolean;
  addEventListener?: (type: 'change', listener: (event: MediaQueryListEvent) => void) => void;
  removeEventListener?: (type: 'change', listener: (event: MediaQueryListEvent) => void) => void;
  addListener?: (listener: (event: MediaQueryListEvent) => void) => void;
  removeListener?: (listener: (event: MediaQueryListEvent) => void) => void;
}

export interface ThemeEnvironment {
  matchMedia?: (query: string) => MediaQueryListLike | null | undefined;
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

/** Parse an untrusted stored value; anything unknown falls back to `system`. */
export function parseThemePreference(value: unknown): ThemePreference {
  return isThemePreference(value) ? value : DEFAULT_THEME_PREFERENCE;
}

/** Resolve the concrete theme. System light/dark is used only for `system`. */
export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === 'system') {
    return systemPrefersDark ? 'dark' : 'light';
  }
  return preference === 'dark' ? 'dark' : 'light';
}

function getBrowserStorage(): ThemeStorage | null {
  try {
    if (typeof window === 'undefined') {
      return null;
    }
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveStorage(storage: ThemeStorage | null | undefined): ThemeStorage | null {
  return storage === undefined ? getBrowserStorage() : storage;
}

/**
 * Read the persisted preference. Never throws:
 * - unavailable / throwing storage → `system`
 * - missing / unknown stored value → `system`
 */
export function readThemePreference(storage?: ThemeStorage | null): ThemePreference {
  const target = resolveStorage(storage);
  if (!target) {
    return DEFAULT_THEME_PREFERENCE;
  }
  try {
    return parseThemePreference(target.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME_PREFERENCE;
  }
}

/**
 * Persist a preference. Returns `true` only when the write succeeded; storage
 * errors are swallowed so the theme still applies for the current session.
 */
export function writeThemePreference(
  preference: ThemePreference,
  storage?: ThemeStorage | null,
): boolean {
  if (!isThemePreference(preference)) {
    return false;
  }
  const target = resolveStorage(storage);
  if (!target) {
    return false;
  }
  try {
    target.setItem(THEME_STORAGE_KEY, preference);
    return true;
  } catch {
    return false;
  }
}

function currentEnvironment(): ThemeEnvironment | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return window;
}

/**
 * Read the OS/browser dark-mode flag. No `matchMedia` (jsdom / old browsers),
 * a throwing implementation or a null query result all mean "not dark".
 */
export function getSystemPrefersDark(environment?: ThemeEnvironment | null): boolean {
  const env = environment === undefined ? currentEnvironment() : environment;
  if (!env || typeof env.matchMedia !== 'function') {
    return false;
  }
  try {
    const query = env.matchMedia(SYSTEM_THEME_QUERY);
    return query?.matches === true;
  } catch {
    return false;
  }
}

/**
 * Subscribe to OS color-scheme changes. Supports both modern
 * `addEventListener('change', …)` and legacy `addListener(…)`. Returns an
 * idempotent cleanup function; without `matchMedia` it returns a no-op.
 */
export function subscribeSystemTheme(
  onChange: (prefersDark: boolean) => void,
  environment?: ThemeEnvironment | null,
): () => void {
  const env = environment === undefined ? currentEnvironment() : environment;
  if (!env || typeof env.matchMedia !== 'function') {
    return () => {};
  }
  let media: MediaQueryListLike | null | undefined;
  try {
    media = env.matchMedia(SYSTEM_THEME_QUERY);
  } catch {
    return () => {};
  }
  if (!media) {
    return () => {};
  }
  const query = media;
  const listener = (event: MediaQueryListEvent): void => {
    onChange(Boolean(event.matches));
  };
  try {
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', listener);
      return () => {
        query.removeEventListener?.('change', listener);
      };
    }
    if (typeof query.addListener === 'function') {
      query.addListener(listener);
      return () => {
        query.removeListener?.(listener);
      };
    }
  } catch {
    // Broken/partial MediaQueryList implementations are treated as unsupported.
  }
  return () => {};
}

/**
 * Apply the resolved theme to the document. `data-theme` is always the
 * concrete `light` | `dark` value; `data-theme-preference` keeps the raw
 * three-state preference for debugging/tests. Safe to call with a missing
 * document (SSR/tests) and creates the theme-color meta tag if it is absent.
 */
export function applyThemeToDocument(
  resolved: ResolvedTheme,
  preference: ThemePreference,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  if (!doc) {
    return;
  }
  const root = doc.documentElement;
  if (!root) {
    return;
  }
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-preference', preference);
  root.style.colorScheme = resolved;
  let meta = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = doc.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    (doc.head ?? root).appendChild(meta);
  }
  meta.setAttribute('content', THEME_META_COLORS[resolved]);
}
