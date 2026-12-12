// The MVP recommendation engine: filter, score, price, estimate confidence, decide.
// Pure and deterministic: same input (including `now`) gives the same output.

import type {
  CandidateResult,
  EngineInput,
  EnginePolicy,
  ExpectedOutcome,
  FeeTerms,
  PriceBreakdown,
  Recommendation,
} from './types.ts';
import { runFilters } from './filters.ts';
import { assessRisk, estimate, factorScores, marketRange, weightedTotal, type Estimates } from './scoring.ts';
import { clamp, day, hashUnit, hours, iso, money, ms, pct, round } from './math.ts';

export const ENGINE_VERSION = 'mvp-0.3.0';

export const DEFAULT_POLICY: EnginePolicy = {
  // Quality-first: the simulator showed price-heavy weights pick cheaper, weaker technicians.
  weights: { fit: 0.15, trackRecord: 0.45, reliability: 0.2, price: 0.05, proximity: 0.02, availability: 0.08, relationship: 0.05 },
  autoAssignMinScore: 75,
  // The simulator found the 5-point lead rule blocked 96% of jobs without lowering failures.
  autoAssignMinLead: 0,
  minConfidence: 0.5,
  maxAutoJobValueCents: 1_000_000,
  shortlistSize: 3,
  maxDistanceKm: 100,
  workdayHours: 8,
  minRating: 4.5,
  minSuccessProbability: 0.6,
  historyHalfLifeDays: 90,
  maxUnverifiedJobs: 20,
  perfectRecord: { minJobs: 10, capJobs: 5, penalty: 10 },
  exploration: { rate: 0.1, maxScoreGap: 10, maxDataPoints: 2 },
  priors: {
    acceptance: { mean: 0.7, strength: 10 },
    onTime: { mean: 0.85, strength: 10 },
    firstTimePass: { mean: 0.85, strength: 10 },
    cancellation: { mean: 0.08, strength: 10 },
    rating: { mean: 4.2, strength: 5 },
  },
};

export const DEFAULT_FEES: FeeTerms = { businessFeePct: 0.1, technicianFeePct: 0.05, minPlatformFeeCents: 5_000 };

interface Scored {
  result: CandidateResult;
  est: Estimates;
}

export function recommend(input: EngineInput): Recommendation {
  const { job, policy } = input;
  // Sort input so the order technicians arrive in can never change the outcome.
  const pool = [...input.technicians].sort((a, b) => a.id.localeCompare(b.id));

  const eligible: Scored[] = [];
  const rejected: CandidateResult[] = [];

  for (const t of pool) {
    const f = runFilters(t, input);
    if (f.failed.length) {
      rejected.push({
        technicianId: t.id,
        name: t.name,
        eligible: false,
        failedFilters: f.failed,
        riskFlags: [],
        dataPoints: t.stats.byCategory[job.category]?.completed ?? 0,
        explanation: `Not eligible: ${f.failed.join('; ')}.`,
      });
      continue;
    }
    const est = estimate(t, input);
    const factors = factorScores(t, input, est, { priceCents: f.priceCents!, feasibleStart: f.feasibleStart!, distanceKm: f.distanceKm });
    const risk = assessRisk(t, input, est, f.priceCents!);
    const total = round(clamp(weightedTotal(factors, policy.weights) - risk.penalty));
    eligible.push({
      est,
      result: {
        technicianId: t.id,
        name: t.name,
        eligible: true,
        failedFilters: [],
        priceCents: f.priceCents,
        feasibleStart: f.feasibleStart,
        factors,
        riskPenalty: risk.penalty,
        riskLevel: risk.level,
        riskFlags: risk.flags,
        total,
        dataPoints: est.dataPoints,
        estimates: {
          onTime: round(est.onTime, 3),
          firstTimePass: round(est.firstTimePass, 3),
          cancellation: round(est.cancellation, 3),
          rating: round(est.rating, 2),
        },
        success: {
          pAccept: round(est.acceptance, 3),
          pComplete: round(1 - est.cancellation, 3),
          pSuccess: round(est.acceptance * (1 - est.cancellation), 3),
        },
        explanation: '',
      },
    });
  }

  // Rank: score high to low, ties broken by technician id.
  eligible.sort((a, b) => b.result.total! - a.result.total! || a.result.technicianId.localeCompare(b.result.technicianId));
  const explored = explorationPick(eligible, input);
  if (explored > 0) eligible.unshift(...eligible.splice(explored, 1));
  eligible.forEach((s, i) => {
    s.result.rank = i + 1;
    s.result.explanation = (explored > 0 && i === 0 ? 'Exploration pick, a promising newcomer close to the top. ' : '') + explain(s, input);
  });
  const offerReason = explored > 0 ? 'exploration' : 'top_rank';

  const id = `rec_${job.id}_${input.now}`;
  const base = {
    id,
    jobId: job.id,
    engineVersion: ENGINE_VERSION,
    generatedAt: input.now,
    candidatesConsidered: pool.length,
    candidatesEligible: eligible.length,
    rejected,
  };

  if (eligible.length === 0) {
    return {
      ...base,
      decision: 'no_match',
      decisionReasons: [noMatchReason(rejected)],
      shortlist: [],
      ranked: [],
      confidence: 0,
      confidenceReasons: ['nobody passed the hard filters'],
      workflow: { recommendationId: id, decision: 'no_match' },
    };
  }

  const top = eligible[0];
  const runnerUp = eligible[1];
  const price = priceFor(top.result.priceCents!, input);
  const conf = confidence(top, runnerUp, eligible.length);
  const { decision, reasons } = decide(top, runnerUp, conf.value, price, input);
  if (offerReason === 'exploration') reasons.unshift('exploration: offering a promising newcomer within reach of the top score');

  return {
    ...base,
    decision,
    decisionReasons: reasons,
    offerReason,
    top: top.result,
    shortlist: eligible.slice(0, policy.shortlistSize).map((s) => s.result),
    ranked: eligible.map((s) => s.result),
    price,
    expectedOutcome: expectedOutcome(top, input),
    confidence: conf.value,
    confidenceReasons: conf.reasons,
    workflow: { recommendationId: id, decision, offerReason, top: { technicianId: top.result.technicianId, priceCents: top.result.priceCents!, eligible: true } },
  };
}

