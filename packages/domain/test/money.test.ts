import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Marketplace, WorkflowRuleError, type Job, type Technician } from '../src/workflow.ts';
import { transactionMachine, payoutMachine } from '../src/lifecycles/money.ts';
import { GuardFailedError, IllegalTransitionError } from '../src/machine.ts';

// Itel job, Crew A at $3,600: business pays $3,960, Crew A nets $3,420, platform keeps $540.
function setup(opts: { upfrontShare?: number } = {}) {
  let clock = new Date('2026-12-01T10:00:00Z');
  const tech: Technician = {
    id: 'crew_a',
    status: 'active',
    history: [],
    identityVerified: true,
    credentials: [{ code: 'solar_installer_cert', expiresAt: '2028-01-01T00:00:00Z' }],
  };
  const job: Job = {
    id: 'job_itel',
    businessId: 'itel',
    siteId: 'site_lekki',
    earliestStart: '2026-12-03T08:00:00Z',
    deadline: '2026-12-11T18:00:00Z',
    pricingMode: 'bid',
    budgetMaxCents: 400_000,
    requirementCount: 4,
    requiredCredentials: ['solar_installer_cert'],
    matchingRuns: 0,
    maxMatchingRuns: 3,
    status: 'draft',
    history: [],
  };
  const m = new Marketplace({ jobs: { [job.id]: job }, technicians: { crew_a: tech } }, { now: () => clock, upfrontShare: opts.upfrontShare });
  const advance = (h: number) => {
    clock = new Date(clock.getTime() + h * 3_600_000);
  };
  m.postJob(job.id);
  m.startMatching(job.id);
  const aid = m.applyRecommendation(job.id, { decision: 'auto_assign', top: { technicianId: 'crew_a', priceCents: 360_000, eligible: true } }).activeAssignmentId!;
  m.acceptOffer(aid);
  const tx = () => Object.values(m.store.transactions)[0];
  const payout = (ms: 'on_start' | 'on_completion') => Object.values(m.store.payouts).find((p) => p.milestone === ms)!;
  const fund = () => {
    m.paymentAuthorized(aid, new Date('2026-12-08T10:00:00Z'));
    m.captureEscrow(aid);
  };
  /** Fund, start, confirm upfront pay, complete. Leaves the completion payout waiting. */
  const toCompleted = () => {
    fund();
    m.startWork(aid);
    m.payoutConfirmed(payout('on_start').id);
    m.completeWork(aid, true);
  };
  return { m, aid, tx, payout, fund, toCompleted, advance };
}

test('a failed payment can be retried, then authorized and captured', () => {
  const { m, aid, tx } = setup();
  m.paymentFailed(aid, 'card declined');
  assert.equal(tx().status, 'failed');
  assert.throws(() => m.captureEscrow(aid), IllegalTransitionError);
  m.retryPayment(aid);
  m.paymentAuthorized(aid, new Date('2026-12-08T10:00:00Z'));
  m.captureEscrow(aid);
  assert.equal(tx().status, 'captured');
  assert.deepEqual(tx().history.map((h) => h.to), ['failed', 'pending', 'authorized', 'captured']);
});

test('an expired authorization cannot be captured and goes back to pending', () => {
  const { m, aid, tx, advance } = setup();
  m.paymentAuthorized(aid, new Date('2026-12-02T10:00:00Z'));
  assert.throws(() => m.authorizationExpired(aid), /authorization is still valid/);
  advance(25);
  assert.throws(() => m.captureEscrow(aid), /authorization has expired/);
  m.authorizationExpired(aid);
  assert.equal(tx().status, 'pending');
});

