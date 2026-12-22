// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SYSTEM_THEME_QUERY, THEME_META_COLORS, THEME_STORAGE_KEY } from '@client/lib/theme';

const bootPath = fileURLToPath(new URL('../../src/client/public/theme-boot.js', import.meta.url));
const indexPath = fileURLToPath(new URL('../../src/client/index.html', import.meta.url));
const bootCode = readFileSync(bootPath, 'utf8');
const indexHtml = readFileSync(indexPath, 'utf8');

interface BootOptions {
  stored?: string | null;
  storageThrows?: boolean;
  matches?: boolean;
  noMatchMedia?: boolean;
  matchMediaThrows?: boolean;
  metaExists?: boolean;
}

interface BootResult {
  attrs: Record<string, string>;
  style: Record<string, string>;
  metaAttrs: Record<string, string>;
  queries: string[];
  createdTags: string[];
  appended: unknown[];
}

function runBoot(options: BootOptions = {}): BootResult {
  const attrs: Record<string, string> = {};
  const style: Record<string, string> = {};
  const metaAttrs: Record<string, string> = {};
  const createdTags: string[] = [];
  const appended: unknown[] = [];
  const queries: string[] = [];
  const meta = {
    setAttribute(name: string, value: string) {
      metaAttrs[name] = value;
    },
    getAttribute(name: string) {
      return metaAttrs[name] ?? null;
    },
  };
  const document = {
    documentElement: {
      setAttribute(name: string, value: string) {
        attrs[name] = value;
      },
      style,
    },
    querySelector(selector: string) {
      if (selector !== 'meta[name="theme-color"]') {
        return null;
      }
      return options.metaExists === false ? null : meta;
    },
    createElement(tag: string) {
      createdTags.push(tag);
      return meta;
    },
    head: {
      appendChild(node: unknown) {
        appended.push(node);
      },
    },
  };
  const windowObject: Record<string, unknown> = {
    localStorage: {
      getItem(key: string) {
        if (options.storageThrows) {
          throw new Error('storage blocked');
        }
        return key === THEME_STORAGE_KEY ? (options.stored ?? null) : null;
      },
      setItem() {
        if (options.storageThrows) {
          throw new Error('storage blocked');
        }
      },
    },
  };
  if (!options.noMatchMedia) {
    windowObject.matchMedia = (query: string) => {
      queries.push(query);
      if (options.matchMediaThrows) {
        throw new Error('matchMedia blocked');
      }
      return { matches: options.matches ?? false };
    };
  }

  new Script(bootCode, { filename: 'theme-boot.js' }).runInNewContext({
    window: windowObject,
    document,
  });
  return { attrs, style, metaAttrs, queries, createdTags, appended };
}

describe('public/theme-boot.js — first-paint theme resolution', () => {
  it('defaults to system: OS light → light attributes + light theme-color', () => {
    const result = runBoot({ matches: false });
    expect(result.attrs).toEqual({ 'data-theme': 'light', 'data-theme-preference': 'system' });
    expect(result.style.colorScheme).toBe('light');
    expect(result.metaAttrs.content).toBe(THEME_META_COLORS.light);
    expect(result.queries).toEqual([SYSTEM_THEME_QUERY]);
  });

  it('defaults to system: OS dark → dark attributes + dark theme-color before paint', () => {
    const result = runBoot({ matches: true });
    expect(result.attrs).toEqual({ 'data-theme': 'dark', 'data-theme-preference': 'system' });
    expect(result.style.colorScheme).toBe('dark');
    expect(result.metaAttrs.content).toBe(THEME_META_COLORS.dark);
    expect(result.queries).toEqual([SYSTEM_THEME_QUERY]);
  });

  it('honours an explicit stored dark/light preference regardless of the OS', () => {
    expect(runBoot({ stored: 'dark', matches: false }).attrs).toEqual({
      'data-theme': 'dark',
      'data-theme-preference': 'dark',
    });
    expect(runBoot({ stored: 'light', matches: true }).attrs).toEqual({
      'data-theme': 'light',
      'data-theme-preference': 'light',
    });
  });

  it('honours explicit stored system by consulting the OS', () => {
    expect(runBoot({ stored: 'system', matches: true }).attrs['data-theme']).toBe('dark');
    expect(runBoot({ stored: 'system', matches: false }).attrs['data-theme']).toBe('light');
  });

  it('falls back to system for invalid or missing stored values', () => {
    expect(runBoot({ stored: 'neon', matches: true }).attrs).toEqual({
      'data-theme': 'dark',
      'data-theme-preference': 'system',
    });
    expect(runBoot({ stored: null, matches: false }).attrs).toEqual({
      'data-theme': 'light',
      'data-theme-preference': 'system',
    });
  });

  it('survives blocked localStorage / missing matchMedia / throwing matchMedia', () => {
    expect(runBoot({ storageThrows: true, matches: true }).attrs).toEqual({
      'data-theme': 'dark',
      'data-theme-preference': 'system',
    });
    expect(runBoot({ noMatchMedia: true }).attrs).toEqual({
      'data-theme': 'light',
      'data-theme-preference': 'system',
    });
    expect(runBoot({ noMatchMedia: true, stored: 'dark' }).attrs['data-theme']).toBe('dark');
    expect(runBoot({ matchMediaThrows: true }).attrs).toEqual({
      'data-theme': 'light',
      'data-theme-preference': 'system',
    });
  });

  it('creates the theme-color meta tag when it is missing', () => {
    const result = runBoot({ metaExists: false, matches: true });
    expect(result.createdTags).toEqual(['meta']);
    expect(result.appended).toHaveLength(1);
    expect(result.metaAttrs).toEqual({ name: 'theme-color', content: THEME_META_COLORS.dark });
    expect(result.attrs['data-theme']).toBe('dark');
  });
});

describe('theme boot wiring in index.html', () => {
  it('loads ./theme-boot.js synchronously in <head> before the main module and keeps a light default', () => {
    // Relative public path (base-aware): the same build is served at `/` and
    // behind the gateway at `/devdock/` via a server-injected <base>.
    expect(indexHtml).toContain('<script src="./theme-boot.js"></script>');
    const bootIndex = indexHtml.indexOf('src="./theme-boot.js"');
    const mainIndex = indexHtml.indexOf('src="/main.tsx"');
    expect(bootIndex).toBeGreaterThan(-1);
    expect(mainIndex).toBeGreaterThan(bootIndex);
    // The boot script lives inside <head>, before the body/main module.
    expect(bootIndex).toBeLessThan(indexHtml.indexOf('</head>'));
    expect(indexHtml).toContain('name="theme-color"');
    // No hard-coded data-theme on <html>: CSS defaults to light without JS, and the
    // boot script sets the resolved attribute before first paint when JS runs.
    expect(indexHtml).not.toMatch(/<html[^>]*data-theme=/);
    expect(bootCode).not.toContain('type="module"');
  });

  it('keeps the boot script in sync with theme.ts constants and introduces no external requests', () => {
    expect(bootCode).toContain(`'${THEME_STORAGE_KEY}'`);
    expect(bootCode).toContain(THEME_META_COLORS.light);
    expect(bootCode).toContain(THEME_META_COLORS.dark);
    expect(bootCode).toContain('data-theme-preference');
    expect(bootCode).toContain(SYSTEM_THEME_QUERY);
    expect(bootCode).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|https?:\/\//);
    expect(indexHtml).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i);
  });
});
