// What the worker runs. Outbox topic handlers are added here as features need them
// (e.g. offer.created in RECO-M2-05); scheduled jobs run on a cron, and pg-boss makes sure
// only one worker sends each occurrence.
import { jsonLog, type OutboxHandler, type ScheduledJob } from './worker.ts';

export const handlers: Record<string, OutboxHandler> = {};

export const scheduled: ScheduledJob[] = [
  {
    // Proves the worker is alive: one log line a minute. Safe to run twice.
    name: 'worker.heartbeat',
    cron: '* * * * *',
    run: async () => jsonLog({ level: 'info', msg: 'heartbeat' }),
  },
  {
    // Idempotency keys (RECO-M0-07) are kept 24 hours; after that they are only clutter.
    name: 'idempotency.purge',
    cron: '17 * * * *',
    run: async ({ tx }) => {
      const { rows } = await tx.executeSql("WITH d AS (DELETE FROM idempotency_keys WHERE expires_at < now() RETURNING 1) SELECT count(*)::int AS n FROM d");
      jsonLog({ level: 'info', msg: 'expired idempotency keys purged', count: rows[0].n });
    },
  },
];
