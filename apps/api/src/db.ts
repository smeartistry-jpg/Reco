// The API's database connection. Fastify (RECO-M0-04) calls openDb() at startup and
// closeOnSignals() so a deploy or Ctrl-C finishes running queries before the process exits.
import { closePool, createPool, type PoolOptions } from '@reco/db';

export function dbConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PoolOptions {
  const connectionString = env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set.');
  const statementTimeoutMs = Number(env.DB_STATEMENT_TIMEOUT_MS ?? 5_000);
  const max = Number(env.DB_POOL_MAX ?? 10);
  if (!Number.isInteger(statementTimeoutMs) || statementTimeoutMs <= 0) throw new Error('DB_STATEMENT_TIMEOUT_MS must be a positive whole number.');
  if (!Number.isInteger(max) || max <= 0) throw new Error('DB_POOL_MAX must be a positive whole number.');
  return { connectionString, statementTimeoutMs, max, applicationName: 'reco-api' };
}

export function openDb(env: NodeJS.ProcessEnv = process.env) {
  const pool = createPool(dbConfigFromEnv(env));
  return { pool, close: () => closePool(pool) };
}

/** On SIGTERM (deploy) or SIGINT (Ctrl-C): drain the pool once, then exit. */
export function closeOnSignals(
  close: () => Promise<unknown>,
  proc: Pick<NodeJS.Process, 'once' | 'exit'> = process,
): void {
  let closing: Promise<unknown> | undefined;
  const shutdown = () => {
    closing ??= close().finally(() => proc.exit(0));
  };
  proc.once('SIGTERM', shutdown);
  proc.once('SIGINT', shutdown);
}
