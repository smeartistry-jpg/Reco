import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { closeOnSignals, dbConfigFromEnv } from '../src/db.ts';

const url = 'postgres://u:p@localhost:5432/reco';

test('the API pool always has a statement timeout, 5 seconds unless configured', () => {
  assert.equal(dbConfigFromEnv({ DATABASE_URL: url }).statementTimeoutMs, 5_000);
  assert.equal(dbConfigFromEnv({ DATABASE_URL: url, DB_STATEMENT_TIMEOUT_MS: '2000' }).statementTimeoutMs, 2_000);
});

test('a missing database URL or a nonsense timeout stops the API at startup', () => {
  assert.throws(() => dbConfigFromEnv({}), /DATABASE_URL/);
  assert.throws(() => dbConfigFromEnv({ DATABASE_URL: url, DB_STATEMENT_TIMEOUT_MS: '0' }), /DB_STATEMENT_TIMEOUT_MS/);
  assert.throws(() => dbConfigFromEnv({ DATABASE_URL: url, DB_POOL_MAX: 'ten' }), /DB_POOL_MAX/);
});

test('SIGTERM drains the pool before exiting, and a second signal does not close it twice', async () => {
  const proc = Object.assign(new EventEmitter(), { exit: (code?: number) => events.push(`exit ${code}`) });
  const events: string[] = [];
  let closes = 0;
  closeOnSignals(async () => {
    closes++;
    await new Promise((r) => setTimeout(r, 20));
    events.push('pool closed');
  }, proc as never);

  proc.emit('SIGTERM');
  proc.emit('SIGINT');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(closes, 1);
  assert.deepEqual(events, ['pool closed', 'exit 0']);
});
