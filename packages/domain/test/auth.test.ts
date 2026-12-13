import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OTP_RULES,
  decideRefresh,
  decideRequest,
  decideVerify,
  isWellFormedCode,
  normalizeEmail,
  normalizePhone,
  type OtpWindow,
} from '../src/index.ts';

const t0 = new Date('2026-12-13T10:00:00Z');
const at = (ms: number) => new Date(t0.getTime() + ms);
const live = (over: Partial<OtpWindow> = {}): OtpWindow => ({ expiresAt: at(OTP_RULES.ttlMs), attempts: 0, closedAt: null, ...over });

test('codes are exactly 6 digits', () => {
  assert.equal(OTP_RULES.digits, 6);
  assert.equal(isWellFormedCode('012345'), true);
  for (const bad of ['12345', '1234567', '12a456', ' 123456', '']) assert.equal(isWellFormedCode(bad), false, bad);
});

test('a new window expires 10 minutes after the first request', () => {
  assert.deepEqual(decideRequest(null, t0), { action: 'open_window', expiresAt: at(10 * 60_000) });
});

test('asking again inside a live window replaces the code but keeps its expiry and attempts (one live code per identity)', () => {
  assert.deepEqual(decideRequest(live({ attempts: 4 }), at(60_000)), { action: 'replace_code' });
});

test('asking again after five attempts sends nothing until the window ends, so attempts cannot be reset', () => {
  assert.deepEqual(decideRequest(live({ attempts: 5 }), at(9 * 60_000)), { action: 'refuse_locked' });
});

test('once a window has expired or been used, asking again opens a fresh one', () => {
  assert.equal(decideRequest(live({ attempts: 5 }), at(OTP_RULES.ttlMs)).action, 'open_window');
  assert.equal(decideRequest(live({ closedAt: at(1) }), at(2)).action, 'open_window');
});

test('the right code inside the window verifies and counts as an attempt', () => {
  assert.deepEqual(decideVerify(live(), true, at(1)), { outcome: 'verified', countsAsAttempt: true });
});

test('a wrong code counts as an attempt', () => {
  assert.deepEqual(decideVerify(live({ attempts: 4 }), false, at(1)), { outcome: 'wrong_code', countsAsAttempt: true });
});

test('the sixth attempt is locked even with the right code', () => {
  assert.deepEqual(decideVerify(live({ attempts: 5 }), true, at(1)), { outcome: 'locked', countsAsAttempt: false });
});

test('an expired code always fails, even when it matches', () => {
  assert.equal(decideVerify(live(), true, at(OTP_RULES.ttlMs)).outcome, 'expired');
});

test('a used code always fails, even when it matches', () => {
  assert.equal(decideVerify(live({ closedAt: at(1) }), true, at(2)).outcome, 'used');
});

test('verifying with no code requested fails without counting', () => {
  assert.deepEqual(decideVerify(null, true, t0), { outcome: 'no_code', countsAsAttempt: false });
});

test('emails are trimmed and lower-cased; junk is rejected', () => {
  assert.equal(normalizeEmail('  Ada@Example.COM '), 'ada@example.com');
  for (const bad of ['ada', 'ada@', '@x.com', 'a b@x.com', `${'a'.repeat(250)}@x.com`]) assert.equal(normalizeEmail(bad), null, bad);
});

test('Nigerian phone numbers in local formats become E.164', () => {
  for (const raw of ['08031234567', '0803 123 4567', '2348031234567', '+234 (803) 123-4567']) {
    assert.equal(normalizePhone(raw), '+2348031234567', raw);
  }
  assert.equal(normalizePhone('+447911123456'), '+447911123456');
  for (const bad of ['0803123456', '05031234567', '12345', 'phone']) assert.equal(normalizePhone(bad), null, bad);
});

test('a refresh token rotates once; presenting it again is reuse', () => {
  const token = { expiresAt: at(1000), rotatedAt: null, sessionRevokedAt: null };
  assert.equal(decideRefresh(token, t0), 'rotate');
  assert.equal(decideRefresh({ ...token, rotatedAt: t0 }, t0), 'reuse_detected');
});

test('an expired refresh token or a revoked session cannot refresh', () => {
  assert.equal(decideRefresh({ expiresAt: t0, rotatedAt: null, sessionRevokedAt: null }, t0), 'expired');
  assert.equal(decideRefresh({ expiresAt: at(1000), rotatedAt: null, sessionRevokedAt: t0 }, t0), 'revoked');
});
