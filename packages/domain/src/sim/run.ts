// One simulation run: jobs arrive day by day, a selection policy picks
// technicians, outcomes are drawn from hidden true traits, and outcomes feed
// back into observed stats after a realistic delay (end of work + review).

import { recommend, DEFAULT_POLICY, DEFAULT_FEES } from '../engine/index.ts';
import type { CandidateResult, EngineInput, EnginePolicy, EngineTechnician } from '../engine/types.ts';
import { updateStats } from '../feedback/update.ts';
import { calibrate, type CalibrationReport, type PredictionPair } from '../feedback/calibration.ts';
import type { OutcomeLabel } from '../feedback/labels.ts';
import { makeRng, type Rng } from './rng.ts';
import {
  BUSINESSES,
  CATEGORY,
  MEDIAN_PER_KW,
  SCENARIOS,
  SIM_START_ISO,
  fakePerfectHistory,
  makeJob,
  makeTech,
  sampleRating,
  type ScenarioConfig,
  type SimTech,
} from './world.ts';

export type PolicyName = 'engine' | 'random' | 'cheapest' | 'nearest' | 'highest_rating';
export const POLICIES: PolicyName[] = ['engine', 'random', 'cheapest', 'nearest', 'highest_rating'];

export interface RunOptions {
  scenario: ScenarioConfig | keyof typeof SCENARIOS;
  policy: PolicyName;
  seed: number;
  /** Override engine policy (weights, thresholds) for tuning sweeps. */
  enginePolicy?: Partial<EnginePolicy>;
  maxOffersPerJob?: number;
}

export interface TagStats {
  offers: number;
  accepted: number;
  good: number;
}

export interface RunMetrics {
  scenario: string;
  policy: PolicyName;
  seed: number;
  jobs: number;
  noMatch: number;
  fillRate: number; // a technician accepted
  completionRate: number; // work completed
  goodRate: number; // completed, on time and passed first time
  avgSuccessRegret: number; // oracle best P(accept x complete) minus the first pick's
  avgGoodRegret: number; // same, for the full good-outcome probability
  avgPriceCents: number;
  platformRevenueCents: number;
  offersPerJob: number;
  autoRate: number;
  autoFailRate: number;
  reviewRate: number;
  newcomerOfferShare: number;
  goodNewcomersDiscovered: number; // share of strong newcomers who got at least one offer
  avgDaysToFirstOffer: number; // for strong newcomers who got one
  top10Share: number; // share of completed jobs done by the busiest 10% of technicians
  tags: Record<string, TagStats>;
  calibration: CalibrationReport;
  estimationError: { acceptStart: number; acceptEnd: number; completeStart: number; completeEnd: number };
}

interface Pending {
  at: number;
  techId: string;
  label: OutcomeLabel;
  businessId: string;
  rating?: number;
}

const DAY = 86_400_000;
const SIM_START = Date.parse(SIM_START_ISO);

