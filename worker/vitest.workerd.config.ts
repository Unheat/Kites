import { defineConfig } from 'vitest/config';

// Runs the worker inside workerd (via Miniflare) with real SQLite-backed Durable Objects.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/workerd/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
