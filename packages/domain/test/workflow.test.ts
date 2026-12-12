import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Marketplace, type Job, type Technician } from '../src/workflow.ts';
import { GuardFailedError, IllegalTransitionError } from '../src/machine.ts';

// Itel posts an 8 kW rooftop solar install; Crew A and Crew B are candidates.
function setup(opts: { maxRuns?: number; crewBInsuranceExpires?: string } = {}) {
  let clock = new Date('2026-12-01T10:00:00Z');
  const tech = (id: string, insuranceExpires = '2027-06-01T00:00:00Z'): Technician => ({
    id,
    status: 'active',
    history: [],
    identityVerified: true,
    credentials: [
      { code: 'solar_installer_cert', expiresAt: '2028-01-01T00:00:00Z' },
      { code: 'liability_insurance', expiresAt: insuranceExpires },
    ],
  });
  const job: Job = {
    id: 'job_itel',
    businessId: 'itel',
    siteId: 'site_lekki',
    earliestStart: '2026-12-03T08:00:00Z',
    deadline: '2026-12-11T18:00:00Z',
    pricingMode: 'bid',
    budgetMaxCents: 400_000,
    requirementCount: 4,
    requiredCredentials: ['solar_installer_cert', 'liability_insurance'],
    matchingRuns: 0,
    maxMatchingRuns: opts.maxRuns ?? 3,
    status: 'draft',
    history: [],
  };
  const m = new Marketplace(
    {
      jobs: { [job.id]: job },
      technicians: { crew_a: tech('crew_a'), crew_b: tech('crew_b', opts.crewBInsuranceExpires) },
    },
    { now: () => clock },
  );
  const advance = (hours: number) => {
    clock = new Date(clock.getTime() + hours * 3_600_000);
  };
  return { m, advance };
}

/** Provider callbacks: authorize the business's payment and capture it into escrow. */
const fund = (m: Marketplace, aid: string) => {
  m.paymentAuthorized(aid, new Date('2026-12-08T10:00:00Z'));
  m.captureEscrow(aid);
};
const payoutOf = (m: Marketplace, milestone: 'on_start' | 'on_completion') =>
  Object.values(m.store.payouts).find((p) => p.milestone === milestone)!;

const crewA = { technicianId: 'crew_a', priceCents: 360_000, eligible: true };
const crewB = { technicianId: 'crew_b', priceCents: 320_000, eligible: true };

test('happy path: post, auto-assign, accept, start, complete, with money flowing', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const job = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA });
  assert.equal(job.status, 'assigned');
  const aid = job.activeAssignmentId!;

  m.acceptOffer(aid);
  const tx = Object.values(m.store.transactions)[0];
  assert.equal(tx.status, 'pending');
  assert.equal(tx.amountCents, 396_000, '$3,600 + 10% business fee');
  assert.throws(() => m.startWork(aid), /payment is not yet secured in escrow/);

  fund(m, aid);
  assert.equal(m.store.transactions[tx.id].status, 'captured');
  assert.equal(m.store.transactions[tx.id].capturedCents, 396_000);

  m.startWork(aid);
  assert.equal(m.store.jobs.job_itel.status, 'in_progress');
  assert.equal(payoutOf(m, 'on_start').status, 'processing');
  m.payoutConfirmed(payoutOf(m, 'on_start').id);
  assert.equal(payoutOf(m, 'on_completion').status, 'scheduled');

  m.completeWork(aid, true);
  assert.equal(m.store.jobs.job_itel.status, 'completed');
  assert.equal(payoutOf(m, 'on_completion').status, 'scheduled', 'waits for confirmation or the review window');

  m.confirmCompletion(aid);
  m.payoutConfirmed(payoutOf(m, 'on_completion').id);
  assert.ok(Object.values(m.store.payouts).every((p) => p.status === 'paid'));
  assert.equal(
    Object.values(m.store.payouts).reduce((s, p) => s + p.netCents, 0),
    342_000,
    'technician nets $3,600 minus 5%',
  );
  const settled = m.store.transactions[tx.id];
  assert.equal(settled.status, 'settled');
  assert.equal(settled.platformRetainedCents, 54_000, 'platform keeps 10% + 5%');
  assert.deepEqual(
    m.store.jobs.job_itel.history.map((h) => h.to),
    ['posted', 'matching', 'assigned', 'in_progress', 'completed'],
  );
});

test('alternate: technician declines, job rematches, second technician takes it', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const first = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA }).activeAssignmentId!;
  const job = m.declineOffer(first, 'booked elsewhere');
  assert.equal(job.status, 'matching');
  assert.equal(job.matchingRuns, 2);
  assert.equal(job.activeAssignmentId, undefined);
  assert.equal(m.store.assignments[first].status, 'declined');

  const second = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewB }).activeAssignmentId!;
  m.acceptOffer(second);
  assert.equal(m.store.assignments[second].status, 'accepted');
});

test('alternate: offer expires and reruns are exhausted, so a person reviews', () => {
  const { m, advance } = setup({ maxRuns: 1 });
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const aid = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA }).activeAssignmentId!;
  assert.throws(() => m.expireOffer(aid), /offer is still open/);
  advance(5);
  assert.throws(() => m.acceptOffer(aid), /offer has expired/);
  const job = m.expireOffer(aid);
  assert.equal(job.status, 'in_review');
  m.approveCandidate('job_itel', crewB, 'business');
  assert.equal(m.store.jobs.job_itel.status, 'assigned');
});

