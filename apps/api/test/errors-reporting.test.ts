import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appWithLogs } from './helpers.ts';
import type { ErrorReporter } from '../src/app.ts';

function recorder() {
  const calls: Parameters<ErrorReporter>[] = [];
  const reportError: ErrorReporter = (...args) => void calls.push(args);
  return { calls, reportError };
}

test('a thrown test error reaches the error reporter with the same requestId the caller and the logs see', async () => {
  const { calls, reportError } = recorder();
  const { app, logs } = await appWithLogs(undefined, { reportError, exposeTestError: true });
  const res = await app.inject({ url: '/debug/error', headers: { 'x-request-id': 'smoke-42' } });
  assert.equal(res.statusCode, 500);
  assert.equal(res.json().requestId, 'smoke-42');
  assert.ok(!res.body.includes('Sentry test error'), 'the 500 body never reveals the message');
  assert.equal(calls.length, 1);
  const [err, ctx] = calls[0];
  assert.match(err.message, /Sentry test error/);
  assert.deepEqual(ctx, { requestId: 'smoke-42', userId: null, route: '/debug/error' });
  assert.ok(logs().some((l) => l.msg === 'unhandled error' && l.requestId === 'smoke-42'));
});

test('client errors (4xx) are not sent to the error tracker', async () => {
  const { calls, reportError } = recorder();
  const { app } = await appWithLogs(undefined, { reportError, exposeTestError: true });
  app.get('/bad', { config: { auth: 'public' }, schema: { querystring: { type: 'object', required: ['x'] } } }, async () => ({}));
  assert.equal((await app.inject('/bad')).statusCode, 400);
  assert.equal((await app.inject('/no-such-route')).statusCode, 404);
  assert.equal(calls.length, 0);
});

test('the test error route does not exist unless switched on (it is never on in production)', async () => {
  const { app } = await appWithLogs();
  assert.equal((await app.inject('/debug/error')).statusCode, 404);
});

test('/version reports the deployed commit so the smoke test can tell the new code is live', async () => {
  const { app } = await appWithLogs(undefined, { version: { commit: 'abc123', environment: 'staging' } });
  assert.deepEqual((await app.inject('/version')).json(), { commit: 'abc123', environment: 'staging' });
  const { app: local } = await appWithLogs();
  assert.deepEqual((await local.inject('/version')).json(), { commit: 'unknown', environment: 'development' });
});
