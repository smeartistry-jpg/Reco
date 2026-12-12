// Cross-entity workflow.
//
// Single-entity machines guarantee each entity only moves along legal edges.
// This module keeps entities consistent with each other: when an Assignment is
// declined the Job goes back to matching, when a Job is cancelled its live
// Assignment, Payouts and Transaction are unwound, and so on.
//
// Money: the business pays into escrow held by the payment provider
// (authorize, then capture). Work cannot start until escrow is funded. The
// technician is paid per milestone; the completion payment is released when
// the business confirms or the review window passes, and is frozen while a
// dispute is open. Provider callbacks (authorized, failed, payout confirmed)
// come in as methods too, so webhooks map one-to-one.
//
// Every public method is atomic: it works on a copy of the store and only
// commits if every transition in the operation is legal. If any step throws,
// nothing changes.

import type { Actor, Stateful } from './machine.ts';
import { jobMachine, type JobState, type JobEvent, type JobContext } from './lifecycles/job.ts';
import { assignmentMachine, type AssignmentState, type AssignmentEvent, type AssignmentContext } from './lifecycles/assignment.ts';
import {
  payoutMachine,
  transactionMachine,
  type PayoutState,
  type PayoutEvent,
  type TransactionState,
  type TransactionEvent,
} from './lifecycles/money.ts';
import { disputeMachine, type DisputeState, type DisputeEvent } from './lifecycles/dispute.ts';
import {
  technicianMachine,
  incidentMachine,
  type TechnicianState,
  type TechnicianEvent,
  type IncidentState,
  type IncidentEvent,
} from './lifecycles/supply.ts';

// ---------- Records ----------

export interface Job extends Stateful<JobState, JobEvent> {
  id: string;
  businessId: string;
  siteId?: string;
  earliestStart: string;
  deadline: string;
  pricingMode: 'bid' | 'fixed' | 'rate_card';
  budgetMaxCents?: number;
  fixedPriceCents?: number;
  requirementCount: number;
  /** Credential codes a technician must hold, valid through the deadline. */
  requiredCredentials: string[];
  matchingRuns: number;
  maxMatchingRuns: number;
  activeAssignmentId?: string;
}

export interface Technician extends Stateful<TechnicianState, TechnicianEvent> {
  id: string;
  identityVerified: boolean;
  /** Credential codes with their expiry dates (ISO). */
  credentials: { code: string; expiresAt: string }[];
}

export interface Assignment extends Stateful<AssignmentState, AssignmentEvent> {
  id: string;
  jobId: string;
  technicianId: string;
  agreedPriceCents: number;
  agreedStart: string;
  agreedEnd: string;
  acceptBy: string;
  requiredCredentials: string[];
  approvedBy: Actor;
  offeredAt: string;
  /** Links the offer to the recommendation run that produced it, for outcome tracking. */
  recommendationId?: string;
  /** Why this technician got the offer: the engine's top pick, a reviewer's pick, or an exploration pick for a newcomer. */
  offerReason: OfferReason;
}

export type OfferReason = 'top_rank' | 'review_pick' | 'exploration';

export interface Payout extends Stateful<PayoutState, PayoutEvent> {
  id: string;
  assignmentId: string;
  technicianId: string;
  milestone: 'on_start' | 'on_completion';
  grossCents: number;
  technicianFeeCents: number;
  netCents: number;
}

export interface Transaction extends Stateful<TransactionState, TransactionEvent> {
  id: string;
  assignmentId: string;
  jobAmountCents: number;
  businessFeeCents: number;
  technicianFeeCents: number;
  /** What the business is charged: job amount + business fee. */
  amountCents: number;
  capturedCents: number;
  refundedCents: number;
  authExpiresAt?: string;
  /** Set when work completes; disputes must be raised before this. */
  reviewEndsAt?: string;
  /** Set on settlement: what the platform kept after refunds and technician pay. */
  platformRetainedCents?: number;
}

export interface Dispute extends Stateful<DisputeState, DisputeEvent> {
  id: string;
  assignmentId: string;
  raisedBy: Actor;
  reason: string;
  refundedCents?: number;
  /** Full refunds only: money already paid to the technician that escrow could not return. */
  notRecoveredCents?: number;
}

export interface Incident extends Stateful<IncidentState, IncidentEvent> {
  id: string;
  technicianId: string;
  assignmentId?: string;
  type: 'no_show' | 'late' | 'damage' | 'safety' | 'complaint' | 'abandoned';
  severity: 'low' | 'medium' | 'high';
}

