/*
 * sciwork theme boot script — loaded synchronously in <head> BEFORE styles and
 * the main bundle so the first paint already uses the resolved theme.
 *
 * Mirrors src/lib/theme.ts:
 *   localStorage key : sciwork.theme  ('light' | 'dark' | 'system', default system)
 *   data-theme       : resolved 'light' | 'dark' (always set when JS runs)
 *   data-theme-preference : raw 'light' | 'dark' | 'system'
 *   <meta name="theme-color"> : light #fafafa / dark #282c34 (Atom One)
 *
 * No inline script, no external requests. Any storage/matchMedia error falls
 * back to light so the page never breaks; without JS, the CSS default is light.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'sciwork.theme';
  var META_COLORS = { light: '#fafafa', dark: '#282c34' };
  var root = document.documentElement;
  var preference = 'system';

  try {
    var stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') {
      preference = stored;
    }
  } catch (error) {
    /* storage unavailable / blocked — keep the system default */
  }

  var systemPrefersDark = false;
  try {
    if (typeof window.matchMedia === 'function') {
      var media = window.matchMedia('(prefers-color-scheme: dark)');
      systemPrefersDark = !!(media && media.matches);
    }
  } catch (error) {
    systemPrefersDark = false;
  }

  var resolved = preference === 'system' ? (systemPrefersDark ? 'dark' : 'light') : preference;
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-preference', preference);
  root.style.colorScheme = resolved;

  try {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      (document.head || root).appendChild(meta);
    }
    meta.setAttribute('content', META_COLORS[resolved]);
  } catch (error) {
    /* meta tag is a progressive enhancement only */
  }
})();
