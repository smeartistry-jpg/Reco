import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authSecretFromEnv, disabledSender, senderFromEnv } from '../src/auth/sender.ts';
import { codeMatches, generateCode, hashCode } from '../src/auth/crypto.ts';
import { appWithLogs } from './helpers.ts';

test('a route marked authenticated refuses anonymous callers with 401 problem+json', async () => {
  const { app } = await appWithLogs();
  app.get('/private', { config: { auth: 'authenticated' } }, async () => ({ secret: true }));
  const res = await app.inject('/private');
  assert.equal(res.statusCode, 401);
  assert.match(res.headers['content-type'] as string, /^application\/problem\+json/);
});

test('the console code sender is refused in production, so codes never reach production logs', () => {
  assert.throws(() => senderFromEnv({ NODE_ENV: 'production' }), /not allowed in production/);
  assert.throws(() => senderFromEnv({ OTP_SENDER: 'carrier-pigeon' }), /Unknown OTP_SENDER/);
  assert.ok(senderFromEnv({}));
});

test('staging can run in production mode with OTP_SENDER=disabled, which writes neither the code nor the address', async (t) => {
  assert.equal(senderFromEnv({ NODE_ENV: 'production', OTP_SENDER: 'disabled' }), disabledSender);
  const written: string[] = [];
  t.mock.method(process.stderr, 'write', (chunk: string) => written.push(chunk));
  await disabledSender.send({ channel: 'email', address: 'ada@example.com' }, '042917');
  t.mock.restoreAll();
  assert.equal(written.length, 1);
  assert.ok(!written[0].includes('042917') && !written[0].includes('ada@example.com'), written[0]);
});

test('the API will not start without a long AUTH_SECRET', () => {
  assert.throws(() => authSecretFromEnv({}), /AUTH_SECRET/);
  assert.throws(() => authSecretFromEnv({ AUTH_SECRET: 'short' }), /AUTH_SECRET/);
  assert.equal(authSecretFromEnv({ AUTH_SECRET: 'x'.repeat(32) }), 'x'.repeat(32));
});

test('generated codes are 6 digits, leading zeros kept', () => {
  for (let i = 0; i < 200; i++) assert.match(generateCode(), /^\d{6}$/);
});

test('a code hash only matches the same code, window and secret', () => {
  const h = hashCode('s'.repeat(32), 'window-1', '123456');
  assert.equal(codeMatches('s'.repeat(32), 'window-1', '123456', h), true);
  assert.equal(codeMatches('s'.repeat(32), 'window-1', '123457', h), false);
  assert.equal(codeMatches('s'.repeat(32), 'window-2', '123456', h), false);
  assert.equal(codeMatches('t'.repeat(32), 'window-1', '123456', h), false);
});
