import js from '@eslint/js';
import checkFile from 'eslint-plugin-check-file';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

const noNext = {
  group: ['next', 'next/*'],
  message: 'src/server must not depend on Next.js. Keep framework code in src/app.',
};
const noMysql = {
  group: ['mysql2', 'mysql2/*'],
  message: 'Only src/server/db and src/server/repositories may use mysql2. Put SQL in a repository.',
};
const noPool = {
  group: ['**/db/pool', '@/server/db/*'],
  message: 'Domain code must not use the DB. Go through a repository passed into the constructor.',
};

export default defineConfig(
  { ignores: ['.next/**', 'node_modules/**', 'next-env.d.ts', 'public/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  // Rules from docs/CLASS-ARCHITECTURE.md §1. Later blocks override earlier ones for matching files.
  // 1. Nothing under src/server imports Next.js, and SQL/mysql2 stays in db/ + repositories/.
  {
    files: ['src/server/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [noNext, noMysql] }] },
  },
  {
    files: ['src/server/db/**/*.ts', 'src/server/repositories/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [noNext] }] },
  },
  // 2. Domain code never touches the database, not even through the pool.
  {
    files: ['src/server/domain/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [noNext, noMysql, noPool] }] },
  },
  // 3. File and folder names are kebab-case (Windows is case-insensitive, so mixed case collides).
  //    Class names inside the files stay PascalCase. Next's [id] folders are allowed.
  {
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.ts'],
    plugins: { 'check-file': checkFile },
    rules: {
      'check-file/filename-naming-convention': [
        'error',
        { '**/*.{ts,tsx}': 'KEBAB_CASE' },
        { ignoreMiddleExtensions: true }, // verify.route.test.ts, *.test.ts
      ],
      'check-file/folder-naming-convention': ['error', { 'src/**/': 'NEXT_JS_APP_ROUTER_CASE', 'tests/**/': 'KEBAB_CASE' }],
    },
  },
);
