// The simulated marketplace. Each technician has hidden true traits the
// engine never sees; the engine only sees observed history, which starts
// as a sample of those traits (veterans) or empty (newcomers).

import type { EngineBusiness, EngineJob, EngineTechnician, EnginePolicy } from '../engine/types.ts';
import { clamp01, type Rng } from './rng.ts';

export interface Truth {
  skill: number; // 0..1 latent quality
  pAccept: number;
  pComplete: number;
  pOnTime: number;
  pQuality: number; // passes first time
  ratingMean: number;
  priceFactor: number; // vs market median
}

export interface SimTech {
  engine: EngineTechnician;
  truth: Truth;
  busyUntil: number;
  newcomer: boolean;
  /** Tags for scenario metrics. */
  tags: string[];
  firstOfferDay?: number;
}

export interface ScenarioConfig {
  name: string;
  description: string;
  techCount: number;
  newcomerShare: number;
  jobsPerDay: number;
  days: number;
  /** Top veterans whose true quality collapses on `day`. */
  drift?: { day: number; count: number };
  /** Weak technicians with fake perfect history. */
  inflated?: { count: number };
  /** Weak technicians who price well below market. */
  undercut?: { count: number; priceFactor: number };
  /** Deliberately wrong priors, to test robustness. */
  priors?: Partial<EnginePolicy['priors']>;
}

export const SCENARIOS: Record<string, ScenarioConfig> = {
  baseline: { name: 'baseline', description: '60 technicians (15% new), 10 jobs a day, 60 days', techCount: 60, newcomerShare: 0.15, jobsPerDay: 10, days: 60 },
  cold_start: { name: 'cold_start', description: 'launch day: every technician is new', techCount: 60, newcomerShare: 1, jobsPerDay: 10, days: 60 },
  shortage: { name: 'shortage', description: '20 technicians for 12 jobs a day', techCount: 20, newcomerShare: 0.15, jobsPerDay: 12, days: 60 },
  drift: { name: 'drift', description: '4 of the best veterans collapse in quality on day 20', techCount: 60, newcomerShare: 0.15, jobsPerDay: 10, days: 60, drift: { day: 20, count: 4 } },
  inflated_ratings: { name: 'inflated_ratings', description: '6 weak technicians start with fake perfect histories', techCount: 60, newcomerShare: 0.15, jobsPerDay: 10, days: 60, inflated: { count: 6 } },
  undercut: { name: 'undercut', description: '8 weak technicians quote 25% below market', techCount: 60, newcomerShare: 0.15, jobsPerDay: 10, days: 60, undercut: { count: 8, priceFactor: 0.75 } },
  bad_prior: {
    name: 'bad_prior',
    description: 'priors far too optimistic (95% accept, 99% on time, strength 50)',
    techCount: 60,
    newcomerShare: 0.15,
    jobsPerDay: 10,
    days: 60,
    priors: { acceptance: { mean: 0.95, strength: 50 }, onTime: { mean: 0.99, strength: 50 }, firstTimePass: { mean: 0.99, strength: 50 } },
  },
};

export const SIM_START_ISO = '2027-01-04T08:00:00.000Z';
export const CENTER = { lat: 6.5244, lng: 3.3792 }; // Lagos
export const CATEGORY = 'solar_install';
export const MEDIAN_PER_KW = 45_000;
const KM = 1 / 111;

const CREDS = ['electrical_license', 'solar_installer_cert', 'working_at_height', 'liability_insurance'];

export function makeTruth(rng: Rng, skill: number): Truth {
  return {
    skill,
    pAccept: clamp01(rng.uniform(0.45, 0.95)),
    pComplete: clamp01(0.8 + 0.19 * skill + rng.normal(0, 0.03), 0.5, 0.995),
    pOnTime: clamp01(0.6 + 0.38 * skill + rng.normal(0, 0.04)),
    pQuality: clamp01(0.6 + 0.38 * skill + rng.normal(0, 0.04)),
    ratingMean: Math.min(5, Math.max(1, 3.4 + 1.5 * skill + rng.normal(0, 0.15))),
    priceFactor: Math.max(0.6, 0.9 + 0.25 * skill + rng.normal(0, 0.05)),
  };
}

