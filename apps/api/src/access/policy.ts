// Role and ownership checks (RECO-M0-06). A route that touches a business- or
// technician-owned row declares { action, resource }: `resource` loads the row from the
// database, and the decision comes from can() in @reco/domain. The client's ID is only used
// to find the row; who owns it always comes from the database.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { can, isAction, type Action, type Principal, type Resource } from '@reco/domain';
import { plainProblem, sendProblem } from '../problems.ts';

export interface ResourcePolicy<R extends Resource = Resource> {
  action: Action;
  /** Load the target row. null (no such row) answers 404, exactly like a row you don't own. */
  resource: (request: FastifyRequest, pool: pg.Pool) => Promise<R | null>;
}

/** Who may call a route. Every route must declare one, or the API won't start. */
export type AuthPolicy = 'public' | 'authenticated' | ResourcePolicy;

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by checkAccess for routes with a resource policy: the caller and the row they may act on. */
    actor: Principal | null;
    resource: Resource | null;
  }
}

/** Throws (stopping startup) unless the route's policy is one we understand. */
export function assertValidPolicy(policy: unknown, where: string): asserts policy is AuthPolicy {
  if (policy === 'public' || policy === 'authenticated') return;
  if (typeof policy === 'object' && policy !== null) {
    const p = policy as Partial<ResourcePolicy>;
    if (!isAction(p.action)) throw new Error(`Route ${where} names an unknown action "${String(p.action)}".`);
    if (typeof p.resource !== 'function') throw new Error(`Route ${where} has an action but no resource loader.`);
    return;
  }
  throw new Error(`Route ${where} has no authorization policy (config.auth).`);
}

export async function loadActor(pool: pg.Pool, userId: string, role: string): Promise<Principal> {
  const [members, techs] = await Promise.all([
    pool.query<{ business_id: string; role: 'owner' | 'member' }>('SELECT business_id, role FROM business_members WHERE user_id = $1', [userId]),
    pool.query<{ id: string }>('SELECT id FROM technicians WHERE user_id = $1', [userId]),
  ]);
  return {
    kind: 'user',
    userId,
    role,
    memberships: members.rows.map((r) => ({ businessId: r.business_id, role: r.role })),
    technicianId: techs.rows[0]?.id ?? null,
  };
}

/** Runs before the handler of a route with a resource policy. Sends 401/403/404 or lets it through. */
export async function checkAccess(request: FastifyRequest, reply: FastifyReply, policy: ResourcePolicy, pool: pg.Pool) {
  if (!request.userId || !request.userRole) return sendProblem(request, reply, plainProblem(401, 'Sign in first.'));
  const [actor, resource] = await Promise.all([loadActor(pool, request.userId, request.userRole), policy.resource(request, pool)]);
  const decision = resource ? can(actor, policy.action, resource) : 'not_found';
  if (decision !== 'allowed') {
    const ids = resource ? { resourceType: resource.type, ...('businessId' in resource ? { businessId: resource.businessId } : { technicianId: resource.technicianId }) } : {};
    request.log.info({ action: policy.action, decision, ...ids }, 'access denied');
    // not_found: same answer as a row that doesn't exist, so IDs of other businesses can't be probed.
    return sendProblem(request, reply, decision === 'not_found' ? plainProblem(404) : plainProblem(403, 'You do not have permission to do this.'));
  }
  request.actor = actor;
  request.resource = resource;
}
