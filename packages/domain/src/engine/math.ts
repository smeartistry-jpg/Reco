import type { BetaPrior, GeoPoint } from './types.ts';

export const clamp = (v: number, lo = 0, hi = 100): number => Math.min(hi, Math.max(lo, v));
export const round = (v: number, dp = 1): number => {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
};

const HOUR = 3_600_000;
export const hours = (h: number): number => h * HOUR;
export const ms = (iso: string): number => Date.parse(iso);
export const iso = (t: number): string => new Date(t).toISOString();

export function distanceKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export interface BetaEstimate {
  mean: number;
  sd: number;
  /** One-sided 95% lower bound (normal approximation). */
  lower: number;
  n: number;
}

/**
 * Beta-Binomial posterior. The prior acts like `strength` imaginary past jobs
 * at rate `mean`, so a technician with 2 jobs is pulled toward the average and
 * a technician with 200 jobs is judged on their own record.
 */
export function betaPosterior(successes: number, trials: number, prior: BetaPrior): BetaEstimate {
  const a = prior.mean * prior.strength + successes;
  const b = (1 - prior.mean) * prior.strength + (trials - successes);
  const mean = a / (a + b);
  const sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
  return { mean, sd, lower: Math.max(0, mean - 1.645 * sd), n: trials };
}

/** Bayesian average rating on a 1 to 5 scale. */
export function bayesRating(sum: number, count: number, prior: { mean: number; strength: number }): number {
  return (prior.mean * prior.strength + sum) / (prior.strength + count);
}

export const pct = (v: number): string => `${Math.round(v * 100)}%`;
export const money = (cents: number): string =>
  `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
export const day = (isoString: string): string => isoString.slice(0, 10);

/** Deterministic number in [0, 1) from a string (FNV-1a), for reproducible exploration. */
export function hashUnit(key: string): number {
  let h = 0x811c9dc5;
  for (const ch of key) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}