export function runSimulation(opts: RunOptions): RunMetrics {
  const sc = typeof opts.scenario === 'string' ? SCENARIOS[opts.scenario] : opts.scenario;
  const maxOffers = opts.maxOffersPerJob ?? 3;
  const world = makeRng(opts.seed);
  const policy: EnginePolicy = {
    ...structuredClone(DEFAULT_POLICY),
    ...structuredClone(opts.enginePolicy ?? {}),
    priors: { ...structuredClone(DEFAULT_POLICY.priors), ...(sc.priors ?? {}), ...(opts.enginePolicy?.priors ?? {}) },
  };

  // ----- world -----
  const techs: SimTech[] = [];
  const newcomers = Math.round(sc.techCount * sc.newcomerShare);
  for (let i = 0; i < sc.techCount; i++) techs.push(makeTech(world, i, i < newcomers, SIM_START));
  const veteransBySkill = techs.filter((t) => !t.newcomer).sort((a, b) => a.truth.skill - b.truth.skill);
  if (sc.inflated) {
    for (const t of veteransBySkill.slice(0, sc.inflated.count)) {
      fakePerfectHistory(t, 40);
      t.tags.push('inflated');
    }
  }
  if (sc.undercut) {
    const pool = veteransBySkill.filter((t) => !t.tags.includes('inflated'));
    for (const t of pool.slice(0, sc.undercut.count)) {
      t.truth.priceFactor = sc.undercut.priceFactor;
      t.tags.push('undercut');
    }
  }
  const byId = new Map(techs.map((t) => [t.engine.id, t]));
  const estStart = estimationError(techs, policy);

  // ----- run -----
  const pending: Pending[] = [];
  const pairs: PredictionPair[] = [];
  const tags: Record<string, TagStats> = {};
  const completedBy = new Map<string, number>();
  let jobs = 0, noMatch = 0, filled = 0, completed = 0, good = 0;
  let successRegret = 0, goodRegret = 0, regretN = 0;
  let priceSum = 0, revenue = 0, offers = 0, auto = 0, autoFail = 0, review = 0, newcomerOffers = 0, firstOffers = 0;
  let drifted = false;
  let jobSeq = 0;

  for (let day = 0; day < sc.days; day++) {
    const count = world.poisson(sc.jobsPerDay);
    const times = Array.from({ length: count }, () => SIM_START + day * DAY + world.uniform(0, 10) * 3_600_000).sort((a, b) => a - b);
    for (const now of times) {
      jobSeq++;
      // Outcomes that have become known feed back first.
      drainPending(pending, now, byId, policy.historyHalfLifeDays);
      if (sc.drift && !drifted && day >= sc.drift.day) {
        drifted = true;
        const best = techs.filter((t) => !t.newcomer).sort((a, b) => b.truth.skill - a.truth.skill).slice(0, sc.drift.count);
        for (const t of best) {
          Object.assign(t.truth, { pComplete: 0.55, pOnTime: 0.4, pQuality: 0.4, ratingMean: 2.8 });
          t.tags.push('degraded');
        }
      }

      const business = world.pick(BUSINESSES);
      const job = makeJob(world, jobSeq, now, business);
      jobs++;

      const engineTechs: EngineTechnician[] = techs.map((t) => ({
        ...t.engine,
        activeJobs: t.busyUntil > now ? 1 : 0,
        availability: [{ start: new Date(Math.max(now, t.busyUntil)).toISOString(), end: new Date(now + 30 * DAY).toISOString() }],
      }));
      const quotes = techs.map((t) => ({
        technicianId: t.engine.id,
        priceCents: Math.round(MEDIAN_PER_KW * job.scope.quantity * t.truth.priceFactor * (1 + world.normal(0, 0.05))),
        expiresAt: new Date(now + 2 * DAY).toISOString(),
      }));
      const input: EngineInput = {
        job,
        business,
        technicians: engineTechs,
        quotes,
        marketRate: { category: CATEGORY, unit: 'kW', p25Cents: 40_000, medianCents: MEDIAN_PER_KW, p75Cents: 50_000, sampleSize: 200 },
        policy,
        fees: DEFAULT_FEES,
        now: new Date(now).toISOString(),
      };
      const rec = recommend(input);
      if (rec.ranked.length === 0) {
        noMatch++;
        continue;
      }

      const order = orderFor(opts.policy, rec.ranked, byId, makeRng(hash(opts.seed, job.id, 'order')));
      if (opts.policy === 'engine') {
        if (rec.decision === 'auto_assign') auto++;
        else review++; // a reviewer picks the top of the shortlist
      }

      // Oracle: best true probabilities among eligible technicians.
      const trueSuccess = (c: CandidateResult) => byId.get(c.technicianId)!.truth.pAccept * byId.get(c.technicianId)!.truth.pComplete;
      const trueGood = (c: CandidateResult) => {
        const t = byId.get(c.technicianId)!.truth;
        return t.pAccept * t.pComplete * t.pOnTime * t.pQuality;
      };
      successRegret += Math.max(...order.map(trueSuccess)) - trueSuccess(order[0]);
      goodRegret += Math.max(...order.map(trueGood)) - trueGood(order[0]);
      regretN++;

      // Offer cascade.
      let jobFilled = false;
      for (let k = 0; k < Math.min(maxOffers, order.length) && !jobFilled; k++) {
        const c = order[k];
        const t = byId.get(c.technicianId)!;
        const out = makeRng(hash(opts.seed, job.id, c.technicianId));
        offers++;
        if (k === 0) {
          firstOffers++;
          if (t.newcomer) newcomerOffers++;
        }
        t.firstOfferDay ??= day;
        for (const tag of t.tags) (tags[tag] ??= { offers: 0, accepted: 0, good: 0 }).offers++;

        const accepted = out.bernoulli(t.truth.pAccept);
        const base: OutcomeLabel = {
          assignmentId: `${job.id}:${c.technicianId}`,
          jobId: job.id,
          technicianId: c.technicianId,
          offerReason: k === 0 ? (opts.policy === 'engine' && rec.offerReason === 'exploration' ? 'exploration' : 'top_rank') : 'review_pick',
          offeredAt: input.now,
          status: 'declined',
          accepted,
          started: false,
          completed: false,
          disputed: false,
          refundedCents: 0,
          technicianFault: false,
          success: false,
          final: true,
        };
        if (!accepted) {
          pairs.push({ predicted: c.success!.pSuccess, actual: false, offerReason: base.offerReason });
          pending.push({ at: now + 0.2 * DAY, techId: t.engine.id, label: base, businessId: business.id });
          continue;
        }
        jobFilled = true;
        filled++;
        for (const tag of t.tags) tags[tag].accepted++;
        priceSum += c.priceCents!;
        const start = Date.parse(job.earliestStart);
        const workDays = Math.ceil(job.durationHours / 8);
        const done = out.bernoulli(t.truth.pComplete);
        if (!done) {
          t.busyUntil = start;
          pairs.push({ predicted: c.success!.pSuccess, actual: false, offerReason: base.offerReason });
          if (opts.policy === 'engine' && rec.decision === 'auto_assign' && k === 0) autoFail++;
          pending.push({ at: start, techId: t.engine.id, businessId: business.id, label: { ...base, status: 'abandoned', started: true, technicianFault: true } });
          continue;
        }
        const onTime = out.bernoulli(t.truth.pOnTime);
        const ftp = out.bernoulli(t.truth.pQuality);
        const rating = sampleRating(out, t.truth.ratingMean);
        t.busyUntil = start + workDays * DAY;
        completed++;
        completedBy.set(t.engine.id, (completedBy.get(t.engine.id) ?? 0) + 1);
        revenue += Math.round(c.priceCents! * (DEFAULT_FEES.businessFeePct + DEFAULT_FEES.technicianFeePct));
        if (onTime && ftp) {
          good++;
          for (const tag of t.tags) tags[tag].good++;
        }
        if (opts.policy === 'engine' && rec.decision === 'auto_assign' && k === 0 && !(onTime && ftp)) autoFail++;
        pairs.push({ predicted: c.success!.pSuccess, actual: true, offerReason: base.offerReason });
        pending.push({
          at: t.busyUntil + 3 * DAY, // review window
          techId: t.engine.id,
          businessId: business.id,
          rating,
          label: { ...base, status: 'completed', started: true, completed: true, onTime, firstTimePass: ftp, success: true },
        });
      }
    }
  }

  // ----- metrics -----
  const strongNewcomers = techs.filter((t) => t.newcomer && t.truth.skill > 0.6);
  const discovered = strongNewcomers.filter((t) => t.firstOfferDay !== undefined);
  const counts = [...techs.map((t) => completedBy.get(t.engine.id) ?? 0)].sort((a, b) => b - a);
  const topN = Math.max(1, Math.round(techs.length * 0.1));
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const matched = jobs - noMatch;

  return {
    scenario: sc.name,
    policy: opts.policy,
    seed: opts.seed,
    jobs,
    noMatch,
    fillRate: r(filled / Math.max(1, jobs)),
    completionRate: r(completed / Math.max(1, jobs)),
    goodRate: r(good / Math.max(1, jobs)),
    avgSuccessRegret: r(successRegret / Math.max(1, regretN)),
    avgGoodRegret: r(goodRegret / Math.max(1, regretN)),
    avgPriceCents: Math.round(priceSum / Math.max(1, filled)),
    platformRevenueCents: revenue,
    offersPerJob: r(offers / Math.max(1, matched)),
    autoRate: r(auto / Math.max(1, matched)),
    autoFailRate: r(autoFail / Math.max(1, auto)),
    reviewRate: r(review / Math.max(1, matched)),
    newcomerOfferShare: r(newcomerOffers / Math.max(1, firstOffers)),
    goodNewcomersDiscovered: strongNewcomers.length ? r(discovered.length / strongNewcomers.length) : 1,
    avgDaysToFirstOffer: discovered.length ? r(discovered.reduce((s, t) => s + t.firstOfferDay!, 0) / discovered.length) : 0,
    top10Share: r(counts.slice(0, topN).reduce((a, b) => a + b, 0) / Math.max(1, completed)),
    tags,
    calibration: calibrate(pairs),
    estimationError: (() => {
      const end = estimationError(techs, policy);
      return { acceptStart: estStart.accept, completeStart: estStart.complete, acceptEnd: end.accept, completeEnd: end.complete };
    })(),
  };
}

