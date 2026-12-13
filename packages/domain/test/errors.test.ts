import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeDomainError, jobMachine, WorkflowRuleError, GuardFailedError } from '../src/index.ts';

test('an illegal transition is described with the events that ARE allowed from that state', () => {
  const r = jobMachine.can('posted', 'complete' as never, {} as never);
  assert.equal(r.ok, false);
  const info = describeDomainError(!r.ok && r.error);
  assert.deepEqual(info, {
    kind: 'illegal_transition',
    machine: jobMachine.def.name,
    from: 'posted',
    event: 'complete',
    allowedEvents: jobMachine.allowedEvents('posted'),
  });
});

test('a failed guard is described with every failed rule and its reason', () => {
  const err = new GuardFailedError('job', 'draft', 'post', [{ to: 'posted', guard: 'priced', reason: 'no price' }]);
  assert.deepEqual(describeDomainError(err), {
    kind: 'guard_failed',
    machine: 'job',
    from: 'draft',
    event: 'post',
    failures: [{ to: 'posted', guard: 'priced', reason: 'no price' }],
  });
});

test('a workflow rule error is described by its rule name; other errors are not domain errors', () => {
  assert.deepEqual(describeDomainError(new WorkflowRuleError('within_review_window', 'closed')), { kind: 'rule_failed', rule: 'within_review_window' });
  assert.equal(describeDomainError(new Error('boom')), null);
  assert.equal(describeDomainError('nope'), null);
});
