// Roles and ownership (RECO-M0-06) against a real Postgres: one fresh database per test.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase } from '@reco/db/testing';
import { appWithLogs } from '../helpers.ts';

const SECRET = 'test-secret-test-secret-test-secret-0123';

async function setup(t: TestContext) {
  const db = await createTestDatabase();
  t.after(() => db.drop());
  const codes = new Map<string, string>();
  const { app, logs } = await appWithLogs(db.pool, {
    auth: { pool: db.pool, secret: SECRET, sender: { send: async (to, code) => void codes.set(to.address, code) } },
  });
  t.after(() => app.close());

  const q = async (sql: string, params: unknown[] = []) => (await db.pool.query(sql, params)).rows;
  const [bizA, bizB] = await q(`INSERT INTO businesses (name) VALUES ('Sunrise Solar'), ('Volt Ltd') RETURNING id`);
  const [owner, member, ownerB, tech] = await q(
    `INSERT INTO users (role, email, phone) VALUES
       ('business', 'owner@a.example', null), ('business', 'member@a.example', null), ('business', 'owner@b.example', null),
       ('technician', null, '+2348031234567'), ('ops', 'ops@reco.example', null)
     RETURNING id`,
  );
  await q(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $3, 'owner'), ($1, $4, 'member'), ($2, $5, 'owner')`, [
    bizA.id, bizB.id, owner.id, member.id, ownerB.id,
  ]);
  await q('INSERT INTO technicians (user_id) VALUES ($1)', [tech.id]);

  /** Signs in through the real one-time-code flow and returns a cookie header. */
  async function signIn(login: { email: string } | { phone: string }) {
    await app.inject({ method: 'POST', url: '/auth/otp/request', payload: login });
    const address = 'email' in login ? login.email : login.phone;
    const res = await app.inject({ method: 'POST', url: '/auth/otp/verify', payload: { ...login, code: codes.get(address), client: 'web' } });
    assert.equal(res.statusCode, 200);
    return { cookie: String(res.headers['set-cookie']).split(';')[0] };
  }
  const getBusiness = (id: string, headers: Record<string, string> = {}) => app.inject({ url: `/businesses/${id}`, headers });
  return { app, db, q, logs, signIn, getBusiness, bizA: bizA.id as string, bizB: bizB.id as string, techUserId: tech.id as string };
}

test('an owner and a member each read their own business and see their role', async (t) => {
  const s = await setup(t);
  const asOwner = await s.getBusiness(s.bizA, await s.signIn({ email: 'owner@a.example' }));
  assert.equal(asOwner.statusCode, 200);
  assert.deepEqual(asOwner.json(), { business: { id: s.bizA, name: 'Sunrise Solar' }, yourRole: 'owner' });
  const asMember = await s.getBusiness(s.bizA, await s.signIn({ email: 'member@a.example' }));
  assert.equal(asMember.json().yourRole, 'member');
});

test("business A requesting business B's row gets 404, identical to an ID that does not exist", async (t) => {
  const s = await setup(t);
  const headers = await s.signIn({ email: 'owner@a.example' });
  const other = await s.getBusiness(s.bizB, headers);
  const missing = await s.getBusiness('00000000-0000-4000-8000-000000000000', headers);
  assert.equal(other.statusCode, 404);
  assert.equal(missing.statusCode, 404);
  const strip = (b: Record<string, unknown>) => ({ ...b, requestId: undefined });
  assert.deepEqual(strip(other.json()), strip(missing.json()));
  const denied = s.logs().find((l) => l.msg === 'access denied');
  assert.equal(denied?.decision, 'not_found');
  assert.equal(denied?.businessId, s.bizB);
});

test('a technician cannot read any business (404)', async (t) => {
  const s = await setup(t);
  assert.equal((await s.getBusiness(s.bizA, await s.signIn({ phone: '+2348031234567' }))).statusCode, 404);
});

test('ops can read any business, with no role in it', async (t) => {
  const s = await setup(t);
  const res = await s.getBusiness(s.bizB, await s.signIn({ email: 'ops@reco.example' }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().yourRole, null);
});

test('an anonymous caller gets 401 before any row is looked up', async (t) => {
  const s = await setup(t);
  assert.equal((await s.getBusiness(s.bizA)).statusCode, 401);
});

test('ownership comes from the database row: removing the membership revokes access on the next request', async (t) => {
  const s = await setup(t);
  const headers = await s.signIn({ email: 'member@a.example' });
  assert.equal((await s.getBusiness(s.bizA, headers)).statusCode, 200);
  await s.q(`DELETE FROM business_members WHERE role = 'member'`);
  assert.equal((await s.getBusiness(s.bizA, headers)).statusCode, 404);
});

test('the database refuses a technician as a business member, and a business user as a technician', async (t) => {
  const s = await setup(t);
  await assert.rejects(s.q(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'member')`, [s.bizA, s.techUserId]), /requires a user with role business/);
  const [biz] = await s.q(`SELECT id FROM users WHERE email = 'owner@b.example'`);
  await assert.rejects(s.q('INSERT INTO technicians (user_id) VALUES ($1)', [biz.id]), /requires a user with role technician/);
});

test('a user is linked to at most one technician', async (t) => {
  const s = await setup(t);
  await assert.rejects(s.q('INSERT INTO technicians (user_id) VALUES ($1)', [s.techUserId]), /technicians_user_id_unique/);
});
