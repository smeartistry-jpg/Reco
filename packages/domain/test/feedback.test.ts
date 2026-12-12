import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommend, betaPosterior } from '../src/engine/index.ts';
import type { EngineTechnician } from '../src/engine/types.ts';
import { Marketplace, type Job, type Technician } from '../src/workflow.ts';
import { RecommendationLog, labelOffer, labelAll, FeedbackLoop, updateStats, calibrate, predictionPairs, type OutcomeLabel } from '../src/feedback/index.ts';
import { itelInput } from './fixtures.ts';

// Run the engine on the Itel job and wire the result into the workflow.
function scenario() {
  let clock = new Date('2026-12-01T10:00:00Z');
  const input = itelInput();
  const log = new RecommendationLog();
  const rec = recommend(input);
  log.record(rec, input);

  const wfTech = (id: string): Technician => ({
    id,
    status: 'active',
    history: [],
    identityVerified: true,
    credentials: [{ code: 'solar_installer_cert', expiresAt: '2028-01-01T00:00:00Z' }],
  });
  const job: Job = {
    id: input.job.id,
    businessId: 'itel',
    siteId: 'site_lekki',
    earliestStart: input.job.earliestStart,
    deadline: input.job.deadline,
    pricingMode: 'bid',
    budgetMaxCents: 400_000,
    requirementCount: 7,
    requiredCredentials: ['solar_installer_cert'],
    matchingRuns: 0,
    maxMatchingRuns: 3,
    status: 'draft',
    history: [],
  };
  const m = new Marketplace(
    { jobs: { [job.id]: job }, technicians: { crew_a: wfTech('crew_a'), crew_b: wfTech('crew_b'), tech_new: wfTech('tech_new') } },
    { now: () => clock },
  );
  m.postJob(job.id);
  m.startMatching(job.id);
  const aid = m.applyRecommendation(job.id, rec.workflow).activeAssignmentId!;
  const advance = (h: number) => {
    clock = new Date(clock.getTime() + h * 3_600_000);
  };
  const pool: Record<string, EngineTechnician> = Object.fromEntries(input.technicians.map((t) => [t.id, t]));
  const payout = (assignmentId: string, ms: 'on_start' | 'on_completion') =>
    Object.values(m.store.payouts).find((p) => p.assignmentId === assignmentId && p.milestone === ms)!;
  const runToPaid = (id: string) => {
    m.acceptOffer(id);
    m.paymentAuthorized(id, new Date('2026-12-08T10:00:00Z'));
    m.captureEscrow(id);
    m.startWork(id);
    m.payoutConfirmed(payout(id, 'on_start').id);
    m.completeWork(id, true);
    m.confirmCompletion(id);
    m.payoutConfirmed(payout(id, 'on_completion').id);
  };
  return { input, rec, log, m, aid, advance, pool, payout, runToPaid };
}

test('step 1: every candidate carries P(accept) x P(complete) = P(success)', () => {
  const { rec } = scenario();
  const a = rec.top!;
  assert.equal(a.technicianId, 'crew_a');
  // 50 of 55 offers accepted with prior 0.7 x 10: (7 + 50) / 65.
  assert.equal(a.success!.pAccept, round3((7 + 50) / 65));
  assert.equal(a.success!.pComplete, round3(1 - a.estimates!.cancellation));
  assert.equal(a.success!.pSuccess, round3(((7 + 50) / 65) * (1 - betaPosterior(1, 50, { mean: 0.08, strength: 10 }).mean)));
  assert.ok(rec.expectedOutcome!.pSuccess > 0.8);
  assert.match(a.explanation, /likely to accept and complete/);
  // A newcomer with no offer history sits at the prior.
  const n = rec.ranked.find((c) => c.technicianId === 'tech_new')!;
  assert.equal(n.success!.pAccept, 0.7);
});

