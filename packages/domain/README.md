# Marketplace state machines and recommendation engine

Two parts:

- **Recommendation engine** (`src/engine/`): given a job and a technician pool, returns a ranked, explained shortlist with price, platform fee, expected outcome, confidence and an auto-assign / review / no-match decision. Deterministic. Spec: https://claude.ai/artifact/YCLebfbtAvbtPM8LbCQB5k. Try it: `node examples/itel.ts`.
- **State machines** (`src/lifecycles/`, `src/workflow.ts`): lifecycles for the technician job marketplace, with every legal transition declared and everything else rejected. The engine's `recommendation.workflow` feeds `Marketplace.applyRecommendation`.

- **No dependencies.** TypeScript that runs directly on Node 22.18+.
- `npm test` runs 74 tests: engine rules and the Itel scenario, lifecycle happy and alternate paths, every money path (escrow, payouts, refunds, disputes), the feedback loop and the simulator.
- `npm install && npm run typecheck` runs the type check.

## How legality is enforced

1. **Declared edges only.** Each entity has a machine (`src/lifecycles/`). If a (state, event) pair isn't declared, the call throws `IllegalTransitionError`, and the error lists the events that *are* allowed from that state. Terminal states accept nothing.
2. **Guards.** A declared edge can still be blocked by business rules, such as "deadline has passed", "credential expires during the job" or "only the platform may cancel work in progress". A blocked call throws `GuardFailedError` with each failed rule and its reason.
3. **Alternate paths.** One event can have several edges, tried in order, and the first whose guards pass wins. For example, `offer_declined` goes to `matching` while reruns remain and falls back to `in_review` once they run out.
4. **Definition checks.** `defineMachine` refuses a broken model when the machine is defined. It rejects unknown states, terminal states with exits, unreachable states, dead ends, and edges shadowed by an earlier unguarded edge.
5. **Cross-entity consistency.** `src/workflow.ts` moves related entities together. For example, a decline sends the job back to matching, and a cancel unwinds the assignment, payouts and charge. Each operation is **atomic**: it works on a copy and commits only if every transition is legal.
6. **Audit trail.** Every move appends `{from, to, event, actor, at, reason}` to the entity's `history`.

## Lifecycles

### Job

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> posted: post
  posted --> draft: unpublish
  posted --> matching: start_matching
  matching --> assigned: recommend [auto_assign]
  matching --> in_review: recommend [needs_review]
  matching --> no_match: recommend [no_match]
  in_review --> assigned: approve [eligible pick]
  in_review --> matching: reject_shortlist [reruns left]
  no_match --> draft: revise
  no_match --> matching: rematch [reruns left]
  assigned --> matching: offer_declined [reruns left]
  assigned --> in_review: offer_declined [otherwise]
  assigned --> in_progress: start_work [assignment accepted]
  in_progress --> completed: complete [assignment completed]
  in_progress --> matching: abandon [reruns left]
  in_progress --> in_review: abandon [otherwise]
  in_progress --> cancelled: cancel [platform + reason]
  draft --> cancelled: cancel
  posted --> cancelled: cancel / expire
  matching --> cancelled: cancel / expire
  in_review --> cancelled: cancel / expire
  no_match --> cancelled: cancel / expire
  assigned --> cancelled: cancel
  completed --> [*]
  cancelled --> [*]
