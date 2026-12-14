// Startup checks for idempotent routes (RECO-M0-07). Behaviour against Postgres is in
// test/integration/idempotency.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appWithLogs } from './helpers.ts';

const handler = async () => ({});

test('an idempotent route must have a signed-in caller to scope keys to', async () => {
  const { app } = await appWithLogs();
  assert.throws(() => app.post('/x', { config: { auth: 'public', idempotent: true } }, handler), /needs a signed-in caller/);
});

test('only mutating methods can be idempotent', async () => {
  const { app } = await appWithLogs();
  assert.throws(() => app.get('/x', { config: { auth: 'authenticated', idempotent: true } }, handler), /not a POST, PUT, PATCH or DELETE/);
});

test('an idempotent route without the database fails at startup', async () => {
  const { app } = await appWithLogs();
  assert.throws(() => app.post('/x', { config: { auth: 'authenticated', idempotent: true } }, handler), /needs the database/);
});
