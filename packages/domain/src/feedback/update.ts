// Step 4: close the loop. Final outcome labels update each technician's
// track record, which the engine reads on the next recommendation.

import type { EngineTechnician, CategoryStats } from '../engine/types.ts';
import type { OutcomeLabel } from './labels.ts';
import type { RecommendationLog } from './log.ts';
import { decayStats } from '../engine/evidence.ts';

type Stats = EngineTechnician['stats'];

const EMPTY: CategoryStats = { completed: 0, onTime: 0, firstTimePass: 0, ratingSum: 0, ratingCount: 0 };

/** Pure: returns new stats with one final outcome applied. */
export function updateStats(
  stats: Stats,
  label: OutcomeLabel,
  ctx: { category: string; businessId: string; rating?: number; at?: string; halfLifeDays?: number },
): Stats {
  if (!label.final) throw new Error(`outcome for ${label.assignmentId} is not final yet`);
  if (label.accepted === undefined) return stats; // withdrawn before an answer: no signal

  // Older evidence fades before the new outcome is added (when a time is given).
  const next: Stats = structuredClone(ctx.at ? decayStats(stats, ctx.at, ctx.halfLifeDays ?? 0) : stats);
  next.offered = (next.offered ?? 0) + 1;
  if (label.accepted) {
    next.acceptedOffers = (next.acceptedOffers ?? 0) + 1;
    next.assigned += 1;
  }
  if (label.technicianFault) next.cancelledOrNoShow += 1;

  if (label.completed) {
    const c = { ...(next.byCategory[ctx.category] ?? EMPTY) };
    c.completed += 1;
    c.platform = (c.platform ?? 0) + 1; // observed by the platform, so it counts in full
    if (label.onTime) c.onTime += 1;
    if (label.firstTimePass) c.firstTimePass += 1;
    if (ctx.rating !== undefined) {
      c.ratingSum += ctx.rating;
      c.ratingCount += 1;
    }
    next.byCategory[ctx.category] = c;
    next.jobsByBusiness[ctx.businessId] = (next.jobsByBusiness[ctx.businessId] ?? 0) + 1;
  }
  return next;
}

/**
 * Applies outcomes to a technician pool exactly once each. Category and
 * business come from the logged recommendation when the offer has one.
 */
export class FeedbackLoop {
  private readonly applied = new Set<string>();
  private readonly log: RecommendationLog;

  constructor(log: RecommendationLog) {
    this.log = log;
  }

  /** Returns the ids of labels applied in this call. Non-final and already-applied labels are skipped. */
  ingest(
    labels: OutcomeLabel[],
    technicians: Record<string, EngineTechnician>,
    extra: { ratings?: Record<string, number>; fallback?: { category: string; businessId: string }; at?: string; halfLifeDays?: number } = {},
  ): string[] {
    const done: string[] = [];
    for (const label of labels) {
      if (!label.final || this.applied.has(label.assignmentId)) continue;
      const t = technicians[label.technicianId];
      if (!t) continue;
      const snap = label.recommendationId ? this.log.get(label.recommendationId) : undefined;
      const ctx = snap ? { category: snap.category, businessId: snap.businessId } : extra.fallback;
      if (!ctx) throw new Error(`no category for ${label.assignmentId}: log the recommendation or pass a fallback`);
      technicians[t.id] = { ...t, stats: updateStats(t.stats, label, { ...ctx, rating: extra.ratings?.[label.assignmentId], at: extra.at, halfLifeDays: extra.halfLifeDays }) };
      this.applied.add(label.assignmentId);
      done.push(label.assignmentId);
    }
    return done;
  }
}
