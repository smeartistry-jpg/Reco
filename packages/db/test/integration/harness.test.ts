import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createTestDatabase, adminUrl } from '../../src/testing.ts';

test('each test database is migrated and isolated: a table made in one is invisible in another', async (t) => {
  const [a, b] = await Promise.all([createTestDatabase(), createTestDatabase()]);
  t.after(() => Promise.all([a.drop(), b.drop()]));

  await a.pool.query('CREATE TABLE only_in_a (id int)');
  await assert.rejects(b.pool.query('SELECT * FROM only_in_a'), /does not exist/);
  for (const db of [a, b]) {
    const { rows } = await db.pool.query("SELECT extname FROM pg_extension WHERE extname IN ('postgis','pgcrypto')");
    assert.equal(rows.length, 2);
  }
});

test('many test databases can be created in parallel', async (t) => {
  const dbs = await Promise.all(Array.from({ length: 5 }, () => createTestDatabase()));
  t.after(() => Promise.all(dbs.map((d) => d.drop())));
  assert.equal(new Set(dbs.map((d) => d.url)).size, 5);
});

test('drop() deletes the test database', async () => {
  const db = await createTestDatabase();
  const name = new URL(db.url).pathname.slice(1);
  await db.drop();
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  await admin.end();
  assert.equal(rowCount, 0);
});
