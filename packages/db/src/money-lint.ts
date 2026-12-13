/**
 * Money lint (part of `pnpm lint`): money is stored as `<name>_minor bigint` (kobo) next to
 * `<name>_currency char(3)`, never as a float or decimal. Checks the Drizzle schema and the SQL
 * migration files, so a hand-written migration can't sneak a float in either.
 */
import { is } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';

const MONEY_WORDS = /(amount|price|fee|cost|total|balance|payout|escrow|kobo)/i;
const NOT_WHOLE_NUMBERS = /^(real|double precision|numeric|decimal|money)\b/i;

export function lintSchema(schema: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const table of Object.values(schema)) {
    if (!is(table, PgTable)) continue;
    const { name: t, columns } = getTableConfig(table);
    const types = new Map(columns.map((c) => [c.name, c.getSQLType()]));
    for (const [col, type] of types) {
      if (/^money\b/i.test(type)) problems.push(`${t}.${col}: Postgres "money" type is banned; use moneyColumns().`);
      else if (col.endsWith('_minor')) {
        const currency = types.get(col.replace(/_minor$/, '_currency'));
        if (type !== 'bigint') problems.push(`${t}.${col}: money must be bigint minor units, found ${type}.`);
        if (currency !== 'char(3)') problems.push(`${t}.${col}: needs a char(3) ${col.replace(/_minor$/, '_currency')} column.`);
      } else if (MONEY_WORDS.test(col) && NOT_WHOLE_NUMBERS.test(type)) {
        problems.push(`${t}.${col}: looks like money stored as ${type}; use moneyColumns('${col}').`);
      }
    }
  }
  return problems;
}

/** Catches money columns declared with a fractional type in raw SQL, e.g. `"fee" numeric(10,2)`. */
export function lintMigrationSql(file: string, sqlText: string): string[] {
  const problems: string[] = [];
  const column = /"?(\w+)"?\s+(real|double precision|float[48]?|numeric|decimal|money)\b/gi;
  for (const m of sqlText.replace(/--.*$/gm, '').matchAll(column)) {
    if (MONEY_WORDS.test(m[1]) || m[2].toLowerCase() === 'money') {
      problems.push(`${file}: column "${m[1]}" is ${m[2]}; money is bigint minor units plus char(3) currency.`);
    }
  }
  return problems;
}
