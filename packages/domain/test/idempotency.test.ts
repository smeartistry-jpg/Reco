// Idempotency rules shared by the API and the clients (RECO-M0-07).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, decideIdempotentRequest, idempotentAction, isValidIdempotencyKey, keepIdempotencyKey, IDEMPOTENCY_KEY_TTL_MS } from '../src/index.ts';

test('keys live at least 24 hours', () => {
  assert.ok(IDEMPOTENCY_KEY_TTL_MS >= 24 * 60 * 60 * 1000);
});

test('a key is 1 to 255 visible ASCII characters', () => {
  assert.ok(isValidIdempotencyKey('5f0c6c1e-3c1d-4a8b-9a51-0d6f3e2b7c11'));
  assert.ok(isValidIdempotencyKey('x'.repeat(255)));
  for (const bad of ['', ' ', 'has space', 'x'.repeat(256), 'naïve', undefined, 42, ['a']]) assert.equal(isValidIdempotencyKey(bad), false, String(bad));
});

test('the same body with its keys in another order hashes the same; any value change does not', () => {
  assert.equal(canonicalJson({ b: 2, a: { d: [1, { y: 1, x: 2 }], c: null } }), canonicalJson({ a: { c: null, d: [1, { x: 2, y: 1 }] }, b: 2 }));
  assert.equal(canonicalJson({ a: 1, skip: undefined }), '{"a":1}');
  assert.notEqual(canonicalJson({ amount: 100 }), canonicalJson({ amount: '100' }));
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
});

test('a stored key replays for the same request, refuses a different one, and runs when absent', () => {
  assert.equal(decideIdempotentRequest(null, 'h1'), 'run');
  assert.equal(decideIdempotentRequest({ requestHash: 'h1' }, 'h1'), 'replay');
  assert.equal(decideIdempotentRequest({ requestHash: 'h1' }, 'h2'), 'mismatch');
});

test('a client keeps its key while the outcome is unknown, and drops it after a definite answer', () => {
  for (const s of ['network_error', 409, 429, 500, 503] as const) assert.equal(keepIdempotencyKey(s), true, String(s));
  for (const s of [200, 201, 400, 401, 403, 404, 422]) assert.equal(keepIdempotencyKey(s), false, String(s));
});

test('one user action reuses one key across retries; the next action gets a new key', () => {
  let n = 0;
  const action = idempotentAction(() => `k${++n}`);
  assert.equal(action.key(), 'k1');
  action.settle('network_error');
  assert.equal(action.key(), 'k1');
  action.settle(503);
  assert.equal(action.key(), 'k1');
  action.settle(201);
  assert.equal(action.key(), 'k2');
});
