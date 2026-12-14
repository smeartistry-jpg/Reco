import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobMachine, defineMachine, WorkflowRuleError } from '@reco/domain';
import { appWithLogs } from './helpers.ts';

const PHONE = '+2348031234567';
const LOCAL_PHONE = '08031234567';
const EMAIL = 'ada@example.com';

test('/healthz answers 200 without touching the database', async () => {
  const { app } = await appWithLogs({ query: async () => { throw new Error('should not be called'); } });
  const res = await app.inject('/healthz');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { status: 'ok' });
});

test('an incoming X-Request-Id is honoured: echoed back and on every log line', async () => {
  const { app, logs } = await appWithLogs();
  const res = await app.inject({ url: '/healthz', headers: { 'x-request-id': 'abc-123' } });
  assert.equal(res.headers['x-request-id'], 'abc-123');
  const requestLines = logs().filter((l) => l.msg !== 'Server listening');
  assert.ok(requestLines.length > 0);
  for (const line of requestLines) assert.equal(line.requestId, 'abc-123');
});

test('without a usable X-Request-Id the API makes one, so log lines never carry injected text', async () => {
  const { app, logs } = await appWithLogs();
  const res = await app.inject({ url: '/healthz', headers: { 'x-request-id': 'bad id\nwith newline' } });
  const id = res.headers['x-request-id'] as string;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(logs().at(-1)!.requestId, id);
});

test('each request logs one line with route, method, status, latency and userId (never the raw URL)', async () => {
  const { app, logs } = await appWithLogs();
  await app.inject(`/healthz?phone=${encodeURIComponent(PHONE)}`);
  const line = logs().find((l) => l.msg === 'request completed')!;
  assert.equal(line.route, '/healthz');
  assert.equal(line.method, 'GET');
  assert.equal(line.statusCode, 200);
  assert.equal(typeof line.latencyMs, 'number');
  assert.equal(line.userId, null);
  assert.equal(line.level, 'info');
});

test('a request containing a phone number is logged with the phone redacted', async () => {
  const { app, lines } = await appWithLogs();
  app.post('/echo', { config: { auth: 'public' } }, async (request) => {
    // A handler carelessly logging the whole body and headers must still not leak PII.
    request.log.info({ body: request.body, headers: request.headers }, `received note from ${PHONE}`);
    return { ok: true };
  });
  await app.inject({
    method: 'POST',
    url: `/echo?phone=${encodeURIComponent(PHONE)}`,
    headers: { authorization: 'Bearer secret-token', cookie: 'sid=s3cr3t' },
    payload: { phone: PHONE, contact: { email: EMAIL, bankAccountNumber: '0123456789' }, note: `call me on ${LOCAL_PHONE}` },
  });
  const all = lines.join('\n');
  for (const secret of [PHONE, '2348031234567', LOCAL_PHONE, EMAIL, '0123456789', 'secret-token', 's3cr3t']) {
    assert.equal(all.includes(secret), false, `log leaked ${secret}`);
  }
  const line = JSON.parse(lines.find((l) => l.includes('received note'))!);
  assert.equal(line.msg, 'received note from [REDACTED]');
  assert.equal(line.body.phone, '[REDACTED]');
  assert.equal(line.body.contact.email, '[REDACTED]');
  assert.equal(line.body.contact.bankAccountNumber, '[REDACTED]');
  assert.equal(line.body.note, 'call me on [REDACTED]');
  assert.equal(line.headers.authorization, '[REDACTED]');
  assert.equal(line.headers.cookie, '[REDACTED]');
});

test('domain IllegalTransitionError maps to 409 problem+json listing the allowed events', async () => {
  const { app } = await appWithLogs();
  app.post('/jobs/:id/complete', { config: { auth: 'public' } }, async () => jobMachine.next('posted', 'complete' as never, {} as never));
  const res = await app.inject({ method: 'POST', url: '/jobs/1/complete', headers: { 'x-request-id': 'r-409' } });
  assert.equal(res.statusCode, 409);
  assert.match(res.headers['content-type'] as string, /^application\/problem\+json/);
  const body = res.json();
  assert.equal(body.type, 'urn:reco:problem:illegal-transition');
  assert.equal(body.status, 409);
  assert.equal(body.machine, jobMachine.def.name);
  assert.equal(body.from, 'posted');
  assert.equal(body.event, 'complete');
  assert.deepEqual(body.allowedEvents, jobMachine.allowedEvents('posted'));
  assert.ok(body.allowedEvents.length > 0);
  assert.equal(body.requestId, 'r-409');
});

