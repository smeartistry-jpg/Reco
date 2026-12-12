// Inputs and outputs of the recommendation engine.
// Money is integer cents; times are ISO strings; distances are km.

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface EngineRequirement {
  type: 'skill' | 'credential' | 'equipment';
  code: string;
  /** Skills only: 1 to 5. */
  minLevel?: number;
  mandatory: boolean;
}

export interface EngineJob {
  id: string;
  businessId: string;
  category: string;
  location: GeoPoint;
  earliestStart: string;
  deadline: string;
  durationHours: number;
  crewSize: number;
  scope: { quantity: number; unit: 'job' | 'hour' | 'kW' };
  pricingMode: 'bid' | 'fixed' | 'rate_card';
  budgetMaxCents?: number;
  fixedPriceCents?: number;
  requirements: EngineRequirement[];
  acceptanceCriteria: string[];
}

export interface EngineBusiness {
  id: string;
  preferredTechnicianIds: string[];
  blockedTechnicianIds: string[];
  riskTolerance: 'low' | 'medium' | 'high';
}

/** Track record in one job category. */
export interface CategoryStats {
  completed: number;
  onTime: number;
  firstTimePass: number;
  ratingSum: number;
  ratingCount: number;
  /** How many of `completed` the platform observed itself. The rest is imported or unverified history. */
  platform?: number;
}

export interface EngineTechnician {
  id: string;
  name: string;
  status: 'onboarding' | 'active' | 'paused' | 'suspended' | 'rejected' | 'offboarded';
  verified: boolean;
  location: GeoPoint;
  serviceRadiusKm: number;
  travelFeeCents: number;
  crewSize: number;
  maxConcurrentJobs: number;
  activeJobs: number;
  skills: { code: string; level: number; years: number }[];
  credentials: { code: string; expiresAt: string; verified: boolean }[];
  equipment: string[];
  /** Free time slots. */
  availability: { start: string; end: string }[];
  rateCards: { category: string; unit: 'job' | 'hour' | 'kW'; priceCents: number }[];
  stats: {
    byCategory: Record<string, CategoryStats>;
    /** All assignments ever accepted, and how many the technician cancelled or no-showed. */
    assigned: number;
    cancelledOrNoShow: number;
    /** Offers made to this technician, and how many they accepted. Missing = no history. */
    offered?: number;
    acceptedOffers?: number;
    jobsByBusiness: Record<string, number>;
    /** When these counts were last decayed. Missing = no decay yet. */
    asOf?: string;
  };
  openIncidents: { severity: 'low' | 'medium' | 'high'; type: string }[];
}

export interface EngineQuote {
  technicianId: string;
  priceCents: number;
  expiresAt: string;
}

export interface EngineMarketRate {
  category: string;
  unit: 'job' | 'hour' | 'kW';
  p25Cents: number;
  medianCents: number;
  p75Cents: number;
  sampleSize: number;
}

export type Factor = 'fit' | 'trackRecord' | 'reliability' | 'price' | 'proximity' | 'availability' | 'relationship';

export interface BetaPrior {
  mean: number;
  strength: number;
}

export interface EnginePolicy {
  weights: Record<Factor, number>;
  autoAssignMinScore: number;
  autoAssignMinLead: number;
  minConfidence: number;
  maxAutoJobValueCents: number;
  shortlistSize: number;
  maxDistanceKm: number;
  workdayHours: number;
  minRating: number;
  /** Auto-assign only when the top pick's estimated chance of accepting and completing is at least this. */
  minSuccessProbability: number;
  /** Track records lose half their weight every this many days. 0 = no decay. */
  historyHalfLifeDays: number;
  /** Unverified (non-platform) history counts as at most this many jobs. */
  maxUnverifiedJobs: number;
  /** A flawless unverified record this long is suspicious: it counts as `capJobs` jobs and carries a risk penalty. */
  perfectRecord: { minJobs: number; capJobs: number; penalty: number };
  /** Share of jobs where a promising newcomer close to the top is offered first. */
  exploration: { rate: number; maxScoreGap: number; maxDataPoints: number };
  priors: {
    acceptance: BetaPrior;
    onTime: BetaPrior;
    firstTimePass: BetaPrior;
    cancellation: BetaPrior;
    rating: { mean: number; strength: number };
  };
}

export interface FeeTerms {
  businessFeePct: number;
  technicianFeePct: number;
  minPlatformFeeCents: number;
}

export interface EngineInput {
  job: EngineJob;
  business: EngineBusiness;
  technicians: EngineTechnician[];
  quotes: EngineQuote[];
  marketRate?: EngineMarketRate;
  policy: EnginePolicy;
  fees: FeeTerms;
  now: string;
}

export interface PriceBreakdown {
  jobPriceCents: number;
  businessFeeCents: number;
  technicianFeeCents: number;
  platformRevenueCents: number;
  businessPaysCents: number;
  technicianNetCents: number;
  fairRange?: { lowCents: number; highCents: number };
  flags: string[];
}

export interface CandidateResult {
  technicianId: string;
  name: string;
  eligible: boolean;
  failedFilters: string[];
  priceCents?: number;
  feasibleStart?: string;
  factors?: Record<Factor, number>;
  riskPenalty?: number;
  riskLevel?: 'low' | 'medium' | 'high';
  riskFlags: string[];
  total?: number;
  rank?: number;
  dataPoints: number;
  estimates?: { onTime: number; firstTimePass: number; cancellation: number; rating: number };
  /** Chance they accept the offer, then complete without cancelling or no-showing. */
  success?: { pAccept: number; pComplete: number; pSuccess: number };
  explanation: string;
}

export interface ExpectedOutcome {
  plannedStart: string;
  completeBy: string;
  pAccept: number;
  pSuccess: number;
  pOnTime: number;
  pFirstTimePass: number;
  minRating: number;
  acceptanceCriteria: string[];
}

export interface Recommendation {
  /** Deterministic: job id + generation time. Links offers and outcomes back to this run. */
  id: string;
  jobId: string;
  engineVersion: string;
  generatedAt: string;
  decision: 'auto_assign' | 'needs_review' | 'no_match';
  decisionReasons: string[];
  /** Why the top candidate is first: best score, or an exploration pick. */
  offerReason?: 'top_rank' | 'exploration';
  candidatesConsidered: number;
  candidatesEligible: number;
  top?: CandidateResult;
  shortlist: CandidateResult[];
  /** Every eligible candidate in rank order (the shortlist is the first few). */
  ranked: CandidateResult[];
  rejected: CandidateResult[];
  price?: PriceBreakdown;
  expectedOutcome?: ExpectedOutcome;
  confidence: number;
  confidenceReasons: string[];
  /** Shape the workflow's applyRecommendation expects. */
  workflow: { recommendationId: string; decision: 'auto_assign' | 'needs_review' | 'no_match'; offerReason?: 'top_rank' | 'exploration'; top?: { technicianId: string; priceCents: number; eligible: boolean } };
}
