import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist/server',
  // Only dist/server is cleaned; dist/public is owned by Vite and preserved.
  clean: true,
  sourcemap: true,
  dts: false,
  splitting: false,
  tsconfig: 'tsconfig.server.json',
});
