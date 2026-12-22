import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  dts: false,
  splitting: false,
  // Workspace packages are consumed from source and must be inlined into the
  // server bundle. Third-party runtime dependencies stay external and are
  // declared in this package's dependencies (pnpm's strict node_modules).
  noExternal: [/^@devdock\//],
});
