import { StrictMode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { THEME_TOGGLE_LABEL, ThemeToggle } from '@client/components/theme-toggle';
import { ThemeProvider, useTheme } from '@client/hooks/use-theme';
import {
  SYSTEM_THEME_QUERY,
  THEME_META_COLORS,
  THEME_STORAGE_KEY,
  applyThemeToDocument,
} from '@client/lib/theme';

const BUTTON_LABELS = ['浅色模式', '深色模式', '跟随系统'] as const;

interface MatchMediaController {
  matchMedia: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  listenerCount: () => number;
  setMatches: (matches: boolean) => void;
}

/**
 * Install a controllable `window.matchMedia('(prefers-color-scheme: dark)')`
 * mock. `setMatches` fires real `change` listeners registered by ThemeProvider.
 */
function installMatchMedia(initialMatches: boolean): MatchMediaController {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const addEventListener = vi.fn((type: string, listener: (event: MediaQueryListEvent) => void) => {
    if (type === 'change') {
      listeners.add(listener);
    }
  });
  const removeEventListener = vi.fn(
    (type: string, listener: (event: MediaQueryListEvent) => void) => {
      if (type === 'change') {
        listeners.delete(listener);
      }
    },
  );
  const media = {
    get matches() {
      return matches;
    },
    media: SYSTEM_THEME_QUERY,
    onchange: null,
    addEventListener,
    removeEventListener,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
  const matchMedia = vi.fn((query: string) => {
    if (query !== SYSTEM_THEME_QUERY) {
      throw new Error(`unexpected media query: ${query}`);
    }
    return media;
  });
  vi.stubGlobal('matchMedia', matchMedia);
  return {
    matchMedia,
    addEventListener,
    removeEventListener,
    listenerCount: () => listeners.size,
    setMatches(next: boolean) {
      matches = next;
      for (const listener of [...listeners]) {
        listener({ matches: next, media: SYSTEM_THEME_QUERY } as MediaQueryListEvent);
      }
    },
  };
}

function ThemeProbe() {
  const { preference, resolvedTheme } = useTheme();
  return <output data-testid="theme-probe">{`${preference}:${resolvedTheme}`}</output>;
}

function ThemeUi() {
  return (
    <ThemeProvider>
      <ThemeToggle />
      <ThemeProbe />
    </ThemeProvider>
  );
}

function renderThemeUi(options: { strict?: boolean } = {}) {
  return render(
    options.strict ? (
      <StrictMode>
        <ThemeUi />
      </StrictMode>
    ) : (
      <ThemeUi />
    ),
  );
}

function root(): HTMLElement {
  return document.documentElement;
}

function currentTheme(): string | null {
  return root().getAttribute('data-theme');
}

function currentPreference(): string | null {
  return root().getAttribute('data-theme-preference');
}

function probeText(): string {
  return screen.getByTestId('theme-probe').textContent ?? '';
}

function metaColor(): string | null {
  return (
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.getAttribute('content') ??
    null
  );
}

function optionButton(label: string): HTMLElement {
  return screen.getByRole('button', { name: label });
}

function expectPressed(activeLabel: string): void {
  for (const label of BUTTON_LABELS) {
    expect(optionButton(label).getAttribute('aria-pressed'), label).toBe(
      label === activeLabel ? 'true' : 'false',
    );
    expect(optionButton(label).classList.contains('active'), label).toBe(label === activeLabel);
  }
  expect(optionButton(activeLabel).getAttribute('aria-pressed')).toBe('true');
}

function dispatchStorageEvent(key: string | null, newValue: string | null): void {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  });
}

