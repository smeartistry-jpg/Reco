import { bigint, char } from 'drizzle-orm/pg-core';

/**
 * The only way to declare a money column. `moneyColumns('amount')` gives
 * `amount_minor bigint NOT NULL` (kobo, a whole number) plus `amount_currency char(3) NOT NULL`
 * ('NGN'). Spread it into a table: `pgTable('payouts', { id, ...moneyColumns('amount') })`.
 * `mode: 'bigint'` hands JavaScript a BigInt, so no amount ever passes through a float.
 */
export function moneyColumns<P extends string>(prefix: P) {
  const minor = bigint(`${prefix}_minor`, { mode: 'bigint' }).notNull();
  const currency = char(`${prefix}_currency`, { length: 3 }).notNull();
  return { [`${prefix}Minor`]: minor, [`${prefix}Currency`]: currency } as Record<`${P}Minor`, typeof minor> &
    Record<`${P}Currency`, typeof currency>;
}
