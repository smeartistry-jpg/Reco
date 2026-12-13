// Every Drizzle table lives here (or is re-exported from here). drizzle-kit diffs this file
// against migrations/ to write new migrations, and the money lint (src/money-lint.ts) checks it.
// No tables yet: the first ones arrive with RECO-M0-05 (users, sessions).
export { moneyColumns } from './money.ts';
