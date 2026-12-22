// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_THEME_PREFERENCE,
  SYSTEM_THEME_QUERY,
  THEME_META_COLORS,
  THEME_PREFERENCES,
  THEME_STORAGE_KEY,
  getSystemPrefersDark,
  isThemePreference,
  parseThemePreference,
  readThemePreference,
  resolveTheme,
  subscribeSystemTheme,
  writeThemePreference,
  type MediaQueryListLike,
  type ThemeEnvironment,
  type ThemePreference,
  type ThemeStorage,
} from '@client/lib/theme';

function createFakeStorage(initial: Record<string, string> = {}): {
  storage: ThemeStorage;
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    storage: {
      getItem(key: string) {
        return data.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        data.set(key, value);
      },
    },
  };
}

describe('theme constants & defaults', () => {
  it('uses the fixed storage key, three preferences and system as default', () => {
    expect(THEME_STORAGE_KEY).toBe('sciwork.theme');
    expect(THEME_PREFERENCES).toEqual(['light', 'dark', 'system']);
    expect(DEFAULT_THEME_PREFERENCE).toBe('system');
    expect(SYSTEM_THEME_QUERY).toBe('(prefers-color-scheme: dark)');
  });

  it('defines distinct light/dark theme-color values', () => {
    expect(THEME_META_COLORS.light).toBe('#fafafa');
    expect(THEME_META_COLORS.dark).toBe('#282c34');
    expect(THEME_META_COLORS.light).not.toBe(THEME_META_COLORS.dark);
  });
});

describe('preference parsing', () => {
  it('recognises only the three valid preferences', () => {
    expect(isThemePreference('light')).toBe(true);
    expect(isThemePreference('dark')).toBe(true);
    expect(isThemePreference('system')).toBe(true);
    expect(isThemePreference('')).toBe(false);
    expect(isThemePreference('LIGHT')).toBe(false);
    expect(isThemePreference(' dark ')).toBe(false);
    expect(isThemePreference('auto')).toBe(false);
    expect(isThemePreference(null)).toBe(false);
    expect(isThemePreference(undefined)).toBe(false);
    expect(isThemePreference(1)).toBe(false);
  });

  it('falls back to system for missing, empty and invalid values', () => {
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('dark')).toBe('dark');
    expect(parseThemePreference('system')).toBe('system');
    for (const invalid of [null, undefined, '', ' ', 'auto', 'LIGHT', 'day', 0, {}, []]) {
      expect(parseThemePreference(invalid)).toBe('system');
    }
  });
});

