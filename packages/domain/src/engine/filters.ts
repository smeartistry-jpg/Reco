// Stage 1: hard filters. Pass or fail, with a plain reason for every failure.
// All filters run (no short-circuit) so a rejected technician sees every gap.

import type { EngineInput, EngineTechnician } from './types.ts';
import { distanceKm, hours, iso, ms, money, day } from './math.ts';

export interface FilterResult {
  failed: string[];
  priceCents?: number;
  feasibleStart?: string;
  distanceKm: number;
}

export function runFilters(t: EngineTechnician, input: EngineInput): FilterResult {
  const { job, business } = input;
  const failed: string[] = [];
  const deadline = ms(job.deadline);

  if (t.status !== 'active') failed.push(`account is ${t.status}`);
  if (!t.verified) failed.push('identity not verified');
  if (business.blockedTechnicianIds.includes(t.id)) failed.push('blocked by this business');

  for (const r of job.requirements.filter((r) => r.mandatory)) {
    if (r.type === 'credential') {
      const c = t.credentials.find((c) => c.code === r.code);
      if (!c) failed.push(`missing ${label(r.code)}`);
      else if (!c.verified) failed.push(`${label(r.code)} not verified`);
      else if (ms(c.expiresAt) < deadline) failed.push(`${label(r.code)} expires ${day(c.expiresAt)}, before the deadline`);
    } else if (r.type === 'skill') {
      const s = t.skills.find((s) => s.code === r.code);
      if (!s) failed.push(`missing skill: ${label(r.code)}`);
      else if (r.minLevel && s.level < r.minLevel) failed.push(`${label(r.code)} level ${s.level}, needs ${r.minLevel}`);
    } else if (r.type === 'equipment') {
      if (!t.equipment.includes(r.code)) failed.push(`missing equipment: ${label(r.code)}`);
    }
  }

  if (t.crewSize < job.crewSize) failed.push(`crew of ${t.crewSize}, job needs ${job.crewSize}`);

  const d = distanceKm(t.location, job.location);
  if (d > t.serviceRadiusKm) failed.push(`site is ${Math.round(d)} km away, outside ${t.serviceRadiusKm} km service area`);

  if (t.activeJobs >= t.maxConcurrentJobs) failed.push(`already at capacity (${t.activeJobs} active jobs)`);

  const feasibleStart = earliestFeasibleStart(t, input);
  if (feasibleStart === undefined) failed.push(`no ${job.durationHours}h opening before the deadline`);

  const price = candidatePrice(t, input);
  if (price.error) failed.push(price.error);
  else if (job.budgetMaxCents && price.cents! > job.budgetMaxCents) {
    failed.push(`price ${money(price.cents!)} is over the ${money(job.budgetMaxCents)} budget`);
  }

  return {
    failed,
    priceCents: price.cents,
    feasibleStart: feasibleStart === undefined ? undefined : iso(feasibleStart),
    distanceKm: d,
  };
}

/** First moment the technician can start and still finish inside one free slot and the job window. */
export function earliestFeasibleStart(t: EngineTechnician, input: EngineInput): number | undefined {
  const { job } = input;
  const windowStart = Math.max(ms(job.earliestStart), ms(input.now));
  const windowEnd = ms(job.deadline);
  const need = hours(job.durationHours);
  let best: number | undefined;
  for (const slot of t.availability) {
    const start = Math.max(ms(slot.start), windowStart);
    const end = Math.min(ms(slot.end), windowEnd);
    if (end - start >= need && (best === undefined || start < best)) best = start;
  }
  return best;
}

/** Price by pricing mode: the technician's quote, the job's fixed price, or their rate card plus travel. */
export function candidatePrice(t: EngineTechnician, input: EngineInput): { cents?: number; error?: string } {
  const { job } = input;
  if (job.pricingMode === 'fixed') {
    return job.fixedPriceCents ? { cents: job.fixedPriceCents } : { error: 'job has no fixed price' };
  }
  if (job.pricingMode === 'bid') {
    const q = input.quotes.find((q) => q.technicianId === t.id);
    if (!q) return { error: 'no quote submitted' };
    if (ms(q.expiresAt) < ms(input.now)) return { error: 'quote has expired' };
    return { cents: q.priceCents };
  }
  const rc = t.rateCards.find((r) => r.category === job.category && r.unit === job.scope.unit);
  if (!rc) return { error: `no rate card for ${label(job.category)} per ${job.scope.unit}` };
  return { cents: Math.round(rc.priceCents * job.scope.quantity) + t.travelFeeCents };
}

export const label = (code: string): string => code.replace(/_/g, ' ');