test('alternate: no match, business revises and reposts', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  assert.equal(m.applyRecommendation('job_itel', { decision: 'no_match' }).status, 'no_match');
  assert.equal(m.reviseJob('job_itel').status, 'draft');
  assert.equal(m.postJob('job_itel').status, 'posted');
});

test('review: picking an ineligible candidate is blocked', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  m.applyRecommendation('job_itel', { decision: 'needs_review' });
  assert.throws(() => m.approveCandidate('job_itel', { ...crewB, eligible: false }), /did not pass the hard filters/);
  assert.equal(m.store.jobs.job_itel.status, 'in_review');
});

test('credentials that lapse before the deadline block acceptance', () => {
  const { m } = setup({ crewBInsuranceExpires: '2026-12-05T00:00:00Z' });
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const aid = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewB }).activeAssignmentId!;
  assert.throws(() => m.acceptOffer(aid), /credential is missing or expires during the job/);
});

test('alternate: technician abandons mid-job, incident opened, unpaid pay cancelled, job rematched', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const aid = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA }).activeAssignmentId!;
  m.acceptOffer(aid);
  fund(m, aid);
  m.startWork(aid);
  m.payoutConfirmed(payoutOf(m, 'on_start').id);
  const job = m.abandonWork(aid, 'business', 'crew left site on day 1');
  assert.equal(job.status, 'matching');
  assert.equal(m.store.assignments[aid].status, 'abandoned');
  const inc = Object.values(m.store.incidents);
  assert.equal(inc.length, 1);
  assert.equal(inc[0].type, 'abandoned');
  const byMilestone = Object.fromEntries(Object.values(m.store.payouts).map((p) => [p.milestone, p.status]));
  assert.deepEqual(byMilestone, { on_start: 'paid', on_completion: 'cancelled' });
  // Escrow returns everything not already paid: $3,960 - $1,800 = $2,160.
  const tx = Object.values(m.store.transactions)[0];
  assert.equal(tx.refundedCents, 216_000);
  assert.equal(tx.status, 'settled');
  assert.equal(tx.platformRetainedCents, 9_000, 'platform keeps only the 5% fee on the upfront payment');
});

test('cancelling an assigned job withdraws the offer', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const aid = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA }).activeAssignmentId!;
  m.cancelJob('job_itel', 'business', 'customer postponed');
  assert.equal(m.store.jobs.job_itel.status, 'cancelled');
  assert.equal(m.store.assignments[aid].status, 'cancelled');
});

test('cancelling after acceptance voids the charge and cancels payouts', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const aid = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA }).activeAssignmentId!;
  m.acceptOffer(aid);
  m.cancelJob('job_itel', 'business', 'customer postponed');
  assert.equal(Object.values(m.store.transactions)[0].status, 'voided');
  assert.ok(Object.values(m.store.payouts).every((p) => p.status === 'cancelled'));
});

test('business cannot cancel work in progress; platform can, and escrow is refunded', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const aid = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA }).activeAssignmentId!;
  m.acceptOffer(aid);
  fund(m, aid);
  m.startWork(aid);
  assert.throws(() => m.cancelJob('job_itel', 'business', 'too slow'), GuardFailedError);
  m.cancelJob('job_itel', 'platform', 'safety stop');
  assert.equal(m.store.assignments[aid].status, 'cancelled');
  const tx = Object.values(m.store.transactions)[0];
  assert.equal(tx.status, 'partially_refunded', 'upfront pay is already on its way to the technician');
  assert.equal(tx.refundedCents, 216_000);
  m.payoutConfirmed(payoutOf(m, 'on_start').id);
  assert.equal(m.store.transactions[tx.id].status, 'settled');
});

test('suspending a technician pulls their pending offers and rematches the job', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const aid = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA }).activeAssignmentId!;
  const { technician, inProgress } = m.suspendTechnician('crew_a', 'failed safety audit');
  assert.equal(technician.status, 'suspended');
  assert.deepEqual(inProgress, []);
  assert.equal(m.store.assignments[aid].status, 'cancelled');
  assert.equal(m.store.jobs.job_itel.status, 'matching');
  assert.throws(() => m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA }), /suspended, cannot receive offers/);
});

test('operations are atomic: a failed step leaves nothing half-changed', () => {
  const { m } = setup();
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const before = structuredClone(m.store);
  // Job moves to assigned, then offer creation fails because the candidate is ineligible.
  assert.throws(() => m.applyRecommendation('job_itel', { decision: 'auto_assign', top: { ...crewA, eligible: false } }));
  assert.deepEqual(m.store, before);
});

test('illegal moves are rejected with the allowed alternatives', () => {
  const { m } = setup();
  assert.throws(
    () => m.startMatching('job_itel'),
    (e: unknown) => e instanceof IllegalTransitionError && e.from === 'draft' && e.allowedEvents.includes('post'),
  );
  m.postJob('job_itel');
  m.startMatching('job_itel');
  const aid = m.applyRecommendation('job_itel', { decision: 'auto_assign', top: crewA }).activeAssignmentId!;
  assert.throws(() => m.startWork(aid), /assignment is offered/);
  assert.throws(() => m.completeWork(aid, true), IllegalTransitionError);
});
