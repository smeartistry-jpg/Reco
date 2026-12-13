// Login with one-time codes (RECO-M0-05) against a real Postgres: one fresh database per test.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase } from '@reco/db/testing';
import type { LoginIdentity } from '@reco/domain';
import { appWithLogs } from '../helpers.ts';

const EMAIL = 'ada@example.com';
const PHONE = '+2348031234567';
const SECRET = 'test-secret-test-secret-test-secret-0123';

async function setup(t: TestContext) {
  const db = await createTestDatabase();
  t.after(() => db.drop());
  const sent: { to: LoginIdentity; code: string }[] = [];
  let now = new Date('2026-12-13T10:00:00Z');
  const { app, lines } = await appWithLogs(db.pool, {
    auth: { pool: db.pool, secret: SECRET, now: () => now, sender: { send: async (to, code) => void sent.push({ to, code }) } },
  });
  t.after(() => app.close());
  const { rows } = await db.pool.query<{ id: string }>(
    `INSERT INTO users (role, email, phone) VALUES ('business', $1, null), ('technician', null, $2) RETURNING id`,
    [EMAIL, PHONE],
  );
  const lastCode = () => sent.at(-1)!.code;
  const request = (body: object) => app.inject({ method: 'POST', url: '/auth/otp/request', payload: body });
  const verify = (code: string, extra: object = { email: EMAIL, client: 'web' }) =>
    app.inject({ method: 'POST', url: '/auth/otp/verify', payload: { code, ...extra } });
  const wrong = (code: string) => (code === '000000' ? '111111' : '000000');
  const advance = (ms: number) => (now = new Date(now.getTime() + ms));
  return { app, db, sent, lines, lastCode, request, verify, wrong, advance, businessId: rows[0].id };
}

test('happy path (web): the code signs in with an HttpOnly, Secure, SameSite=Lax cookie, and logout ends the session', async (t) => {
  const s = await setup(t);
  assert.equal((await s.request({ email: '  ADA@example.com ' })).statusCode, 202);
  assert.deepEqual(s.sent.map((m) => m.to), [{ channel: 'email', address: EMAIL }]);

  const res = await s.verify(s.lastCode());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { user: { id: s.businessId, role: 'business' } });
  const setCookie = String(res.headers['set-cookie']);
  assert.match(setCookie, /^reco_session=[\w-]{43};/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);

  const cookie = setCookie.split(';')[0];
  assert.equal((await s.app.inject({ url: '/auth/me', headers: { cookie } })).json().user.id, s.businessId);
  assert.equal((await s.app.inject({ method: 'POST', url: '/auth/logout', headers: { cookie } })).statusCode, 204);
  assert.equal((await s.app.inject({ url: '/auth/me', headers: { cookie } })).statusCode, 401);
});

test('the answer to a code request is identical whether or not the account exists (no account enumeration)', async (t) => {
  const s = await setup(t);
  const known = await s.request({ email: EMAIL });
  const unknown = await s.request({ email: 'nobody@example.com' });
  assert.equal(unknown.statusCode, known.statusCode);
  assert.equal(unknown.body, known.body);
  assert.equal(s.sent.length, 1);
  // A phone number only finds technicians, an email only business users.
  assert.equal((await s.request({ phone: '08031234567' })).statusCode, 202);
  assert.deepEqual(s.sent.at(-1)!.to, { channel: 'sms', address: PHONE });
});

test('a wrong code fails and counts as an attempt', async (t) => {
  const s = await setup(t);
  await s.request({ email: EMAIL });
  const res = await s.verify(s.wrong(s.lastCode()));
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().type, 'urn:reco:problem:invalid-code');
  const { rows } = await s.db.pool.query('SELECT attempts FROM otp_challenges');
  assert.equal(rows[0].attempts, 1);
});

test('an expired code fails even though it is the right one', async (t) => {
  const s = await setup(t);
  await s.request({ email: EMAIL });
  s.advance(10 * 60_000);
  assert.equal((await s.verify(s.lastCode())).statusCode, 401);
});

test('the sixth attempt is locked even with the right code', async (t) => {
  const s = await setup(t);
  await s.request({ email: EMAIL });
  const code = s.lastCode();
  for (let i = 0; i < 5; i++) assert.equal((await s.verify(s.wrong(code))).statusCode, 401);
  assert.equal((await s.verify(code)).statusCode, 401);
});

test('requesting again inside the window cannot reset the attempts counter', async (t) => {
  const s = await setup(t);
  await s.request({ email: EMAIL });
  for (let i = 0; i < 4; i++) await s.verify(s.wrong(s.lastCode()));
  await s.request({ email: EMAIL }); // new code, same window, still 4 attempts used
  assert.equal(s.sent.length, 2);
  await s.verify(s.wrong(s.lastCode()));
  await s.request({ email: EMAIL }); // locked: answers the same, sends nothing
  assert.equal(s.sent.length, 2);
  assert.equal((await s.verify(s.lastCode())).statusCode, 401);
  // After the window ends a fresh one opens with a fresh count.
  s.advance(10 * 60_000);
  await s.request({ email: EMAIL });
  assert.equal((await s.verify(s.lastCode())).statusCode, 200);
});

