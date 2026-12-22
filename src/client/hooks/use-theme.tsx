import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  getSystemPrefersDark,
  isThemePreference,
  parseThemePreference,
  readThemePreference,
  resolveTheme,
  subscribeSystemTheme,
  writeThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from '../lib/theme';

export interface ThemeContextValue {
  /** Raw user preference: light / dark / system (default system). */
  preference: ThemePreference;
  /** Concrete theme applied to the DOM: light | dark. */
  resolvedTheme: ResolvedTheme;
  /** Persist + apply a new preference (writes localStorage `sciwork.theme`). */
  setPreference: (preference: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
}

/**
 * Runtime theme store.
 *
 * - Initial state comes from localStorage (`sciwork.theme`); missing/invalid
 *   values default to `system`, which resolves from
 *   `matchMedia('(prefers-color-scheme: dark)')` (no matchMedia → light).
 * - OS `change` events update the resolved theme only while preference is
 *   `system`; light/dark stay pinned.
 * - `storage` events keep multiple tabs in sync (including Storage.clear()).
 * - `setPreference` writes localStorage and updates DOM via an effect that
 *   syncs `data-theme`, `data-theme-preference`, `style.colorScheme` and the
 *   theme-color meta tag. The boot script does the same before first paint.
 * - All listeners are cleaned up on unmount (StrictMode-safe).
 */
export function ThemeProvider({ children }: ThemeProviderProps) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readThemePreference());
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());
  const resolvedTheme = resolveTheme(preference, systemPrefersDark);

  useEffect(() => {
    return subscribeSystemTheme((prefersDark) => {
      setSystemPrefersDark(prefersDark);
    });
  }, []);

  useEffect(() => {
    function handleStorage(event: StorageEvent): void {
      if (event.key !== null && event.key !== THEME_STORAGE_KEY) {
        return;
      }
      if (event.key === THEME_STORAGE_KEY) {
        // Use newValue so synthetic StorageEvents (tests / some browsers) work
        // even before the storage itself is observable in this tab.
        setPreferenceState(parseThemePreference(event.newValue));
      } else {
        // Storage.clear(): fall back to the default (system).
        setPreferenceState(readThemePreference());
      }
    }
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  useEffect(() => {
    applyThemeToDocument(resolvedTheme, preference);
  }, [resolvedTheme, preference]);

  function setPreference(next: ThemePreference): void {
    if (!isThemePreference(next)) {
      return;
    }
    writeThemePreference(next);
    setPreferenceState(next);
  }

  return (
    <ThemeContext.Provider value={{ preference, resolvedTheme, setPreference }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme 必须在 ThemeProvider 内使用');
  }
  return context;
}
