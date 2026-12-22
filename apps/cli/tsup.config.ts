import { defineConfig } from 'tsup';

/**
 * The CLI bundles the workspace packages (`@devdock/core`, `@devdock/shared`)
 * so the published entry only needs its declared third-party dependencies.
 * Third-party packages stay external and must be listed in
 * `apps/cli/package.json` (pnpm's strict node_modules layout).
 */
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // Command modules are imported dynamically in program.ts; splitting keeps
  // each command (and its heavy deps: SQLite, Markdown, indexing) in its own
  // chunk so `--help`, `routes` (API-first), `serve`, etc. stay fast to start.
  splitting: true,
  shims: false,
  dts: false,
  noExternal: [/^@devdock\//],
  banner: {
    js: '#!/usr/bin/env node',
  },
});