// ---------- Exploration ----------

/**
 * On a deterministic share of jobs, move the best-ranked newcomer to the front
 * when they are within reach of the top score and clear the success floor.
 * Returns the newcomer's index, or -1. Newcomers get history; we learn who is good.
 */
function explorationPick(eligible: Scored[], input: EngineInput): number {
  const x = input.policy.exploration;
  if (!x || x.rate <= 0 || eligible.length < 2) return -1;
  if (hashUnit(`explore|${input.job.id}`) >= x.rate) return -1;
  const best = eligible[0].result.total!;
  return eligible.findIndex(
    (s, i) =>
      i > 0 &&
      s.est.dataPoints <= x.maxDataPoints &&
      best - s.result.total! <= x.maxScoreGap &&
      s.result.success!.pSuccess >= input.policy.minSuccessProbability,
  );
}

// ---------- Pricing and fees ----------

export function priceFor(jobPriceCents: number, input: EngineInput): PriceBreakdown {
  const { fees } = input;
  let businessFee = Math.round(jobPriceCents * fees.businessFeePct);
  const technicianFee = Math.round(jobPriceCents * fees.technicianFeePct);
  // The minimum platform fee is topped up on the business side.
  if (businessFee + technicianFee < fees.minPlatformFeeCents) businessFee = fees.minPlatformFeeCents - technicianFee;
  const range = marketRange(input);
  const flags: string[] = [];
  if (range && jobPriceCents > range.highCents) flags.push(`above the usual range (${money(range.lowCents)} to ${money(range.highCents)})`);
  if (range && jobPriceCents < range.lowCents) flags.push(`below the usual range (${money(range.lowCents)} to ${money(range.highCents)})`);
  return {
    jobPriceCents,
    businessFeeCents: businessFee,
    technicianFeeCents: technicianFee,
    platformRevenueCents: businessFee + technicianFee,
    businessPaysCents: jobPriceCents + businessFee,
    technicianNetCents: jobPriceCents - technicianFee,
    fairRange: range,
    flags,
  };
}

// ---------- Confidence ----------

/**
 * 0 to 1. Half from how much evidence backs the top pick, about a third from
 * how clearly it beats the runner-up, the rest from having real alternatives.
 */
export function confidence(top: Scored, runnerUp: Scored | undefined, eligibleCount: number): { value: number; reasons: string[] } {
  const n = top.est.dataPoints;
  const evidence = n / (n + 10);
  const lead = runnerUp ? top.result.total! - runnerUp.result.total! : 0;
  const separation = runnerUp ? clamp(lead / 15, 0, 1) : 0.5;
  const alternatives = Math.min(eligibleCount / 3, 1);
  const value = round(0.5 * evidence + 0.35 * separation + 0.15 * alternatives, 2);
  const reasons = [
    `${n} comparable past jobs behind the top pick`,
    runnerUp ? `lead of ${round(lead)} points over the runner-up` : 'only one eligible technician to compare',
    `${eligibleCount} eligible technician${eligibleCount === 1 ? '' : 's'}`,
  ];
  return { value, reasons };
}

