import { test } from 'node:test';
import assert from 'node:assert/strict';
import { environmentBanner } from '../app/environment.ts';

test('staging shows a banner on every page, so nobody mistakes it for the real thing', () => {
  assert.match(environmentBanner('staging')!, /^STAGING: /);
});

test('production and local development show no banner', () => {
  assert.equal(environmentBanner('production'), null);
  assert.equal(environmentBanner('development'), null);
  assert.equal(environmentBanner(undefined), null);
});