describe('ThemeProvider + ThemeToggle — initial state', () => {
  it('keeps the accessible 主题模式 group label but renders no visible 主题 text', () => {
    installMatchMedia(false);
    renderThemeUi();

    const group = screen.getByRole('group', { name: THEME_TOGGLE_LABEL });
    expect(group.getAttribute('aria-label')).toBe('主题模式');
    // Visible text is only the three short option labels — the word “主题” is gone.
    expect(group.textContent).not.toContain('主题');
    expect(screen.queryByText('主题')).toBeNull();
    expect(group.querySelector('.theme-switch-label')).toBeNull();
    expect(within(group).getByText('浅色')).toBeTruthy();
    expect(within(group).getByText('深色')).toBeTruthy();
    expect(within(group).getByText('系统')).toBeTruthy();
    // Accessible button names stay descriptive for screen readers.
    expect(optionButton('浅色模式').getAttribute('aria-label')).toBe('浅色模式');
    expect(optionButton('深色模式').getAttribute('aria-label')).toBe('深色模式');
    expect(optionButton('跟随系统').getAttribute('aria-label')).toBe('跟随系统');
  });

  it('defaults to system and follows an OS dark preference on first render (no storage write)', () => {
    const media = installMatchMedia(true);
    renderThemeUi();

    expect(currentTheme()).toBe('dark');
    expect(currentPreference()).toBe('system');
    expect(root().style.colorScheme).toBe('dark');
    expect(metaColor()).toBe(THEME_META_COLORS.dark);
    expect(probeText()).toBe('system:dark');
    expectPressed('跟随系统');

    expect(media.matchMedia).toHaveBeenCalledWith(SYSTEM_THEME_QUERY);
    expect(media.listenerCount()).toBe(1);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('follows an OS light preference and uses the light theme-color', () => {
    installMatchMedia(false);
    renderThemeUi();

    expect(currentTheme()).toBe('light');
    expect(currentPreference()).toBe('system');
    expect(root().style.colorScheme).toBe('light');
    expect(metaColor()).toBe(THEME_META_COLORS.light);
    expect(probeText()).toBe('system:light');
    expectPressed('跟随系统');
  });

  it('reads a stored explicit preference even when the OS differs', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light');
    installMatchMedia(true);
    renderThemeUi();

    expect(currentTheme()).toBe('light');
    expect(currentPreference()).toBe('light');
    expect(probeText()).toBe('light:light');
    expectPressed('浅色模式');
    expect(metaColor()).toBe(THEME_META_COLORS.light);
  });

  it('treats an invalid stored value as system (and resolves from the OS)', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'neon');
    installMatchMedia(true);
    renderThemeUi();

    expect(currentTheme()).toBe('dark');
    expect(currentPreference()).toBe('system');
    expect(probeText()).toBe('system:dark');
    expectPressed('跟随系统');
  });
});

