import { defineConfig } from 'vitest/config';

/**
 * Unit tests: pure logic, no database or network. Fast and deterministic.
 * Integration tests (*.integration.ts) are excluded here and run separately.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.integration.ts', 'node_modules', 'dist'],
    environment: 'node',
    globals: false,
    testTimeout: 20_000,
  },
});