export function makeTech(rng: Rng, i: number, newcomer: boolean, simStart: number): SimTech {
  const skill = rng.next();
  const truth = makeTruth(rng, skill);
  const level = Math.max(3, Math.min(5, 3 + Math.round(2 * skill + rng.normal(0, 0.4))));
  const hasCert = rng.bernoulli(0.92);
  const engine: EngineTechnician = {
    id: `t${String(i).padStart(3, '0')}`,
    name: `Tech ${i}`,
    status: 'active',
    verified: true,
    location: { lat: CENTER.lat + rng.uniform(-40, 40) * KM, lng: CENTER.lng + rng.uniform(-40, 40) * KM },
    serviceRadiusKm: rng.uniform(40, 80),
    travelFeeCents: 0,
    crewSize: 2,
    maxConcurrentJobs: 1,
    activeJobs: 0,
    skills: [{ code: 'solar_install', level, years: newcomer ? rng.uniform(0, 2) : rng.uniform(2, 12) }],
    credentials: CREDS.filter((c) => hasCert || c !== 'solar_installer_cert').map((code) => ({
      code,
      expiresAt: new Date(simStart + 400 * 86_400_000).toISOString(),
      verified: true,
    })),
    equipment: ['roof_harness'],
    availability: [],
    rateCards: [],
    openIncidents: [],
    stats: { byCategory: {}, assigned: 0, cancelledOrNoShow: 0, jobsByBusiness: {}, offered: 0, acceptedOffers: 0 },
  };
  const tech: SimTech = { engine, truth, busyUntil: simStart, newcomer, tags: newcomer ? ['newcomer'] : [] };
  if (!newcomer) seedHistory(rng, tech, rng.int(5, 60));
  return tech;
}

/** Veterans arrive with history sampled from their true traits. */
export function seedHistory(rng: Rng, t: SimTech, jobs: number): void {
  const s = t.engine.stats;
  let offered = 0;
  let accepted = 0;
  while (accepted < jobs) {
    offered++;
    if (rng.bernoulli(t.truth.pAccept)) accepted++;
  }
  let completed = 0, onTime = 0, ftp = 0, ratingSum = 0, cancelled = 0;
  for (let i = 0; i < accepted; i++) {
    if (!rng.bernoulli(t.truth.pComplete)) {
      cancelled++;
      continue;
    }
    completed++;
    if (rng.bernoulli(t.truth.pOnTime)) onTime++;
    if (rng.bernoulli(t.truth.pQuality)) ftp++;
    ratingSum += sampleRating(rng, t.truth.ratingMean);
  }
  s.offered = offered;
  s.acceptedOffers = accepted;
  s.assigned = accepted;
  s.cancelledOrNoShow = cancelled;
  s.byCategory[CATEGORY] = { completed, onTime, firstTimePass: ftp, ratingSum, ratingCount: completed };
  s.asOf = SIM_START_ISO; // imported history: not platform-verified
}

/** Fake perfect record for a weak technician (inflated ratings scenario). */
export function fakePerfectHistory(t: SimTech, jobs: number): void {
  const s = t.engine.stats;
  s.offered = jobs;
  s.acceptedOffers = jobs;
  s.assigned = jobs;
  s.cancelledOrNoShow = 0;
  s.byCategory[CATEGORY] = { completed: jobs, onTime: jobs, firstTimePass: jobs, ratingSum: 5 * jobs, ratingCount: jobs };
  s.asOf = SIM_START_ISO;
}

export function sampleRating(rng: Rng, mean: number): number {
  return Math.min(5, Math.max(1, Math.round(mean + rng.normal(0, 0.6))));
}

export const BUSINESSES: EngineBusiness[] = ['itel', 'sunpower_ng', 'lumos', 'arnergy'].map((id) => ({
  id,
  preferredTechnicianIds: [],
  blockedTechnicianIds: [],
  riskTolerance: 'medium',
}));

export function makeJob(rng: Rng, n: number, now: number, business: EngineBusiness): EngineJob {
  const kw = rng.int(3, 12);
  const durationHours = kw <= 5 ? 8 : 16;
  return {
    id: `j${String(n).padStart(5, '0')}`,
    businessId: business.id,
    category: CATEGORY,
    location: { lat: CENTER.lat + rng.uniform(-30, 30) * KM, lng: CENTER.lng + rng.uniform(-30, 30) * KM },
    earliestStart: new Date(now + 86_400_000).toISOString(),
    deadline: new Date(now + 7 * 86_400_000).toISOString(),
    durationHours,
    crewSize: 2,
    scope: { quantity: kw, unit: 'kW' },
    pricingMode: 'bid',
    budgetMaxCents: Math.round(MEDIAN_PER_KW * kw * 1.35),
    requirements: [
      ...CREDS.map((code) => ({ type: 'credential' as const, code, mandatory: true })),
      { type: 'skill', code: 'solar_install', minLevel: 3, mandatory: true },
      { type: 'equipment', code: 'roof_harness', mandatory: true },
    ],
    acceptanceCriteria: ['passes utility grid inspection'],
  };
}
