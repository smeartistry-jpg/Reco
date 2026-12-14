// The policy matrix for can() (RECO-M0-06). The table below is the spec: change a cell only
// when the product decision changes, and the test will show exactly which permission moved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIONS, can, type Action, type Principal, type Decision, type Resource } from '../src/index.ts';

const BIZ_A = 'biz-a';
const BIZ_B = 'biz-b';
const TECH_1 = 'tech-1';
const TECH_2 = 'tech-2';

const user = (role: string, over: Partial<Extract<Principal, { kind: 'user' }>> = {}): Principal => ({
  kind: 'user',
  userId: `u-${role}`,
  role,
  memberships: [],
  technicianId: null,
  ...over,
});

const actors = {
  business_owner: user('business', { memberships: [{ businessId: BIZ_A, role: 'owner' }] }),
  business_member: user('business', { memberships: [{ businessId: BIZ_A, role: 'member' }] }),
  technician: user('technician', { technicianId: TECH_1 }),
  ops_admin: user('ops'),
  system: { kind: 'system' } as Principal,
};

/** The resource each action targets, owned by business A or technician 1. */
function own(action: Action): Resource {
  const type = action.split('.')[0] as Resource['type'];
  return type === 'offer' || type === 'payout' ? { type, technicianId: TECH_1 } : { type, businessId: BIZ_A };
}
/** The same resource, owned by someone else (business B or technician 2). */
function other(action: Action): Resource {
  const r = own(action);
  return 'technicianId' in r ? { ...r, technicianId: TECH_2 } : { ...r, businessId: BIZ_B };
}

const Y: Decision = 'allowed';
const F: Decision = 'forbidden';
const N: Decision = 'not_found';

// Decision on the caller's OWN resource. Columns: owner, member, technician, ops_admin, system.
const MATRIX: Record<Action, [Decision, Decision, Decision, Decision, Decision]> = {
  'business.read':           [Y, Y, N, Y, Y],
  'business.manage_members': [Y, F, N, F, Y],
  'site.read':               [Y, Y, N, Y, Y],
  'site.write':              [Y, Y, N, F, Y],
  'job.read':                [Y, Y, N, Y, Y],
  'job.write':               [Y, Y, N, F, Y],
  'payment.read':            [Y, Y, N, Y, Y],
  'offer.read':              [N, N, Y, Y, Y],
  'offer.respond':           [N, N, Y, F, Y],
  'payout.read':             [N, N, Y, Y, Y],
};
const ROLES = Object.keys(actors) as (keyof typeof actors)[];

test('the policy matrix has a row for every action', () => {
  assert.deepEqual(Object.keys(MATRIX).sort(), [...ACTIONS].sort());
});

for (const action of ACTIONS) {
  ROLES.forEach((role, i) => {
    test(`policy matrix: ${role} doing ${action} on their own resource is ${MATRIX[action][i]}`, () => {
      assert.equal(can(actors[role], action, own(action)), MATRIX[action][i]);
    });
  });
}

test('a business user never reaches another business: every business-scoped action is not_found (404, not 403)', () => {
  for (const action of ACTIONS) {
    const r = other(action);
    if (!('businessId' in r)) continue;
    assert.equal(can(actors.business_owner, action, r), 'not_found', action);
    assert.equal(can(actors.business_member, action, r), 'not_found', action);
  }
});

test("a technician never reaches another technician's offers or payouts", () => {
  for (const action of ['offer.read', 'offer.respond', 'payout.read'] as const) {
    assert.equal(can(actors.technician, action, other(action)), 'not_found', action);
  }
});

test('a technician user with no technician profile yet owns nothing', () => {
  assert.equal(can(user('technician'), 'offer.read', { type: 'offer', technicianId: TECH_1 }), 'not_found');
});

test('being a member of two businesses gives each its own role', () => {
  const both = user('business', { memberships: [{ businessId: BIZ_A, role: 'member' }, { businessId: BIZ_B, role: 'owner' }] });
  assert.equal(can(both, 'business.manage_members', { type: 'business', businessId: BIZ_A }), 'forbidden');
  assert.equal(can(both, 'business.manage_members', { type: 'business', businessId: BIZ_B }), 'allowed');
});

test('deny by default: an unknown role is forbidden, even with a membership row', () => {
  const odd = user('superuser', { memberships: [{ businessId: BIZ_A, role: 'owner' }] });
  for (const action of ACTIONS) assert.equal(can(odd, action, own(action)), 'forbidden', action);
});

test('deny by default: an unknown action, or an action aimed at the wrong resource type, is forbidden', () => {
  assert.equal(can(actors.system, 'job.delete_everything' as Action, own('job.read')), 'forbidden');
  assert.equal(can(actors.business_owner, 'job.read', { type: 'site', businessId: BIZ_A }), 'forbidden');
});
