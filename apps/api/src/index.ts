// Starts the Reco HTTP API. Config comes from the environment (see .env.example).
import { buildApp } from './app.ts';
import { closeOnSignals, openDb } from './db.ts';
import { authSecretFromEnv, senderFromEnv } from './auth/sender.ts';

const auth = { secret: authSecretFromEnv(), sender: senderFromEnv() }; // fail fast on bad config
const db = openDb();
const app = await buildApp({ db: db.pool, logLevel: process.env.LOG_LEVEL, auth: { ...auth, pool: db.pool } });

// On deploy or Ctrl-C: stop accepting requests, let in-flight ones finish, then drain the pool.
closeOnSignals(async () => {
  await app.close();
  await db.close();
});

await app.listen({ host: process.env.HOST ?? '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
