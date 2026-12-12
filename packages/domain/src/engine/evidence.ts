// How much of a technician's history the engine should believe.
// 1. Recency: counts decay with a half-life, so old jobs matter less than new ones.
// 2. Unverified history (not observed by the platform) is capped.
// 3. A flawless unverified record is treated as a fraud signal: capped harder and penalised.

import type { EngineInput, EngineTechnician, EnginePolicy } from './types.ts';
import { ms } from './math.ts';

type Stats = EngineTechnician['stats'];
const DAY = 86_400_000;

/** Scale every count by `f`. Business relationships are left alone. */
export function scaleStats(stats: Stats, f: number, only?: string): Stats {
  if (f === 1) return stats;
  const byCategory: Stats['byCategory'] = {};
  for (const [k, c] of Object.entries(stats.byCategory)) {
    byCategory[k] = only && k !== only ? c : {
      completed: c.completed * f,
      onTime: c.onTime * f,
      firstTimePass: c.firstTimePass * f,
      ratingSum: c.ratingSum * f,
      ratingCount: c.ratingCount * f,
      ...(c.platform !== undefined ? { platform: c.platform * f } : {}),
    };
  }
  return {
    ...stats,
    byCategory,
    assigned: stats.assigned * f,
    cancelledOrNoShow: stats.cancelledOrNoShow * f,
    ...(only ? {} : {
      ...(stats.offered !== undefined ? { offered: stats.offered * f } : {}),
      ...(stats.acceptedOffers !== undefined ? { acceptedOffers: stats.acceptedOffers * f } : {}),
    }),
  };
}

/** Decay counts from `stats.asOf` to `at`. Sets `asOf` to `at`. */
export function decayStats(stats: Stats, at: string, halfLifeDays: number): Stats {
  if (!stats.asOf || halfLifeDays <= 0) return { ...stats, asOf: at };
  const days = (ms(at) - ms(stats.asOf)) / DAY;
  if (days <= 0) return stats;
  return { ...scaleStats(stats, 0.5 ** (days / halfLifeDays)), asOf: at };
}

export interface Evidence {
  stats: Stats;
  flags: string[];
  penalty: number;
}

export function effectiveStats(t: EngineTechnician, input: EngineInput): Evidence {
  const p: EnginePolicy = input.policy;
  const cat = input.job.category;
  let stats = decayStats(t.stats, input.now, p.historyHalfLifeDays);
  const c = stats.byCategory[cat];
  const flags: string[] = [];
  let penalty = 0;
  if (!c || c.completed <= 0) return { stats, flags, penalty };

  const platform = Math.min(c.platform ?? 0, c.completed);
  const unverified = c.completed - platform;
  const flawless =
    c.onTime >= c.completed - 1e-9 &&
    c.firstTimePass >= c.completed - 1e-9 &&
    stats.cancelledOrNoShow <= 1e-9 &&
    (c.ratingCount <= 0 || c.ratingSum / c.ratingCount >= 4.95);
  let cap = p.maxUnverifiedJobs;
  if (flawless && unverified >= p.perfectRecord.minJobs) {
    cap = Math.min(cap, p.perfectRecord.capJobs);
    penalty += p.perfectRecord.penalty;
    flags.push(`flawless unverified record of ${Math.round(unverified)} jobs: verify history`);
  }
  if (unverified > cap) stats = scaleStats(stats, (platform + cap) / c.completed, cat);
  return { stats, flags, penalty };
}
