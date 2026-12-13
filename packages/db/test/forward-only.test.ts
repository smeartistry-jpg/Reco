import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertForwardOnly } from '../src/migrate.ts';

const files = [
  { when: 100, hash: 'a' },
  { when: 200, hash: 'b' },
];

test('pending migrations newer than every applied one are allowed', () => {
  assert.doesNotThrow(() => assertForwardOnly(files, []));
  assert.doesNotThrow(() => assertForwardOnly(files, [{ created_at: '100', hash: 'a' }]));
});

test('editing a migration after it was applied is refused', () => {
  assert.throws(() => assertForwardOnly(files, [{ created_at: '100', hash: 'edited' }]), /edited after it was applied/);
});

test('deleting an applied migration is refused', () => {
  assert.throws(() => assertForwardOnly(files, [{ created_at: '50', hash: 'x' }]), /missing from the folder/);
});

test('a new migration dated before an applied one is refused instead of silently skipped', () => {
  assert.throws(() => assertForwardOnly(files, [{ created_at: '200', hash: 'b' }]), /older than one already applied/);
});
