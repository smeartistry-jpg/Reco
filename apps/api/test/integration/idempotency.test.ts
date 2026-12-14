// Idempotency keys (RECO-M0-07) against a real Postgres: one fresh database per test.
// No real payment or booking route exists yet, so each test mounts a small "charge" route whose
// side effect is a row in a test-only table, written through request.idempotency.client.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTestDatabase } from '@reco/db/testing';
import { appWithLogs } from '../helpers.ts';

const SECRET = 'test-secret-test-secret-test-secret-0123';
const KEY = '5f0c6c1e-3c1d-4a8b-9a51-0d6f3e2b7c11';

async function setup(t: TestContext, { waitMs = 3_000 } = {}) {
  const db = await createTestDatabase();
  t.after(() => db.drop());
  const codes = new Map<string, string>();
  const { app, logs } = await appWithLogs(db.pool, {
    auth: { pool: db.pool, secret: SECRET, sender: { send: async (to, code) => void codes.set(to.address, code) } },
    idempotency: { waitMs },
  });
  t.after(() => app.close());
  const q = async (sql: string, params: unknown[] = []) => (await db.pool.query(sql, params)).rows;
  await q('CREATE TABLE test_charges (id serial PRIMARY KEY, user_id uuid NOT NULL, amount_minor bigint NOT NULL)');
  await q(`INSERT INTO users (role, email) VALUES ('business', 'a@a.example'), ('business', 'b@b.example')`);

  /** Lets a test hold the handler mid-transaction, to line up concurrent requests. */
  let gate: Promise<void> | null = null;
  let handlerFails = false;
  const handler = async (request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) => {
    const { amountMinor } = request.body as { amountMinor: number };
    const { rows } = await request.idempotency!.client.query('INSERT INTO test_charges (user_id, amount_minor) VALUES ($1, $2) RETURNING id', [request.userId, amountMinor]);
    if (gate) await gate;
    if (handlerFails) throw new Error('provider timed out');
    return reply.code(201).send({ chargeId: rows[0].id, amountMinor, at: Date.now() });
  };
  const body = { type: 'object', required: ['amountMinor'], properties: { amountMinor: { type: 'integer' }, note: { type: 'string' } } };
  app.post('/test/charges', { config: { auth: 'authenticated', idempotent: true }, schema: { body } }, handler);
  app.post('/test/refunds', { config: { auth: 'authenticated', idempotent: true }, schema: { body } }, handler);

  async function signIn(email: string) {
    await app.inject({ method: 'POST', url: '/auth/otp/request', payload: { email } });
    const res = await app.inject({ method: 'POST', url: '/auth/otp/verify', payload: { email, code: codes.get(email), client: 'web' } });
    assert.equal(res.statusCode, 200);
    return String(res.headers['set-cookie']).split(';')[0]!;
  }
  const charge = (cookie: string | null, payload: object, key: string | null = KEY, url = '/test/charges') =>
    app.inject({ method: 'POST', url, payload, headers: { ...(cookie ? { cookie } : {}), ...(key !== null ? { 'idempotency-key': key } : {}) } });
  const charges = async () => Number((await q('SELECT count(*)::int AS n FROM test_charges'))[0].n);
  return {
    q, logs, signIn, charge, charges,
    hold: () => { let open!: () => void; gate = new Promise((r) => (open = r)); return () => { gate = null; open(); }; },
    failHandler: (v: boolean) => { handlerFails = v; },
  };
}

test('a replay returns the identical status, body and content type, and the side effect happens once', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  const first = await s.charge(cookie, { amountMinor: 50_000 });
  await sleep(5); // a re-run would produce a different "at"
  const again = await s.charge(cookie, { amountMinor: 50_000 });
  assert.equal(first.statusCode, 201);
  assert.equal(again.statusCode, 201);
  assert.equal(again.body, first.body);
  assert.equal(again.headers['content-type'], first.headers['content-type']);
  assert.equal(again.headers['idempotent-replayed'], 'true');
  assert.equal(first.headers['idempotent-replayed'], undefined);
  assert.equal(await s.charges(), 1);
});

test('the same key with a different body returns 422 and runs nothing', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  await s.charge(cookie, { amountMinor: 50_000 });
  const res = await s.charge(cookie, { amountMinor: 99_000 });
  assert.equal(res.statusCode, 422);
  assert.equal(res.json().type, 'urn:reco:problem:idempotency-key-reused');
  assert.equal(await s.charges(), 1);
});

test('the same body with its JSON keys reordered is a replay, not a mismatch', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  await s.charge(cookie, { amountMinor: 50_000, note: 'deposit' });
  assert.equal((await s.charge(cookie, { note: 'deposit', amountMinor: 50_000 })).statusCode, 201);
  assert.equal(await s.charges(), 1);
});

