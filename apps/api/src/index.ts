// Starts the Reco HTTP API. Config comes from the environment (see .env.example).
import { buildApp } from './app.ts';
import { closeOnSignals, openDb } from './db.ts';
import { authSecretFromEnv, senderFromEnv } from './auth/sender.ts';
import { startSentry } from './sentry.ts';

const auth = { secret: authSecretFromEnv(), sender: senderFromEnv() }; // fail fast on bad config
const sentry = startSentry();
const db = openDb();
const env = process.env.RECO_ENV ?? 'development';
const app = await buildApp({
  db: db.pool,
  logLevel: process.env.LOG_LEVEL,
  auth: { ...auth, pool: db.pool },
  reportError: sentry.reportError,
  version: { commit: process.env.RENDER_GIT_COMMIT, environment: env },
  // Never in production: anyone could fill the error tracker.
  exposeTestError: env === 'staging' || env === 'development',
});

// On deploy or Ctrl-C: stop accepting requests, let in-flight ones finish, then drain the pool.
closeOnSignals(async () => {
  await app.close();
  await db.close();
  await sentry.close();
});

await app.listen({ host: process.env.HOST ?? '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