export interface Store {
  jobs: Record<string, Job>;
  technicians: Record<string, Technician>;
  assignments: Record<string, Assignment>;
  payouts: Record<string, Payout>;
  transactions: Record<string, Transaction>;
  incidents: Record<string, Incident>;
  disputes: Record<string, Dispute>;
}

export interface FeeTerms {
  businessFeePct: number; // 0.10
  technicianFeePct: number; // 0.05
}

export interface Candidate {
  technicianId: string;
  priceCents: number;
  eligible: boolean;
}

export interface RecommendationResult {
  recommendationId?: string;
  decision: 'auto_assign' | 'needs_review' | 'no_match';
  top?: Candidate;
}

export interface WorkflowOptions {
  now?: () => Date;
  acceptanceWindowHours?: number;
  fees?: FeeTerms;
  /** Hours after completion during which the business can dispute. Default 72. */
  reviewWindowHours?: number;
  /** Share of the job price paid when work starts. Default 0.5; 0 pays everything on completion. */
  upfrontShare?: number;
  idFactory?: (prefix: string) => string;
}

/** A cross-entity rule failed (for example, disputing after the review window). Nothing was changed. */
export class WorkflowRuleError extends Error {
  readonly rule: string;
  constructor(rule: string, message: string) {
    super(message);
    this.name = 'WorkflowRuleError';
    this.rule = rule;
  }
}

const rule = (ok: boolean, name: string, message: string): void => {
  if (!ok) throw new WorkflowRuleError(name, message);
};

const SENT: PayoutState[] = ['processing', 'paid'];
const FINAL_PAYOUT: PayoutState[] = ['paid', 'cancelled', 'reversed'];
const OPEN_DISPUTE: DisputeState[] = ['open', 'under_review'];

const ACTIVE_ASSIGNMENT: AssignmentState[] = ['offered', 'accepted', 'in_progress'];

export class Marketplace {
  store: Store;
  private readonly now: () => Date;
  private readonly acceptanceWindowMs: number;
  private readonly fees: FeeTerms;
  private readonly reviewWindowMs: number;
  private readonly upfrontShare: number;
  private readonly newId: (prefix: string) => string;

  constructor(store?: Partial<Store>, opts: WorkflowOptions = {}) {
    this.store = {
      jobs: {},
      technicians: {},
      assignments: {},
      payouts: {},
      transactions: {},
      incidents: {},
      disputes: {},
      ...store,
    };
    this.now = opts.now ?? (() => new Date());
    this.acceptanceWindowMs = (opts.acceptanceWindowHours ?? 4) * 3_600_000;
    this.fees = opts.fees ?? { businessFeePct: 0.1, technicianFeePct: 0.05 };
    this.reviewWindowMs = (opts.reviewWindowHours ?? 72) * 3_600_000;
    this.upfrontShare = opts.upfrontShare ?? 0.5;
    let n = 0;
    this.newId = opts.idFactory ?? ((p) => `${p}_${++n}`);
  }

  // ---------- Job ----------

  postJob(jobId: string, actor: Actor = 'business'): Job {
    return this.atomic((s) => this.moveJob(s, jobId, 'post', { actor }));
  }

  startMatching(jobId: string): Job {
    return this.atomic((s) => {
      const job = this.moveJob(s, jobId, 'start_matching', { actor: 'system' });
      return this.bumpRuns(s, job);
    });
  }

  /** Apply the engine's recommendation. Auto-assign creates an offer straight away. */
  applyRecommendation(jobId: string, rec: RecommendationResult): Job {
    return this.atomic((s) => {
      const job = this.moveJob(s, jobId, 'recommend', { actor: 'system', decision: rec.decision });
      if (job.status === 'assigned') {
        if (!rec.top?.eligible) throw new Error('auto_assign requires an eligible top candidate');
        this.createOffer(s, job, rec.top, 'system', { recommendationId: rec.recommendationId, reason: 'top_rank' });
      }
      return s.jobs[jobId];
    });
  }

  /** A person picks a candidate from the shortlist. */
  approveCandidate(
    jobId: string,
    candidate: Candidate,
    actor: Actor = 'business',
    meta: { recommendationId?: string; reason?: OfferReason } = {},
  ): Job {
    return this.atomic((s) => {
      const job = this.moveJob(s, jobId, 'approve', { actor, selectedCandidateEligible: candidate.eligible });
      this.createOffer(s, job, candidate, actor, { recommendationId: meta.recommendationId, reason: meta.reason ?? 'review_pick' });
      return s.jobs[jobId];
    });
  }

