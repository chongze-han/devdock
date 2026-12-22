import react from '@vitejs/plugin-react';
import { loadEnv, type UserConfig } from 'vite';
import type { InlineConfig } from 'vitest';

/**
 * Vite 6 config with Vitest test options.
 *
 * Vitest is resolved against its own Vite copy in this pnpm workspace, so
 * `defineConfig` from `vitest/config` would type-check plugin options against a
 * different Vite major. Exporting a plain function typed with Vite 6's
 * `UserConfig` (and Vitest's `InlineConfig` for `test`) keeps both tools happy
 * without casts: Vite consumes the same object at build/dev time and Vitest
 * reads `test` when running specs.
 */
interface DevdockWebConfig extends UserConfig {
  test: InlineConfig;
}

export default ({ mode }: { mode: string }): DevdockWebConfig => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3001';

  return {
    // Relative asset URLs so the same build works at `/` and under a runtime
    // base such as `/devdock/` (injected as `<base href="...">` by the server).
    base: './',
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
        },
      },
    },
    preview: {
      port: 4173,
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2022',
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./tests/setup.ts'],
      include: ['tests/**/*.test.{ts,tsx}'],
      css: false,
      clearMocks: true,
      restoreMocks: true,
      testTimeout: 20_000,
      hookTimeout: 30_000,
    },
  };
};
