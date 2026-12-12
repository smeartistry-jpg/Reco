// Proves the lint rule behind "CI fails if a test is skipped with .only or .skip" (RECO-M0-02)
// actually catches each way node:test lets you focus or skip a test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ESLint } from 'eslint';

const root = join(import.meta.dirname, '..');
const eslint = new ESLint({ cwd: root });

async function ruleHits(code: string): Promise<number> {
  // The path decides which config applies; the file does not need to exist.
  const [result] = await eslint.lintText(code, { filePath: join(root, 'test/example.test.ts') });
  return result.messages.filter((m) => m.ruleId === 'no-restricted-syntax').length;
}

const header = "import { test, describe, it, suite } from 'node:test';\n";

const banned: Record<string, string> = {
  'test.only': "test.only('x', () => {});",
  'test.skip': "test.skip('x', () => {});",
  'test.todo': "test.todo('x');",
  'it.only': "it.only('x', () => {});",
  'describe.skip': "describe.skip('x', () => {});",
  'suite.only': "suite.only('x', () => {});",
  'nested t.test.only': "test('x', async (t) => { await t.test.only('y', () => {}); });",
  '{ skip: true } option': "test('x', { skip: true }, () => {});",
  "{ only: true } option": "describe('x', { only: true }, () => {});",
  'nested { todo } option': "test('x', async (t) => { await t.test('y', { todo: 'later' }, () => {}); });",
  't.skip() inside a test': "test('x', (t) => { t.skip(); });",
  't.todo() inside a test': "test('x', (t) => { t.todo(); });",
};

for (const [name, code] of Object.entries(banned)) {
  test(`lint fails CI on ${name}`, async () => {
    assert.ok((await ruleHits(header + code)) > 0, `expected a lint error for: ${code}`);
  });
}

test('lint allows ordinary tests, suites and subtests', async () => {
  const code =
    header +
    "describe('a', () => { it('b', () => {}); });\n" +
    "suite('c', () => {});\n" +
    "test('d', { timeout: 1000 }, async (t) => { await t.test('e', () => {}); });\n";
  assert.equal(await ruleHits(code), 0);
});
