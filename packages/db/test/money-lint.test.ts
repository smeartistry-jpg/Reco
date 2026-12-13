import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bigint, char, doublePrecision, integer, numeric, pgTable, real, uuid } from 'drizzle-orm/pg-core';
import { lintMigrationSql, lintSchema } from '../src/money-lint.ts';
import { moneyColumns } from '../src/schema/money.ts';
import * as schema from '../src/schema/index.ts';

test('the real schema passes the money lint', () => {
  assert.deepEqual(lintSchema(schema), []);
});

test('moneyColumns() is bigint minor units plus char(3) currency and passes the lint', () => {
  const payouts = pgTable('payouts', { id: uuid('id'), ...moneyColumns('amount') });
  assert.deepEqual(lintSchema({ payouts }), []);
});

test('money stored as a float, decimal or Postgres money type fails the lint', () => {
  const quotes = pgTable('quotes', {
    price: real('price'),
    fee: doublePrecision('fee'),
    total: numeric('total', { precision: 12, scale: 2 }),
  });
  assert.equal(lintSchema({ quotes }).length, 3);
});

test('a _minor column that is not bigint, or has no char(3) currency beside it, fails the lint', () => {
  const t = pgTable('t', {
    a: integer('a_minor'),
    b: bigint('b_minor', { mode: 'bigint' }),
    c: bigint('c_minor', { mode: 'bigint' }),
    cCurrency: char('c_currency', { length: 3 }),
  });
  const problems = lintSchema({ t });
  assert.equal(problems.length, 3, problems.join('\n')); // a: wrong type + no currency; b: no currency
  assert.ok(problems.every((p) => !p.startsWith('t.c_minor')));
});

test('non-money decimals (e.g. a match score) are allowed', () => {
  const scores = pgTable('scores', { score: doublePrecision('score'), jobs: integer('total_jobs') });
  assert.deepEqual(lintSchema({ scores }), []);
});

test('a hand-written migration declaring money as numeric fails the lint', () => {
  const problems = lintMigrationSql('0001_x.sql', 'CREATE TABLE q ("fee_naira" numeric(10,2), score real);');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /fee_naira/);
  assert.deepEqual(lintMigrationSql('0002.sql', '-- amount numeric was the old way\nCREATE TABLE x (amount_minor bigint);'), []);
});
