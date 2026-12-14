// Transactional outbox (RECO-M0-08). Code that changes state also inserts the message describing
// it here, in the same transaction (writeOutbox in src/outbox.ts), so a rollback leaves no message
// and a commit always leaves one. apps/worker relays unsent rows to the pg-boss queue named by
// `topic` and sets sent_at; retries, backoff and dead letters then happen in pg-boss.
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const outbox = pgTable(
  'outbox',
  {
    /** Also the pg-boss job id, so relaying a row twice can only ever make one job. */
    id: uuid('id').primaryKey().defaultRandom(),
    /** The handler's queue, e.g. "offer.created". */
    topic: text('topic').notNull(),
    /** IDs only, never PII: it is copied into the job queue. */
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** When the worker handed it to the queue. Null = still waiting. */
    sentAt: timestamp('sent_at', { withTimezone: true }),
    /** Relay attempts. A row that can't be queued (e.g. no handler for its topic) backs off, and stops after 10. */
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
  },
  (t) => [
    index('outbox_unsent').on(t.createdAt).where(sql`${t.sentAt} is null`),
    check('outbox_topic_format', sql`${t.topic} ~ '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$'`),
    check('outbox_attempts_non_negative', sql`${t.attempts} >= 0`),
  ],
);
