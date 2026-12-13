import { buildApp, type AppOptions, type Db } from '../src/app.ts';

/** Build the app with its JSON log lines captured in memory. */
export async function appWithLogs(db: Db = { query: async () => ({}) }, extra: Partial<AppOptions> = {}) {
  const lines: string[] = [];
  const app = await buildApp({ db, logLevel: 'debug', logStream: { write: (l) => lines.push(l) }, ...extra });
  const logs = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return { app, lines, logs };
}
