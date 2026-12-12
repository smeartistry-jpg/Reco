// Experiments: run scenarios x policies over several seeds and summarise each
// metric as a mean with a 95% confidence interval.

import type { EnginePolicy } from '../engine/types.ts';
import { runSimulation, POLICIES, type PolicyName, type RunMetrics } from './run.ts';
import { SCENARIOS } from './world.ts';

export interface Arm {
  label: string;
  policy: PolicyName;
  enginePolicy?: Partial<EnginePolicy>;
}

export interface Summary {
  mean: number;
  lo: number;
  hi: number;
}

export interface ArmResult {
  scenario: string;
  arm: string;
  seeds: number;
  metrics: Record<string, Summary>;
  tags: Record<string, { offerShare: number; goodRate: number }>;
  calibrationVerdicts: Record<string, number>;
}

/** The engine as it was before the simulator's recommendations (mvp-0.2.0). */
export const V02_POLICY: Partial<EnginePolicy> = {
  weights: { fit: 0.15, trackRecord: 0.3, reliability: 0.15, price: 0.15, proximity: 0.05, availability: 0.1, relationship: 0.1 },
  historyHalfLifeDays: 0,
  maxUnverifiedJobs: Infinity,
  perfectRecord: { minJobs: Infinity, capJobs: Infinity, penalty: 0 },
  exploration: { rate: 0, maxScoreGap: 0, maxDataPoints: 0 },
  autoAssignMinLead: 5,
  minConfidence: 0.6,
};

/** The current engine, the old one, and the current one with each change switched off in turn. */
export const ENGINE_VARIANTS: Arm[] = [
  { label: 'engine', policy: 'engine' },
  { label: 'engine_v0.2', policy: 'engine', enginePolicy: V02_POLICY },
  { label: 'engine_without_new_weights', policy: 'engine', enginePolicy: { weights: V02_POLICY.weights } },
  { label: 'engine_without_recency', policy: 'engine', enginePolicy: { historyHalfLifeDays: 0 } },
  { label: 'engine_without_history_cap', policy: 'engine', enginePolicy: { maxUnverifiedJobs: Infinity, perfectRecord: V02_POLICY.perfectRecord } },
  { label: 'engine_without_exploration', policy: 'engine', enginePolicy: { exploration: V02_POLICY.exploration } },
];

/** Auto-assign rules: minimum lead (points) x minimum confidence. */
export const AUTO_ASSIGN_ARMS: Arm[] = [0, 2, 5].flatMap((lead) =>
  [0.5, 0.6].map((conf) => ({ label: `engine_lead${lead}_conf${conf}`, policy: 'engine' as const, enginePolicy: { autoAssignMinLead: lead, minConfidence: conf } })),
);

export const BASELINE_ARMS: Arm[] = POLICIES.filter((p) => p !== 'engine').map((p) => ({ label: p, policy: p }));


const NUMERIC: (keyof RunMetrics)[] = [
  'fillRate', 'completionRate', 'goodRate', 'avgSuccessRegret', 'avgGoodRegret', 'avgPriceCents',
  'platformRevenueCents', 'offersPerJob', 'autoRate', 'autoFailRate', 'newcomerOfferShare',
  'goodNewcomersDiscovered', 'avgDaysToFirstOffer', 'top10Share',
];

export function summarise(xs: number[]): Summary {
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  const half = n > 1 ? (tCrit(n - 1) * sd) / Math.sqrt(n) : 0;
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return { mean: r(mean), lo: r(mean - half), hi: r(mean + half) };
}

// Two-sided 95% Student t critical values for small samples.
function tCrit(df: number): number {
  const t = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228];
  return df <= 10 ? t[df - 1] : df <= 30 ? 2.04 : 1.96;
}

export function runArm(scenario: string, arm: Arm, seeds: number[]): ArmResult {
  const runs = seeds.map((seed) => runSimulation({ scenario, policy: arm.policy, seed, enginePolicy: arm.enginePolicy }));
  return aggregate(scenario, arm.label, runs);
}

export function aggregate(scenario: string, label: string, runs: RunMetrics[]): ArmResult {
  const metrics: Record<string, Summary> = {};
  for (const k of NUMERIC) metrics[k] = summarise(runs.map((r) => r[k] as number));
  metrics.acceptErrorEnd = summarise(runs.map((r) => r.estimationError.acceptEnd));
  metrics.completeErrorEnd = summarise(runs.map((r) => r.estimationError.completeEnd));
  metrics.brier = summarise(runs.map((r) => r.calibration.brier));

  const tagNames = new Set(runs.flatMap((r) => Object.keys(r.tags)));
  const tags: ArmResult['tags'] = {};
  for (const tag of tagNames) {
    const offers = runs.reduce((s, r) => s + (r.tags[tag]?.offers ?? 0), 0);
    const accepted = runs.reduce((s, r) => s + (r.tags[tag]?.accepted ?? 0), 0);
    const good = runs.reduce((s, r) => s + (r.tags[tag]?.good ?? 0), 0);
    const allOffers = runs.reduce((s, r) => s + r.offersPerJob * (r.jobs - r.noMatch), 0);
    tags[tag] = { offerShare: round(offers / Math.max(1, allOffers)), goodRate: round(good / Math.max(1, accepted)) };
  }
  const calibrationVerdicts: Record<string, number> = {};
  for (const r of runs) calibrationVerdicts[r.calibration.verdict] = (calibrationVerdicts[r.calibration.verdict] ?? 0) + 1;
  return { scenario, arm: label, seeds: runs.length, metrics, tags, calibrationVerdicts };
}

export interface ExperimentOptions {
  seeds?: number[];
  scenarios?: string[];
  arms?: Arm[];
  onProgress?: (done: number, total: number, label: string) => void;
}

export function runExperiment(opts: ExperimentOptions = {}): ArmResult[] {
  const seeds = opts.seeds ?? [1, 2, 3, 4, 5];
  const scenarios = opts.scenarios ?? Object.keys(SCENARIOS);
  const arms = opts.arms ?? [...ENGINE_VARIANTS, ...BASELINE_ARMS];
  const out: ArmResult[] = [];
  const total = scenarios.length * arms.length;
  for (const sc of scenarios) {
    for (const arm of arms) {
      out.push(runArm(sc, arm, seeds));
      opts.onProgress?.(out.length, total, `${sc} / ${arm.label}`);
    }
  }
  return out;
}

const round = (v: number) => Math.round(v * 1000) / 1000;
