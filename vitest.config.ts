import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Unit tests: fast, no database. Integration tests (real MySQL) use vitest.integration.config.ts.
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    exclude: ['tests/integration/**', 'node_modules/**'],
    env: {
      DATABASE_URL: 'mysql://unit-tests-do-not-connect@127.0.0.1:1/none',
      PUBLIC_BASE_URL: 'https://verify.example.test',
      LOG_LEVEL: 'silent',
    },
  },
});