  rejectShortlist(jobId: string, actor: Actor = 'business'): Job {
    return this.atomic((s) => this.bumpRuns(s, this.moveJob(s, jobId, 'reject_shortlist', { actor })));
  }

  rematch(jobId: string): Job {
    return this.atomic((s) => this.bumpRuns(s, this.moveJob(s, jobId, 'rematch', { actor: 'system' })));
  }

  reviseJob(jobId: string, actor: Actor = 'business'): Job {
    return this.atomic((s) => this.moveJob(s, jobId, 'revise', { actor }));
  }

  /** Cancel a job and unwind everything hanging off it. */
  cancelJob(jobId: string, actor: Actor, reason: string): Job {
    return this.atomic((s) => {
      const job = s.jobs[jobId];
      const a = job?.activeAssignmentId ? s.assignments[job.activeAssignmentId] : undefined;
      this.moveJob(s, jobId, 'cancel', { actor, reason });
      if (a && ACTIVE_ASSIGNMENT.includes(a.status)) {
        const event: AssignmentEvent = a.status === 'offered' ? 'withdraw' : 'cancel';
        // The job-level guard already checked who may cancel; the assignment follows as platform policy.
        this.moveAssignment(s, a.id, event, { actor: a.status === 'in_progress' ? 'platform' : 'system', reason });
        this.unwindMoney(s, a.id, reason);
      }
      s.jobs[jobId] = { ...s.jobs[jobId], activeAssignmentId: undefined };
      return s.jobs[jobId];
    });
  }

  expireJob(jobId: string): Job {
    return this.atomic((s) => this.moveJob(s, jobId, 'expire', { actor: 'system' }));
  }

  // ---------- Assignment ----------

  acceptOffer(assignmentId: string): Assignment {
    return this.atomic((s) => {
      const a = this.moveAssignment(s, assignmentId, 'accept', { actor: 'technician' });
      this.createMoney(s, a);
      return a;
    });
  }

  declineOffer(assignmentId: string, reason?: string): Job {
    return this.atomic((s) => this.offerFailed(s, assignmentId, 'decline', 'technician', reason));
  }

  expireOffer(assignmentId: string): Job {
    return this.atomic((s) => this.offerFailed(s, assignmentId, 'expire', 'system'));
  }

  /** Work can start only once the business's payment is captured in escrow. Pays the upfront share. */
  startWork(assignmentId: string): Assignment {
    return this.atomic((s) => {
      const before = must(s.assignments[assignmentId], `assignment ${assignmentId}`);
      // The job checks the assignment is accepted, then both move together.
      this.moveJob(s, before.jobId, 'start_work', { actor: 'system', assignmentStatus: before.status });
      const a = this.moveAssignment(s, assignmentId, 'start', { actor: 'technician' });
      for (const p of this.moneyFor(s, a.id).payouts.filter((p) => p.milestone === 'on_start')) {
        this.movePayout(s, p.id, 'pay', 'system', { milestoneReached: true });
      }
      return s.assignments[assignmentId];
    });
  }

  /** Work is done. The completion payment waits for the business to confirm or the review window to pass. */
  completeWork(assignmentId: string, evidenceComplete: boolean): Assignment {
    return this.atomic((s) => {
      const a = this.moveAssignment(s, assignmentId, 'complete', { actor: 'technician', evidenceComplete });
      this.moveJob(s, a.jobId, 'complete', { actor: 'system', assignmentStatus: a.status });
      const tx = this.moneyFor(s, a.id).transaction;
      if (tx) s.transactions[tx.id] = { ...tx, reviewEndsAt: new Date(this.at().getTime() + this.reviewWindowMs).toISOString() };
      return s.assignments[assignmentId];
    });
  }

  // ---------- Payment and escrow (provider callbacks map to these) ----------

  /** Provider authorized the business's card or account. */
  paymentAuthorized(assignmentId: string, authExpiresAt: Date): Transaction {
    return this.atomic((s) => {
      const tx = this.txFor(s, assignmentId);
      const t = this.moveTransaction(s, tx.id, 'authorize', 'system');
      s.transactions[t.id] = { ...t, authExpiresAt: authExpiresAt.toISOString() };
      return s.transactions[t.id];
    });
  }

