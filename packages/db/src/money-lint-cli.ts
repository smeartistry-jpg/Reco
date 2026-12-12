import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS_FOLDER } from './migrate.ts';
import { lintMigrationSql, lintSchema } from './money-lint.ts';
import * as schema from './schema/index.ts';

const problems = lintSchema(schema);
for (const f of readdirSync(MIGRATIONS_FOLDER).filter((f) => f.endsWith('.sql'))) {
  problems.push(...lintMigrationSql(f, readFileSync(join(MIGRATIONS_FOLDER, f), 'utf8')));
}
if (problems.length) {
  console.error(`Money lint failed:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('Money lint: schema and migrations store money as bigint minor units.');
