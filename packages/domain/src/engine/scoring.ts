// Stage 2: score eligible candidates. Each factor is 0 to 100; the total is a
// weighted sum minus a risk penalty. Track record uses Bayesian estimates.

import type { CategoryStats, EngineInput, EngineTechnician, Factor } from './types.ts';
import { betaPosterior, bayesRating, clamp, ms, round, day } from './math.ts';
import { effectiveStats } from './evidence.ts';

export interface Estimates {
  acceptance: number;
  onTime: number;
  firstTimePass: number;
  cancellation: number;
  rating: number;
  /** Average posterior standard deviation, used by confidence. */
  uncertainty: number;
  dataPoints: number;
  /** Doubts about the history itself (e.g. a flawless unverified record) and their risk points. */
  evidenceFlags: string[];
  evidencePenalty: number;
}

const EMPTY: CategoryStats = { completed: 0, onTime: 0, firstTimePass: 0, ratingSum: 0, ratingCount: 0 };

export function estimate(t: EngineTechnician, input: EngineInput): Estimates {
  const p = input.policy.priors;
  const ev = effectiveStats(t, input);
  const st = ev.stats;
  const s = st.byCategory[input.job.category] ?? EMPTY;
  const onTime = betaPosterior(s.onTime, s.completed, p.onTime);
  const ftp = betaPosterior(s.firstTimePass, s.completed, p.firstTimePass);
  const cancel = betaPosterior(st.cancelledOrNoShow, st.assigned, p.cancellation);
  const accept = betaPosterior(st.acceptedOffers ?? 0, st.offered ?? 0, p.acceptance);
  return {
    acceptance: accept.mean,
    onTime: onTime.mean,
    firstTimePass: ftp.mean,
    cancellation: cancel.mean,
    rating: bayesRating(s.ratingSum, s.ratingCount, p.rating),
    uncertainty: (onTime.sd + ftp.sd + cancel.sd) / 3,
    dataPoints: Math.round(s.completed),
    evidenceFlags: ev.flags,
    evidencePenalty: ev.penalty,
  };
}

export function factorScores(
  t: EngineTechnician,
  input: EngineInput,
  est: Estimates,
  ctx: { priceCents: number; feasibleStart: string; distanceKm: number },
): Record<Factor, number> {
  const { job, business, policy } = input;

  // Fit: depth on required skills, years, and share of preferred requirements met.
  const skillReqs = job.requirements.filter((r) => r.type === 'skill' && r.mandatory);
  const skillRows = skillReqs.map((r) => t.skills.find((s) => s.code === r.code));
  const levelAvg = skillRows.length ? avg(skillRows.map((s) => (s ? s.level / 5 : 0))) : 1;
  const yearsAvg = skillRows.length ? avg(skillRows.map((s) => (s ? Math.min(s.years / 5, 1) : 0))) : 1;
  const preferred = job.requirements.filter((r) => !r.mandatory);
  const prefMet = preferred.length ? preferred.filter((r) => meets(t, r)).length / preferred.length : 1;
  const fit = 100 * (0.5 * levelAvg + 0.2 * yearsAvg + 0.3 * prefMet);

  // Track record: Bayesian on-time, first-time pass and rating in this category.
  const ratingNorm = (est.rating - 1) / 4;
  const trackRecord = 100 * (0.4 * est.onTime + 0.4 * est.firstTimePass + 0.2 * ratingNorm);

  // Reliability: chance they do not cancel or no-show.
  const reliability = 100 * (1 - est.cancellation);

  // Price: 50 at the reference price, 100 at 20% below, 0 at 20% above.
  const reference = marketReference(input) ?? job.budgetMaxCents ?? ctx.priceCents;
  const price = clamp(50 - (ctx.priceCents / reference - 1) * 250);

  // Proximity: linear falloff to zero at the policy's max distance.
  const proximity = clamp(100 * (1 - ctx.distanceKm / policy.maxDistanceKm));

  // Availability: how early in the usable window they can start.
  const winStart = Math.max(ms(job.earliestStart), ms(input.now));
  const slack = ms(job.deadline) - winStart - job.durationHours * 3_600_000;
  const delay = ms(ctx.feasibleStart) - winStart;
  const availability = slack <= 0 ? 100 : clamp(100 * (1 - delay / slack));

  // Relationship: preferred list, then past jobs with this business.
  const past = t.stats.jobsByBusiness[business.id] ?? 0;
  const relationship = business.preferredTechnicianIds.includes(t.id) ? 100 : Math.min(90, 30 + 10 * past);

  return {
    fit: round(fit),
    trackRecord: round(trackRecord),
    reliability: round(reliability),
    price: round(price),
    proximity: round(proximity),
    availability: round(availability),
    relationship: round(relationship),
  };
}