  /** Collect the authorized amount into escrow. */
  captureEscrow(assignmentId: string): Transaction {
    return this.atomic((s) => {
      const tx = this.txFor(s, assignmentId);
      const t = this.moveTransaction(s, tx.id, 'capture', 'system');
      s.transactions[t.id] = { ...t, capturedCents: t.amountCents };
      return s.transactions[t.id];
    });
  }

  paymentFailed(assignmentId: string, reason: string): Transaction {
    return this.atomic((s) => this.moveTransaction(s, this.txFor(s, assignmentId).id, 'fail', 'system', { reason }));
  }

  retryPayment(assignmentId: string): Transaction {
    return this.atomic((s) => this.moveTransaction(s, this.txFor(s, assignmentId).id, 'retry', 'business'));
  }

  /** The authorization lapsed before capture (card holds expire): back to pending for a fresh one. */
  authorizationExpired(assignmentId: string): Transaction {
    return this.atomic((s) => this.moveTransaction(s, this.txFor(s, assignmentId).id, 'auth_expired', 'system'));
  }

  /** Provider confirmed a transfer to the technician. Settles escrow when nothing else is pending. */
  payoutConfirmed(payoutId: string): Payout {
    return this.atomic((s) => {
      const p = this.movePayout(s, payoutId, 'confirm', 'system');
      this.trySettle(s, p.assignmentId);
      return s.payouts[payoutId];
    });
  }

  payoutFailed(payoutId: string, reason: string): Payout {
    return this.atomic((s) => this.movePayout(s, payoutId, 'fail', 'system', { reason }));
  }

  retryPayout(payoutId: string): Payout {
    return this.atomic((s) => this.movePayout(s, payoutId, 'retry', 'platform'));
  }

  // ---------- Completion, review window and disputes ----------

  /** The business confirms the work: the completion payment is released now. */
  confirmCompletion(assignmentId: string): Assignment {
    return this.atomic((s) => {
      const a = must(s.assignments[assignmentId], `assignment ${assignmentId}`);
      rule(a.status === 'completed', 'assignmentCompleted', `assignment is ${a.status}, not completed`);
      this.releaseCompletionPay(s, a.id);
      return a;
    });
  }

  /** Run by a scheduler: once the review window passes with no dispute, release the completion payment. */
  releaseAfterReview(assignmentId: string): Assignment {
    return this.atomic((s) => {
      const a = must(s.assignments[assignmentId], `assignment ${assignmentId}`);
      const tx = this.txFor(s, a.id);
      rule(a.status === 'completed', 'assignmentCompleted', `assignment is ${a.status}, not completed`);
      rule(!!tx.reviewEndsAt && this.at() >= new Date(tx.reviewEndsAt), 'reviewWindowPassed', 'review window has not passed');
      this.releaseCompletionPay(s, a.id);
      return a;
    });
  }

  /** The business disputes completed work during the review window. Remaining pay is frozen. */
  raiseDispute(assignmentId: string, reason: string): Dispute {
    return this.atomic((s) => {
      const a = must(s.assignments[assignmentId], `assignment ${assignmentId}`);
      const { transaction: tx, payouts } = this.moneyFor(s, a.id);
      rule(a.status === 'completed', 'assignmentCompleted', `only completed work can be disputed (assignment is ${a.status})`);
      rule(!!reason.trim(), 'reasonGiven', 'a reason is required');
      rule(!!tx?.reviewEndsAt && this.at() <= new Date(tx.reviewEndsAt), 'withinReviewWindow', 'the review window has closed');
      rule(!this.openDispute(s, a.id), 'oneOpenDispute', 'a dispute is already open for this job');
      const completion = payouts.find((p) => p.milestone === 'on_completion');
      rule(!!completion && completion.status === 'scheduled', 'payNotReleased', 'the completion payment has already been released');
      for (const p of payouts.filter((p) => p.status === 'scheduled')) this.movePayout(s, p.id, 'hold', 'system', { reason: `dispute: ${reason}` });
      const id = this.newId('dsp');
      s.disputes[id] = { id, assignmentId: a.id, raisedBy: 'business', reason, status: 'open', history: [] };
      return s.disputes[id];
    });
  }

  startDisputeReview(disputeId: string): Dispute {
    return this.atomic((s) => this.moveDispute(s, disputeId, 'start_review', 'platform'));
  }

  /** The business drops the dispute: held pay is released straight away. */
  withdrawDispute(disputeId: string): Dispute {
    return this.atomic((s) => {
      const d = this.moveDispute(s, disputeId, 'withdraw', 'business');
      this.releaseHeldAndPay(s, d.assignmentId);
      return d;
    });
  }

