import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommend, effectiveStats, decayStats } from '../src/engine/index.ts';
import { updateStats, type OutcomeLabel } from '../src/feedback/index.ts';
import { itelInput, tech } from './fixtures.ts';

const unverified = (id: string, completed: number, onTime: number, ftp: number, avgRating: number, cancelled = 0) => {
  const t = tech(id, {}, { assigned: completed + cancelled, cancelledOrNoShow: cancelled }, { completed, onTime, firstTimePass: ftp, avgRating, ratings: completed });
  delete t.stats.byCategory.solar_install.platform; // imported history
  return t;
};

test('recency: counts halve every half-life', () => {
  const s = { ...tech('x', {}, {}, { completed: 40, onTime: 36, firstTimePass: 30, avgRating: 4.5, ratings: 20 }).stats, asOf: '2026-01-01T00:00:00Z' };
  const d = decayStats(s, '2026-04-01T00:00:00Z', 90); // 90 days later
  assert.equal(d.byCategory.solar_install.completed, 20);
  assert.equal(d.byCategory.solar_install.onTime, 18);
  assert.equal(d.asOf, '2026-04-01T00:00:00Z');
  // No asOf yet: nothing to decay, the clock starts now.
  const fresh = decayStats({ ...s, asOf: undefined }, '2026-04-01T00:00:00Z', 90);
  assert.equal(fresh.byCategory.solar_install.completed, 40);
});

test('recency: a new failure weighs more after old history has faded', () => {
  const at = '2026-12-01T10:00:00Z';
  const base = { ...tech('x', {}, {}, { completed: 40, onTime: 40, firstTimePass: 40, avgRating: 5, ratings: 40 }).stats, asOf: '2026-06-04T10:00:00Z' };
  const late: OutcomeLabel = {
    assignmentId: 'a', jobId: 'j', technicianId: 'x', offerReason: 'top_rank', offeredAt: at, status: 'completed',
    accepted: true, started: true, completed: true, onTime: false, firstTimePass: true, disputed: false, refundedCents: 0, technicianFault: false, success: true, final: true,
  };
  const noDecay = updateStats(base, late, { category: 'solar_install', businessId: 'itel' }).byCategory.solar_install;
  const decayed = updateStats(base, late, { category: 'solar_install', businessId: 'itel', at, halfLifeDays: 90 }).byCategory.solar_install;
  assert.ok(decayed.onTime / decayed.completed < noDecay.onTime / noDecay.completed);
  assert.equal(decayed.platform, decayed.completed, 'the new job and the faded old ones are all platform-observed');
});

test('history cap: unverified history counts as at most 20 jobs; platform jobs count in full', () => {
  const input = itelInput();
  const t = unverified('vet', 60, 50, 50, 4.5, 3);
  const e = effectiveStats(t, input).stats;
  assert.equal(e.byCategory.solar_install.completed, 20);
  assert.equal(e.cancelledOrNoShow, 1);
  const verified = tech('vet2', {}, {}, { completed: 60, onTime: 50, firstTimePass: 50, avgRating: 4.5, ratings: 60 });
  assert.equal(effectiveStats(verified, input).stats.byCategory.solar_install.completed, 60);
});

test('fraud signal: a flawless unverified record is capped hard and flagged', () => {
  const input = itelInput();
  const fake = unverified('fake', 40, 40, 40, 5);
  input.technicians.push(fake);
  input.quotes.push({ technicianId: 'fake', priceCents: 340_000, expiresAt: '2026-12-02T10:00:00Z' });
  const rec = recommend(input);
  const c = rec.ranked.find((r) => r.technicianId === 'fake')!;
  assert.equal(c.dataPoints, 5);
  assert.ok(c.riskFlags.some((f) => /flawless unverified record of 40 jobs/.test(f)));
  assert.equal(c.riskPenalty, 10);
  assert.equal(rec.top!.technicianId, 'crew_a', 'a real 42-job record still wins');
  // One honest blemish removes the flag but the 20-job cap still applies.
  const honest = effectiveStats(unverified('h', 40, 39, 40, 4.9), input);
  assert.equal(honest.flags.length, 0);
  assert.equal(Math.round(honest.stats.byCategory.solar_install.completed), 20);
});

test('exploration: on a sampled job, a close newcomer is offered first and labelled', () => {
  const input = itelInput();
  input.policy.exploration = { rate: 1, maxScoreGap: 20, maxDataPoints: 2 };
  const rec = recommend(input);
  assert.equal(rec.offerReason, 'exploration');
  assert.equal(rec.workflow.offerReason, 'exploration');
  assert.equal(rec.top!.technicianId, 'tech_new');
  assert.equal(rec.top!.rank, 1);
  assert.match(rec.top!.explanation, /^Exploration pick/);
  assert.equal(rec.decision, 'needs_review', 'a newcomer never has the evidence to auto-assign');
  // Too far behind: no exploration.
  input.policy.exploration.maxScoreGap = 5;
  assert.equal(recommend(input).offerReason, 'top_rank');
  // Sampling is deterministic per job.
  input.policy.exploration = { rate: 0.1, maxScoreGap: 20, maxDataPoints: 2 };
  assert.deepEqual(recommend(input), recommend(input));
});