test('completion pay waits for the review window, then releases and settles', () => {
  const { m, aid, tx, payout, toCompleted, advance } = setup();
  toCompleted();
  assert.equal(tx().reviewEndsAt, '2026-12-04T10:00:00.000Z');
  assert.throws(() => m.releaseAfterReview(aid), WorkflowRuleError);
  advance(73);
  m.releaseAfterReview(aid);
  assert.equal(payout('on_completion').status, 'processing');
  m.payoutConfirmed(payout('on_completion').id);
  assert.equal(tx().status, 'settled');
  assert.equal(tx().platformRetainedCents, 54_000);
});

test('a failed payout can be retried', () => {
  const { m, aid, payout, fund } = setup();
  fund();
  m.startWork(aid);
  m.payoutFailed(payout('on_start').id, 'bank account closed');
  assert.equal(payout('on_start').status, 'failed');
  m.retryPayout(payout('on_start').id);
  m.payoutConfirmed(payout('on_start').id);
  assert.equal(payout('on_start').status, 'paid');
});

test('disputes: only during the review window, one at a time, before pay is released', () => {
  const a = setup();
  a.toCompleted();
  a.advance(73);
  assert.throws(() => a.m.raiseDispute(a.aid, 'panels misaligned'), /review window has closed/);

  const b = setup();
  b.toCompleted();
  b.m.confirmCompletion(b.aid);
  assert.throws(() => b.m.raiseDispute(b.aid, 'panels misaligned'), /already been released/);

  const c = setup();
  c.toCompleted();
  c.m.raiseDispute(c.aid, 'panels misaligned');
  assert.throws(() => c.m.raiseDispute(c.aid, 'again'), /already open/);
  assert.equal(c.payout('on_completion').status, 'held');
  assert.throws(() => c.m.confirmCompletion(c.aid), /a dispute is open/);
  c.advance(73);
  assert.throws(() => c.m.releaseAfterReview(c.aid), /a dispute is open/);

  const d = setup();
  d.fund();
  d.m.startWork(d.aid);
  assert.throws(() => d.m.raiseDispute(d.aid, 'too slow'), /only completed work/);
});

test('dispute resolved in the technician’s favour releases full pay', () => {
  const { m, aid, tx, payout, toCompleted } = setup();
  toCompleted();
  const d = m.raiseDispute(aid, 'panels misaligned');
  assert.throws(() => m.resolveDispute(d.id, 'release', 'photos show correct layout'), IllegalTransitionError, 'must be under review first');
  m.startDisputeReview(d.id);
  m.resolveDispute(d.id, 'release', 'photos show correct layout');
  m.payoutConfirmed(payout('on_completion').id);
  assert.equal(m.store.disputes[d.id].status, 'resolved_release');
  assert.equal(tx().status, 'settled');
  assert.equal(tx().platformRetainedCents, 54_000);
});

test('partial refund comes out of the technician’s held pay', () => {
  const { m, aid, tx, payout, toCompleted } = setup();
  toCompleted();
  const d = m.raiseDispute(aid, 'one panel cracked');
  m.startDisputeReview(d.id);
  assert.throws(() => m.resolveDispute(d.id, 'partial_refund', 'too big', 180_000), /use a full refund instead/);
  m.resolveDispute(d.id, 'partial_refund', 'one panel cracked; $1,000 back', 100_000);

  const done = payout('on_completion');
  assert.equal(done.grossCents, 80_000);
  assert.equal(done.netCents, 76_000);
  assert.equal(done.status, 'processing');
  assert.equal(tx().status, 'partially_refunded');
  assert.equal(tx().refundedCents, 100_000);
  m.payoutConfirmed(done.id);
  assert.equal(tx().status, 'settled');
  // $3,960 in, $1,000 back, technician nets $1,710 + $760; platform keeps $490.
  assert.equal(tx().platformRetainedCents, 49_000);
});

