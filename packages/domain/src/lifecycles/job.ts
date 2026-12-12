import { defineMachine, guard, type Actor } from '../machine.ts';

export const JOB_STATES = [
  'draft',
  'posted',
  'matching',
  'in_review',
  'no_match',
  'assigned',
  'in_progress',
  'completed',
  'cancelled',
] as const;
export type JobState = (typeof JOB_STATES)[number];

export type JobEvent =
  | 'post'
  | 'unpublish'
  | 'start_matching'
  | 'recommend'
  | 'approve'
  | 'reject_shortlist'
  | 'revise'
  | 'rematch'
  | 'offer_declined'
  | 'start_work'
  | 'complete'
  | 'abandon'
  | 'cancel'
  | 'expire';

export interface JobFacts {
  siteId?: string;
  earliestStart: Date;
  deadline: Date;
  pricingMode: 'bid' | 'fixed' | 'rate_card';
  budgetMaxCents?: number;
  fixedPriceCents?: number;
  requirementCount: number;
  matchingRuns: number;
  maxMatchingRuns: number;
}

export interface JobContext {
  job: JobFacts;
  now: Date;
  actor: Actor;
  reason?: string;
  /** Outcome of the latest recommendation run, for the "recommend" event. */
  decision?: 'auto_assign' | 'needs_review' | 'no_match';
  /** For "approve": is the candidate the reviewer picked eligible? */
  selectedCandidateEligible?: boolean;
  /** Status of the job's live assignment, for start_work and complete. */
  assignmentStatus?: string;
}

type G = ReturnType<typeof guard<JobContext>>;

const hasSite: G = guard('hasSite', (c) => (c.job.siteId ? true : 'job has no site'));
const validWindow: G = guard('validWindow', (c) =>
  c.job.deadline > c.job.earliestStart ? true : 'deadline must be after earliest start',
);
const deadlineAhead: G = guard('deadlineAhead', (c) => (c.job.deadline > c.now ? true : 'deadline has passed'));
const deadlinePassed: G = guard('deadlinePassed', (c) => (c.job.deadline <= c.now ? true : 'deadline has not passed'));
const hasRequirements: G = guard('hasRequirements', (c) =>
  c.job.requirementCount > 0 ? true : 'add at least one requirement',
);
const priced: G = guard('priced', (c) => {
  if (c.job.pricingMode === 'bid') return (c.job.budgetMaxCents ?? 0) > 0 ? true : 'bid jobs need a budget ceiling';
  if (c.job.pricingMode === 'fixed') return (c.job.fixedPriceCents ?? 0) > 0 ? true : 'fixed-price jobs need a price';
  return true;
});
const rerunsLeft: G = guard('rerunsLeft', (c) =>
  c.job.matchingRuns < c.job.maxMatchingRuns ? true : `matching already ran ${c.job.matchingRuns} times`,
);
const decisionIs = (d: NonNullable<JobContext['decision']>): G =>
  guard(`decisionIs:${d}`, (c) => (c.decision === d ? true : `decision is ${c.decision ?? 'missing'}`));
const candidateEligible: G = guard('candidateEligible', (c) =>
  c.selectedCandidateEligible ? true : 'selected technician did not pass the hard filters',
);
const assignmentIs = (s: string): G =>
  guard(`assignmentIs:${s}`, (c) => (c.assignmentStatus === s ? true : `assignment is ${c.assignmentStatus ?? 'missing'}`));
const reasonGiven: G = guard('reasonGiven', (c) => (c.reason?.trim() ? true : 'a reason is required'));
const actorIs = (...actors: Actor[]): G =>
  guard(`actorIs:${actors.join('|')}`, (c) => (actors.includes(c.actor) ? true : `${c.actor} may not do this`));

export const jobMachine = defineMachine<JobState, JobEvent, JobContext>({
  name: 'Job',
  initial: 'draft',
  states: JOB_STATES,
  terminal: ['completed', 'cancelled'],
  transitions: [
    { from: 'draft', event: 'post', to: 'posted', guards: [hasSite, validWindow, deadlineAhead, hasRequirements, priced] },
    { from: 'posted', event: 'unpublish', to: 'draft', guards: [actorIs('business', 'platform')] },
    { from: 'posted', event: 'start_matching', to: 'matching', guards: [deadlineAhead] },

    // One event, three outcomes, chosen by the recommendation's decision.
    { from: 'matching', event: 'recommend', to: 'assigned', guards: [decisionIs('auto_assign')] },
    { from: 'matching', event: 'recommend', to: 'in_review', guards: [decisionIs('needs_review')] },
    { from: 'matching', event: 'recommend', to: 'no_match', guards: [decisionIs('no_match')] },

    { from: 'in_review', event: 'approve', to: 'assigned', guards: [actorIs('business', 'platform'), candidateEligible] },
    { from: 'in_review', event: 'reject_shortlist', to: 'matching', guards: [actorIs('business', 'platform'), rerunsLeft, deadlineAhead] },

    { from: 'no_match', event: 'revise', to: 'draft', guards: [actorIs('business', 'platform')] },
    { from: 'no_match', event: 'rematch', to: 'matching', guards: [rerunsLeft, deadlineAhead] },

    // Technician declined or let the offer expire: rematch while runs are left, else a person decides.
    { from: 'assigned', event: 'offer_declined', to: 'matching', guards: [rerunsLeft, deadlineAhead] },
    { from: 'assigned', event: 'offer_declined', to: 'in_review', guards: [], description: 'fallback when no reruns are left or the deadline passed' },

    { from: 'assigned', event: 'start_work', to: 'in_progress', guards: [assignmentIs('accepted')] },
    { from: 'in_progress', event: 'complete', to: 'completed', guards: [assignmentIs('completed')] },

    // Technician walked off mid-job.
    { from: 'in_progress', event: 'abandon', to: 'matching', guards: [rerunsLeft, deadlineAhead] },
    { from: 'in_progress', event: 'abandon', to: 'in_review', guards: [], description: 'fallback when no reruns are left' },

    { from: ['draft', 'posted', 'matching', 'in_review', 'no_match', 'assigned'], event: 'cancel', to: 'cancelled', guards: [actorIs('business', 'platform'), reasonGiven] },
    // Once work has started only the platform can cancel, with a reason.
    { from: 'in_progress', event: 'cancel', to: 'cancelled', guards: [actorIs('platform'), reasonGiven] },

    { from: ['posted', 'matching', 'in_review', 'no_match'], event: 'expire', to: 'cancelled', guards: [actorIs('system'), deadlinePassed] },
  ],
});
