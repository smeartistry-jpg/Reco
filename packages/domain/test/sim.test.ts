import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSimulation, summarise, makeRng, SCENARIOS, type ScenarioConfig } from '../src/sim/index.ts';

const small: ScenarioConfig = { ...SCENARIOS.baseline, name: 'small', techCount: 25, jobsPerDay: 5, days: 20 };

test('sim: the same seed gives identical results', () => {
  const a = runSimulation({ scenario: small, policy: 'engine', seed: 7 });
  const b = runSimulation({ scenario: small, policy: 'engine', seed: 7 });
  assert.deepEqual(a, b);
  const c = runSimulation({ scenario: small, policy: 'engine', seed: 8 });
  assert.notDeepEqual(a, c);
});

test('sim: every policy sees the same jobs, and regret is never negative', () => {
  const runs = (['engine', 'random', 'cheapest', 'nearest', 'highest_rating'] as const).map((policy) => runSimulation({ scenario: small, policy, seed: 3 }));
  for (const r of runs) {
    assert.equal(r.jobs, runs[0].jobs);
    assert.ok(r.avgSuccessRegret >= 0 && r.avgGoodRegret >= 0);
    assert.ok(r.goodRate <= r.completionRate && r.completionRate <= r.fillRate && r.fillRate <= 1);
    assert.ok(r.offersPerJob >= 1 && r.offersPerJob <= 3);
  }
  const random = runs.find((r) => r.policy === 'random')!;
  assert.equal(random.autoRate, 0);
});

test('sim: cheapest picks cheaper technicians than the engine', () => {
  const e = runSimulation({ scenario: small, policy: 'engine', seed: 4 });
  const c = runSimulation({ scenario: small, policy: 'cheapest', seed: 4 });
  assert.ok(c.avgPriceCents < e.avgPriceCents);
});

test('sim: stress tags are tracked', () => {
  const r = runSimulation({ scenario: { ...small, name: 'inf', inflated: { count: 3 } }, policy: 'engine', seed: 2 });
  assert.ok(r.tags.inflated.offers > 0);
});

test('sim: summarise gives a mean with a t-based 95% interval', () => {
  assert.deepEqual(summarise([1, 1, 1]), { mean: 1, lo: 1, hi: 1 });
  const s = summarise([0, 1]);
  assert.equal(s.mean, 0.5);
  assert.equal(s.hi, Math.round((0.5 + (12.706 * Math.SQRT1_2) / Math.SQRT2) * 1000) / 1000);
  const rng = makeRng(1);
  assert.equal(makeRng(1).next(), rng.next());
});
