import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPool, closePool } from '../../src/pool.ts';
import { createTestDatabase } from '../../src/testing.ts';

test('a query running longer than the statement timeout is cancelled by Postgres', async (t) => {
  const db = await createTestDatabase();
  const pool = createPool({ connectionString: db.url, statementTimeoutMs: 200 });
  t.after(async () => {
    await pool.end();
    await db.drop();
  });
  await assert.rejects(pool.query('SELECT pg_sleep(2)'), { code: '57014' }); // query_canceled
  assert.equal((await pool.query('SELECT 1 AS ok')).rows[0].ok, 1); // the pool still works afterwards
});

test('graceful shutdown lets an in-flight query finish, then refuses new ones', async (t) => {
  const db = await createTestDatabase();
  t.after(() => db.drop());
  const pool = createPool({ connectionString: db.url, statementTimeoutMs: 5_000 });

  const inFlight = pool.query("SELECT pg_sleep(0.3), 'finished' AS status");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await closePool(pool), 'drained');
  assert.equal((await inFlight).rows[0].status, 'finished');
  await assert.rejects(pool.query('SELECT 1'), /after calling end/);
});

test('graceful shutdown gives up after its timeout if a connection is never released', async (t) => {
  const db = await createTestDatabase();
  t.after(() => db.drop());
  const pool = createPool({ connectionString: db.url, statementTimeoutMs: 5_000 });
  const stuck = await pool.connect();

  assert.equal(await closePool(pool, 100), 'timed_out');
  stuck.release();
});
