import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OUTBOX_TOPIC } from '../src/outbox.ts';

test('outbox topics are lowercase "entity.event" names, so each maps to one queue', () => {
  for (const ok of ['job.posted', 'offer.created', 'payout.sent_to_bank', 'webhook.flutterwave.charge']) assert.ok(OUTBOX_TOPIC.test(ok), ok);
  for (const bad of ['job', 'Job.Posted', 'job posted', '.job', 'job.', 'job..posted', 'job/posted']) assert.ok(!OUTBOX_TOPIC.test(bad), bad);
});