test('step 1: low estimated success sends the job to review', () => {
  const input = itelInput();
  input.policy.minSuccessProbability = 0.95;
  const rec = recommend(input);
  assert.equal(rec.decision, 'needs_review');
  assert.ok(rec.decisionReasons.some((r) => /estimated success \d+% is under 95%/.test(r)));
});

test('step 2: the log keeps a frozen point-in-time snapshot of every candidate', () => {
  const { log, rec, input, pool } = scenario();
  const snap = log.get(rec.id)!;
  assert.equal(snap.candidates.length, 9, 'ranked and rejected');
  assert.equal(snap.category, 'solar_install');
  assert.equal(snap.candidates.find((c) => c.technicianId === 'crew_a')!.stats.byCategory.solar_install.completed, 42);
  // Later changes to live stats do not leak into the snapshot.
  pool.crew_a.stats.byCategory.solar_install.completed = 999;
  input.technicians[0].stats.offered = 999;
  assert.equal(log.candidate(rec.id, 'crew_a')!.stats.byCategory.solar_install.completed, 42);
  assert.throws(() => {
    (snap.candidates as unknown as unknown[]).push({});
  }, TypeError);
  // Recording the same run again is a no-op.
  assert.equal(log.record(rec, itelInput()), snap);
});

test('step 3: a completed, confirmed job yields a final success label linked to its recommendation', () => {
  const { m, aid, rec, runToPaid } = scenario();
  assert.equal(labelOffer(m.store, aid).final, false, 'offer not answered yet');
  runToPaid(aid);
  const l = labelOffer(m.store, aid);
  assert.equal(l.recommendationId, rec.id);
  assert.equal(l.offerReason, 'top_rank');
  assert.deepEqual(
    { accepted: l.accepted, started: l.started, completed: l.completed, onTime: l.onTime, firstTimePass: l.firstTimePass, success: l.success, final: l.final },
    { accepted: true, started: true, completed: true, onTime: true, firstTimePass: true, success: true, final: true },
  );
  assert.equal(l.acceptLatencyHours, 0);
});

test('step 3: completed but still inside the review window is not final', () => {
  const { m, aid, payout } = scenario();
  m.acceptOffer(aid);
  m.paymentAuthorized(aid, new Date('2026-12-08T10:00:00Z'));
  m.captureEscrow(aid);
  m.startWork(aid);
  m.payoutConfirmed(payout(aid, 'on_start').id);
  m.completeWork(aid, true);
  assert.equal(labelOffer(m.store, aid).final, false);
  const d = m.raiseDispute(aid, 'panel cracked');
  m.startDisputeReview(d.id);
  m.resolveDispute(d.id, 'partial_refund', 'one panel replaced at cost', 50_000);
  const l = labelOffer(m.store, aid);
  assert.equal(l.final, true);
  assert.equal(l.firstTimePass, false);
  assert.equal(l.refundedCents, 50_000);
  assert.equal(l.success, true, 'still accepted and completed');
});

test('step 3: declines and walk-offs are labelled', () => {
  const s = scenario();
  s.advance(1);
  const job = s.m.declineOffer(s.aid, 'booked');
  const declined = labelOffer(s.m.store, s.aid);
  assert.deepEqual({ accepted: declined.accepted, success: declined.success, final: declined.final }, { accepted: false, success: false, final: true });

  assert.equal(job.status, 'matching');
  const second = s.m.applyRecommendation(job.id, { recommendationId: s.rec.id, decision: 'auto_assign', top: { technicianId: 'crew_b', priceCents: 320_000, eligible: true } }).activeAssignmentId!;
  s.m.acceptOffer(second);
  s.m.paymentAuthorized(second, new Date('2026-12-08T10:00:00Z'));
  s.m.captureEscrow(second);
  s.m.startWork(second);
  s.m.abandonWork(second, 'business', 'crew left site');
  const walked = labelOffer(s.m.store, second);
  assert.equal(walked.technicianFault, true);
  assert.equal(walked.success, false);
  assert.equal(labelAll(s.m.store).length, 2);
});