  /**
   * The platform settles a dispute.
   * - release: the technician is paid in full.
   * - partial_refund: refundCents comes out of the technician's held pay and goes back to the business.
   * - full_refund: held pay is cancelled and everything escrow still holds goes back to the business.
   *   Money already paid upfront cannot come back from escrow; it is reported as notRecoveredCents.
   */
  resolveDispute(disputeId: string, outcome: 'release' | 'partial_refund' | 'full_refund', reason: string, refundCents?: number): Dispute {
    return this.atomic((s) => {
      const d0 = must(s.disputes[disputeId], `dispute ${disputeId}`);
      const { transaction: tx, payouts } = this.moneyFor(s, d0.assignmentId);
      const held = payouts.filter((p) => p.status === 'held');
      const heldGross = held.reduce((n, p) => n + p.grossCents, 0);

      if (outcome === 'release') {
        const d = this.moveDispute(s, disputeId, 'resolve_release', 'platform', { reason });
        this.releaseHeldAndPay(s, d.assignmentId);
        return s.disputes[d.id];
      }

      if (outcome === 'partial_refund') {
        const amount = refundCents ?? 0;
        const d = this.moveDispute(s, disputeId, 'resolve_partial_refund', 'platform', { reason, refundCents: amount, maxPartialRefundCents: heldGross });
        // Take the refund out of held pay, last milestone first.
        let left = amount;
        for (const p of [...held].reverse()) {
          if (left <= 0) break;
          const cut = Math.min(left, p.grossCents);
          left -= cut;
          const gross = p.grossCents - cut;
          const fee = Math.round(gross * this.fees.technicianFeePct);
          const adjusted = this.movePayout(s, p.id, 'adjust', 'platform', { reason, newGrossCents: gross, currentGrossCents: p.grossCents });
          s.payouts[p.id] = { ...adjusted, grossCents: gross, technicianFeeCents: fee, netCents: gross - fee };
        }
        this.refund(s, tx!.id, amount, `dispute: ${reason}`);
        s.disputes[d.id] = { ...s.disputes[d.id], refundedCents: amount };
        this.releaseHeldAndPay(s, d.assignmentId);
        return s.disputes[d.id];
      }

      const d = this.moveDispute(s, disputeId, 'resolve_full_refund', 'platform', { reason });
      for (const p of held) this.movePayout(s, p.id, 'cancel', 'platform', { reason });
      const balance = this.escrowBalance(s, tx!);
      if (balance > 0) this.refund(s, tx!.id, balance, `dispute: ${reason}`);
      const notRecovered = s.transactions[tx!.id].capturedCents - s.transactions[tx!.id].refundedCents;
      s.disputes[d.id] = { ...s.disputes[d.id], refundedCents: balance, notRecoveredCents: notRecovered };
      this.trySettle(s, d.assignmentId);
      return s.disputes[d.id];
    });
  }

  /** Technician walked off mid-job: log an incident, stop remaining pay, rematch or escalate. */
  abandonWork(assignmentId: string, actor: Actor, reason: string): Job {
    return this.atomic((s) => {
      const a = this.moveAssignment(s, assignmentId, 'abandon', { actor, reason });
      this.unwindMoney(s, a.id, reason);
      this.openIncident(s, a.technicianId, a.id, 'abandoned', 'high');
      const job = this.moveJob(s, a.jobId, 'abandon', { actor: 'system', reason });
      s.jobs[job.id] = { ...job, activeAssignmentId: undefined };
      return job.status === 'matching' ? this.bumpRuns(s, s.jobs[job.id]) : s.jobs[job.id];
    });
  }

  // ---------- Technician ----------

  approveTechnician(technicianId: string): Technician {
    return this.atomic((s) => this.moveTechnician(s, technicianId, 'approve', 'platform'));
  }

  /**
   * Suspend a technician. Offers are withdrawn and accepted-but-not-started
   * work is cancelled, sending those jobs back to matching. Work already in
   * progress is left running and returned so a person can decide.
   */
  suspendTechnician(technicianId: string, reason: string): { technician: Technician; inProgress: Assignment[] } {
    return this.atomic((s) => {
      const technician = this.moveTechnician(s, technicianId, 'suspend', 'platform', reason);
      const inProgress: Assignment[] = [];
      for (const a of Object.values(s.assignments).filter((x) => x.technicianId === technicianId)) {
        if (a.status === 'offered' || a.status === 'accepted') {
          this.moveAssignment(s, a.id, a.status === 'offered' ? 'withdraw' : 'cancel', { actor: 'system', reason });
          this.unwindMoney(s, a.id, reason);
          const job = this.moveJob(s, a.jobId, 'offer_declined', { actor: 'system', reason });
          s.jobs[job.id] = { ...job, activeAssignmentId: undefined };
          if (job.status === 'matching') this.bumpRuns(s, s.jobs[job.id]);
        } else if (a.status === 'in_progress') {
          inProgress.push(a);
        }
      }
      return { technician, inProgress };
    });
  }

