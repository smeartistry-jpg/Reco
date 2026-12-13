import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));
const SCHEMA = 'drizzle';
const TABLE = '__drizzle_migrations';
// Any fixed number works; every migrator takes the same lock so two deploys can't migrate at once.
const MIGRATION_LOCK = 7_265_634;

export type MigrationFile = { when: number; hash: string };
export type AppliedMigration = { created_at: string | number; hash: string };

/**
 * Migrations are forward-only: once applied, a migration is never edited, deleted or slotted in
 * before one that already ran. Drizzle alone would silently skip such a file, so the database and
 * the folder would drift apart unnoticed. Throws a message saying what to do instead.
 */
export function assertForwardOnly(files: MigrationFile[], applied: AppliedMigration[]): void {
  const byWhen = new Map(files.map((f) => [f.when, f]));
  let latest = 0;
  for (const row of applied) {
    const when = Number(row.created_at);
    latest = Math.max(latest, when);
    const file = byWhen.get(when);
    if (!file) throw new Error(`Applied migration ${when} is missing from the folder. Never delete a migration.`);
    if (file.hash !== row.hash) {
      throw new Error(`Migration ${when} was edited after it was applied. Write a new migration instead.`);
    }
  }
  const appliedWhens = new Set(applied.map((r) => Number(r.created_at)));
  const late = files.find((f) => f.when < latest && !appliedWhens.has(f.when));
  if (late) throw new Error(`Migration ${late.when} is older than one already applied. Regenerate it so it sorts last.`);
}

/**
 * Applies every pending migration in ONE transaction, bookkeeping table included: either all of
 * them land or the database is left exactly as it was (no half-created tables, no stray rows).
 */
export async function runMigrations(opts: {
  connectionString: string;
  migrationsFolder?: string;
}): Promise<{ applied: number }> {
  const migrationsFolder = opts.migrationsFolder ?? MIGRATIONS_FOLDER;
  const files = readMigrationFiles({ migrationsFolder }).map((m) => ({ when: m.folderMillis, hash: m.hash }));
  const client = new pg.Client({ connectionString: opts.connectionString, application_name: 'reco-migrate' });
  await client.connect();
  try {
    const db = drizzle({ client });
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`);
      const exists = await tx.execute<{ ok: boolean }>(sql`SELECT to_regclass(${`${SCHEMA}.${TABLE}`}) IS NOT NULL AS ok`);
      const applied = exists.rows[0].ok
        ? (await tx.execute<AppliedMigration>(sql`SELECT hash, created_at FROM ${sql.identifier(SCHEMA)}.${sql.identifier(TABLE)}`)).rows
        : [];
      assertForwardOnly(files, applied);
      // Inside our transaction Drizzle's own transaction becomes a savepoint, so its
      // CREATE SCHEMA / CREATE TABLE for the bookkeeping table roll back with everything else.
      await migrate(tx as unknown as NodePgDatabase, { migrationsFolder, migrationsSchema: SCHEMA, migrationsTable: TABLE });
      return { applied: files.length - applied.length };
    });
  } finally {
    await client.end();
  }
}
