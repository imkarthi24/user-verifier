import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Integration tests: run against the docker-compose MySQL (npm run test:integration).
// DATABASE_URL comes from the environment / .env.
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