  // ---------- Internals ----------

  private atomic<T>(fn: (s: Store) => T): T {
    const draft = structuredClone(this.store);
    const result = fn(draft);
    this.store = draft;
    return result;
  }

  private at(): Date {
    return this.now();
  }

  private moveJob(s: Store, jobId: string, event: JobEvent, extra: Partial<JobContext> & { actor: Actor }): Job {
    const job = must(s.jobs[jobId], `job ${jobId}`);
    const ctx: JobContext = {
      now: this.at(),
      job: {
        siteId: job.siteId,
        earliestStart: new Date(job.earliestStart),
        deadline: new Date(job.deadline),
        pricingMode: job.pricingMode,
        budgetMaxCents: job.budgetMaxCents,
        fixedPriceCents: job.fixedPriceCents,
        requirementCount: job.requirementCount,
        matchingRuns: job.matchingRuns,
        maxMatchingRuns: job.maxMatchingRuns,
      },
      ...extra,
    };
    s.jobs[jobId] = jobMachine.apply(job, event, ctx, { actor: extra.actor, at: ctx.now, reason: extra.reason });
    return s.jobs[jobId];
  }

  private moveAssignment(
    s: Store,
    id: string,
    event: AssignmentEvent,
    extra: { actor: Actor; reason?: string; evidenceComplete?: boolean },
  ): Assignment {
    const a = must(s.assignments[id], `assignment ${id}`);
    const tech = must(s.technicians[a.technicianId], `technician ${a.technicianId}`);
    const now = this.at();
    const ctx: AssignmentContext = {
      now,
      actor: extra.actor,
      reason: extra.reason,
      acceptBy: new Date(a.acceptBy),
      technicianActive: tech.status === 'active',
      credentialsValid: credentialsCover(tech, a.requiredCredentials, new Date(a.agreedEnd)),
      evidenceComplete: extra.evidenceComplete,
      escrowFunded: this.moneyFor(s, a.id).transaction?.status === 'captured',
    };
    s.assignments[id] = assignmentMachine.apply(a, event, ctx, { actor: extra.actor, at: now, reason: extra.reason });
    return s.assignments[id];
  }

  private movePayout(
    s: Store,
    id: string,
    event: PayoutEvent,
    actor: Actor,
    extra: { reason?: string; milestoneReached?: boolean; newGrossCents?: number; currentGrossCents?: number } = {},
  ): Payout {
    const p = must(s.payouts[id], `payout ${id}`);
    const now = this.at();
    const tx = this.moneyFor(s, p.assignmentId).transaction;
    const ctx = {
      now,
      actor,
      ...extra,
      escrowFunded: tx?.status === 'captured' || tx?.status === 'partially_refunded',
      disputeOpen: !!this.openDispute(s, p.assignmentId),
    };
    s.payouts[id] = payoutMachine.apply(p, event, ctx, { actor, at: now, reason: extra.reason });
    return s.payouts[id];
  }

  private moveTransaction(
    s: Store,
    id: string,
    event: TransactionEvent,
    actor: Actor,
    extra: { reason?: string; refundCents?: number } = {},
  ): Transaction {
    const t = must(s.transactions[id], `transaction ${id}`);
    const now = this.at();
    const payouts = this.moneyFor(s, t.assignmentId).payouts;
    const ctx = {
      now,
      actor,
      ...extra,
      authExpiresAt: t.authExpiresAt ? new Date(t.authExpiresAt) : undefined,
      unrefundedCents: t.capturedCents - t.refundedCents,
      escrowBalanceCents: this.escrowBalance(s, t),
      payoutsFinal: payouts.every((p) => FINAL_PAYOUT.includes(p.status)),
      disputeOpen: !!this.openDispute(s, t.assignmentId),
    };
    s.transactions[id] = transactionMachine.apply(t, event, ctx, { actor, at: now, reason: extra.reason });
    return s.transactions[id];
  }