test('the same key on a different route returns 422', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  await s.charge(cookie, { amountMinor: 50_000 });
  assert.equal((await s.charge(cookie, { amountMinor: 50_000 }, KEY, '/test/refunds')).statusCode, 422);
  assert.equal(await s.charges(), 1);
});

test('two parallel requests with one key produce one side effect: the second waits and gets the first response', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  const release = s.hold();
  const first = s.charge(cookie, { amountMinor: 50_000 });
  await sleep(100);
  const second = s.charge(cookie, { amountMinor: 50_000 });
  await sleep(200); // the second is now blocked on the first's key row
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.statusCode, 201);
  assert.equal(b.statusCode, 201);
  assert.equal(b.body, a.body);
  assert.equal(await s.charges(), 1);
});

test('a duplicate that waits longer than the limit gets 409 and runs nothing', async (t) => {
  const s = await setup(t, { waitMs: 100 });
  const cookie = await s.signIn('a@a.example');
  const release = s.hold();
  const first = s.charge(cookie, { amountMinor: 50_000 });
  await sleep(100);
  const second = await s.charge(cookie, { amountMinor: 50_000 });
  release();
  assert.equal(second.statusCode, 409);
  assert.equal(second.json().type, 'urn:reco:problem:idempotency-key-in-progress');
  assert.equal((await first).statusCode, 201);
  assert.equal(await s.charges(), 1);
});

test('a missing or malformed Idempotency-Key on a protected route returns 400 and runs nothing', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  for (const key of [null, '', 'has space', 'x'.repeat(256)]) {
    const res = await s.charge(cookie, { amountMinor: 50_000 }, key);
    assert.equal(res.statusCode, 400, String(key));
    assert.equal(res.json().type, 'urn:reco:problem:idempotency-key-required');
  }
  assert.equal(await s.charges(), 0);
});

test('keys are scoped per caller: two users with the same key each get their own side effect', async (t) => {
  const s = await setup(t);
  const a = await s.charge(await s.signIn('a@a.example'), { amountMinor: 50_000 });
  const b = await s.charge(await s.signIn('b@b.example'), { amountMinor: 70_000 });
  assert.equal(a.statusCode, 201);
  assert.equal(b.statusCode, 201);
  assert.equal(b.json().amountMinor, 70_000);
  assert.equal(await s.charges(), 2);
});

test('an anonymous caller gets 401 before any key is claimed', async (t) => {
  const s = await setup(t);
  assert.equal((await s.charge(null, { amountMinor: 50_000 })).statusCode, 401);
  assert.equal((await s.q('SELECT count(*)::int AS n FROM idempotency_keys'))[0].n, 0);
});

test('a failed attempt stores nothing and rolls back its side effect, so a retry with the same key runs', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  s.failHandler(true);
  assert.equal((await s.charge(cookie, { amountMinor: 50_000 })).statusCode, 500);
  assert.equal(await s.charges(), 0);
  assert.equal((await s.q('SELECT count(*)::int AS n FROM idempotency_keys'))[0].n, 0);
  s.failHandler(false);
  assert.equal((await s.charge(cookie, { amountMinor: 50_000 })).statusCode, 201);
  assert.equal(await s.charges(), 1);
});

test('the stored response and the side effect commit together, and the key lives at least 24 hours', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  const res = await s.charge(cookie, { amountMinor: 50_000 });
  const [row] = await s.q(`SELECT status, response_status, response_body, route, expires_at - created_at >= interval '24 hours' AS lives_24h FROM idempotency_keys`);
  assert.deepEqual(row, { status: 'completed', response_status: 201, response_body: res.body, route: 'POST /test/charges', lives_24h: true });
  await assert.rejects(s.q(`UPDATE idempotency_keys SET expires_at = created_at + interval '1 hour'`), /idempotency_keys_live_24h/);
});

test('after a key expires, the same key starts a new action', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  await s.charge(cookie, { amountMinor: 50_000 });
  await s.q(`UPDATE idempotency_keys SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day'`);
  const res = await s.charge(cookie, { amountMinor: 80_000 });
  assert.equal(res.statusCode, 201);
  assert.equal(res.headers['idempotent-replayed'], undefined);
  assert.equal(await s.charges(), 2);
});

test('replays and mismatches are logged without the key or the body', async (t) => {
  const s = await setup(t);
  const cookie = await s.signIn('a@a.example');
  await s.charge(cookie, { amountMinor: 50_000 });
  await s.charge(cookie, { amountMinor: 50_000 });
  await s.charge(cookie, { amountMinor: 1 });
  const lines = s.logs().filter((l) => /idempoten/.test(String(l.msg)));
  assert.deepEqual(lines.map((l) => l.msg), ['idempotent replay', 'idempotency key reused with a different request']);
  for (const l of lines) assert.ok(!JSON.stringify(l).includes(KEY));
});
