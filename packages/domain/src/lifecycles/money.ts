// Lifecycles for money.
//
// Transaction: the business's payment, held in escrow by the payment provider
//   pending -> authorized -> captured (escrow funded) -> settled
//   with partial and full refunds, failed payments and expired authorizations.
// Payout: one milestone payment to the technician, sent through the provider
//   scheduled -> processing -> paid, held while a dispute is open.
//
// Escrow balance = captured - refunded - payouts already sent. A refund can
// never exceed it, so money already paid to a technician cannot be refunded
// twice by mistake.

import { defineMachine, guard, type Actor } from '../machine.ts';

const actorIs = <C extends { actor: Actor }>(...a: Actor[]) =>
  guard<C>(`actorIs:${a.join('|')}`, (c) => (a.includes(c.actor) ? true : `${c.actor} may not do this`));
const reasonGiven = <C extends { reason?: string }>() =>
  guard<C>('reasonGiven', (c) => (c.reason?.trim() ? true : 'a reason is required'));

// ---------- Transaction (business payment in escrow) ----------

export const TRANSACTION_STATES = [
  'pending',
  'authorized',
  'failed',
  'captured',
  'partially_refunded',
  'refunded',
  'voided',
  'settled',
] as const;
export type TransactionState = (typeof TRANSACTION_STATES)[number];
export type TransactionEvent = 'authorize' | 'fail' | 'retry' | 'capture' | 'auth_expired' | 'void' | 'refund' | 'settle';

export interface TransactionContext {
  now: Date;
  actor: Actor;
  reason?: string;
  /** For capture and auth_expired. */
  authExpiresAt?: Date;
  /** For refund: amount requested, and what is still unrefunded and unpaid. */
  refundCents?: number;
  /** captured - refunded, i.e. what would remain with the business's money if nothing were paid out. */
  unrefundedCents?: number;
  /** captured - refunded - payouts already sent: the most that can go back. */
  escrowBalanceCents?: number;
  /** For settle: every payout has reached a final state. */
  payoutsFinal?: boolean;
  disputeOpen?: boolean;
}

type TC = TransactionContext;
const authValid = guard<TC>('authorizationValid', (c) =>
  c.authExpiresAt && c.now <= c.authExpiresAt ? true : 'authorization has expired; re-authorize first',
);
const authLapsed = guard<TC>('authorizationLapsed', (c) =>
  c.authExpiresAt && c.now > c.authExpiresAt ? true : 'authorization is still valid',
);
const refundPositive = guard<TC>('refundPositive', (c) => ((c.refundCents ?? 0) > 0 ? true : 'refund amount must be positive'));
const withinEscrow = guard<TC>('withinEscrow', (c) =>
  (c.refundCents ?? 0) <= (c.escrowBalanceCents ?? 0)
    ? true
    : `refund ${c.refundCents} exceeds escrow balance ${c.escrowBalanceCents}; money already paid out must be recovered separately`,
);
const refundsEverything = guard<TC>('refundsEverything', (c) =>
  c.refundCents === c.unrefundedCents ? true : 'leaves money unrefunded',
);
const payoutsFinal = guard<TC>('payoutsFinal', (c) => (c.payoutsFinal ? true : 'some payouts are still pending'));
const noDispute = guard<TC>('noOpenDispute', (c) => (c.disputeOpen ? 'a dispute is open' : true));