describe('ThemeProvider + ThemeToggle — user switching', () => {
  it('clicking light/dark updates data-theme, color-scheme, meta, localStorage and aria-pressed', () => {
    installMatchMedia(true);
    renderThemeUi();
    expect(currentTheme()).toBe('dark');

    fireEvent.click(optionButton('浅色模式'));
    expect(currentTheme()).toBe('light');
    expect(currentPreference()).toBe('light');
    expect(root().style.colorScheme).toBe('light');
    expect(metaColor()).toBe(THEME_META_COLORS.light);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(probeText()).toBe('light:light');
    expectPressed('浅色模式');

    fireEvent.click(optionButton('深色模式'));
    expect(currentTheme()).toBe('dark');
    expect(currentPreference()).toBe('dark');
    expect(root().style.colorScheme).toBe('dark');
    expect(metaColor()).toBe(THEME_META_COLORS.dark);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(probeText()).toBe('dark:dark');
    expectPressed('深色模式');
  });

  it('pins light/dark against later OS changes, and resumes following the OS after choosing system', () => {
    const media = installMatchMedia(true);
    renderThemeUi();
    expect(probeText()).toBe('system:dark');

    fireEvent.click(optionButton('浅色模式'));
    act(() => {
      media.setMatches(false);
    });
    act(() => {
      media.setMatches(true);
    });
    expect(currentTheme()).toBe('light');
    expect(currentPreference()).toBe('light');
    expect(probeText()).toBe('light:light');
    expectPressed('浅色模式');

    fireEvent.click(optionButton('深色模式'));
    act(() => {
      media.setMatches(false);
    });
    act(() => {
      media.setMatches(true);
    });
    expect(currentTheme()).toBe('dark');
    expect(probeText()).toBe('dark:dark');
    expectPressed('深色模式');

    // Switch back to system: resolves from the current OS state (dark) and stores 'system'.
    fireEvent.click(optionButton('跟随系统'));
    expect(currentTheme()).toBe('dark');
    expect(currentPreference()).toBe('system');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(probeText()).toBe('system:dark');
    expectPressed('跟随系统');

    // Subsequent OS changes now apply immediately without touching localStorage.
    act(() => {
      media.setMatches(false);
    });
    expect(currentTheme()).toBe('light');
    expect(currentPreference()).toBe('system');
    expect(probeText()).toBe('system:light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    act(() => {
      media.setMatches(true);
    });
    expect(currentTheme()).toBe('dark');
    expect(probeText()).toBe('system:dark');
  });

  it('updates live while preference is system without writing localStorage', () => {
    const media = installMatchMedia(false);
    renderThemeUi();
    expect(probeText()).toBe('system:light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();

    act(() => {
      media.setMatches(true);
    });
    expect(currentTheme()).toBe('dark');
    expect(currentPreference()).toBe('system');
    expect(probeText()).toBe('system:dark');
    expectPressed('跟随系统');

    act(() => {
      media.setMatches(false);
    });
    expect(currentTheme()).toBe('light');
    expect(probeText()).toBe('system:light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });
});

describe('ThemeProvider + ThemeToggle — cross-tab storage sync', () => {
  it('applies storage events for sciwork.theme, ignores other keys and handles invalid values / storage.clear()', () => {
    const media = installMatchMedia(false);
    renderThemeUi();
    expect(currentTheme()).toBe('light');

    // Another tab writes dark: the browser fires a storage event with newValue.
    act(() => {
      window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
      window.dispatchEvent(
        new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }),
      );
    });
    expect(currentTheme()).toBe('dark');
    expect(currentPreference()).toBe('dark');
    expect(probeText()).toBe('dark:dark');
    expectPressed('深色模式');
    expect(metaColor()).toBe(THEME_META_COLORS.dark);

    // Unrelated keys are ignored.
    dispatchStorageEvent('sciwork.other', 'light');
    expect(currentPreference()).toBe('dark');
    expect(currentTheme()).toBe('dark');

    // Invalid stored value from another tab → system fallback.
    act(() => {
      window.localStorage.setItem(THEME_STORAGE_KEY, 'neon');
      window.dispatchEvent(
        new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'neon' }),
      );
    });
    expect(currentPreference()).toBe('system');
    expect(currentTheme()).toBe('light');
    expect(probeText()).toBe('system:light');
    expectPressed('跟随系统');

    // Explicit light, then another tab clears storage (key === null) → system.
    fireEvent.click(optionButton('浅色模式'));
    expect(currentPreference()).toBe('light');
    window.localStorage.clear();
    dispatchStorageEvent(null, null);
    expect(currentPreference()).toBe('system');
    expect(currentTheme()).toBe('light');
    expect(probeText()).toBe('system:light');
    expectPressed('跟随系统');

    // OS flips to dark while still in system → theme follows.
    act(() => {
      media.setMatches(true);
    });
    expect(currentTheme()).toBe('dark');
    expect(probeText()).toBe('system:dark');
  });
});

