// `pnpm db:migrate`: applies pending migrations to the database in DATABASE_URL.
import { runMigrations } from './migrate.ts';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is not set. For local work: docker compose up -d, then copy .env.example to .env.');
  process.exit(1);
}
try {
  const { applied } = await runMigrations({ connectionString });
  console.log(JSON.stringify({ service: 'db', msg: 'migrations applied', applied }));
} catch (err) {
  // The message only: the connection string (with its password) never reaches the log.
  console.error(JSON.stringify({ service: 'db', msg: 'migration failed', error: (err as Error).message }));
  process.exit(1);
}
