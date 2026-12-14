// Idempotency keys (RECO-M0-07). apps/api/src/idempotency.ts claims a row, runs the route's
// side effect and stores the response all in one transaction, so other callers only ever see
// a finished row: a retry gets the stored response, and a concurrent duplicate waits for it.
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    /** Who sent the key, e.g. "user:<uuid>". Text, not a users FK, so webhooks and the system can use keys too. */
    actor: text('actor').notNull(),
    key: text('key').notNull(),
    /** "POST /route/:pattern", for logs and support. The request hash already covers it. */
    route: text('route').notNull(),
    /** sha256 of the canonical method, route, path parameters and body. */
    requestHash: text('request_hash').notNull(),
    /** in_progress only inside the claiming transaction; committed rows are always completed. */
    status: text('status', { enum: ['in_progress', 'completed'] }).notNull(),
    responseStatus: integer('response_status'),
    responseContentType: text('response_content_type'),
    /** The exact bytes first sent, so a replay is identical. */
    responseBody: text('response_body'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.actor, t.key] }),
    index('idempotency_keys_expires_at').on(t.expiresAt),
    check('idempotency_keys_status_valid', sql`${t.status} in ('in_progress', 'completed')`),
    check('idempotency_keys_key_length', sql`length(${t.key}) between 1 and 255`),
    check('idempotency_keys_live_24h', sql`${t.expiresAt} >= ${t.createdAt} + interval '24 hours'`),
    check(
      'idempotency_keys_completed_has_response',
      sql`${t.status} = 'in_progress' or (${t.responseStatus} is not null and ${t.responseBody} is not null)`,
    ),
  ],
);
