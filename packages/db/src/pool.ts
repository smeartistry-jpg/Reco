import pg from 'pg';

export interface PoolOptions {
  connectionString: string;
  /** Postgres cancels any single statement that runs longer than this. */
  statementTimeoutMs: number;
  max?: number;
  applicationName?: string;
  /** Called when an idle connection dies (e.g. Postgres restarts). Without a handler Node crashes. */
  onIdleError?: (err: Error) => void;
}

/**
 * One connection pool per process. The statement timeout is enforced by Postgres itself, so a
 * runaway query is cancelled even if the Node process is stuck; a transaction left open and idle
 * is killed too, so it can't hold row locks (escrow, payouts) forever.
 */
export function createPool(opts: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: opts.connectionString,
    max: opts.max ?? 10,
    application_name: opts.applicationName ?? 'reco',
    statement_timeout: opts.statementTimeoutMs,
    idle_in_transaction_session_timeout: opts.statementTimeoutMs * 2,
    connectionTimeoutMillis: 5_000,
  });
  pool.on(
    'error',
    opts.onIdleError ??
      ((err) => console.error(JSON.stringify({ service: 'db', msg: 'idle connection error', error: err.message }))),
  );
  return pool;
}

/**
 * Graceful shutdown: stop handing out connections, let queries already running finish, then
 * close. If they take longer than `timeoutMs`, give up waiting so the process can still exit.
 */
export async function closePool(pool: pg.Pool, timeoutMs = 10_000): Promise<'drained' | 'timed_out'> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timed_out'>((resolve) => {
    timer = setTimeout(() => resolve('timed_out'), timeoutMs);
  });
  try {
    return await Promise.race([pool.end().then(() => 'drained' as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
