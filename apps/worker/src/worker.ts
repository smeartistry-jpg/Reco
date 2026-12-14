// The Reco background worker (RECO-M0-08).
//
// Outbox relay: every `relayIntervalMs` it locks a batch of unsent outbox rows (SKIP LOCKED, so
// two workers never take the same row), queues each as a pg-boss job whose id is the outbox id,
// and sets sent_at, all in one transaction: a row is queued exactly once or not at all.
//
// Handlers: one pg-boss queue per topic. A handler runs inside a transaction that also marks the
// job complete, so its database writes and "done" commit together. A throw rolls both back and
// pg-boss retries with exponential backoff; after `retryLimit` retries the job is failed and
// copied to the `<topic>.dead` queue. Each job is claimed on its own, so a failing one never
// holds up others.
import { PgBoss, type Db as IDatabase, type Job } from 'pg-boss';
import { closePool, createPool } from '@reco/db';

export interface OutboxMessage {
  outboxId: string;
  topic: string;
  /** What the producer wrote: IDs only. */
  payload: unknown;
}

export interface HandlerContext {
  /** The job's transaction. Writes here commit only if the handler returns. */
  tx: IDatabase;
  /** 0 on the first try, then 1, 2, ... */
  retryCount: number;
}

/**
 * Must be idempotent: a crash after an external call but before the commit runs it again. Use
 * `outboxId` as the idempotency key for anything outside the database.
 */
export type OutboxHandler = (message: OutboxMessage, ctx: HandlerContext) => Promise<void>;

export interface ScheduledJob {
  name: string;
  cron: string;
  run: (ctx: HandlerContext) => Promise<void>;
}

export interface WorkerOptions {
  connectionString: string;
  handlers: Record<string, OutboxHandler>;
  scheduled?: ScheduledJob[];
  retryLimit?: number;
  /** Seconds before the first retry; each later retry roughly doubles it. */
  retryDelaySeconds?: number;
  retryDelayMaxSeconds?: number;
  relayIntervalMs?: number;
  pollingIntervalSeconds?: number;
  /** How long stop() waits for running handlers before giving up on them. */
  shutdownTimeoutMs?: number;
  log?: (entry: Record<string, unknown>) => void;
  /** Gets errors a human must look at (dead letters, queue errors); index.ts sends them to Sentry. */
  reportError?: (err: Error, context: Record<string, unknown>) => void;
}

export interface Worker {
  boss: PgBoss;
  /** Runs one relay pass now and returns how many rows it queued. */
  relayOnce(): Promise<number>;
  /** Stops taking work, waits for running handlers to finish, then closes connections. */
  stop(): Promise<void>;
}

const RELAY_BATCH = 100;
const RELAY_MAX_ATTEMPTS = 10;

export const deadLetterQueue = (topic: string) => `${topic}.dead`;

export const jsonLog = (entry: Record<string, unknown>) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), service: 'worker', ...entry }));

