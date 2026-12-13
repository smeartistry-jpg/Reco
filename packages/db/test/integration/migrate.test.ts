import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/migrate.ts';
import { createEmptyDatabase } from '../../src/testing.ts';

const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'));
const REAL_COUNT: number = journal.entries.length;

async function query<T extends pg.QueryResultRow>(url: string, text: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text)).rows;
  } finally {
    await c.end();
  }
}
const extensions = (url: string) =>
  query<{ extname: string }>(url, "SELECT extname FROM pg_extension WHERE extname IN ('postgis','pgcrypto') ORDER BY 1");
const appliedCount = async (url: string) =>
  Number((await query<{ n: string }>(url, 'SELECT count(*) AS n FROM drizzle.__drizzle_migrations'))[0].n);

/** A copy of the real migrations plus one more whose first statement works and second fails. */
function foldersWithBrokenMigration(): string {
  const dir = mkdtempSync(join(tmpdir(), 'reco-migrations-'));
  cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
  writeFileSync(
    join(dir, '9999_broken.sql'),
    'CREATE TABLE half_done (id int);\n--> statement-breakpoint\nSELECT * FROM table_that_does_not_exist;',
  );
  const j = structuredClone(journal);
  j.entries.push({ idx: j.entries.length, version: '7', when: Date.now() + 1, tag: '9999_broken', breakpoints: true });
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(j));
  return dir;
}

test('pnpm db:migrate applies all migrations to an empty database, and a second run applies none', async (t) => {
  const db = await createEmptyDatabase();
  t.after(() => db.drop());
  const run = () =>
    promisify(execFile)('node', ['src/migrate-cli.ts'], { cwd: join(MIGRATIONS_FOLDER, '..'), env: { ...process.env, DATABASE_URL: db.url } });

  assert.equal(JSON.parse((await run()).stdout).applied, REAL_COUNT);
  assert.deepEqual(await extensions(db.url), [{ extname: 'pgcrypto' }, { extname: 'postgis' }]);
  assert.equal(await appliedCount(db.url), REAL_COUNT);
  assert.equal(JSON.parse((await run()).stdout).applied, 0);
});

test('a failing migration on an empty database leaves nothing behind: no tables, extensions or bookkeeping', async (t) => {
  const db = await createEmptyDatabase();
  t.after(() => db.drop());

  await assert.rejects(runMigrations({ connectionString: db.url, migrationsFolder: foldersWithBrokenMigration() }), /table_that_does_not_exist/);
  assert.deepEqual(await extensions(db.url), []);
  const leftovers = await query(db.url, "SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle' UNION ALL SELECT 1 FROM pg_class WHERE relname = 'half_done'");
  assert.deepEqual(leftovers, []);
});

test('a failing migration on a migrated database rolls back to exactly the previous state', async (t) => {
  const db = await createEmptyDatabase();
  t.after(() => db.drop());
  await runMigrations({ connectionString: db.url });

  await assert.rejects(runMigrations({ connectionString: db.url, migrationsFolder: foldersWithBrokenMigration() }));
  assert.equal(await appliedCount(db.url), REAL_COUNT);
  assert.deepEqual(await query(db.url, "SELECT 1 FROM pg_class WHERE relname = 'half_done'"), []);
});

test('two migrators started at once (two deploys) apply each migration exactly once', async (t) => {
  const db = await createEmptyDatabase();
  t.after(() => db.drop());
  const results = await Promise.all([runMigrations({ connectionString: db.url }), runMigrations({ connectionString: db.url })]);
  assert.deepEqual(results.map((r) => r.applied).sort(), [0, REAL_COUNT]);
  assert.equal(await appliedCount(db.url), REAL_COUNT);
});

test('editing a migration after it was applied makes db:migrate fail instead of silently skipping it', async (t) => {
  const db = await createEmptyDatabase();
  t.after(() => db.drop());
  const dir = mkdtempSync(join(tmpdir(), 'reco-migrations-'));
  cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
  await runMigrations({ connectionString: db.url, migrationsFolder: dir });

  appendFileSync(join(dir, `${journal.entries[0].tag}.sql`), '\n-- sneaky edit');
  await assert.rejects(runMigrations({ connectionString: db.url, migrationsFolder: dir }), /edited after it was applied/);
});