  private moveDispute(s: Store, id: string, event: DisputeEvent, actor: Actor, extra: { reason?: string; refundCents?: number; maxPartialRefundCents?: number } = {}): Dispute {
    const d = must(s.disputes[id], `dispute ${id}`);
    const now = this.at();
    s.disputes[id] = disputeMachine.apply(d, event, { now, actor, ...extra }, { actor, at: now, reason: extra.reason });
    return s.disputes[id];
  }

  private txFor(s: Store, assignmentId: string): Transaction {
    return must(this.moneyFor(s, assignmentId).transaction, `payment for assignment ${assignmentId}`);
  }

  private openDispute(s: Store, assignmentId: string): Dispute | undefined {
    return Object.values(s.disputes).find((d) => d.assignmentId === assignmentId && OPEN_DISPUTE.includes(d.status));
  }

  /** captured - refunded - payouts already sent to the technician. */
  private escrowBalance(s: Store, t: Transaction): number {
    const sent = this.moneyFor(s, t.assignmentId)
      .payouts.filter((p) => SENT.includes(p.status))
      .reduce((n, p) => n + p.grossCents, 0);
    return t.capturedCents - t.refundedCents - sent;
  }

  private refund(s: Store, txId: string, cents: number, reason: string): void {
    const t = this.moveTransaction(s, txId, 'refund', 'system', { reason, refundCents: cents });
    s.transactions[txId] = { ...t, refundedCents: t.refundedCents + cents };
  }

  private releaseCompletionPay(s: Store, assignmentId: string): void {
    rule(!this.openDispute(s, assignmentId), 'noOpenDispute', 'a dispute is open');
    for (const p of this.moneyFor(s, assignmentId).payouts.filter((p) => p.milestone === 'on_completion' && p.status === 'scheduled')) {
      this.movePayout(s, p.id, 'pay', 'system', { milestoneReached: true });
    }
    this.trySettle(s, assignmentId);
  }

  private releaseHeldAndPay(s: Store, assignmentId: string): void {
    for (const p of this.moneyFor(s, assignmentId).payouts.filter((p) => p.status === 'held')) {
      this.movePayout(s, p.id, 'release', 'system');
      this.movePayout(s, p.id, 'pay', 'system', { milestoneReached: true });
    }
    this.trySettle(s, assignmentId);
  }

  /** Close escrow when every payout is final and no dispute is open; record what the platform kept. */
  private trySettle(s: Store, assignmentId: string): void {
    const { transaction: t, payouts } = this.moneyFor(s, assignmentId);
    if (!t || !(t.status === 'captured' || t.status === 'partially_refunded')) return;
    if (!payouts.every((p) => FINAL_PAYOUT.includes(p.status)) || this.openDispute(s, assignmentId)) return;
    const settled = this.moveTransaction(s, t.id, 'settle', 'system');
    const paidNet = payouts.filter((p) => p.status === 'paid').reduce((n, p) => n + p.netCents, 0);
    s.transactions[t.id] = { ...settled, platformRetainedCents: settled.capturedCents - settled.refundedCents - paidNet };
  }

  private moveTechnician(s: Store, id: string, event: TechnicianEvent, actor: Actor, reason?: string): Technician {
    const t = must(s.technicians[id], `technician ${id}`);
    const now = this.at();
    const validCredentialCount = t.credentials.filter((c) => new Date(c.expiresAt) > now).length;
    s.technicians[id] = technicianMachine.apply(
      t,
      event,
      { now, actor, reason, identityVerified: t.identityVerified, validCredentialCount },
      { actor, at: now, reason },
    );
    return s.technicians[id];
  }

  private bumpRuns(s: Store, job: Job): Job {
    s.jobs[job.id] = { ...job, matchingRuns: job.matchingRuns + 1 };
    return s.jobs[job.id];
  }

  private createOffer(s: Store, job: Job, c: Candidate, approvedBy: Actor, meta: { recommendationId?: string; reason: OfferReason }): Assignment {
    const tech = must(s.technicians[c.technicianId], `technician ${c.technicianId}`);
    if (tech.status !== 'active') throw new Error(`technician ${tech.id} is ${tech.status}, cannot receive offers`);
    const id = this.newId('asg');
    const a: Assignment = {
      id,
      jobId: job.id,
      technicianId: c.technicianId,
      agreedPriceCents: c.priceCents,
      agreedStart: job.earliestStart,
      agreedEnd: job.deadline,
      acceptBy: new Date(this.at().getTime() + this.acceptanceWindowMs).toISOString(),
      requiredCredentials: [...job.requiredCredentials],
      approvedBy,
      offeredAt: this.at().toISOString(),
      recommendationId: meta.recommendationId,
      offerReason: meta.reason,
      status: 'offered',
      history: [],
    };
    s.assignments[id] = a;
    s.jobs[job.id] = { ...s.jobs[job.id], activeAssignmentId: id };
    return a;
  }

