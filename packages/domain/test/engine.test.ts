import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommend, betaPosterior, priceFor } from '../src/engine/index.ts';
import { itelInput, tech } from './fixtures.ts';
import { Marketplace, type Job } from '../src/workflow.ts';

test('Itel: hard filters reject with a reason for each gap', () => {
  const rec = recommend(itelInput());
  const why = Object.fromEntries(rec.rejected.map((r) => [r.technicianId, r.failedFilters]));
  assert.deepEqual(why.tech_d, ['missing solar installer cert']);
  assert.match(why.tech_e[0], /outside 50 km service area/);
  assert.match(why.tech_f[0], /liability insurance expires 2026-12-05, before the deadline/);
  assert.deepEqual(why.tech_g, ['no quote submitted']);
  assert.deepEqual(why.tech_h, ['blocked by this business']);
  assert.equal(rec.candidatesConsidered, 9);
  assert.equal(rec.candidatesEligible, 4);
});

test('Itel: Crew A ranks first and is auto-assigned at its quote', () => {
  const rec = recommend(itelInput());
  assert.equal(rec.top?.technicianId, 'crew_a');
  assert.equal(rec.decision, 'auto_assign');
  assert.deepEqual(rec.shortlist.map((c) => c.technicianId), ['crew_a', 'crew_b', 'tech_c']);
  assert.equal(rec.price?.jobPriceCents, 360_000);
  assert.equal(rec.price?.platformRevenueCents, 54_000);
  assert.equal(rec.price?.technicianNetCents, 342_000);
  assert.equal(rec.expectedOutcome?.plannedStart, '2026-12-04T08:00:00.000Z');
  assert.equal(rec.expectedOutcome?.completeBy, '2026-12-06T08:00:00.000Z');
  assert.ok(rec.confidence >= 0.6);
  assert.match(rec.top!.explanation, /42 solar install jobs/);
});

test('deterministic: input order and repeated runs give identical output', () => {
  const a = recommend(itelInput());
  const shuffled = itelInput();
  shuffled.technicians.reverse();
  shuffled.quotes.reverse();
  assert.deepEqual(recommend(shuffled), a);
  assert.deepEqual(recommend(itelInput()), a);
});

test('ties break by technician id', () => {
  const input = itelInput();
  const twin = structuredClone(input.technicians.find((t) => t.id === 'crew_a')!);
  twin.id = 'crew_0';
  twin.name = 'Crew 0';
  input.technicians.push(twin);
  input.quotes.push({ technicianId: 'crew_0', priceCents: 360_000, expiresAt: '2026-12-02T10:00:00Z' });
  const rec = recommend(input);
  assert.equal(rec.shortlist[0].total, rec.shortlist[1].total);
  assert.deepEqual(rec.shortlist.slice(0, 2).map((c) => c.technicianId), ['crew_0', 'crew_a']);
});

test('Bayesian track record: newcomers are pulled toward the prior, veterans judged on their record', () => {
  const prior = { mean: 0.85, strength: 10 };
  const one = betaPosterior(1, 1, prior);
  const many = betaPosterior(97, 100, prior);
  assert.ok(one.mean > 0.85 && one.mean < 0.9, `1 of 1 gives ${one.mean}`);
  assert.ok(many.mean > 0.95);
  assert.ok(one.sd > many.sd * 2, 'thin history carries more uncertainty');
  const none = betaPosterior(0, 0, prior);
  assert.equal(none.mean, 0.85);
});

test('a perfect but tiny record does not outrank a strong long record on track record', () => {
  const rec = recommend(itelInput());
  const a = rec.ranked.find((c) => c.technicianId === 'crew_a')!;
  const n = rec.ranked.find((c) => c.technicianId === 'tech_new')!;
  assert.ok(a.factors!.trackRecord > n.factors!.trackRecord);
  assert.ok(n.riskFlags.some((f) => f.startsWith('limited history')));
});

test('close race goes to review with the reason', () => {
  const input = itelInput();
  input.policy.autoAssignMinLead = 15;
  const rec = recommend(input);
  assert.equal(rec.decision, 'needs_review');
  assert.ok(rec.decisionReasons.some((r) => /lead of .* points is under 15/.test(r)));
});

