// Generic finite state machine engine.
//
// A machine is a declared list of states and transitions. Each transition
// names the states it leaves from, the event that triggers it, the state it
// goes to, and optional guards (business rules that must hold).
//
// Anything not declared is illegal: an undeclared (state, event) pair throws
// IllegalTransitionError, and a declared one whose guards fail throws
// GuardFailedError with the reasons. Several transitions may share a
// (state, event) pair; the first whose guards all pass wins, which is how
// alternate paths are modelled (for example "declined: rematch if reruns are
// left, otherwise send to review").

export type Actor = 'system' | 'business' | 'technician' | 'platform';

export interface Guard<C> {
  name: string;
  /** Return true when the rule holds, or a reason string when it does not. */
  check: (ctx: C) => true | string;
}

export interface TransitionDef<S extends string, E extends string, C> {
  from: S | readonly S[];
  event: E;
  to: S;
  guards?: readonly Guard<C>[];
  description?: string;
}

export interface MachineDef<S extends string, E extends string, C> {
  name: string;
  initial: S;
  states: readonly S[];
  terminal: readonly S[];
  transitions: readonly TransitionDef<S, E, C>[];
}

export interface TransitionRecord<S extends string, E extends string> {
  from: S;
  to: S;
  event: E;
  actor: Actor;
  at: string; // ISO timestamp
  reason?: string;
}

export interface Stateful<S extends string, E extends string> {
  status: S;
  history: TransitionRecord<S, E>[];
}

export class IllegalTransitionError extends Error {
  readonly machine: string;
  readonly from: string;
  readonly event: string;
  readonly allowedEvents: string[];
  constructor(machine: string, from: string, event: string, allowed: string[]) {
    const hint = allowed.length ? `allowed: ${allowed.join(', ')}` : 'state is terminal';
    super(`${machine}: cannot "${event}" from "${from}" (${hint})`);
    this.name = 'IllegalTransitionError';
    this.machine = machine;
    this.from = from;
    this.event = event;
    this.allowedEvents = allowed;
  }
}

export class GuardFailedError extends Error {
  readonly machine: string;
  readonly from: string;
  readonly event: string;
  readonly failures: { to: string; guard: string; reason: string }[];
  constructor(machine: string, from: string, event: string, failures: { to: string; guard: string; reason: string }[]) {
    const detail = failures.map((f) => `${f.guard}: ${f.reason}`).join('; ');
    super(`${machine}: "${event}" from "${from}" blocked (${detail})`);
    this.name = 'GuardFailedError';
    this.machine = machine;
    this.from = from;
    this.event = event;
    this.failures = failures;
  }
}

export class MachineDefinitionError extends Error {
  constructor(machine: string, problems: string[]) {
    super(`${machine}: invalid definition\n- ${problems.join('\n- ')}`);
    this.name = 'MachineDefinitionError';
  }
}

export type CanResult<S extends string> =
  | { ok: true; to: S }
  | { ok: false; error: IllegalTransitionError | GuardFailedError };

export interface Machine<S extends string, E extends string, C> {
  readonly def: MachineDef<S, E, C>;
  isTerminal(state: S): boolean;
  /** Events declared from this state, ignoring guards. */
  allowedEvents(state: S): E[];
  /** Check a transition without performing it. */
  can(state: S, event: E, ctx: C): CanResult<S>;
  /** Resolve the target state or throw. */
  next(state: S, event: E, ctx: C): S;
  /** Return a copy of the entity in its new state with the move appended to history. */
  apply<T extends Stateful<S, E>>(entity: T, event: E, ctx: C, meta: { actor: Actor; at: Date; reason?: string }): T;
}

const asArray = <S>(v: S | readonly S[]): readonly S[] => (Array.isArray(v) ? v : [v as S]);