export async function startWorker(opts: WorkerOptions): Promise<Worker> {
  const log = opts.log ?? jsonLog;
  const retry = {
    retryLimit: opts.retryLimit ?? 5,
    retryDelay: opts.retryDelaySeconds ?? 5,
    retryDelayMax: opts.retryDelayMaxSeconds ?? 600,
    retryBackoff: true,
  };
  const pollingIntervalSeconds = opts.pollingIntervalSeconds ?? 1;
  const pool = createPool({ connectionString: opts.connectionString, statementTimeoutMs: 5_000, max: 2, applicationName: 'reco-worker-relay' });
  const boss = new PgBoss({ connectionString: opts.connectionString, application_name: 'reco-worker', max: 5 });
  boss.on('error', (err) => {
    log({ level: 'error', msg: 'queue error', error: err.message });
    opts.reportError?.(err, { msg: 'queue error' });
  });
  await boss.start(); // installs or upgrades the pgboss schema on first run

  for (const [topic, handler] of Object.entries(opts.handlers)) {
    await boss.createQueue(deadLetterQueue(topic));
    await boss.createQueue(topic, { ...retry, deadLetter: deadLetterQueue(topic) });
    await boss.work(topic, { transactional: true, pollingIntervalSeconds }, async (jobs, tx) => {
      const job = jobs[0] as Job<OutboxMessage>;
      const fields = { topic, jobId: job.id, outboxId: job.data.outboxId, retryCount: job.retryCount };
      try {
        await handler(job.data, { tx, retryCount: job.retryCount });
        log({ level: 'info', msg: 'job completed', ...fields });
      } catch (err) {
        const deadLettered = job.retryCount >= retry.retryLimit;
        log({ level: deadLettered ? 'error' : 'warn', msg: deadLettered ? 'job dead-lettered' : 'job failed, will retry', ...fields, error: (err as Error).message });
        if (deadLettered) opts.reportError?.(err as Error, { msg: 'job dead-lettered', ...fields });
        throw err;
      }
    });
  }

  for (const job of opts.scheduled ?? []) {
    await boss.createQueue(job.name, { retryLimit: 2, retryDelay: 5, retryBackoff: true });
    await boss.schedule(job.name, job.cron);
    await boss.work(job.name, { transactional: true, pollingIntervalSeconds }, async ([j], tx) => {
      await job.run({ tx, retryCount: j!.retryCount });
    });
  }

  async function relayOnce(): Promise<number> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string; topic: string; payload: unknown }>(
        // A row that failed to queue waits 2^attempts seconds (from created_at) before the next try,
        // and is left alone after RELAY_MAX_ATTEMPTS (~17 minutes): it keeps last_error for a human.
        `SELECT id, topic, payload FROM outbox
         WHERE sent_at IS NULL AND attempts < $1 AND created_at <= now() - make_interval(secs => CASE WHEN attempts = 0 THEN 0 ELSE 2 ^ attempts END)
         ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
        [RELAY_MAX_ATTEMPTS, RELAY_BATCH],
      );
      const db: IDatabase = { executeSql: (text, values) => client.query(text, values as unknown[]) };
      let sent = 0;
      for (const row of rows) {
        // A savepoint per row: one bad row (e.g. a topic with no handler) can't stop the rest.
        await client.query('SAVEPOINT relay_row');
        try {
          if (!opts.handlers[row.topic]) throw new Error(`no handler for topic ${row.topic}`);
          const message: OutboxMessage = { outboxId: row.id, topic: row.topic, payload: row.payload };
          await boss.send(row.topic, message, { id: row.id, db });
          await client.query('UPDATE outbox SET sent_at = now(), attempts = attempts + 1 WHERE id = $1', [row.id]);
          sent++;
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT relay_row');
          await client.query('UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1', [row.id, (err as Error).message]);
          log({ level: 'error', msg: 'outbox relay failed', outboxId: row.id, topic: row.topic, error: (err as Error).message });
        }
      }
      await client.query('COMMIT');
      return sent;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  let stopping = false;
  let relaying: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    if (stopping) return;
    relaying = relayOnce().catch((err) => log({ level: 'error', msg: 'outbox relay pass failed', error: (err as Error).message }));
  }, opts.relayIntervalMs ?? 1_000);

  log({ level: 'info', msg: 'worker started', topics: Object.keys(opts.handlers), scheduled: (opts.scheduled ?? []).map((s) => s.name) });

  let stopped: Promise<void> | undefined;
  return {
    boss,
    relayOnce,
    stop() {
      stopped ??= (async () => {
        stopping = true;
        clearInterval(timer);
        await relaying;
        await boss.stop({ graceful: true, timeout: opts.shutdownTimeoutMs ?? 30_000 });
        await closePool(pool);
        log({ level: 'info', msg: 'worker stopped' });
      })();
      return stopped;
    },
  };
}