function drainPending(pending: Pending[], now: number, byId: Map<string, SimTech>, halfLifeDays: number): void {
  pending.sort((a, b) => a.at - b.at);
  while (pending.length && pending[0].at <= now) {
    const p = pending.shift()!;
    const t = byId.get(p.techId)!;
    t.engine = { ...t.engine, stats: updateStats(t.engine.stats, p.label, { category: CATEGORY, businessId: p.businessId, rating: p.rating, at: new Date(p.at).toISOString(), halfLifeDays }) };
  }
}

function orderFor(policy: PolicyName, ranked: CandidateResult[], byId: Map<string, SimTech>, rng: Rng): CandidateResult[] {
  const list = [...ranked];
  switch (policy) {
    case 'engine':
      return list;
    case 'random':
      return rng.shuffle(list);
    case 'cheapest':
      return list.sort((a, b) => a.priceCents! - b.priceCents! || a.technicianId.localeCompare(b.technicianId));
    case 'nearest':
      return list.sort((a, b) => b.factors!.proximity - a.factors!.proximity || a.technicianId.localeCompare(b.technicianId));
    case 'highest_rating': {
      const raw = (c: CandidateResult) => {
        const s = byId.get(c.technicianId)!.engine.stats.byCategory[CATEGORY];
        return s && s.ratingCount ? s.ratingSum / s.ratingCount : 0;
      };
      return list.sort((a, b) => raw(b) - raw(a) || a.technicianId.localeCompare(b.technicianId));
    }
  }
}

/** Mean absolute error of the engine's acceptance and completion estimates against the truth. */
function estimationError(techs: SimTech[], policy: EnginePolicy): { accept: number; complete: number } {
  const p = policy.priors;
  let ea = 0, ec = 0;
  for (const t of techs) {
    const s = t.engine.stats;
    const acc = (p.acceptance.mean * p.acceptance.strength + (s.acceptedOffers ?? 0)) / (p.acceptance.strength + (s.offered ?? 0));
    const cancel = (p.cancellation.mean * p.cancellation.strength + s.cancelledOrNoShow) / (p.cancellation.strength + s.assigned);
    ea += Math.abs(acc - t.truth.pAccept);
    ec += Math.abs(1 - cancel - t.truth.pComplete);
  }
  const r = (v: number) => Math.round((v / techs.length) * 1000) / 1000;
  return { accept: r(ea), complete: r(ec) };
}

/** FNV-1a: deterministic per-(seed, job, technician) random streams, shared across policies. */
export function hash(...parts: (string | number)[]): number {
  let h = 0x811c9dc5;
  for (const ch of parts.join('|')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
