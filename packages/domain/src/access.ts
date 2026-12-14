// Who may do what (RECO-M0-06). One pure function, can(), decides every authorization
// question in Reco. The API loads the actor and the resource from the database and asks it;
// nothing here touches the database or HTTP.
//
// Deny by default: an action, role or resource this file does not name is refused.

/** Everything someone can ask to do. A route names exactly one of these. */
export const ACTIONS = [
  'business.read',
  'business.manage_members',
  'site.read',
  'site.write',
  'job.read',
  'job.write',
  'payment.read',
  'offer.read',
  'offer.respond',
  'payout.read',
] as const;
export type Action = (typeof ACTIONS)[number];

export type MemberRole = 'owner' | 'member';

/** The caller, as loaded from the database for this request. ("Actor" is taken by machine.ts.) */
export type Principal =
  | {
      kind: 'user';
      userId: string;
      /** users.role: business | technician | ops. Anything else is treated as unknown and refused. */
      role: string;
      /** Rows of business_members for this user. */
      memberships: readonly { businessId: string; role: MemberRole }[];
      /** technicians.id linked 1:1 to this user, if any. */
      technicianId: string | null;
    }
  /** Background work (worker jobs, timers). Never reachable from an HTTP request. */
  | { kind: 'system' };

/** The row the action targets, reduced to what decides ownership. */
export type Resource =
  | { type: 'business' | 'site' | 'job' | 'payment'; businessId: string }
  | { type: 'offer' | 'payout'; technicianId: string };

/**
 * allowed: go ahead.
 * not_found: the caller has no link to this resource. The API answers 404, so a business can't
 *   probe for another business's IDs (403 would confirm the ID exists).
 * forbidden: the caller can see the resource but not do this to it (e.g. a member managing
 *   members), or their role is unknown. The API answers 403.
 */
export type Decision = 'allowed' | 'not_found' | 'forbidden';

/** The five roles from the issue. business_owner and business_member are relative to one business. */
export type EffectiveRole = 'business_owner' | 'business_member' | 'technician' | 'ops_admin' | 'system';

/** What each role may do to a resource it is linked to. Missing entries mean "no". */
const GRANTS: Record<EffectiveRole, ReadonlySet<Action>> = {
  business_owner: new Set(['business.read', 'business.manage_members', 'site.read', 'site.write', 'job.read', 'job.write', 'payment.read']),
  business_member: new Set(['business.read', 'site.read', 'site.write', 'job.read', 'job.write', 'payment.read']),
  technician: new Set(['offer.read', 'offer.respond', 'payout.read']),
  // Ops can look at anything, but changes need a reason and an audit_log row, which arrive with
  // the ops console (M4). Until then ops is read-only.
  ops_admin: new Set(['business.read', 'site.read', 'job.read', 'payment.read', 'offer.read', 'payout.read']),
  system: new Set(ACTIONS),
};

/** Which resource type each action applies to. An action used on another type is refused. */
const TARGET: Record<Action, Resource['type']> = {
  'business.read': 'business',
  'business.manage_members': 'business',
  'site.read': 'site',
  'site.write': 'site',
  'job.read': 'job',
  'job.write': 'job',
  'payment.read': 'payment',
  'offer.read': 'offer',
  'offer.respond': 'offer',
  'payout.read': 'payout',
};

export function isAction(value: unknown): value is Action {
  return typeof value === 'string' && (ACTIONS as readonly string[]).includes(value);
}

/** The role this actor plays towards this resource, or null when they have no link to it. */
export function roleFor(actor: Principal, resource: Resource): EffectiveRole | null {
  if (actor.kind === 'system') return 'system';
  if (actor.role === 'ops') return 'ops_admin';
  if (actor.role === 'business' && 'businessId' in resource) {
    const m = actor.memberships.find((x) => x.businessId === resource.businessId);
    return m ? (m.role === 'owner' ? 'business_owner' : 'business_member') : null;
  }
  if (actor.role === 'technician' && 'technicianId' in resource) {
    return actor.technicianId !== null && actor.technicianId === resource.technicianId ? 'technician' : null;
  }
  return null;
}

export function can(actor: Principal, action: Action, resource: Resource): Decision {
  if (!isAction(action) || TARGET[action] !== resource.type) return 'forbidden';
  if (actor.kind === 'user' && !['business', 'technician', 'ops'].includes(actor.role)) return 'forbidden';
  const role = roleFor(actor, resource);
  if (!role) return 'not_found';
  return GRANTS[role].has(action) ? 'allowed' : 'forbidden';
}
