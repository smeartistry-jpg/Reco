/**
 * Integration-test harness: every test gets its own freshly migrated database and throws it away
 * afterwards, so tests never see each other's rows and can run in parallel.
 *
 * Why a database per test rather than a Postgres schema (namespace) per test: extensions such as
 * PostGIS are installed per database, and drizzle-kit writes foreign keys as "public"."table", so
 * a schema namespace would leak between tests. A whole database is the cleanest "isolated schema".
 *
 * Speed: migrations run once into a template database; each test database is a file copy of it.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { MIGRATIONS_FOLDER, runMigrations } from './migrate.ts';
import { createPool } from './pool.ts';

export interface TestDatabase {
  /** Connection string for this test's private database. */
  url: string;
  /** A pool on it with the same statement timeout the API uses. */
  pool: pg.Pool;
  /** Closes the pool and deletes the database. Call it in `after()`. */
  drop(): Promise<void>;
}

const TEMPLATE_LOCK = 7_265_635;
let template: Promise<string> | undefined;

export function adminUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Integration tests need Postgres 16 + PostGIS (docker compose up -d).');
  return url;
}

export function urlFor(database: string): string {
  const url = new URL(adminUrl());
  url.pathname = `/${database}`;
  return url.toString();
}

async function withAdmin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl(), application_name: 'reco-test-harness' });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** A template named after the migrations' content, so changing a migration builds a new one. */
async function ensureTemplate(): Promise<string> {
  const hash = createHash('sha256');
  for (const f of readdirSync(MIGRATIONS_FOLDER, { recursive: true, encoding: 'utf8' }).sort()) {
    if (f.endsWith('.sql') || f.endsWith('_journal.json')) hash.update(f).update(readFileSync(join(MIGRATIONS_FOLDER, f)));
  }
  const name = `reco_tpl_${hash.digest('hex').slice(0, 12)}`;
  const building = `${name}_building`;
  // Test files run in parallel processes: the lock makes exactly one of them build the template.
  await withAdmin(async (admin) => {
    await admin.query('SELECT pg_advisory_lock($1)', [TEMPLATE_LOCK]);
    try {
      const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
      if (rowCount) return;
      await admin.query(`DROP DATABASE IF EXISTS "${building}" WITH (FORCE)`); // left by a crashed run
      await admin.query(`CREATE DATABASE "${building}"`);
      await runMigrations({ connectionString: urlFor(building) });
      await admin.query(`ALTER DATABASE "${building}" RENAME TO "${name}"`); // only complete templates get the name
    } finally {
      await admin.query('SELECT pg_advisory_unlock($1)', [TEMPLATE_LOCK]);
    }
  });
  return name;
}

/** An empty database with nothing in it, not even extensions. For testing migrations themselves. */
export async function createEmptyDatabase(): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `reco_t_${randomBytes(6).toString('hex')}`;
  await withAdmin((admin) => admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`));
  return {
    url: urlFor(name),
    drop: () => withAdmin((admin) => admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)).then(() => undefined),
  };
}

export async function createTestDatabase(): Promise<TestDatabase> {
  template ??= ensureTemplate();
  const tpl = await template;
  const name = `reco_t_${randomBytes(6).toString('hex')}`;
  await withAdmin((admin) => admin.query(`CREATE DATABASE "${name}" TEMPLATE "${tpl}" STRATEGY FILE_COPY`));
  const url = urlFor(name);
  const pool = createPool({ connectionString: url, statementTimeoutMs: 5_000, max: 4, applicationName: 'reco-test' });
  return {
    url,
    pool,
    async drop() {
      await pool.end();
      await withAdmin((admin) => admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
    },
  };
}
