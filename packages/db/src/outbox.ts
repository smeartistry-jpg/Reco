// Writes an outbox message (RECO-M0-08). Takes a client, not a pool, because the message must be
// inserted in the same transaction as the state change it describes: call it between BEGIN and
// COMMIT on the client that makes the change. A rollback then discards both.
import type pg from 'pg';

export const OUTBOX_TOPIC = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export async function writeOutbox(client: pg.PoolClient | pg.Client, topic: string, payload: object): Promise<string> {
  if (!OUTBOX_TOPIC.test(topic)) throw new Error(`Outbox topic "${topic}" must look like "entity.event".`);
  const { rows } = await client.query<{ id: string }>('INSERT INTO outbox (topic, payload) VALUES ($1, $2) RETURNING id', [topic, payload]);
  return rows[0]!.id;
}
