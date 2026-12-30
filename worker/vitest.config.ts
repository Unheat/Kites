import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Keep worker tests independent of the extension's CRX/Vite plugins and DOM setup.
export default defineConfig({
  resolve: {
    // The real runtime supplies this module; Node needs a minimal DurableObject base so the
    // orchestrator can be exercised with an in-memory SQL store.
    alias: {
      'cloudflare:workers': fileURLToPath(
        new URL('./test/helpers/cloudflareWorkers.ts', import.meta.url)
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'test/workerd/**'],
    clearMocks: true,
    restoreMocks: true,
  },
});