// ---------- Decision policy ----------

const TOLERANCE = { low: ['low'], medium: ['low', 'medium'], high: ['low', 'medium', 'high'] } as const;

export function decide(
  top: Scored,
  runnerUp: Scored | undefined,
  conf: number,
  price: PriceBreakdown,
  input: EngineInput,
): { decision: 'auto_assign' | 'needs_review'; reasons: string[] } {
  const p = input.policy;
  const t = top.result;
  const blockers: string[] = [];
  if (t.total! < p.autoAssignMinScore) blockers.push(`top score ${t.total} is below ${p.autoAssignMinScore}`);
  const lead = runnerUp ? round(t.total! - runnerUp.result.total!) : undefined;
  if (lead === undefined) blockers.push('only one eligible technician');
  else if (lead < p.autoAssignMinLead) blockers.push(`lead of ${lead} points is under ${p.autoAssignMinLead}`);
  if (conf < p.minConfidence) blockers.push(`confidence ${conf} is under ${p.minConfidence}`);
  if (!(TOLERANCE[input.business.riskTolerance] as readonly string[]).includes(t.riskLevel!)) {
    blockers.push(`${t.riskLevel} risk exceeds the business's ${input.business.riskTolerance} tolerance`);
  }
  const pSuccess = t.success!.pSuccess;
  if (pSuccess < p.minSuccessProbability) blockers.push(`estimated success ${pct(pSuccess)} is under ${pct(p.minSuccessProbability)}`);
  if (price.jobPriceCents > p.maxAutoJobValueCents) blockers.push(`job value ${money(price.jobPriceCents)} needs human approval`);

  if (blockers.length) return { decision: 'needs_review', reasons: blockers };
  return {
    decision: 'auto_assign',
    reasons: [`score ${t.total}, lead of ${lead} points, confidence ${conf}, ${pct(t.success!.pSuccess)} estimated success, ${t.riskLevel} risk`],
  };
}

function noMatchReason(rejected: CandidateResult[]): string {
  const counts = new Map<string, number>();
  for (const r of rejected) {
    // Group "insurance expires 2026-12-05, before the deadline" with its peers.
    for (const f of new Set(r.failedFilters.map((f) => f.replace(/\d{4}-\d{2}-\d{2}/, 'soon').replace(/\d+ km away/, 'too far')))) {
      counts.set(f, (counts.get(f) ?? 0) + 1);
    }
  }
  const [reason, n] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? ['no technicians in the pool', 0];
  return n ? `nobody passed the hard filters; most common blocker: ${reason} (${n} of ${rejected.length})` : reason;
}

// ---------- Expected outcome ----------

function expectedOutcome(top: Scored, input: EngineInput): ExpectedOutcome {
  const start = ms(top.result.feasibleStart!);
  const days = Math.ceil(input.job.durationHours / input.policy.workdayHours);
  const completeBy = Math.min(start + hours(24 * days), ms(input.job.deadline));
  return {
    plannedStart: top.result.feasibleStart!,
    completeBy: iso(completeBy),
    pAccept: round(top.est.acceptance, 2),
    pSuccess: round(top.est.acceptance * (1 - top.est.cancellation), 2),
    pOnTime: round(top.est.onTime, 2),
    pFirstTimePass: round(top.est.firstTimePass, 2),
    minRating: input.policy.minRating,
    acceptanceCriteria: input.job.acceptanceCriteria,
  };
}

// ---------- Explanation ----------

function explain(s: Scored, input: EngineInput): string {
  const r = s.result;
  const cat = input.job.category.replace(/_/g, ' ');
  const parts: string[] = [];
  parts.push(
    s.est.dataPoints
      ? `${s.est.dataPoints} ${cat} job${s.est.dataPoints === 1 ? '' : 's'}, ${pct(s.est.onTime)} on time (estimated)`
      : `new to ${cat}, scored at the category average until there is history`,
  );
  const past = input.technicians.find((t) => t.id === r.technicianId)!.stats.jobsByBusiness[input.business.id] ?? 0;
  if (input.business.preferredTechnicianIds.includes(r.technicianId)) parts.push('on your preferred list');
  else if (past) parts.push(`${past} past job${past === 1 ? '' : 's'} with you`);
  parts.push(`can start ${day(r.feasibleStart!)}`);
  parts.push(`price ${money(r.priceCents!)}`);
  parts.push(`${pct(r.success!.pSuccess)} likely to accept and complete`);
  if (r.riskFlags.length) parts.push(`watch: ${r.riskFlags.join(', ')}`);
  return `#${r.rank}, score ${r.total}: ${parts.join('; ')}.`;
}
