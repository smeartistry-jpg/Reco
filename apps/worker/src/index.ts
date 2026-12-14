// Starts the Reco background worker (RECO-M0-08). Config comes from the environment (.env).
// Ctrl-C or SIGTERM (deploy) stops taking new jobs, lets running ones finish, then exits.
import { handlers, scheduled } from './jobs.ts';
import { startWorker } from './worker.ts';
import { startSentry } from './sentry.ts';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is not set.');

const sentry = startSentry();
const worker = await startWorker({ connectionString, handlers, scheduled, reportError: sentry.reportError });

let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  worker.stop().then(() => sentry.close()).then(() => process.exit(0), (err: Error) => {
    console.error(JSON.stringify({ service: 'worker', level: 'error', msg: 'shutdown failed', error: err.message }));
    process.exit(1);
  });
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