export const transactionMachine = defineMachine<TransactionState, TransactionEvent, TC>({
  name: 'Transaction',
  initial: 'pending',
  states: TRANSACTION_STATES,
  terminal: ['refunded', 'voided', 'settled'],
  transitions: [
    // Provider callbacks.
    { from: 'pending', event: 'authorize', to: 'authorized', guards: [actorIs<TC>('system')] },
    { from: ['pending', 'authorized'], event: 'fail', to: 'failed', guards: [actorIs<TC>('system'), reasonGiven<TC>()] },
    { from: 'failed', event: 'retry', to: 'pending', guards: [actorIs<TC>('business', 'system')] },
    { from: 'authorized', event: 'capture', to: 'captured', guards: [actorIs<TC>('system', 'platform'), authValid] },
    { from: 'authorized', event: 'auth_expired', to: 'pending', guards: [actorIs<TC>('system'), authLapsed] },

    // Nothing captured yet: just release.
    { from: ['pending', 'authorized', 'failed'], event: 'void', to: 'voided', guards: [actorIs<TC>('system', 'platform'), reasonGiven<TC>()] },

    // Refunds: full when it returns everything not yet refunded, otherwise partial.
    { from: ['captured', 'partially_refunded'], event: 'refund', to: 'refunded', guards: [actorIs<TC>('system', 'platform'), reasonGiven<TC>(), refundPositive, withinEscrow, refundsEverything] },
    { from: ['captured', 'partially_refunded'], event: 'refund', to: 'partially_refunded', guards: [actorIs<TC>('system', 'platform'), reasonGiven<TC>(), refundPositive, withinEscrow] },

    // Close escrow once every payout is final and nothing is disputed; the platform keeps what is left (its fees).
    { from: ['captured', 'partially_refunded'], event: 'settle', to: 'settled', guards: [actorIs<TC>('system'), payoutsFinal, noDispute] },
  ],
});

// ---------- Payout (technician pay, one per milestone) ----------

export const PAYOUT_STATES = ['scheduled', 'held', 'processing', 'paid', 'failed', 'cancelled', 'reversed'] as const;
export type PayoutState = (typeof PAYOUT_STATES)[number];
export type PayoutEvent = 'pay' | 'confirm' | 'fail' | 'retry' | 'hold' | 'release' | 'adjust' | 'cancel' | 'reverse';

export interface PayoutContext {
  now: Date;
  actor: Actor;
  reason?: string;
  /** The milestone this payout waits for has happened (start; completion confirmed or review window passed). */
  milestoneReached?: boolean;
  /** The business's money is captured in escrow. */
  escrowFunded?: boolean;
  disputeOpen?: boolean;
  /** For adjust: the new gross amount. */
  newGrossCents?: number;
  currentGrossCents?: number;
}

type PC = PayoutContext;
const milestoneReached = guard<PC>('milestoneReached', (c) => (c.milestoneReached ? true : 'milestone not reached yet'));
const escrowFunded = guard<PC>('escrowFunded', (c) => (c.escrowFunded ? true : 'escrow is not funded'));
const payoutNoDispute = guard<PC>('noOpenDispute', (c) => (c.disputeOpen ? 'a dispute is open' : true));
const lowerAmount = guard<PC>('lowerAmount', (c) =>
  c.newGrossCents !== undefined && c.newGrossCents >= 0 && c.newGrossCents < (c.currentGrossCents ?? 0)
    ? true
    : 'an adjustment can only lower the amount',
);

export const payoutMachine = defineMachine<PayoutState, PayoutEvent, PC>({
  name: 'Payout',
  initial: 'scheduled',
  states: PAYOUT_STATES,
  terminal: ['cancelled', 'reversed'],
  transitions: [
    { from: 'scheduled', event: 'pay', to: 'processing', guards: [actorIs<PC>('system', 'platform'), milestoneReached, escrowFunded, payoutNoDispute] },
    { from: 'processing', event: 'confirm', to: 'paid', guards: [actorIs<PC>('system')] },
    { from: 'processing', event: 'fail', to: 'failed', guards: [actorIs<PC>('system'), reasonGiven<PC>()] },
    { from: 'failed', event: 'retry', to: 'processing', guards: [actorIs<PC>('system', 'platform')] },

    { from: 'scheduled', event: 'hold', to: 'held', guards: [actorIs<PC>('system', 'platform'), reasonGiven<PC>()] },
    { from: 'held', event: 'release', to: 'scheduled', guards: [actorIs<PC>('system', 'platform')] },
    // Dispute settled with a partial refund: the technician's amount goes down, never up.
    { from: ['scheduled', 'held'], event: 'adjust', to: 'held', guards: [actorIs<PC>('platform'), reasonGiven<PC>(), lowerAmount] },

    { from: ['scheduled', 'held', 'failed'], event: 'cancel', to: 'cancelled', guards: [actorIs<PC>('system', 'platform'), reasonGiven<PC>()] },
    { from: 'paid', event: 'reverse', to: 'reversed', guards: [actorIs<PC>('platform'), reasonGiven<PC>()] },
  ],
});
