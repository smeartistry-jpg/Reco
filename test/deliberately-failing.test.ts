// DO NOT MERGE. Demo for RECO-M0-02: a red test must block merge to main.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('deliberately failing test (RECO-M0-02 demo)', () => {
  assert.equal(1 + 1, 3);
});
