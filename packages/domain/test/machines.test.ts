import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineMachine, IllegalTransitionError, GuardFailedError, MachineDefinitionError, guard } from '../src/machine.ts';
import { jobMachine, type JobContext } from '../src/lifecycles/job.ts';
import { assignmentMachine } from '../src/lifecycles/assignment.ts';
import { payoutMachine, transactionMachine } from '../src/lifecycles/money.ts';
import { technicianMachine, quoteMachine, incidentMachine } from '../src/lifecycles/supply.ts';

const now = new Date('2026-12-01T10:00:00Z');
const jobCtx = (over: Partial<JobContext> = {}, job: Partial<JobContext['job']> = {}): JobContext => ({
  now,
  actor: 'business',
  job: {
    siteId: 'site_1',
    earliestStart: new Date('2026-12-03T08:00:00Z'),
    deadline: new Date('2026-12-11T18:00:00Z'),
    pricingMode: 'bid',
    budgetMaxCents: 400_000,
    requirementCount: 4,
    matchingRuns: 1,
    maxMatchingRuns: 3,
    ...job,
  },
  ...over,
});

test('every machine definition is valid (reachable states, no dead ends)', () => {
  for (const m of [jobMachine, assignmentMachine, payoutMachine, transactionMachine, technicianMachine, quoteMachine, incidentMachine]) {
    assert.ok(m.def.states.length > 0, m.def.name);
  }
});

test('engine rejects broken definitions', () => {
  assert.throws(
    () =>
      defineMachine({
        name: 'Broken',
        initial: 'a',
        states: ['a', 'b', 'orphan'],
        terminal: ['b'],
        transitions: [
          { from: 'a', event: 'go', to: 'b' },
          { from: 'b', event: 'back', to: 'a' },
        ],
      }),
    (e: unknown) =>
      e instanceof MachineDefinitionError &&
      /terminal state "b" has outgoing/.test(e.message) &&
      /"orphan" is unreachable/.test(e.message) &&
      /"orphan" has no outgoing/.test(e.message),
  );
});

test('engine flags a transition shadowed by an earlier unguarded one', () => {
  assert.throws(
    () =>
      defineMachine<'a' | 'b' | 'c', 'go', object>({
        name: 'Shadow',
        initial: 'a',
        states: ['a', 'b', 'c'],
        terminal: ['b', 'c'],
        transitions: [
          { from: 'a', event: 'go', to: 'b' },
          { from: 'a', event: 'go', to: 'c', guards: [guard('x', () => true)] },
        ],
      }),
    /unreachable: an earlier unguarded transition always wins/,
  );
});

test('undeclared event throws IllegalTransitionError listing allowed events', () => {
  assert.throws(
    () => jobMachine.next('draft', 'complete', jobCtx()),
    (e: unknown) => e instanceof IllegalTransitionError && e.allowedEvents.includes('post') && e.allowedEvents.includes('cancel'),
  );
});

test('terminal states accept nothing', () => {
  for (const ev of ['cancel', 'post', 'rematch'] as const) {
    assert.throws(() => jobMachine.next('completed', ev, jobCtx()), IllegalTransitionError);
  }
  assert.deepEqual(jobMachine.allowedEvents('cancelled'), []);
});

test('post is blocked until the job is complete enough', () => {
  const r = jobMachine.can('draft', 'post', jobCtx({}, { siteId: undefined }));
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.error instanceof GuardFailedError && r.error.failures[0].guard === 'hasSite');

  assert.throws(() => jobMachine.next('draft', 'post', jobCtx({}, { budgetMaxCents: 0 })), /bid jobs need a budget ceiling/);
  assert.throws(() => jobMachine.next('draft', 'post', jobCtx({}, { deadline: new Date('2026-12-02T00:00:00Z') })), /deadline must be after/);
  assert.equal(jobMachine.next('draft', 'post', jobCtx()), 'posted');
});

test('recommend branches on the decision', () => {
  assert.equal(jobMachine.next('matching', 'recommend', jobCtx({ actor: 'system', decision: 'auto_assign' })), 'assigned');
  assert.equal(jobMachine.next('matching', 'recommend', jobCtx({ actor: 'system', decision: 'needs_review' })), 'in_review');
  assert.equal(jobMachine.next('matching', 'recommend', jobCtx({ actor: 'system', decision: 'no_match' })), 'no_match');
  assert.throws(() => jobMachine.next('matching', 'recommend', jobCtx({ actor: 'system' })), GuardFailedError);
});

test('declined offer rematches while runs remain, then falls back to review', () => {
  assert.equal(jobMachine.next('assigned', 'offer_declined', jobCtx({ actor: 'system' })), 'matching');
  assert.equal(jobMachine.next('assigned', 'offer_declined', jobCtx({ actor: 'system' }, { matchingRuns: 3 })), 'in_review');
});

test('only the platform can cancel work in progress, and needs a reason', () => {
  assert.throws(() => jobMachine.next('in_progress', 'cancel', jobCtx({ actor: 'business', reason: 'changed mind' })), /business may not do this/);
  assert.throws(() => jobMachine.next('in_progress', 'cancel', jobCtx({ actor: 'platform' })), /a reason is required/);
  assert.equal(jobMachine.next('in_progress', 'cancel', jobCtx({ actor: 'platform', reason: 'safety stop' })), 'cancelled');
});

test('expire needs the deadline to have passed', () => {
  assert.throws(() => jobMachine.next('matching', 'expire', jobCtx({ actor: 'system' })), /deadline has not passed/);
  const late = jobCtx({ actor: 'system', now: new Date('2026-12-12T00:00:00Z') });
  assert.equal(jobMachine.next('matching', 'expire', late), 'cancelled');
});

test('assignment acceptance respects window, status and credentials', () => {
  const base = { now, actor: 'technician' as const, acceptBy: new Date('2026-12-01T14:00:00Z'), technicianActive: true, credentialsValid: true };
  assert.equal(assignmentMachine.next('offered', 'accept', base), 'accepted');
  assert.throws(() => assignmentMachine.next('offered', 'accept', { ...base, now: new Date('2026-12-01T15:00:00Z') }), /offer has expired/);
  assert.throws(() => assignmentMachine.next('offered', 'accept', { ...base, credentialsValid: false }), /credential/);
  assert.throws(() => assignmentMachine.next('offered', 'accept', { ...base, actor: 'business' }), /business may not do this/);
  assert.throws(() => assignmentMachine.next('offered', 'complete', base), IllegalTransitionError);
});

test('payouts cannot be paid before their milestone, and only paid ones can be reversed', () => {
  const ctx = { now, actor: 'system' as const, milestoneReached: false };
  assert.throws(() => payoutMachine.next('scheduled', 'pay', ctx), /milestone not reached/);
  assert.throws(() => payoutMachine.next('scheduled', 'reverse', { ...ctx, actor: 'platform', reason: 'x' }), IllegalTransitionError);
  assert.equal(payoutMachine.next('paid', 'reverse', { ...ctx, actor: 'platform', reason: 'chargeback' }), 'reversed');
});

test('apply returns a new entity with an audit trail', () => {
  const t0 = { id: 't1', status: 'onboarding' as const, history: [] };
  const t1 = technicianMachine.apply(t0, 'approve', { now, actor: 'platform', identityVerified: true, validCredentialCount: 2 }, { actor: 'platform', at: now });
  assert.equal(t0.status, 'onboarding', 'original is untouched');
  assert.equal(t1.status, 'active');
  assert.deepEqual(t1.history, [{ from: 'onboarding', to: 'active', event: 'approve', actor: 'platform', at: now.toISOString() }]);
});