export function defineMachine<S extends string, E extends string, C>(def: MachineDef<S, E, C>): Machine<S, E, C> {
  validate(def);

  const byState = new Map<S, TransitionDef<S, E, C>[]>();
  for (const s of def.states) byState.set(s, []);
  for (const t of def.transitions) for (const f of asArray(t.from)) byState.get(f)!.push(t);

  const allowedEvents = (state: S): E[] => [...new Set((byState.get(state) ?? []).map((t) => t.event))];

  const can = (state: S, event: E, ctx: C): CanResult<S> => {
    if (!byState.has(state)) {
      return { ok: false, error: new IllegalTransitionError(def.name, state, event, []) };
    }
    const candidates = byState.get(state)!.filter((t) => t.event === event);
    if (candidates.length === 0) {
      return { ok: false, error: new IllegalTransitionError(def.name, state, event, allowedEvents(state)) };
    }
    const failures: { to: string; guard: string; reason: string }[] = [];
    for (const t of candidates) {
      let passed = true;
      for (const g of t.guards ?? []) {
        const r = g.check(ctx);
        if (r !== true) {
          failures.push({ to: t.to, guard: g.name, reason: r });
          passed = false;
          break;
        }
      }
      if (passed) return { ok: true, to: t.to };
    }
    return { ok: false, error: new GuardFailedError(def.name, state, event, failures) };
  };

  const next = (state: S, event: E, ctx: C): S => {
    const r = can(state, event, ctx);
    if (!r.ok) throw r.error;
    return r.to;
  };

  return {
    def,
    isTerminal: (s) => def.terminal.includes(s),
    allowedEvents,
    can,
    next,
    apply(entity, event, ctx, meta) {
      const to = next(entity.status, event, ctx);
      const record: TransitionRecord<S, E> = { from: entity.status, to, event, actor: meta.actor, at: meta.at.toISOString() };
      if (meta.reason) record.reason = meta.reason;
      return { ...entity, status: to, history: [...entity.history, record] };
    },
  };
}

/** Catch modelling mistakes when the machine is defined, not at runtime. */
function validate<S extends string, E extends string, C>(def: MachineDef<S, E, C>): void {
  const problems: string[] = [];
  const states = new Set(def.states);
  if (states.size !== def.states.length) problems.push('duplicate state names');
  if (!states.has(def.initial)) problems.push(`initial state "${def.initial}" is not declared`);
  for (const t of def.terminal) if (!states.has(t)) problems.push(`terminal state "${t}" is not declared`);

  const seenUnguarded = new Set<string>();
  for (const t of def.transitions) {
    if (!states.has(t.to)) problems.push(`"${t.event}" targets unknown state "${t.to}"`);
    for (const f of asArray(t.from)) {
      if (!states.has(f)) problems.push(`"${t.event}" leaves unknown state "${f}"`);
      if (def.terminal.includes(f)) problems.push(`terminal state "${f}" has outgoing event "${t.event}"`);
      const key = `${f}:${t.event}`;
      if (seenUnguarded.has(key)) problems.push(`"${t.event}" from "${f}" is unreachable: an earlier unguarded transition always wins`);
      if (!t.guards?.length) seenUnguarded.add(key);
    }
  }

  // Every state must be reachable from the initial state.
  const reached = new Set<S>([def.initial]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of def.transitions) {
      if (asArray(t.from).some((f) => reached.has(f)) && !reached.has(t.to)) {
        reached.add(t.to);
        grew = true;
      }
    }
  }
  for (const s of def.states) if (!reached.has(s)) problems.push(`state "${s}" is unreachable from "${def.initial}"`);

  // Every non-terminal state must have a way out (no accidental dead ends).
  for (const s of def.states) {
    if (def.terminal.includes(s)) continue;
    if (!def.transitions.some((t) => asArray(t.from).includes(s))) problems.push(`non-terminal state "${s}" has no outgoing transition`);
  }

  if (problems.length) throw new MachineDefinitionError(def.name, problems);
}

/** Small helper for building guards. */
export const guard = <C>(name: string, check: (ctx: C) => true | string): Guard<C> => ({ name, check });