test('step 4: final outcomes update track records once, and the next run sees them', () => {
  const { m, aid, log, pool, runToPaid, input } = scenario();
  const loop = new FeedbackLoop(log);
  assert.deepEqual(loop.ingest(labelAll(m.store), pool), [], 'nothing final yet');
  runToPaid(aid);
  assert.deepEqual(loop.ingest(labelAll(m.store), pool, { ratings: { [aid]: 5 } }), [aid]);
  assert.deepEqual(loop.ingest(labelAll(m.store), pool), [], 'idempotent');

  const s = pool.crew_a.stats;
  assert.equal(s.offered, 56);
  assert.equal(s.acceptedOffers, 51);
  assert.equal(s.assigned, 51);
  assert.equal(s.byCategory.solar_install.completed, 43);
  assert.equal(s.byCategory.solar_install.onTime, 42);
  assert.equal(s.byCategory.solar_install.ratingCount, 31);
  assert.equal(s.jobsByBusiness.itel, 7);

  const next = recommend({ ...input, technicians: Object.values(pool), now: '2026-12-01T12:00:00Z' });
  assert.equal(next.ranked.find((c) => c.technicianId === 'crew_a')!.dataPoints, 43);
});

test('step 4: a technician fault raises the cancellation estimate', () => {
  const base = itelInput().technicians.find((t) => t.id === 'crew_b')!.stats;
  const walkOff: OutcomeLabel = {
    assignmentId: 'x', jobId: 'j', technicianId: 'crew_b', offerReason: 'top_rank', offeredAt: '', status: 'abandoned',
    accepted: true, started: true, completed: false, disputed: false, refundedCents: 0, technicianFault: true, success: false, final: true,
  };
  const after = updateStats(base, walkOff, { category: 'solar_install', businessId: 'itel' });
  assert.equal(after.cancelledOrNoShow, base.cancelledOrNoShow + 1);
  assert.equal(after.byCategory.solar_install.completed, base.byCategory.solar_install.completed);
  assert.throws(() => updateStats(base, { ...walkOff, final: false }, { category: 'solar_install', businessId: 'itel' }), /not final/);
});

test('step 5: calibration joins logged predictions to outcomes', () => {
  const { m, aid, log, runToPaid } = scenario();
  runToPaid(aid);
  const pairs = predictionPairs(log, labelAll(m.store));
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].actual, true);
  const report = calibrate(pairs);
  assert.equal(report.verdict, 'not_enough_data');
  assert.ok(report.notes.some((n) => /no exploration offers yet/.test(n)));
});

test('step 5: calibration spots over-confidence', () => {
  // Deterministic synthetic history: honest at 60%, over-confident at 90% (only 60% happen).
  const pairs = [
    ...Array.from({ length: 100 }, (_, i) => ({ predicted: 0.6, actual: i % 10 < 6 })),
    ...Array.from({ length: 100 }, (_, i) => ({ predicted: 0.9, actual: i % 10 < 6 })),
  ];
  const r = calibrate(pairs);
  assert.equal(r.verdict, 'miscalibrated');
  const high = r.bins.find((b) => b.lower === 0.8)!;
  assert.deepEqual({ count: high.count, meanPredicted: high.meanPredicted, observedRate: high.observedRate }, { count: 100, meanPredicted: 0.9, observedRate: 0.6 });
  const mid = r.bins.find((b) => b.lower === 0.6)!;
  assert.equal(mid.observedRate, 0.6);
  assert.ok(r.notes.some((n) => /predicted 90% but 60% happened/.test(n)));

  const honest = calibrate(Array.from({ length: 100 }, (_, i) => ({ predicted: 0.6, actual: i % 10 < 6 })));
  assert.equal(honest.verdict, 'well_calibrated');
  assert.equal(honest.brier, 0.24);
});

const round3 = (v: number) => Math.round(v * 1000) / 1000;
