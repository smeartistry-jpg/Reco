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

/**
 * A forgotten `.only` silently turns off every other test, and `.skip` / `.todo` hide a test
 * while the suite stays green. Both are lint errors in test files, so CI fails on them.
 * Covers node:test's `test.only(...)`, `describe.skip(...)`, `t.test.only(...)`,
 * `test('x', { skip: true }, ...)` and `t.skip()` / `t.todo()` inside a test.
 */
const TEST_FN = '/^(test|it|describe|suite)$/';
const BANNED = '/^(only|skip|todo)$/';
const noFocusedOrSkippedTests = {
  files: ['**/test/**/*.{ts,tsx}', '**/*.test.{ts,tsx}'],
  rules: {
    'no-restricted-syntax': [
      'error',
      {
        selector: `MemberExpression[property.name=${BANNED}]:matches([object.name=${TEST_FN}], [object.property.name=${TEST_FN}])`,
        message: 'Remove .only/.skip/.todo: CI must run every test (RECO-M0-02).',
      },
      {
        selector: `CallExpression:matches([callee.name=${TEST_FN}], [callee.property.name=${TEST_FN}]) > ObjectExpression > Property[key.name=${BANNED}]`,
        message: 'Remove the only/skip/todo option: CI must run every test (RECO-M0-02).',
      },
      {
        selector: `CallExpression[callee.object.name=/^(t|ctx|context)$/][callee.property.name=/^(skip|todo)$/]`,
        message: 'Remove t.skip()/t.todo(): CI must run every test (RECO-M0-02).',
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
  noFocusedOrSkippedTests,
);
