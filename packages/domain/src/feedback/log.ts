// Step 2: the recommendation log.
//
// Every run is stored exactly as it was at decision time: each candidate's
// features, scores and success estimate, plus the raw stats the engine read.
// Training later on today's stats instead would leak the outcome into the
// inputs (a technician's record already includes the job you are predicting).

import type { CandidateResult, EngineInput, EnginePolicy, EngineTechnician, Factor, Recommendation } from '../engine/types.ts';

export interface CandidateSnapshot {
  technicianId: string;
  eligible: boolean;
  failedFilters: string[];
  rank?: number;
  total?: number;
  factors?: Record<Factor, number>;
  estimates?: CandidateResult['estimates'];
  success?: CandidateResult['success'];
  riskLevel?: CandidateResult['riskLevel'];
  riskFlags: string[];
  dataPoints: number;
  priceCents?: number;
  /** Raw stats the engine read for this technician, as they were then. */
  stats: EngineTechnician['stats'];
}

export interface RecommendationSnapshot {
  id: string;
  jobId: string;
  businessId: string;
  category: string;
  generatedAt: string;
  engineVersion: string;
  policy: EnginePolicy;
  decision: Recommendation['decision'];
  confidence: number;
  topTechnicianId?: string;
  candidates: CandidateSnapshot[];
}

export class RecommendationLog {
  private readonly byId = new Map<string, RecommendationSnapshot>();

  /** Store a frozen copy. Recording the same run twice is a no-op. */
  record(rec: Recommendation, input: EngineInput): RecommendationSnapshot {
    const existing = this.byId.get(rec.id);
    if (existing) return existing;
    const statsOf = new Map(input.technicians.map((t) => [t.id, t.stats]));
    const snap = (c: CandidateResult): CandidateSnapshot => ({
      technicianId: c.technicianId,
      eligible: c.eligible,
      failedFilters: c.failedFilters,
      rank: c.rank,
      total: c.total,
      factors: c.factors,
      estimates: c.estimates,
      success: c.success,
      riskLevel: c.riskLevel,
      riskFlags: c.riskFlags,
      dataPoints: c.dataPoints,
      priceCents: c.priceCents,
      stats: statsOf.get(c.technicianId)!,
    });
    const snapshot: RecommendationSnapshot = deepFreeze(
      structuredClone({
        id: rec.id,
        jobId: rec.jobId,
        businessId: input.business.id,
        category: input.job.category,
        generatedAt: rec.generatedAt,
        engineVersion: rec.engineVersion,
        policy: input.policy,
        decision: rec.decision,
        confidence: rec.confidence,
        topTechnicianId: rec.top?.technicianId,
        candidates: [...rec.ranked, ...rec.rejected].map(snap),
      }),
    );
    this.byId.set(rec.id, snapshot);
    return snapshot;
  }

  get(id: string): RecommendationSnapshot | undefined {
    return this.byId.get(id);
  }

  candidate(recommendationId: string, technicianId: string): CandidateSnapshot | undefined {
    return this.byId.get(recommendationId)?.candidates.find((c) => c.technicianId === technicianId);
  }

  all(): RecommendationSnapshot[] {
    return [...this.byId.values()];
  }
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}