describe('resolveTheme', () => {
  it('follows the OS flag only when preference is system', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('always resolves to a concrete light|dark value', () => {
    const results = new Set<string>();
    for (const preference of THEME_PREFERENCES) {
      for (const os of [true, false]) {
        results.add(resolveTheme(preference, os));
      }
    }
    expect([...results].sort()).toEqual(['dark', 'light']);
  });
});

describe('storage helpers (safe read/write)', () => {
  it('reads valid stored preferences and ignores unrelated keys', () => {
    const dark = createFakeStorage({ 'sciwork.theme': 'dark' });
    expect(readThemePreference(dark.storage)).toBe('dark');
    expect(readThemePreference(createFakeStorage({ 'sciwork.theme': 'light' }).storage)).toBe(
      'light',
    );
    expect(readThemePreference(createFakeStorage({ 'sciwork.theme': 'system' }).storage)).toBe(
      'system',
    );
    expect(readThemePreference(createFakeStorage({ other: 'dark' }).storage)).toBe('system');
  });

  it('falls back to system for invalid stored values', () => {
    for (const stored of ['neon', 'LIGHT', ' dark', '', 'null']) {
      expect(readThemePreference(createFakeStorage({ 'sciwork.theme': stored }).storage)).toBe(
        'system',
      );
    }
  });

  it('falls back to system when storage is missing or throws', () => {
    expect(readThemePreference(null)).toBe('system');
    const throwing: ThemeStorage = {
      getItem() {
        throw new Error('storage blocked');
      },
      setItem() {
        throw new Error('storage blocked');
      },
    };
    expect(readThemePreference(throwing)).toBe('system');
    // Node environment: window is undefined, so the default storage lookup is safe.
    expect(readThemePreference()).toBe('system');
  });

  it('writes the raw preference under sciwork.theme and reports success', () => {
    const { storage, data } = createFakeStorage();
    expect(writeThemePreference('dark', storage)).toBe(true);
    expect(data.get('sciwork.theme')).toBe('dark');
    expect(writeThemePreference('light', storage)).toBe(true);
    expect(data.get('sciwork.theme')).toBe('light');
    expect(writeThemePreference('system', storage)).toBe(true);
    expect(data.get('sciwork.theme')).toBe('system');
  });

  it('returns false (never throws) when writing fails, storage is missing or value is invalid', () => {
    const throwing: ThemeStorage = {
      getItem() {
        return null;
      },
      setItem() {
        throw new Error('quota exceeded');
      },
    };
    expect(writeThemePreference('dark', throwing)).toBe(false);
    expect(writeThemePreference('dark', null)).toBe(false);
    expect(writeThemePreference('dark', undefined)).toBe(false);

    const { storage, data } = createFakeStorage();
    expect(writeThemePreference('neon' as ThemePreference, storage)).toBe(false);
    expect(data.size).toBe(0);
  });
});

describe('system preference helpers', () => {
  it('reads matches from matchMedia and queries the dark scheme', () => {
    const matchMedia = vi.fn((query: string) => ({ matches: query === SYSTEM_THEME_QUERY }));
    const env: ThemeEnvironment = { matchMedia };
    expect(getSystemPrefersDark(env)).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith('(prefers-color-scheme: dark)');
    expect(getSystemPrefersDark({ matchMedia: () => ({ matches: false }) })).toBe(false);
  });

  it('returns false (never throws) when matchMedia is absent, null or throwing', () => {
    expect(getSystemPrefersDark(null)).toBe(false);
    expect(getSystemPrefersDark({})).toBe(false);
    expect(getSystemPrefersDark({ matchMedia: () => null })).toBe(false);
    expect(
      getSystemPrefersDark({
        matchMedia: () => {
          throw new Error('not supported');
        },
      }),
    ).toBe(false);
  });

  it('subscribes to change events and cleans up (modern addEventListener API)', () => {
    const listeners: Array<(event: MediaQueryListEvent) => void> = [];
    const addEventListener = vi.fn((_type: string, next: (event: MediaQueryListEvent) => void) => {
      listeners.push(next);
    });
    const removeEventListener = vi.fn(
      (_type: string, next: (event: MediaQueryListEvent) => void) => {
        const index = listeners.indexOf(next);
        if (index >= 0) {
          listeners.splice(index, 1);
        }
      },
    );
    const media: MediaQueryListLike = {
      matches: false,
      addEventListener,
      removeEventListener,
    };
    const env: ThemeEnvironment = { matchMedia: () => media };
    const onChange = vi.fn();
    const unsubscribe = subscribeSystemTheme(onChange, env);
    expect(addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    expect(listeners).toHaveLength(1);
    for (const notify of [...listeners]) {
      notify({ matches: true, media: SYSTEM_THEME_QUERY } as MediaQueryListEvent);
    }
    expect(onChange).toHaveBeenCalledWith(true);
    for (const notify of [...listeners]) {
      notify({ matches: false, media: SYSTEM_THEME_QUERY } as MediaQueryListEvent);
    }
    expect(onChange).toHaveBeenLastCalledWith(false);

    unsubscribe();
    expect(removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    expect(listeners).toHaveLength(0);
    // A second cleanup call is harmless.
    expect(() => {
      unsubscribe();
    }).not.toThrow();
  });

  it('supports legacy addListener/removeListener implementations', () => {
    const listeners: Array<(event: MediaQueryListEvent) => void> = [];
    const addListener = vi.fn((next: (event: MediaQueryListEvent) => void) => {
      listeners.push(next);
    });
    const removeListener = vi.fn((next: (event: MediaQueryListEvent) => void) => {
      const index = listeners.indexOf(next);
      if (index >= 0) {
        listeners.splice(index, 1);
      }
    });
    const media: MediaQueryListLike = { matches: false, addListener, removeListener };
    const onChange = vi.fn();
    const unsubscribe = subscribeSystemTheme(onChange, { matchMedia: () => media });
    expect(addListener).toHaveBeenCalledWith(expect.any(Function));
    expect(listeners).toHaveLength(1);
    for (const notify of [...listeners]) {
      notify({ matches: true, media: SYSTEM_THEME_QUERY } as MediaQueryListEvent);
    }
    expect(onChange).toHaveBeenCalledWith(true);
    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(expect.any(Function));
    expect(listeners).toHaveLength(0);
  });

  it('returns a no-op cleanup without matchMedia or when matchMedia throws', () => {
    const onChange = vi.fn();
    expect(() => {
      const cleanup = subscribeSystemTheme(onChange, {});
      cleanup();
    }).not.toThrow();
    expect(() => {
      const cleanup = subscribeSystemTheme(onChange, {
        matchMedia: () => {
          throw new Error('unsupported');
        },
      });
      cleanup();
    }).not.toThrow();
    expect(onChange).not.toHaveBeenCalled();
  });
});
