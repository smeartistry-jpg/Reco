// Itel solar install scenario used by tests and the worked example.
import type { EngineInput, EngineTechnician } from '../src/engine/types.ts';
import { DEFAULT_FEES, DEFAULT_POLICY } from '../src/engine/recommend.ts';

const SITE = { lat: 6.4474, lng: 3.4723 }; // customer's home, Lekki, Lagos
const near = (dLatKm: number) => ({ lat: SITE.lat + dLatKm / 111, lng: SITE.lng });

const FULL_CREDS = (insuranceExpires = '2027-06-30T00:00:00Z') => [
  { code: 'electrical_license', expiresAt: '2028-01-01T00:00:00Z', verified: true },
  { code: 'solar_installer_cert', expiresAt: '2028-01-01T00:00:00Z', verified: true },
  { code: 'working_at_height', expiresAt: '2027-09-01T00:00:00Z', verified: true },
  { code: 'liability_insurance', expiresAt: insuranceExpires, verified: true },
];

export function tech(id: string, over: Partial<EngineTechnician> = {}, stats?: Partial<EngineTechnician['stats']>, solar?: { completed: number; onTime: number; firstTimePass: number; avgRating: number; ratings: number }): EngineTechnician {
  const s = solar ?? { completed: 0, onTime: 0, firstTimePass: 0, avgRating: 0, ratings: 0 };
  return {
    id,
    name: id,
    status: 'active',
    verified: true,
    location: near(10),
    serviceRadiusKm: 60,
    travelFeeCents: 0,
    crewSize: 2,
    maxConcurrentJobs: 2,
    activeJobs: 0,
    skills: [{ code: 'solar_install', level: 4, years: 4 }],
    credentials: FULL_CREDS(),
    equipment: ['roof_harness'],
    availability: [{ start: '2026-12-03T08:00:00Z', end: '2026-12-11T18:00:00Z' }],
    rateCards: [],
    openIncidents: [],
    ...over,
    stats: {
      byCategory: { solar_install: { completed: s.completed, onTime: s.onTime, firstTimePass: s.firstTimePass, ratingSum: s.avgRating * s.ratings, ratingCount: s.ratings, platform: s.completed } },
      assigned: s.completed,
      cancelledOrNoShow: 0,
      jobsByBusiness: {},
      ...stats,
    },
  };
}

export function itelInput(): EngineInput {
  const technicians: EngineTechnician[] = [
    tech('crew_a', { name: 'Crew A', skills: [{ code: 'solar_install', level: 5, years: 8 }, { code: 'inverter_brand_x', level: 3, years: 3 }], availability: [{ start: '2026-12-04T08:00:00Z', end: '2026-12-10T18:00:00Z' }] },
      { assigned: 50, cancelledOrNoShow: 1, jobsByBusiness: { itel: 6 }, offered: 55, acceptedOffers: 50 }, { completed: 42, onTime: 41, firstTimePass: 40, avgRating: 4.8, ratings: 30 }),
    tech('crew_b', { name: 'Crew B', location: near(4), skills: [{ code: 'solar_install', level: 4, years: 3 }] },
      { assigned: 11, cancelledOrNoShow: 1, jobsByBusiness: { itel: 1 }, offered: 14, acceptedOffers: 11 }, { completed: 9, onTime: 8, firstTimePass: 8, avgRating: 4.5, ratings: 8 }),
    tech('tech_c', { name: 'Tech C', location: near(25), credentials: FULL_CREDS('2026-12-28T00:00:00Z'), skills: [{ code: 'solar_install', level: 4, years: 6 }, { code: 'inverter_brand_x', level: 2, years: 1 }], availability: [{ start: '2026-12-06T08:00:00Z', end: '2026-12-11T18:00:00Z' }] },
      { assigned: 16, cancelledOrNoShow: 0 }, { completed: 15, onTime: 14, firstTimePass: 14, avgRating: 4.9, ratings: 12 }),
    tech('tech_new', { name: 'Tech New', location: near(15), skills: [{ code: 'solar_install', level: 3, years: 1 }] },
      { assigned: 1, cancelledOrNoShow: 0 }, { completed: 1, onTime: 1, firstTimePass: 1, avgRating: 5, ratings: 1 }),
    tech('tech_d', { name: 'Tech D', credentials: FULL_CREDS().filter((c) => c.code !== 'solar_installer_cert') }),
    tech('tech_e', { name: 'Tech E', location: near(180), serviceRadiusKm: 50 }),
    tech('tech_f', { name: 'Tech F', credentials: FULL_CREDS('2026-12-05T00:00:00Z') }),
    tech('tech_g', { name: 'Tech G' }),
    tech('tech_h', { name: 'Tech H' }),
  ];
  return {
    now: '2026-12-01T10:00:00Z',
    job: {
      id: 'job_itel_solar',
      businessId: 'itel',
      category: 'solar_install',
      location: SITE,
      earliestStart: '2026-12-03T08:00:00Z',
      deadline: '2026-12-11T18:00:00Z',
      durationHours: 16,
      crewSize: 2,
      scope: { quantity: 8, unit: 'kW' },
      pricingMode: 'bid',
      budgetMaxCents: 400_000,
      requirements: [
        { type: 'credential', code: 'electrical_license', mandatory: true },
        { type: 'credential', code: 'solar_installer_cert', mandatory: true },
        { type: 'credential', code: 'working_at_height', mandatory: true },
        { type: 'credential', code: 'liability_insurance', mandatory: true },
        { type: 'skill', code: 'solar_install', minLevel: 3, mandatory: true },
        { type: 'equipment', code: 'roof_harness', mandatory: true },
        { type: 'skill', code: 'inverter_brand_x', minLevel: 1, mandatory: false },
      ],
      acceptanceCriteria: ['passes utility grid inspection', 'photos of panel layout and wiring', 'customer walkthrough signed'],
    },
    business: { id: 'itel', preferredTechnicianIds: [], blockedTechnicianIds: ['tech_h'], riskTolerance: 'medium' },
    technicians,
    quotes: [
      { technicianId: 'crew_a', priceCents: 360_000, expiresAt: '2026-12-02T10:00:00Z' },
      { technicianId: 'crew_b', priceCents: 320_000, expiresAt: '2026-12-02T10:00:00Z' },
      { technicianId: 'tech_c', priceCents: 390_000, expiresAt: '2026-12-02T10:00:00Z' },
      { technicianId: 'tech_new', priceCents: 300_000, expiresAt: '2026-12-02T10:00:00Z' },
      { technicianId: 'tech_d', priceCents: 340_000, expiresAt: '2026-12-02T10:00:00Z' },
      { technicianId: 'tech_e', priceCents: 340_000, expiresAt: '2026-12-02T10:00:00Z' },
      { technicianId: 'tech_f', priceCents: 340_000, expiresAt: '2026-12-02T10:00:00Z' },
      { technicianId: 'tech_h', priceCents: 340_000, expiresAt: '2026-12-02T10:00:00Z' },
    ],
    marketRate: { category: 'solar_install', unit: 'kW', p25Cents: 40_000, medianCents: 45_000, p75Cents: 50_000, sampleSize: 120 },
    // Exploration off so ranking tests are about scores; it has its own tests.
    policy: { ...structuredClone(DEFAULT_POLICY), exploration: { ...DEFAULT_POLICY.exploration, rate: 0 } },
    fees: { ...DEFAULT_FEES },
  };
}
