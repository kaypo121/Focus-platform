import { defineConfig } from 'vitest/config';

/**
 * Browser end-to-end tests (e2e/*.e2e.ts). They start the real backend and a real
 * Chromium, so they are not part of `pnpm test:unit`. See e2e/harness.ts.
 */
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    environment: 'node',
    testTimeout: 150_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
