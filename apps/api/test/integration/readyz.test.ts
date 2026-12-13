// /readyz against a real Postgres (CI's service container, or compose.yaml locally).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closePool, createPool } from '@reco/db';
import { appWithLogs } from '../helpers.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set: integration tests need a real Postgres.');

test('/readyz returns 200 when the database answers', async (t) => {
  const pool = createPool({ connectionString: url, statementTimeoutMs: 2_000 });
  t.after(() => closePool(pool));
  const { app } = await appWithLogs(pool);
  const res = await app.inject('/readyz');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { status: 'ready' });
});

test('/readyz returns 503 problem+json when the database is down, and liveness stays 200', async (t) => {
  // Same server, a port nothing listens on: the connection is refused, as when Postgres is down.
  const down = new URL(url);
  down.port = '1';
  const pool = createPool({ connectionString: down.toString(), statementTimeoutMs: 2_000, onIdleError: () => {} });
  t.after(() => closePool(pool));
  const { app, logs } = await appWithLogs(pool);

  const res = await app.inject('/readyz');
  assert.equal(res.statusCode, 503);
  assert.match(res.headers['content-type'] as string, /^application\/problem\+json/);
  assert.equal(res.json().title, 'Service Unavailable');
  assert.equal(res.body.includes(down.password), false);
  assert.ok(logs().some((l) => l.msg === 'readiness check failed'));

  assert.equal((await app.inject('/healthz')).statusCode, 200);
});

test('/readyz returns 503 when the database hangs instead of refusing', async (t) => {
  const pool = createPool({ connectionString: url, statementTimeoutMs: 5_000 });
  t.after(() => closePool(pool));
  const hanging = { query: () => pool.query('select pg_sleep(1)') };
  const { app } = await appWithLogs(hanging, { readyTimeoutMs: 100 });
  const res = await app.inject('/readyz');
  assert.equal(res.statusCode, 503);
});
