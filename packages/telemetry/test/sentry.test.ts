import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REDACTED, scrubEvent, sentryOptions } from '../src/index.ts';

test('Sentry events lose emails, phone numbers, auth headers, cookies, bodies and query strings', () => {
  const event = {
    message: 'lookup failed for ada@example.com',
    tags: { requestId: 'req-1', service: 'api' },
    user: { id: 'u1', email: 'ada@example.com', ip_address: '1.2.3.4' },
    request: {
      url: 'https://api.example.com/auth/otp/verify?phone=08031234567',
      query_string: 'phone=08031234567',
      headers: { authorization: 'Bearer abc', 'x-request-id': 'req-1' },
      cookies: { reco_session: 'secret' },
      data: { code: '123456' },
    },
    exception: { values: [{ type: 'Error', value: 'SMS to +2348031234567 failed' }] },
    extra: { bankAccountNumber: '0123456789', otp: '123456' },
  };
  const out = scrubEvent(event);
  const text = JSON.stringify(out);
  for (const leaked of ['ada@example.com', '8031234567', 'Bearer abc', 'secret', '123456', '0123456789', '1.2.3.4']) {
    assert.ok(!text.includes(leaked), `${leaked} must not reach Sentry: ${text}`);
  }
  assert.equal(out.request.url, 'https://api.example.com/auth/otp/verify');
  assert.equal(out.request.headers.authorization, REDACTED);
  assert.deepEqual(out.user, { id: 'u1' });
  assert.equal(out.tags.requestId, 'req-1', 'the request ID is kept: it links the event to our logs');
});

test('Sentry stays off without a DSN and never sends default PII', () => {
  const off = sentryOptions({ service: 'worker' });
  assert.equal(off.enabled, false);
  assert.equal(off.sendDefaultPii, false);
  const on = sentryOptions({ service: 'api', dsn: 'https://k@o1.ingest.sentry.io/1', environment: 'staging', release: 'abc' });
  assert.equal(on.enabled, true);
  assert.deepEqual(on.initialScope.tags, { service: 'api' });
  assert.equal(on.beforeSend, scrubEvent);
});