export function weightedTotal(factors: Record<Factor, number>, weights: Record<Factor, number>): number {
  const sumW = Object.values(weights).reduce((a, b) => a + b, 0);
  let total = 0;
  for (const k of Object.keys(weights) as Factor[]) total += factors[k] * weights[k];
  return total / sumW;
}

export interface Risk {
  penalty: number;
  level: 'low' | 'medium' | 'high';
  flags: string[];
}

const INCIDENT_POINTS = { low: 3, medium: 8, high: 15 } as const;
const SOON_MS = 30 * 24 * 3_600_000;

export function assessRisk(t: EngineTechnician, input: EngineInput, est: Estimates, priceCents: number): Risk {
  const flags: string[] = [];
  let penalty = 0;
  for (const i of t.openIncidents) {
    penalty += INCIDENT_POINTS[i.severity];
    flags.push(`open ${i.severity} incident: ${i.type.replace(/_/g, ' ')}`);
  }
  const deadline = ms(input.job.deadline);
  for (const r of input.job.requirements.filter((r) => r.type === 'credential' && r.mandatory)) {
    const c = t.credentials.find((c) => c.code === r.code);
    if (c && ms(c.expiresAt) - deadline < SOON_MS) {
      penalty += 3;
      flags.push(`${r.code.replace(/_/g, ' ')} expires ${day(c.expiresAt)}, within 30 days of the job`);
    }
  }
  penalty += est.evidencePenalty;
  flags.push(...est.evidenceFlags);
  const mr = marketRange(input);
  if (mr && priceCents < mr.lowCents * 0.8) {
    penalty += 5;
    flags.push('quote is unusually low for this work');
  }
  if (est.dataPoints < 3) flags.push(`limited history: ${est.dataPoints} ${input.job.category.replace(/_/g, ' ')} job${est.dataPoints === 1 ? '' : 's'}`);
  const level = penalty >= 15 ? 'high' : penalty >= 5 ? 'medium' : 'low';
  return { penalty, level, flags };
}

/** Market median scaled to this job, when the unit matches. */
export function marketReference(input: EngineInput): number | undefined {
  const mr = input.marketRate;
  if (!mr || mr.category !== input.job.category || mr.unit !== input.job.scope.unit) return undefined;
  return mr.medianCents * input.job.scope.quantity;
}

export function marketRange(input: EngineInput): { lowCents: number; highCents: number } | undefined {
  const mr = input.marketRate;
  if (!mr || mr.category !== input.job.category || mr.unit !== input.job.scope.unit) return undefined;
  return { lowCents: mr.p25Cents * input.job.scope.quantity, highCents: mr.p75Cents * input.job.scope.quantity };
}

function meets(t: EngineTechnician, r: { type: string; code: string; minLevel?: number }): boolean {
  if (r.type === 'skill') return t.skills.some((s) => s.code === r.code && s.level >= (r.minLevel ?? 1));
  if (r.type === 'credential') return t.credentials.some((c) => c.code === r.code && c.verified);
  return t.equipment.includes(r.code);
}

const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
