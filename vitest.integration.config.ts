import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Integration tests: run against the docker-compose MySQL (npm run test:integration).
// DATABASE_URL comes from the environment, or from .env when it isn't set there.
if (!process.env.DATABASE_URL) process.loadEnvFile();

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    env: { LOG_LEVEL: 'silent', PUBLIC_BASE_URL: 'https://verify.example.test' },
  },
});
