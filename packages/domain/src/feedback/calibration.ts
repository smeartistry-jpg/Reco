// Step 5: is the engine's P(success) honest? Compare predictions logged at
// decision time with what actually happened.

import type { OutcomeLabel } from './labels.ts';
import type { RecommendationLog } from './log.ts';

export interface PredictionPair {
  predicted: number;
  actual: boolean;
  offerReason?: string;
}

export interface CalibrationBin {
  lower: number;
  upper: number;
  count: number;
  meanPredicted: number;
  observedRate: number;
}

export interface CalibrationReport {
  count: number;
  meanPredicted: number;
  observedRate: number;
  /** Mean squared error of the probabilities: 0 is perfect, 0.25 is a coin flip at 50%. */
  brier: number;
  logLoss: number;
  bins: CalibrationBin[];
  verdict: 'not_enough_data' | 'well_calibrated' | 'miscalibrated';
  notes: string[];
}

/** Join each final, answered offer to the P(success) logged for that technician. */
export function predictionPairs(log: RecommendationLog, labels: OutcomeLabel[]): PredictionPair[] {
  const pairs: PredictionPair[] = [];
  for (const l of labels) {
    if (!l.final || l.success === undefined || !l.recommendationId) continue;
    const c = log.candidate(l.recommendationId, l.technicianId);
    if (!c?.success) continue;
    pairs.push({ predicted: c.success.pSuccess, actual: l.success, offerReason: l.offerReason });
  }
  return pairs;
}

export function calibrate(
  pairs: PredictionPair[],
  opts: { bins?: number; minCount?: number; tolerance?: number; minBinCount?: number } = {},
): CalibrationReport {
  const nBins = opts.bins ?? 5;
  const minCount = opts.minCount ?? 50;
  const tolerance = opts.tolerance ?? 0.1;
  const minBinCount = opts.minBinCount ?? 10;
  const n = pairs.length;
  const eps = 1e-6;

  const bins: CalibrationBin[] = Array.from({ length: nBins }, (_, i) => ({
    lower: i / nBins,
    upper: (i + 1) / nBins,
    count: 0,
    meanPredicted: 0,
    observedRate: 0,
  }));
  let brier = 0;
  let logLoss = 0;
  for (const p of pairs) {
    const y = p.actual ? 1 : 0;
    brier += (p.predicted - y) ** 2;
    const q = Math.min(1 - eps, Math.max(eps, p.predicted));
    logLoss += -(y * Math.log(q) + (1 - y) * Math.log(1 - q));
    const b = bins[Math.min(nBins - 1, Math.floor(p.predicted * nBins))];
    b.count += 1;
    b.meanPredicted += p.predicted;
    b.observedRate += y;
  }
  for (const b of bins) {
    if (b.count) {
      b.meanPredicted = r3(b.meanPredicted / b.count);
      b.observedRate = r3(b.observedRate / b.count);
    }
  }

  const notes: string[] = [];
  let verdict: CalibrationReport['verdict'];
  if (n < minCount) {
    verdict = 'not_enough_data';
    notes.push(`${n} outcomes; need at least ${minCount} before judging`);
  } else {
    const off = bins.filter((b) => b.count >= minBinCount && Math.abs(b.meanPredicted - b.observedRate) > tolerance);
    verdict = off.length ? 'miscalibrated' : 'well_calibrated';
    for (const b of off) {
      notes.push(
        `predicted ${pct(b.meanPredicted)} but ${pct(b.observedRate)} happened (${b.count} offers, ${pct(b.lower)} to ${pct(b.upper)} bucket)`,
      );
    }
  }
  const explored = pairs.filter((p) => p.offerReason === 'exploration').length;
  if (n && explored === 0) notes.push('no exploration offers yet: outcomes only cover technicians the engine already favoured');

  return {
    count: n,
    meanPredicted: n ? r3(pairs.reduce((s, p) => s + p.predicted, 0) / n) : 0,
    observedRate: n ? r3(pairs.filter((p) => p.actual).length / n) : 0,
    brier: n ? r3(brier / n) : 0,
    logLoss: n ? r3(logLoss / n) : 0,
    bins,
    verdict,
    notes,
  };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const pct = (v: number) => `${Math.round(v * 100)}%`;
