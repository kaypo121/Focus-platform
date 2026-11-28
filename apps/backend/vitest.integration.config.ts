import { defineConfig } from 'vitest/config';

/**
 * Integration tests: exercise the Nest app and/or a real PostgreSQL database.
 * These require DATABASE_URL (docker compose up) and are opt-in in CI via the
 * `test:integration` script. They are skipped automatically when no database is
 * reachable so local unit runs stay fast.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.integration.ts'],
    exclude: ['node_modules', 'dist'],
    environment: 'node',
    globals: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Integration tests run serially to avoid cross-test DB contention.
    fileParallelism: false,
  },
});