describe('ThemeProvider + ThemeToggle — robustness & cleanup', () => {
  it('works without matchMedia (jsdom / old browsers): system resolves to light', () => {
    vi.stubGlobal('matchMedia', undefined);
    renderThemeUi();

    expect(currentTheme()).toBe('light');
    expect(currentPreference()).toBe('system');
    expect(probeText()).toBe('system:light');
    expectPressed('跟随系统');

    fireEvent.click(optionButton('深色模式'));
    expect(currentTheme()).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    fireEvent.click(optionButton('跟随系统'));
    expect(currentTheme()).toBe('light');
    expect(currentPreference()).toBe('system');
  });

  it('does not crash when matchMedia and localStorage throw; the in-session choice still applies', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => {
        throw new Error('matchMedia blocked');
      }),
    );
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('storage read blocked');
    });
    const setSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('storage write blocked');
    });

    expect(() => {
      renderThemeUi();
    }).not.toThrow();
    expect(currentTheme()).toBe('light');
    expect(currentPreference()).toBe('system');
    expect(probeText()).toBe('system:light');
    expectPressed('跟随系统');
    expect(getSpy).toHaveBeenCalled();

    fireEvent.click(optionButton('深色模式'));
    expect(setSpy).toHaveBeenCalledWith(THEME_STORAGE_KEY, 'dark');
    expect(currentTheme()).toBe('dark');
    expect(currentPreference()).toBe('dark');
    expect(probeText()).toBe('dark:dark');
    expectPressed('深色模式');
    expect(metaColor()).toBe(THEME_META_COLORS.dark);
  });

  it('cleans up matchMedia + storage listeners on unmount, including StrictMode double effects', () => {
    const media = installMatchMedia(false);
    const addListenerSpy = vi.spyOn(window, 'addEventListener');
    const removeListenerSpy = vi.spyOn(window, 'removeEventListener');
    const { unmount } = renderThemeUi({ strict: true });

    expect(media.listenerCount()).toBe(1);
    const storageAdded = addListenerSpy.mock.calls.filter(([type]) => type === 'storage').length;
    const storageRemovedBeforeUnmount = removeListenerSpy.mock.calls.filter(
      ([type]) => type === 'storage',
    ).length;
    expect(storageAdded).toBeGreaterThanOrEqual(1);
    expect(storageAdded - storageRemovedBeforeUnmount).toBe(1);

    unmount();
    expect(media.listenerCount()).toBe(0);
    expect(media.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    const storageRemovedAfterUnmount = removeListenerSpy.mock.calls.filter(
      ([type]) => type === 'storage',
    ).length;
    expect(storageRemovedAfterUnmount).toBe(storageAdded);

    // Further OS/storage events must not throw or touch unmounted state.
    expect(() => {
      act(() => {
        media.setMatches(true);
        window.dispatchEvent(
          new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }),
        );
      });
    }).not.toThrow();
  });

  it('supports keyboard interaction: native buttons, focus, Enter/Space and arrow/Home/End navigation', () => {
    installMatchMedia(false);
    renderThemeUi();

    const group = screen.getByRole('group', { name: THEME_TOGGLE_LABEL });
    const buttons = within(group).getAllByRole('button');
    expect(buttons).toHaveLength(3);
    for (const candidate of buttons) {
      expect(candidate.tagName).toBe('BUTTON');
      expect(candidate.getAttribute('type')).toBe('button');
      expect(candidate.tabIndex).toBe(0);
      expect(candidate.getAttribute('title')).toBeTruthy();
    }

    const light = optionButton('浅色模式');
    const dark = optionButton('深色模式');
    const system = optionButton('跟随系统');
    light.focus();
    expect(document.activeElement).toBe(light);

    fireEvent.keyDown(light, { key: 'Enter' });
    expect(currentPreference()).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expectPressed('浅色模式');

    fireEvent.keyDown(light, { key: 'ArrowRight' });
    expect(currentPreference()).toBe('dark');
    expectPressed('深色模式');
    expect(document.activeElement).toBe(dark);

    fireEvent.keyDown(dark, { key: 'ArrowRight' });
    expect(currentPreference()).toBe('system');
    expectPressed('跟随系统');
    expect(document.activeElement).toBe(system);

    fireEvent.keyDown(system, { key: 'Home' });
    expect(currentPreference()).toBe('light');
    expectPressed('浅色模式');
    expect(document.activeElement).toBe(light);

    fireEvent.keyDown(light, { key: 'End' });
    expect(currentPreference()).toBe('system');
    expectPressed('跟随系统');
    expect(document.activeElement).toBe(system);

    fireEvent.keyDown(system, { key: 'ArrowLeft' });
    expect(currentPreference()).toBe('dark');
    expectPressed('深色模式');
    expect(document.activeElement).toBe(dark);

    fireEvent.keyDown(dark, { key: 'ArrowLeft' });
    expect(currentPreference()).toBe('light');
    expectPressed('浅色模式');
    expect(document.activeElement).toBe(light);

    // Space is explicitly handled (prevents page scroll) and selects the focused option.
    fireEvent.keyDown(light, { key: ' ' });
    expect(currentPreference()).toBe('light');
    expectPressed('浅色模式');
  });
});

describe('applyThemeToDocument', () => {
  it('writes data-theme, data-theme-preference, style.colorScheme and theme-color (creating the meta if missing)', () => {
    document.querySelector('meta[name="theme-color"]')?.remove();
    applyThemeToDocument('dark', 'system');

    expect(root().getAttribute('data-theme')).toBe('dark');
    expect(root().getAttribute('data-theme-preference')).toBe('system');
    expect(root().style.colorScheme).toBe('dark');
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    expect(meta).not.toBeNull();
    expect(meta?.getAttribute('name')).toBe('theme-color');
    expect(meta?.getAttribute('content')).toBe(THEME_META_COLORS.dark);

    applyThemeToDocument('light', 'light');
    expect(root().getAttribute('data-theme')).toBe('light');
    expect(root().getAttribute('data-theme-preference')).toBe('light');
    expect(root().style.colorScheme).toBe('light');
    expect(meta?.getAttribute('content')).toBe(THEME_META_COLORS.light);
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
  });
});