```

| Event | From | To | Guards |
| --- | --- | --- | --- |
| post | draft | posted | has site, deadline after start, deadline ahead, at least one requirement, priced (budget for bids, price for fixed) |
| unpublish | posted | draft | business or platform |
| start_matching | posted | matching | deadline ahead |
| recommend | matching | assigned / in_review / no_match | by the recommendation's decision |
| approve | in_review | assigned | business or platform, chosen technician passed the hard filters |
| reject_shortlist | in_review | matching | business or platform, reruns left, deadline ahead |
| revise | no_match | draft | business or platform |
| rematch | no_match | matching | reruns left, deadline ahead |
| offer_declined | assigned | matching, else in_review | reruns left and deadline ahead, else fallback |
| start_work | assigned | in_progress | assignment is accepted |
| complete | in_progress | completed | assignment is completed |
| abandon | in_progress | matching, else in_review | reruns left and deadline ahead, else fallback |
| cancel | any open state before in_progress | cancelled | business or platform, reason |
| cancel | in_progress | cancelled | platform only, reason |
| expire | posted, matching, in_review, no_match | cancelled | system, deadline passed |

### Assignment

| Event | From | To | Guards |
| --- | --- | --- | --- |
| accept | offered | accepted | technician, before accept_by, technician active, credentials valid through the deadline |
| decline | offered | declined | technician |
| expire | offered | expired | system, accept_by passed |
| withdraw | offered | cancelled | business, platform or system, reason |
| start | accepted | in_progress | technician, still active, credentials valid |
| cancel | accepted | cancelled | any party, reason |
| complete | in_progress | completed | technician or platform, evidence for every acceptance criterion |
| abandon | in_progress | abandoned | technician, business or platform, reason |
| cancel | in_progress | cancelled | platform only, reason |

Terminal states: completed, declined, expired, abandoned, cancelled.

### Transaction (business payment in escrow)

The business pays into escrow when the technician accepts. Work can't start until the money is captured. Escrow balance = captured − refunded − payouts already sent, and no refund can exceed it.

| Event | From | To | Guards |
| --- | --- | --- | --- |
| authorize | pending | authorized | provider callback |
| fail | pending, authorized | failed | provider callback, reason |
| retry | failed | pending | business or system |
| capture | authorized | captured | authorization still valid |
| auth_expired | authorized | pending | authorization has lapsed |
| void | pending, authorized, failed | voided | reason (nothing captured) |
| refund | captured, partially_refunded | refunded | amount equals everything not yet refunded, within escrow |
| refund | captured, partially_refunded | partially_refunded | otherwise, within escrow |
| settle | captured, partially_refunded | settled | every payout final, no open dispute; records what the platform kept |

### Payout (technician pay, one per milestone)

| Event | From | To | Guards |
| --- | --- | --- | --- |
| pay | scheduled | processing | milestone reached, escrow funded, no open dispute |
| confirm | processing | paid | provider callback |
| fail | processing | failed | provider callback, reason |
| retry | failed | processing | system or platform |
| hold | scheduled | held | reason (a dispute was raised) |
| release | held | scheduled | system or platform |
| adjust | scheduled, held | held | platform, reason, amount can only go down |
| cancel | scheduled, held, failed | cancelled | reason |
| reverse | paid | reversed | platform, reason |

### Dispute

| Event | From | To | Guards |
| --- | --- | --- | --- |
| (raised) | | open | business, completed work, inside the review window (72h), completion pay not yet released, one at a time |
| start_review | open | under_review | platform |
| withdraw | open, under_review | withdrawn | business; held pay is released |
| resolve_release | under_review | resolved_release | platform, reason; technician paid in full |
| resolve_partial_refund | under_review | resolved_partial_refund | platform, reason, 0 < refund < held pay; refund comes out of the technician's held pay |
| resolve_full_refund | under_review | resolved_full_refund | platform, reason; held pay cancelled, everything escrow holds goes back, upfront pay already sent is reported as not recovered |

### Technician

| Event | From | To | Guards |
| --- | --- | --- | --- |
| approve | onboarding | active | platform, identity verified, at least one valid credential |
| reject | onboarding | rejected | platform, reason |
| pause / resume | active ↔ paused | | resume needs a valid credential |
| suspend | active, paused | suspended | platform or system, reason |
| reinstate | suspended | active | platform, reason, valid credential |
| offboard | active, paused, suspended | offboarded | technician or platform |

### Quote and Incident

- **Quote:** `submitted` can be revised (it stays submitted) while it is unexpired and the job is open. From there it ends as `accepted`, `rejected`, `withdrawn` (by the technician) or `expired` (by the system, after expiry).
- **Incident:** `open` goes to `resolved` or `dismissed`. Either can be reopened. Every move is by the platform and needs a reason.

## Cross-entity rules (`Marketplace` in `src/workflow.ts`)

| Operation | What moves together |
| --- | --- |
| `applyRecommendation` (auto_assign) | Job goes to assigned, and an Assignment is offered with a 4-hour acceptance window |
| `approveCandidate` | Job goes from in_review to assigned, and an Assignment is offered |
| `acceptOffer` | Assignment is accepted, the Transaction is created as pending, and Payouts are scheduled (50% on start, 50% on completion by default) |
| `paymentAuthorized` / `captureEscrow` / `paymentFailed` / `retryPayment` / `authorizationExpired` | Provider callbacks for the business payment |
| `declineOffer` / `expireOffer` | Assignment is declined or expired, and the Job rematches or goes to review |
| `startWork` | Needs funded escrow. Job and Assignment go to in_progress and the on-start payout is sent |
| `completeWork` | Assignment and Job complete, and the 72-hour review window opens. Completion pay waits |
| `confirmCompletion` / `releaseAfterReview` | The business confirms, or the window passes with no dispute, and completion pay is sent |
| `payoutConfirmed` / `payoutFailed` / `retryPayout` | Provider callbacks for transfers. Escrow settles once every payout is final |
| `raiseDispute` / `startDisputeReview` / `withdrawDispute` / `resolveDispute` | Dispute flow: pay held, then released, cut (partial refund) or cancelled (full refund) |
| `abandonWork` | Assignment is abandoned, unpaid payouts are cancelled, escrow refunds what it still holds, a high-severity incident is opened, and the Job rematches or goes to review |
| `cancelJob` | Job is cancelled, the live Assignment is withdrawn or cancelled, unpaid payouts are cancelled, and the payment is voided (nothing captured) or escrow refunds what it holds |
| `suspendTechnician` | Technician is suspended, their offered or accepted work is pulled and those jobs rematch, and in-progress work is returned for a person to decide |

Fees default to 10% from the business and 5% from the technician. The upfront share (default 0.5) and the review window (default 72 hours) are also `Marketplace` options. Cross-entity rule failures, such as disputing after the window, throw `WorkflowRuleError`.

On a partial refund the platform keeps its business fee and the technician's fee is recalculated on their reduced pay. If providers in Nigeria charge cards directly rather than authorizing first, call `paymentAuthorized` and `captureEscrow` from the same webhook.

## Feedback loop (`src/feedback/`)

Each candidate gets P(success) = P(accept) × P(complete), both Bayesian rates. Auto-assign needs at least 60%.

1. **Log:** `RecommendationLog.record(rec, input)` freezes each run with every candidate's features, P(success) and raw stats at decision time.
2. **Label:** `labelOffer(store, assignmentId)` reads the state machine: accepted, started, completed, on time, first-time pass, disputed, refunded, technician fault, offer reason. It's final once the offer is answered and any review or dispute has closed.
3. **Update:** `FeedbackLoop.ingest(labels, technicians)` applies each final label exactly once to track records.
4. **Calibrate:** `calibrate(predictionPairs(log, labels))` compares predicted with actual success by bucket, with Brier score and log loss.

Offers carry `recommendationId` and `offerReason` (`top_rank`, `review_pick`, `exploration`) so outcomes link back to the run that produced them.

## Engine v0.3 changes (from the simulator)

- Quality-first weights: track record .45, reliability .20, fit .15, availability .08, price .05, relationship .05, proximity .02.
- `src/engine/evidence.ts`: track records decay with a 90-day half-life (`stats.asOf`); unverified history (completed jobs minus `byCategory[c].platform`) counts as at most 20 jobs; a flawless unverified record of 10+ jobs counts as 5 and adds 10 risk points with a "verify history" flag. Jobs recorded through `updateStats` count as platform-verified.
- Exploration: on a deterministic 10% of jobs, a newcomer (2 or fewer jobs) within 10 points of the top and above the success floor goes first; `offerReason: 'exploration'`.
- Auto-assign: lead rule dropped (`autoAssignMinLead: 0`), `minConfidence: 0.5`.

## Simulator (`src/sim/`)

A fake marketplace where every technician has hidden true traits (acceptance, completion, on-time, quality, price). The engine only sees observed history, which updates through the feedback loop after realistic delays (end of work plus a 3-day review window).

- `runSimulation({ scenario, policy, seed, enginePolicy })` runs one 60-day market and returns fill, completion and good-outcome rates, oracle regret, price, auto-assign rate and failures, newcomer discovery, concentration, calibration and estimation error.
- Policies: `engine` plus baselines `random`, `cheapest`, `nearest`, `highest_rating`. Baselines reorder the engine's eligible list, so all share the same hard filters. Outcomes use common random numbers per (seed, job, technician), so policies are compared on identical luck.
- Scenarios: `baseline`, `cold_start`, `shortage`, `drift`, `inflated_ratings`, `undercut`, `bad_prior`.
- `node examples/simulate.ts [--seeds 5] [--scenario baseline]` runs every scenario x policy (the current engine, v0.2, v0.3 with each change switched off, four baselines, plus an auto-assign rules sweep) and writes `sim-results/results.json` and `sim-results/summary.md` with 95% intervals. Five seeds take about 3 minutes.

## Layout

```
src/machine.ts               engine: defineMachine, guards, errors, definition checks
src/lifecycles/job.ts        Job
src/lifecycles/assignment.ts Assignment
src/lifecycles/money.ts      Transaction (escrow), Payout
src/lifecycles/dispute.ts    Dispute
src/lifecycles/supply.ts     Technician, Quote, Incident
src/workflow.ts              cross-entity operations, atomic, in-memory store
src/engine/                  recommendation engine: filters, evidence, scoring, pricing, confidence, policy
src/feedback/                log, labels, track-record updates, calibration
src/sim/                     simulator: world, run loop, baselines, scenarios, experiments
examples/simulate.ts         runs the full study into sim-results/
examples/itel.ts             runs the engine on the Itel solar job and prints the recommendation
test/                        engine, machine rules and end-to-end Itel scenarios
```

The in-memory store is a stand-in. When we add a database, each `Marketplace` operation becomes one DB transaction, with a version check on each row so two updates can't race.
