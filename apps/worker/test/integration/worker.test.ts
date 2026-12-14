// The worker (RECO-M0-08) against a real Postgres: one fresh database, one worker per test.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeOutbox } from '@reco/db';
import { createTestDatabase } from '@reco/db/testing';
import { scheduled } from '../../src/jobs.ts';
import { deadLetterQueue, startWorker, type OutboxHandler, type WorkerOptions } from '../../src/worker.ts';

async function setup(t: TestContext, handlers: Record<string, OutboxHandler>, opts: Partial<WorkerOptions> = {}) {
  const db = await createTestDatabase();
  const q = async (sql: string, params: unknown[] = []) => (await db.pool.query(sql, params)).rows;
  await q('CREATE TABLE test_effects (outbox_id uuid NOT NULL, note text)');
  const logs: Record<string, unknown>[] = [];
  const worker = await startWorker({
    connectionString: db.url, handlers, retryDelaySeconds: 1, pollingIntervalSeconds: 0.5, relayIntervalMs: 100,
    log: (e) => void logs.push(e), ...opts,
  });
  t.after(async () => {
    await worker.stop();
    await db.drop();
  });
  async function publish(topic: string, payload: object) {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const id = await writeOutbox(client, topic, payload);
      await client.query('COMMIT');
      return id;
    } finally {
      client.release();
    }
  }
  return { db, q, logs, worker, publish };
}

async function waitFor(what: string, check: () => boolean | Promise<boolean>, timeoutMs = 15_000) {
  const until = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > until) assert.fail(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

test('a committed outbox message is queued once and its handler runs once, even if relayed again', async (t) => {
  let calls = 0;
  const { q, worker, publish } = await setup(t, {
    'job.posted': async (m, { tx }) => {
      calls++;
      await tx.executeSql('INSERT INTO test_effects (outbox_id) VALUES ($1)', [m.outboxId]);
    },
  });
  const id = await publish('job.posted', { jobId: 'j1' });
  await waitFor('handler', () => calls === 1);
  assert.notEqual((await q('SELECT sent_at FROM outbox WHERE id = $1', [id]))[0].sent_at, null);

  // As if the relay crashed after queueing but before marking the row sent.
  await q('UPDATE outbox SET sent_at = NULL WHERE id = $1', [id]);
  await worker.relayOnce();
  await sleep(1_500);
  assert.equal(calls, 1);
  assert.equal((await worker.boss.findJobs('job.posted')).length, 1);
  assert.deepEqual(await q('SELECT outbox_id FROM test_effects'), [{ outbox_id: id }]);
});

test('a handler that throws is retried with backoff, then dead-lettered (and reported once to Sentry), and its writes are rolled back', async (t) => {
  const tries: number[] = [];
  const reported: Array<{ err: Error; context: Record<string, unknown> }> = [];
  const { q, logs, worker, publish } = await setup(
    t,
    {
      'job.posted': async (m, { tx }) => {
        tries.push(Date.now());
        await tx.executeSql('INSERT INTO test_effects (outbox_id) VALUES ($1)', [m.outboxId]);
        throw new Error('provider unavailable');
      },
    },
    { retryLimit: 2, reportError: (err, context) => void reported.push({ err, context }) },
  );
  const id = await publish('job.posted', { jobId: 'j1' });
  await waitFor('dead letter', async () => (await worker.boss.findJobs(deadLetterQueue('job.posted'))).length === 1, 30_000);

  assert.equal(tries.length, 3); // first try + 2 retries
  assert.ok(tries[2]! - tries[1]! >= 1_000, 'retries wait between attempts');
  const [job] = await worker.boss.findJobs('job.posted', { id });
  assert.equal(job!.state, 'failed');
  assert.equal(logs.filter((l) => l.msg === 'job dead-lettered').length, 1);
  assert.equal(reported.length, 1, 'retries are not reported, only the dead letter');
  assert.equal(reported[0]!.err.message, 'provider unavailable');
  assert.equal(reported[0]!.context.outboxId, id);
  assert.deepEqual(await q('SELECT * FROM test_effects'), []);
});

test('a failing job does not block other jobs on the same topic', async (t) => {
  const done: string[] = [];
  const { publish } = await setup(
    t,
    {
      'job.posted': async (m) => {
        if ((m.payload as { fail?: boolean }).fail) throw new Error('boom');
        done.push((m.payload as { jobId: string }).jobId);
      },
    },
    { retryDelaySeconds: 60 },
  );
  await publish('job.posted', { jobId: 'bad', fail: true });
  await publish('job.posted', { jobId: 'good-1' });
  await publish('job.posted', { jobId: 'good-2' });
  await waitFor('good jobs', () => done.length === 2);
  assert.deepEqual(done.sort(), ['good-1', 'good-2']);
});

test('an outbox row with no handler is recorded as failed and does not stop the relay', async (t) => {
  const handled: string[] = [];
  const { q, publish } = await setup(t, { 'job.posted': async (m) => void handled.push(m.outboxId) });
  const orphan = await publish('nobody.listens', {});
  const ok = await publish('job.posted', {});
  await waitFor('handled job', () => handled.length === 1);
  assert.deepEqual(handled, [ok]);
  const [row] = await q('SELECT sent_at, attempts, last_error FROM outbox WHERE id = $1', [orphan]);
  assert.equal(row.sent_at, null);
  assert.ok(row.attempts >= 1 && row.attempts <= 2, `backs off instead of retrying every 100 ms pass (attempts: ${row.attempts})`);
  assert.match(row.last_error, /no handler for topic nobody.listens/);
});

test('stop() lets an in-flight handler finish and commit before the worker exits', async (t) => {
  let started = false;
  const { q, logs, worker, publish } = await setup(t, {
    'job.posted': async (m, { tx }) => {
      started = true;
      await sleep(1_500);
      await tx.executeSql('INSERT INTO test_effects (outbox_id, note) VALUES ($1, $2)', [m.outboxId, 'finished']);
    },
  });
  const id = await publish('job.posted', {});
  await waitFor('handler start', () => started);
  await worker.stop();
  assert.deepEqual(await q('SELECT outbox_id, note FROM test_effects'), [{ outbox_id: id, note: 'finished' }]);
  assert.ok(logs.some((l) => l.msg === 'job completed' && l.outboxId === id));
  assert.equal(logs.at(-1)!.msg, 'worker stopped');
});

test('the heartbeat and idempotency purge are scheduled, and the purge deletes only expired keys', async (t) => {
  const { q, worker } = await setup(t, {}, { scheduled });
  const names = (await worker.boss.getSchedules()).map((s) => s.name).sort();
  assert.deepEqual(names, ['idempotency.purge', 'worker.heartbeat']);

  const insert = `INSERT INTO idempotency_keys (actor, key, route, request_hash, status, response_status, response_body, created_at, expires_at)
                  VALUES ('user:x', $1, 'POST /x', 'h', 'completed', 201, '{}', $2::timestamptz, $2::timestamptz + interval '24 hours')`;
  await q(insert, ['old', new Date(Date.now() - 48 * 3600_000).toISOString()]);
  await q(insert, ['live', new Date().toISOString()]);
  const purge = scheduled.find((s) => s.name === 'idempotency.purge')!;
  const tx = { executeSql: (text: string, values?: unknown[]) => q(text, values).then((rows) => ({ rows })) };
  await purge.run({ tx, retryCount: 0 });
  await purge.run({ tx, retryCount: 0 }); // running it twice changes nothing more
  assert.deepEqual(await q('SELECT key FROM idempotency_keys'), [{ key: 'live' }]);
});
