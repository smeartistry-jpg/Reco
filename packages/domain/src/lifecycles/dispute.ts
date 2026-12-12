// Dispute: a business challenges completed work during the review window.
// While open, the technician's remaining pay is held. The platform settles it
// by hand: release the pay, refund part of it, or refund what escrow still holds.

import { defineMachine, guard, type Actor } from '../machine.ts';

export const DISPUTE_STATES = [
  'open',
  'under_review',
  'resolved_release',
  'resolved_partial_refund',
  'resolved_full_refund',
  'withdrawn',
] as const;
export type DisputeState = (typeof DISPUTE_STATES)[number];
export type DisputeEvent = 'start_review' | 'withdraw' | 'resolve_release' | 'resolve_partial_refund' | 'resolve_full_refund';

export interface DisputeContext {
  now: Date;
  actor: Actor;
  reason?: string;
  /** For partial refunds: amount to refund and the most that may be refunded from the held pay. */
  refundCents?: number;
  maxPartialRefundCents?: number;
}

type DC = DisputeContext;
const actorIs = (...a: Actor[]) => guard<DC>(`actorIs:${a.join('|')}`, (c) => (a.includes(c.actor) ? true : `${c.actor} may not do this`));
const reasonGiven = guard<DC>('reasonGiven', (c) => (c.reason?.trim() ? true : 'a reason is required'));
const partialInRange = guard<DC>('partialInRange', (c) => {
  const r = c.refundCents ?? 0;
  const max = c.maxPartialRefundCents ?? 0;
  if (r <= 0) return 'refund amount must be positive';
  if (r >= max) return `a partial refund must be less than the held amount (${max}); use a full refund instead`;
  return true;
});

export const disputeMachine = defineMachine<DisputeState, DisputeEvent, DC>({
  name: 'Dispute',
  initial: 'open',
  states: DISPUTE_STATES,
  terminal: ['resolved_release', 'resolved_partial_refund', 'resolved_full_refund', 'withdrawn'],
  transitions: [
    { from: 'open', event: 'start_review', to: 'under_review', guards: [actorIs('platform')] },
    { from: ['open', 'under_review'], event: 'withdraw', to: 'withdrawn', guards: [actorIs('business')] },
    { from: 'under_review', event: 'resolve_release', to: 'resolved_release', guards: [actorIs('platform'), reasonGiven] },
    { from: 'under_review', event: 'resolve_partial_refund', to: 'resolved_partial_refund', guards: [actorIs('platform'), reasonGiven, partialInRange] },
    { from: 'under_review', event: 'resolve_full_refund', to: 'resolved_full_refund', guards: [actorIs('platform'), reasonGiven] },
  ],
});