test('high-value jobs and low risk tolerance force review', () => {
  const input = itelInput();
  input.policy.maxAutoJobValueCents = 300_000;
  assert.ok(recommend(input).decisionReasons.some((r) => /needs human approval/.test(r)));

  const risky = itelInput();
  risky.technicians.find((t) => t.id === 'crew_a')!.openIncidents = [{ severity: 'medium', type: 'late' }];
  risky.business.riskTolerance = 'low';
  const rec = recommend(risky);
  // Crew A drops 8 points but still leads; its medium risk exceeds a low tolerance.
  assert.equal(rec.top?.technicianId, 'crew_a');
  assert.equal(rec.decision, 'needs_review');
  assert.ok(rec.decisionReasons.some((r) => /risk exceeds/.test(r)));
});

test('only one eligible technician always goes to review', () => {
  const input = itelInput();
  input.technicians = input.technicians.filter((t) => t.id === 'crew_a');
  const rec = recommend(input);
  assert.equal(rec.decision, 'needs_review');
  assert.ok(rec.decisionReasons.includes('only one eligible technician'));
});

test('no match explains the most common blocker', () => {
  const input = itelInput();
  for (const t of input.technicians) t.credentials = t.credentials.filter((c) => c.code !== 'solar_installer_cert');
  const rec = recommend(input);
  assert.equal(rec.decision, 'no_match');
  assert.match(rec.decisionReasons[0], /most common blocker: missing solar installer cert \(\d+ of 9\)/);
  assert.equal(rec.workflow.top, undefined);
});

test('over-budget quotes, expired quotes and lapsed availability are filtered', () => {
  const input = itelInput();
  input.quotes.find((q) => q.technicianId === 'crew_a')!.priceCents = 450_000;
  input.quotes.find((q) => q.technicianId === 'crew_b')!.expiresAt = '2026-12-01T09:00:00Z';
  input.technicians.find((t) => t.id === 'tech_new')!.availability = [{ start: '2026-12-11T10:00:00Z', end: '2026-12-11T18:00:00Z' }];
  const why = Object.fromEntries(recommend(input).rejected.map((r) => [r.technicianId, r.failedFilters.join('; ')]));
  assert.match(why.crew_a, /over the \$4,000 budget/);
  assert.match(why.crew_b, /quote has expired/);
  assert.match(why.tech_new, /no 16h opening before the deadline/);
});

test('rate card pricing adds travel and fees respect the minimum', () => {
  const input = itelInput();
  input.job.pricingMode = 'rate_card';
  input.job.budgetMaxCents = undefined;
  input.technicians = [
    tech('rc_1', { rateCards: [{ category: 'solar_install', unit: 'kW', priceCents: 42_000 }], travelFeeCents: 5_000 }),
  ];
  const rec = recommend(input);
  assert.equal(rec.top?.priceCents, 8 * 42_000 + 5_000);

  const small = priceFor(20_000, input);
  assert.equal(small.platformRevenueCents, 5_000, 'minimum platform fee applies');
  assert.equal(small.technicianFeeCents, 1_000);
  assert.equal(small.businessFeeCents, 4_000);
});

test('price outside the market range is flagged', () => {
  const input = itelInput();
  assert.deepEqual(priceFor(360_000, input).flags, []);
  assert.match(priceFor(450_000, input).flags[0], /above the usual range/);
});

test('engine output drives the state machine end to end', () => {
  const rec = recommend(itelInput());
  const job: Job = {
    id: 'job_itel_solar',
    businessId: 'itel',
    siteId: 'site_lekki',
    earliestStart: '2026-12-03T08:00:00Z',
    deadline: '2026-12-11T18:00:00Z',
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
    {
      jobs: { [job.id]: job },
      technicians: {
        crew_a: { id: 'crew_a', status: 'active', history: [], identityVerified: true, credentials: [{ code: 'solar_installer_cert', expiresAt: '2028-01-01T00:00:00Z' }] },
      },
    },
    { now: () => new Date('2026-12-01T10:00:00Z') },
  );
  m.postJob(job.id);
  m.startMatching(job.id);
  const after = m.applyRecommendation(job.id, rec.workflow);
  assert.equal(after.status, 'assigned');
  assert.equal(m.store.assignments[after.activeAssignmentId!].agreedPriceCents, 360_000);
});
