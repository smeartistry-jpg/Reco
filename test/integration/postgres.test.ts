// Smoke test for the CI database (RECO-M0-02). It proves the integration job really has a
// Postgres 16 with PostGIS before RECO-M0-03 adds migrations and the per-test schema harness.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  // Fail loudly rather than skip: a skipped integration suite would look green.
  throw new Error('DATABASE_URL is not set. Integration tests need a Postgres 16 + PostGIS database.');
}

const client = new pg.Client({ connectionString: url });
await client.connect();
after(() => client.end());

test('integration database is Postgres 16', async () => {
  const { rows } = await client.query<{ v: string }>("SELECT current_setting('server_version_num') AS v");
  assert.equal(rows[0].v.slice(0, 2), '16');
});

test('PostGIS is available and measures real distances', async () => {
  await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
  // Ikeja to Victoria Island, Lagos: roughly 18 km as the crow flies.
  const { rows } = await client.query<{ km: number }>(
    `SELECT ST_Distance(
       ST_MakePoint(3.3515, 6.6018)::geography,
       ST_MakePoint(3.4219, 6.4281)::geography
     ) / 1000 AS km`,
  );
  assert.ok(rows[0].km > 15 && rows[0].km < 25, `got ${rows[0].km} km`);
});
