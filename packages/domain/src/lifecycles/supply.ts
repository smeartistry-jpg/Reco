// Lifecycles on the supply side: Technician, Quote, Incident.
import { defineMachine, guard, type Actor } from '../machine.ts';

const actorGuard = <C extends { actor: Actor }>(...a: Actor[]) =>
  guard<C>(`actorIs:${a.join('|')}`, (c) => (a.includes(c.actor) ? true : `${c.actor} may not do this`));
const reasonGuard = <C extends { reason?: string }>() =>
  guard<C>('reasonGiven', (c) => (c.reason?.trim() ? true : 'a reason is required'));

// ---------- Technician ----------

export const TECHNICIAN_STATES = ['onboarding', 'active', 'paused', 'suspended', 'rejected', 'offboarded'] as const;
export type TechnicianState = (typeof TECHNICIAN_STATES)[number];
export type TechnicianEvent = 'approve' | 'reject' | 'pause' | 'resume' | 'suspend' | 'reinstate' | 'offboard';

export interface TechnicianContext {
  now: Date;
  actor: Actor;
  reason?: string;
  identityVerified: boolean;
  validCredentialCount: number;
}

type TC = TechnicianContext;
const verified = guard<TC>('identityVerified', (c) => (c.identityVerified ? true : 'identity not verified'));
const hasCredential = guard<TC>('hasValidCredential', (c) => (c.validCredentialCount > 0 ? true : 'no valid credential on file'));

export const technicianMachine = defineMachine<TechnicianState, TechnicianEvent, TC>({
  name: 'Technician',
  initial: 'onboarding',
  states: TECHNICIAN_STATES,
  terminal: ['rejected', 'offboarded'],
  transitions: [
    { from: 'onboarding', event: 'approve', to: 'active', guards: [actorGuard<TC>('platform'), verified, hasCredential] },
    { from: 'onboarding', event: 'reject', to: 'rejected', guards: [actorGuard<TC>('platform'), reasonGuard<TC>()] },
    { from: 'active', event: 'pause', to: 'paused', guards: [actorGuard<TC>('technician', 'platform')] },
    { from: 'paused', event: 'resume', to: 'active', guards: [actorGuard<TC>('technician', 'platform'), hasCredential] },
    { from: ['active', 'paused'], event: 'suspend', to: 'suspended', guards: [actorGuard<TC>('platform', 'system'), reasonGuard<TC>()] },
    { from: 'suspended', event: 'reinstate', to: 'active', guards: [actorGuard<TC>('platform'), reasonGuard<TC>(), hasCredential] },
    { from: ['active', 'paused', 'suspended'], event: 'offboard', to: 'offboarded', guards: [actorGuard<TC>('technician', 'platform')] },
  ],
});

// ---------- Quote (a bid) ----------

export const QUOTE_STATES = ['submitted', 'accepted', 'rejected', 'withdrawn', 'expired'] as const;
export type QuoteState = (typeof QUOTE_STATES)[number];
export type QuoteEvent = 'revise' | 'accept' | 'reject' | 'withdraw' | 'expire';

export interface QuoteContext {
  now: Date;
  actor: Actor;
  reason?: string;
  expiresAt: Date;
  /** The job is still in a state that takes bids (posted, matching, in_review). */
  jobOpenForBids: boolean;
}

type QC = QuoteContext;
const notExpired = guard<QC>('notExpired', (c) => (c.now <= c.expiresAt ? true : 'quote has expired'));
const pastExpiry = guard<QC>('pastExpiry', (c) => (c.now > c.expiresAt ? true : 'quote is still valid'));
const jobOpen = guard<QC>('jobOpenForBids', (c) => (c.jobOpenForBids ? true : 'job is no longer taking bids'));

export const quoteMachine = defineMachine<QuoteState, QuoteEvent, QC>({
  name: 'Quote',
  initial: 'submitted',
  states: QUOTE_STATES,
  terminal: ['accepted', 'rejected', 'withdrawn', 'expired'],
  transitions: [
    { from: 'submitted', event: 'revise', to: 'submitted', guards: [actorGuard<QC>('technician'), notExpired, jobOpen] },
    { from: 'submitted', event: 'accept', to: 'accepted', guards: [actorGuard<QC>('system', 'business', 'platform'), notExpired, jobOpen] },
    { from: 'submitted', event: 'reject', to: 'rejected', guards: [actorGuard<QC>('system', 'business', 'platform')] },
    { from: 'submitted', event: 'withdraw', to: 'withdrawn', guards: [actorGuard<QC>('technician')] },
    { from: 'submitted', event: 'expire', to: 'expired', guards: [actorGuard<QC>('system'), pastExpiry] },
  ],
});

// ---------- Incident ----------

export const INCIDENT_STATES = ['open', 'resolved', 'dismissed'] as const;
export type IncidentState = (typeof INCIDENT_STATES)[number];
export type IncidentEvent = 'resolve' | 'dismiss' | 'reopen';

export interface IncidentContext {
  now: Date;
  actor: Actor;
  reason?: string;
}
type IC = IncidentContext;

export const incidentMachine = defineMachine<IncidentState, IncidentEvent, IC>({
  name: 'Incident',
  initial: 'open',
  states: INCIDENT_STATES,
  terminal: [],
  transitions: [
    { from: 'open', event: 'resolve', to: 'resolved', guards: [actorGuard<IC>('platform'), reasonGuard<IC>()] },
    { from: 'open', event: 'dismiss', to: 'dismissed', guards: [actorGuard<IC>('platform'), reasonGuard<IC>()] },
    { from: ['resolved', 'dismissed'], event: 'reopen', to: 'open', guards: [actorGuard<IC>('platform'), reasonGuard<IC>()] },
  ],
});
