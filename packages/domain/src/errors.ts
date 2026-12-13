// One place that says which domain errors exist and what each one means to a caller.
// Apps translate these kinds into their own protocol (the API: 409 / 422); the domain
// itself knows nothing about HTTP.

import { GuardFailedError, IllegalTransitionError } from './machine.ts';
import { WorkflowRuleError } from './workflow.ts';

export type DomainErrorInfo =
  /** The event is not declared from the current state. Retrying will not help. */
  | { kind: 'illegal_transition'; machine: string; from: string; event: string; allowedEvents: string[] }
  /** The move exists but business rules blocked it; each failure says which rule and why. */
  | { kind: 'guard_failed'; machine: string; from: string; event: string; failures: { to: string; guard: string; reason: string }[] }
  /** A cross-entity rule failed (for example, disputing after the review window). */
  | { kind: 'rule_failed'; rule: string };

export type DomainError = IllegalTransitionError | GuardFailedError | WorkflowRuleError;

/** Describe a domain error in plain data, or return null when `err` is not one. */
export function describeDomainError(err: unknown): DomainErrorInfo | null {
  if (err instanceof IllegalTransitionError) {
    const { machine, from, event, allowedEvents } = err;
    return { kind: 'illegal_transition', machine, from, event, allowedEvents: [...allowedEvents] };
  }
  if (err instanceof GuardFailedError) {
    const { machine, from, event, failures } = err;
    return { kind: 'guard_failed', machine, from, event, failures: failures.map((f) => ({ ...f })) };
  }
  if (err instanceof WorkflowRuleError) return { kind: 'rule_failed', rule: err.rule };
  return null;
}