test('domain GuardFailedError maps to 422 listing each failed rule', async () => {
  const machine = defineMachine<'a' | 'b', 'go', { ok: boolean }>({
    name: 'demo',
    initial: 'a',
    states: ['a', 'b'],
    terminal: ['b'],
    transitions: [{ from: 'a', event: 'go', to: 'b', guards: [{ name: 'must_be_ok', check: (c) => c.ok || 'not ok' }] }],
  });
  const { app } = await appWithLogs();
  app.post('/demo', { config: { auth: 'public' } }, async () => machine.next('a', 'go', { ok: false }));
  const res = await app.inject({ method: 'POST', url: '/demo' });
  assert.equal(res.statusCode, 422);
  assert.equal(res.json().type, 'urn:reco:problem:guard-failed');
  assert.deepEqual(res.json().failures, [{ to: 'b', guard: 'must_be_ok', reason: 'not ok' }]);
});

test('a cross-entity WorkflowRuleError maps to 422 naming the rule', async () => {
  const { app } = await appWithLogs();
  app.post('/dispute', { config: { auth: 'public' } }, async () => {
    throw new WorkflowRuleError('within_review_window', 'review window has closed');
  });
  const res = await app.inject({ method: 'POST', url: '/dispute' });
  assert.equal(res.statusCode, 422);
  assert.equal(res.json().rule, 'within_review_window');
});

test('an unhandled error returns a generic 500 body with no message or stack trace', async () => {
  const { app, logs } = await appWithLogs();
  app.get('/boom', { config: { auth: 'public' } }, async () => {
    throw new Error('connection to secret-host:5432 failed');
  });
  const res = await app.inject('/boom');
  assert.equal(res.statusCode, 500);
  assert.match(res.headers['content-type'] as string, /^application\/problem\+json/);
  const body = res.json();
  assert.deepEqual(Object.keys(body).sort(), ['requestId', 'status', 'title', 'type']);
  assert.equal(body.title, 'Internal Server Error');
  assert.equal(res.body.includes('secret-host'), false);
  assert.equal(res.body.includes('at '), false);
  // The details go to the logs instead, tied to the same requestId.
  const errLine = logs().find((l) => l.msg === 'unhandled error')!;
  assert.equal(errLine.requestId, body.requestId);
  assert.match(JSON.stringify(errLine.err), /secret-host/);
});

test('unknown routes and bad input are problem+json too (404, 400)', async () => {
  const { app } = await appWithLogs();
  app.post('/typed', { config: { auth: 'public' }, schema: { body: { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } } } }, async () => ({}));
  const notFound = await app.inject('/nope');
  assert.equal(notFound.statusCode, 404);
  assert.equal(notFound.json().title, 'Not Found');
  const bad = await app.inject({ method: 'POST', url: '/typed', payload: { n: 'x' } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().type, 'urn:reco:problem:invalid-request');
  const badJson = await app.inject({ method: 'POST', url: '/typed', headers: { 'content-type': 'application/json' }, payload: '{' });
  assert.equal(badJson.statusCode, 400);
  assert.match(badJson.headers['content-type'] as string, /^application\/problem\+json/);
});

test('a route without an authorization policy stops the API at startup', async () => {
  const { app } = await appWithLogs();
  await assert.rejects(async () => {
    app.get('/forgot-auth', async () => ({}));
    await app.ready();
  }, /no authorization policy/);
});

test('a route naming an unknown action, or an action without a resource loader, stops the API at startup', async () => {
  const unknown = (await appWithLogs()).app;
  await assert.rejects(async () => {
    unknown.get('/typo', { config: { auth: { action: 'job.raed', resource: async () => null } as never } }, async () => ({}));
    await unknown.ready();
  }, /unknown action "job.raed"/);
  const noLoader = (await appWithLogs()).app;
  await assert.rejects(async () => {
    noLoader.get('/no-loader', { config: { auth: { action: 'job.read' } as never } }, async () => ({}));
    await noLoader.ready();
  }, /no resource loader/);
});

test('an ownership-checked route without a database stops the API at startup', async () => {
  const { app } = await appWithLogs();
  await assert.rejects(async () => {
    app.get('/jobs/:id', { config: { auth: { action: 'job.read', resource: async () => null } } }, async () => ({}));
    await app.ready();
  }, /needs the database/);
});

test('OpenAPI is generated from the route schemas', async () => {
  const { app } = await appWithLogs();
  const spec = (await app.inject('/openapi.json')).json();
  assert.match(spec.openapi, /^3\./);
  assert.ok(spec.paths['/healthz'].get);
  assert.ok(spec.paths['/readyz'].get.responses['503']);
  assert.equal(spec.paths['/openapi.json'], undefined);
});
