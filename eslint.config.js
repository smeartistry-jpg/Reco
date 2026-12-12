// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * packages/domain must stay pure: it may import only its own files (relative paths).
 * Anything else — apps/*, other workspaces, database or HTTP libraries, Node built-ins —
 * is a lint error. Tests and examples may use node:test, node:assert and node:fs.
 */
const domainBoundary = {
  files: ['packages/domain/src/**/*.ts'],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            regex: '(^|/)(apps|packages|node_modules)/|^(\\.\\./){3,}',
            message: 'packages/domain must not reach outside its own src folder (see AGENTS.md).',
          },
          {
            regex: '^(?!\\.{1,2}/)',
            message:
              'packages/domain imports only its own files. No apps/*, database, HTTP, Node built-ins or npm packages (see AGENTS.md).',
          },
        ],
      },
    ],
  },
};

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/.next/**', '**/.expo/**', '**/dist/**', '**/next-env.d.ts'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly' },
    },
  },
  domainBoundary,
);
