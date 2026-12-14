// Outbox writes (RECO-M0-08) against a real Postgres.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeOutbox } from '../../src/outbox.ts';
import { createTestDatabase } from '../../src/testing.ts';

test('an outbox message exists only if the transaction that wrote it commits', async (t) => {
  const db = await createTestDatabase();
  t.after(() => db.drop());
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await writeOutbox(client, 'job.posted', { jobId: 'rolled-back' });
    await client.query('ROLLBACK');

    await client.query('BEGIN');
    const id = await writeOutbox(client, 'job.posted', { jobId: 'committed' });
    await client.query('COMMIT');

    const { rows } = await db.pool.query('SELECT id, topic, payload, sent_at, attempts FROM outbox');
    assert.deepEqual(rows, [{ id, topic: 'job.posted', payload: { jobId: 'committed' }, sent_at: null, attempts: 0 }]);
  } finally {
    client.release();
  }
});

test('the database refuses an outbox topic that is not "entity.event"', async (t) => {
  const db = await createTestDatabase();
  t.after(() => db.drop());
  await assert.rejects(db.pool.query(`INSERT INTO outbox (topic, payload) VALUES ('Job Posted', '{}')`), /outbox_topic_format/);
  const client = await db.pool.connect();
  try {
    await assert.rejects(writeOutbox(client, 'posted', {}), /must look like "entity.event"/);
  } finally {
    client.release();
  }
});