test('a replayed code fails: each code signs in once', async (t) => {
  const s = await setup(t);
  await s.request({ email: EMAIL });
  const code = s.lastCode();
  assert.equal((await s.verify(code)).statusCode, 200);
  assert.equal((await s.verify(code)).statusCode, 401);
});

test('one live code per identity: a new request kills the previous code, even when two arrive at once', async (t) => {
  const s = await setup(t);
  await Promise.all([s.request({ email: EMAIL }), s.request({ email: EMAIL })]);
  const [first, second] = s.sent.map((m) => m.code);
  const { rows } = await s.db.pool.query('SELECT count(*)::int AS n FROM otp_challenges WHERE closed_at IS NULL');
  assert.equal(rows[0].n, 1);
  if (first !== second) assert.equal((await s.verify(first)).statusCode, 401);
  assert.equal((await s.verify(second)).statusCode, 200);
});

test('codes, emails and phone numbers are never stored in clear or logged', async (t) => {
  const s = await setup(t);
  await s.request({ email: EMAIL });
  await s.request({ phone: PHONE });
  const codes = s.sent.map((m) => m.code);
  await s.verify(s.wrong(codes[0]));
  await s.verify(codes[1], { phone: PHONE, client: 'app' });
  const { rows } = await s.db.pool.query<{ code_hash: string }>('SELECT code_hash FROM otp_challenges');
  for (const r of rows) assert.match(r.code_hash, /^[0-9a-f]{64}$/);
  const log = s.lines.join('\n');
  for (const secret of [...codes, EMAIL, PHONE]) assert.equal(log.includes(secret), false, 'leaked into logs');
  assert.ok(s.lines.some((l) => l.includes('"msg":"signed in"') && l.includes('sessionId')));
});

test('app tokens: refresh rotates on every use, the old pair dies, and reusing a refresh token revokes the session', async (t) => {
  const s = await setup(t);
  await s.request({ phone: PHONE });
  const first = (await s.verify(s.lastCode(), { phone: PHONE, client: 'app' })).json();
  assert.equal(first.user.role, 'technician');
  const me = (token: string) => s.app.inject({ url: '/auth/me', headers: { authorization: `Bearer ${token}` } });
  const refresh = (refreshToken: string) => s.app.inject({ method: 'POST', url: '/auth/token/refresh', payload: { refreshToken } });
  assert.equal((await me(first.accessToken)).statusCode, 200);

  const second = await refresh(first.refreshToken);
  assert.equal(second.statusCode, 200);
  const pair = second.json();
  assert.notEqual(pair.refreshToken, first.refreshToken);
  assert.equal((await me(first.accessToken)).statusCode, 401, 'old access token dies on rotation');
  assert.equal((await me(pair.accessToken)).statusCode, 200);

  // A stolen copy of the first refresh token is replayed: the whole session is signed out.
  assert.equal((await refresh(first.refreshToken)).statusCode, 401);
  assert.equal((await me(pair.accessToken)).statusCode, 401);
  assert.equal((await refresh(pair.refreshToken)).statusCode, 401);
});

test('app access tokens expire after 15 minutes; logout revokes the refresh token too', async (t) => {
  const s = await setup(t);
  await s.request({ phone: PHONE });
  const tokens = (await s.verify(s.lastCode(), { phone: PHONE, client: 'app' })).json();
  const auth = { authorization: `Bearer ${tokens.accessToken}` };
  assert.equal((await s.app.inject({ method: 'POST', url: '/auth/logout', headers: auth })).statusCode, 204);
  assert.equal((await s.app.inject({ method: 'POST', url: '/auth/token/refresh', payload: { refreshToken: tokens.refreshToken } })).statusCode, 401);

  await s.request({ phone: PHONE });
  const again = (await s.verify(s.lastCode(), { phone: PHONE, client: 'app' })).json();
  s.advance(15 * 60_000);
  assert.equal((await s.app.inject({ url: '/auth/me', headers: { authorization: `Bearer ${again.accessToken}` } })).statusCode, 401);
});

test('signed-in routes refuse anonymous callers and refresh tokens used as access tokens', async (t) => {
  const s = await setup(t);
  assert.equal((await s.app.inject({ method: 'POST', url: '/auth/logout' })).statusCode, 401);
  await s.request({ phone: PHONE });
  const tokens = (await s.verify(s.lastCode(), { phone: PHONE, client: 'app' })).json();
  assert.equal((await s.app.inject({ url: '/auth/me', headers: { authorization: `Bearer ${tokens.refreshToken}` } })).statusCode, 401);
});