  private offerFailed(s: Store, id: string, event: 'decline' | 'expire', actor: Actor, reason?: string): Job {
    const a = this.moveAssignment(s, id, event, { actor, reason });
    const job = this.moveJob(s, a.jobId, 'offer_declined', { actor: 'system', reason: reason ?? `offer ${event}d` });
    s.jobs[job.id] = { ...job, activeAssignmentId: undefined };
    return job.status === 'matching' ? this.bumpRuns(s, s.jobs[job.id]) : s.jobs[job.id];
  }

  /** On acceptance: open the business payment (pending) and schedule the technician's milestone payouts. */
  private createMoney(s: Store, a: Assignment): void {
    const price = a.agreedPriceCents;
    const businessFee = Math.round(price * this.fees.businessFeePct);
    const techFee = Math.round(price * this.fees.technicianFeePct);
    const txId = this.newId('txn');
    s.transactions[txId] = {
      id: txId,
      assignmentId: a.id,
      jobAmountCents: price,
      businessFeeCents: businessFee,
      technicianFeeCents: techFee,
      amountCents: price + businessFee,
      capturedCents: 0,
      refundedCents: 0,
      status: 'pending',
      history: [],
    };
    const upfrontGross = Math.floor(price * this.upfrontShare);
    const upfrontFee = Math.floor(techFee * this.upfrontShare);
    const parts: [Payout['milestone'], number, number][] = [
      ['on_start', upfrontGross, upfrontFee],
      ['on_completion', price - upfrontGross, techFee - upfrontFee],
    ];
    for (const [milestone, gross, fee] of parts) {
      if (gross <= 0) continue;
      const id = this.newId('pay');
      s.payouts[id] = {
        id,
        assignmentId: a.id,
        technicianId: a.technicianId,
        milestone,
        grossCents: gross,
        technicianFeeCents: fee,
        netCents: gross - fee,
        status: 'scheduled',
        history: [],
      };
    }
  }

  private moneyFor(s: Store, assignmentId: string): { transaction?: Transaction; payouts: Payout[] } {
    return {
      transaction: Object.values(s.transactions).find((t) => t.assignmentId === assignmentId),
      payouts: Object.values(s.payouts).filter((p) => p.assignmentId === assignmentId),
    };
  }

  /**
   * Cancel unpaid payouts, then void the payment if nothing was captured, or
   * refund whatever escrow still holds. Pay already sent stays with the
   * technician for a person to review. Settles escrow afterwards.
   */
  private unwindMoney(s: Store, assignmentId: string, reason: string): void {
    const { transaction, payouts } = this.moneyFor(s, assignmentId);
    for (const p of payouts) if (p.status === 'scheduled' || p.status === 'held' || p.status === 'failed') this.movePayout(s, p.id, 'cancel', 'system', { reason });
    if (!transaction) return;
    if (['pending', 'authorized', 'failed'].includes(transaction.status)) {
      this.moveTransaction(s, transaction.id, 'void', 'system', { reason });
      return;
    }
    if (transaction.status === 'captured' || transaction.status === 'partially_refunded') {
      const balance = this.escrowBalance(s, transaction);
      if (balance > 0) this.refund(s, transaction.id, balance, reason);
      this.trySettle(s, assignmentId);
    }
  }

  private openIncident(s: Store, technicianId: string, assignmentId: string, type: Incident['type'], severity: Incident['severity']): Incident {
    const id = this.newId('inc');
    s.incidents[id] = { id, technicianId, assignmentId, type, severity, status: 'open', history: [] };
    return s.incidents[id];
  }
}

function must<T>(v: T | undefined, what: string): T {
  if (!v) throw new Error(`${what} not found`);
  return v;
}

function credentialsCover(tech: Technician, required: string[], until: Date): boolean {
  return required.every((code) => tech.credentials.some((c) => c.code === code && new Date(c.expiresAt) >= until));
}

// Re-export machines so callers can inspect allowed events.
export { jobMachine, assignmentMachine, payoutMachine, transactionMachine, technicianMachine, incidentMachine, disputeMachine };
