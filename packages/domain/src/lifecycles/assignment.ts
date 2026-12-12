import { defineMachine, guard, type Actor } from '../machine.ts';

export const ASSIGNMENT_STATES = [
  'offered',
  'accepted',
  'in_progress',
  'completed',
  'declined',
  'expired',
  'abandoned',
  'cancelled',
] as const;
export type AssignmentState = (typeof ASSIGNMENT_STATES)[number];
export type AssignmentEvent = 'accept' | 'decline' | 'expire' | 'withdraw' | 'start' | 'complete' | 'abandon' | 'cancel';

export interface AssignmentContext {
  now: Date;
  actor: Actor;
  reason?: string;
  acceptBy: Date;
  technicianActive: boolean;
  /** Every mandatory credential is valid from agreed start to agreed end. */
  credentialsValid: boolean;
  /** Evidence submitted for every acceptance criterion. */
  evidenceComplete?: boolean;
  /** The business's payment is captured in escrow. */
  escrowFunded?: boolean;
}

type G = ReturnType<typeof guard<AssignmentContext>>;
const actorIs = (...actors: Actor[]): G =>
  guard(`actorIs:${actors.join('|')}`, (c) => (actors.includes(c.actor) ? true : `${c.actor} may not do this`));
const beforeAcceptBy: G = guard('beforeAcceptBy', (c) => (c.now <= c.acceptBy ? true : 'offer has expired'));
const pastAcceptBy: G = guard('pastAcceptBy', (c) => (c.now > c.acceptBy ? true : 'offer is still open'));
const technicianActive: G = guard('technicianActive', (c) => (c.technicianActive ? true : 'technician is not active'));
const credentialsValid: G = guard('credentialsValid', (c) =>
  c.credentialsValid ? true : 'a mandatory credential is missing or expires during the job',
);
const evidenceComplete: G = guard('evidenceComplete', (c) =>
  c.evidenceComplete ? true : 'evidence missing for one or more acceptance criteria',
);
const escrowFunded: G = guard('escrowFunded', (c) => (c.escrowFunded ? true : 'payment is not yet secured in escrow'));
const reasonGiven: G = guard('reasonGiven', (c) => (c.reason?.trim() ? true : 'a reason is required'));

export const assignmentMachine = defineMachine<AssignmentState, AssignmentEvent, AssignmentContext>({
  name: 'Assignment',
  initial: 'offered',
  states: ASSIGNMENT_STATES,
  terminal: ['completed', 'declined', 'expired', 'abandoned', 'cancelled'],
  transitions: [
    { from: 'offered', event: 'accept', to: 'accepted', guards: [actorIs('technician'), beforeAcceptBy, technicianActive, credentialsValid] },
    { from: 'offered', event: 'decline', to: 'declined', guards: [actorIs('technician')] },
    { from: 'offered', event: 'expire', to: 'expired', guards: [actorIs('system'), pastAcceptBy] },
    { from: 'offered', event: 'withdraw', to: 'cancelled', guards: [actorIs('business', 'platform', 'system'), reasonGiven] },

    { from: 'accepted', event: 'start', to: 'in_progress', guards: [actorIs('technician'), technicianActive, credentialsValid, escrowFunded] },
    { from: 'accepted', event: 'cancel', to: 'cancelled', guards: [actorIs('business', 'technician', 'platform', 'system'), reasonGiven] },

    { from: 'in_progress', event: 'complete', to: 'completed', guards: [actorIs('technician', 'platform'), evidenceComplete] },
    { from: 'in_progress', event: 'abandon', to: 'abandoned', guards: [actorIs('technician', 'business', 'platform'), reasonGiven] },
    { from: 'in_progress', event: 'cancel', to: 'cancelled', guards: [actorIs('platform'), reasonGiven] },
  ],
});