test('full refund returns what escrow holds and reports what was already paid out', () => {
  const { m, aid, tx, payout, toCompleted } = setup();
  toCompleted();
  const d = m.raiseDispute(aid, 'system never worked');
  m.startDisputeReview(d.id);
  const r = m.resolveDispute(d.id, 'full_refund', 'installation failed inspection');
  assert.equal(r.status, 'resolved_full_refund');
  assert.equal(payout('on_completion').status, 'cancelled');
  assert.equal(r.refundedCents, 216_000, '$3,960 minus the $1,800 upfront payment');
  assert.equal(r.notRecoveredCents, 180_000, 'upfront pay needs recovering separately');
  assert.equal(tx().status, 'settled');
});

test('with no upfront share, a full refund returns everything', () => {
  const { m, aid, tx } = setup({ upfrontShare: 0 });
  m.paymentAuthorized(aid, new Date('2026-12-08T10:00:00Z'));
  m.captureEscrow(aid);
  m.startWork(aid);
  m.completeWork(aid, true);
  assert.equal(Object.values(m.store.payouts).length, 1);
  const d = m.raiseDispute(aid, 'never finished');
  m.startDisputeReview(d.id);
  m.resolveDispute(d.id, 'full_refund', 'work not delivered');
  assert.equal(tx().status, 'refunded');
  assert.equal(tx().refundedCents, 396_000);
});

test('withdrawing a dispute releases the held pay', () => {
  const { m, aid, payout, toCompleted } = setup();
  toCompleted();
  const d = m.raiseDispute(aid, 'misunderstanding');
  m.withdrawDispute(d.id);
  assert.equal(m.store.disputes[d.id].status, 'withdrawn');
  assert.equal(payout('on_completion').status, 'processing');
});

test('transaction rules: refunds never exceed escrow; settle needs final payouts and no dispute', () => {
  const base = { now: new Date('2026-12-05T00:00:00Z'), actor: 'system' as const, reason: 'x' };
  assert.equal(transactionMachine.next('captured', 'refund', { ...base, refundCents: 100, unrefundedCents: 100, escrowBalanceCents: 100 }), 'refunded');
  assert.equal(transactionMachine.next('captured', 'refund', { ...base, refundCents: 40, unrefundedCents: 100, escrowBalanceCents: 100 }), 'partially_refunded');
  assert.throws(() => transactionMachine.next('captured', 'refund', { ...base, refundCents: 80, unrefundedCents: 100, escrowBalanceCents: 50 }), /exceeds escrow balance/);
  assert.throws(() => transactionMachine.next('captured', 'settle', { ...base, payoutsFinal: false }), /payouts are still pending/);
  assert.throws(() => transactionMachine.next('captured', 'settle', { ...base, payoutsFinal: true, disputeOpen: true }), /dispute is open/);
  assert.throws(() => transactionMachine.next('settled', 'refund', base), IllegalTransitionError);
});

test('payout rules: no pay before funding or during a dispute; adjustments only go down', () => {
  const base = { now: new Date(), actor: 'system' as const, milestoneReached: true, escrowFunded: true };
  assert.equal(payoutMachine.next('scheduled', 'pay', base), 'processing');
  assert.throws(() => payoutMachine.next('scheduled', 'pay', { ...base, escrowFunded: false }), /escrow is not funded/);
  assert.throws(() => payoutMachine.next('scheduled', 'pay', { ...base, disputeOpen: true }), /dispute is open/);
  assert.throws(
    () => payoutMachine.next('held', 'adjust', { ...base, actor: 'platform', reason: 'x', newGrossCents: 200, currentGrossCents: 100 }),
    GuardFailedError,
  );
});

test('cancelling before work starts voids an authorized payment', () => {
  const { m, aid, tx } = setup();
  m.paymentAuthorized(aid, new Date('2026-12-08T10:00:00Z'));
  m.cancelJob('job_itel', 'business', 'customer postponed');
  assert.equal(tx().status, 'voided');
});

test('cancelling after capture but before work refunds everything', () => {
  const { m, tx, fund } = setup();
  fund();
  m.cancelJob('job_itel', 'business', 'customer postponed');
  assert.equal(tx().status, 'refunded');
  assert.equal(tx().refundedCents, 396_000);
});
