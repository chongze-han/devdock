import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Startup tests spawn real tsx/node processes; under load they can take a
    // while. Individual slow tests override this with an even larger budget.
    testTimeout: 120_000,
    hookTimeout: 60_000,
    restoreMocks: true,
    // Every test file owns its own real sockets/temp dirs; running files in
    // isolated forks keeps native SQLite handles and timers from leaking
    // across suites.
    pool: 'forks',
  },
});
