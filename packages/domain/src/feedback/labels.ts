// Step 3: outcome labels, read from the state machine's audit trail.
//
// One label per offer (Assignment). A label is `final` once nothing about it
// can change: the offer was answered and, if work was done, the review
// window or dispute has closed. Only final labels update stats or count
// toward calibration.

import type { Store, OfferReason } from '../workflow.ts';
import type { AssignmentState } from '../lifecycles/assignment.ts';
import type { DisputeState } from '../lifecycles/dispute.ts';

export interface OutcomeLabel {
  assignmentId: string;
  recommendationId?: string;
  jobId: string;
  technicianId: string;
  offerReason: OfferReason;
  offeredAt: string;
  status: AssignmentState;
  /** undefined when there is no signal (still open, or withdrawn before the technician answered). */
  accepted?: boolean;
  acceptLatencyHours?: number;
  started: boolean;
  completed: boolean;
  onTime?: boolean;
  /** Completed with no dispute, or a dispute settled in the technician's favour or withdrawn. */
  firstTimePass?: boolean;
  disputed: boolean;
  disputeOutcome?: DisputeState;
  refundedCents: number;
  /** Technician cancelled after accepting, or abandoned the job. Counts against reliability. */
  technicianFault: boolean;
  /** Accepted and completed: the event P(success) predicts. Set once final and answered. */
  success?: boolean;
  final: boolean;
}

const TERMINAL: AssignmentState[] = ['completed', 'declined', 'expired', 'abandoned', 'cancelled'];
const OPEN_DISPUTE: DisputeState[] = ['open', 'under_review'];
const HOUR = 3_600_000;

export function labelOffer(store: Store, assignmentId: string): OutcomeLabel {
  const a = store.assignments[assignmentId];
  if (!a) throw new Error(`assignment ${assignmentId} not found`);
  const events = a.history;
  const acceptRec = events.find((h) => h.event === 'accept');

  // Withdrawn before an answer leaves `accepted` undefined: no signal either way.
  let accepted: boolean | undefined;
  if (acceptRec) accepted = true;
  else if (a.status === 'declined' || a.status === 'expired') accepted = false;

  const completedRec = events.find((h) => h.event === 'complete');
  const completed = a.status === 'completed';
  const lastEvent = events.at(-1);
  const technicianFault = a.status === 'abandoned' || (a.status === 'cancelled' && !!acceptRec && lastEvent?.actor === 'technician');

  const disputes = Object.values(store.disputes).filter((d) => d.assignmentId === a.id);
  const dispute = disputes.at(-1);
  const disputed = disputes.length > 0;
  const firstTimePass = completed
    ? !disputed || dispute!.status === 'resolved_release' || dispute!.status === 'withdrawn'
    : undefined;

  const tx = Object.values(store.transactions).find((t) => t.assignmentId === a.id);
  const completionPay = Object.values(store.payouts).find((p) => p.assignmentId === a.id && p.milestone === 'on_completion');
  const reviewClosed =
    !completed ||
    ((!dispute || !OPEN_DISPUTE.includes(dispute.status)) && (!completionPay || !['scheduled', 'held'].includes(completionPay.status)));

  const final = TERMINAL.includes(a.status) && reviewClosed;

  return {
    assignmentId: a.id,
    recommendationId: a.recommendationId,
    jobId: a.jobId,
    technicianId: a.technicianId,
    offerReason: a.offerReason,
    offeredAt: a.offeredAt,
    status: a.status,
    accepted,
    acceptLatencyHours: acceptRec ? round2((Date.parse(acceptRec.at) - Date.parse(a.offeredAt)) / HOUR) : undefined,
    started: events.some((h) => h.event === 'start'),
    completed,
    onTime: completedRec ? Date.parse(completedRec.at) <= Date.parse(a.agreedEnd) : undefined,
    firstTimePass,
    disputed,
    disputeOutcome: dispute?.status,
    refundedCents: tx?.refundedCents ?? 0,
    technicianFault,
    success: final && accepted !== undefined ? accepted && completed : undefined,
    final,
  };
}

/** Labels for every offer in the store. */
export function labelAll(store: Store): OutcomeLabel[] {
  return Object.keys(store.assignments)
    .sort()
    .map((id) => labelOffer(store, id));
}

const round2 = (v: number) => Math.round(v * 100) / 100;
