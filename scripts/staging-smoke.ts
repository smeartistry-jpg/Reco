// Post-deploy smoke test for staging (RECO-M0-09), run by .github/workflows/staging-smoke.yml.
// 1. Waits until both the API and the dashboard serve the commit that was just merged. If a
//    deploy failed (for example a migration), Render keeps the old version and this times out.
// 2. Checks the API is ready (/readyz), the login page renders, and the dashboard reaches the API.
// Usage: API_URL=... WEB_URL=... EXPECTED_COMMIT=<sha> node scripts/staging-smoke.ts

import { fileURLToPath } from 'node:url';

export interface SmokeOptions {
  apiUrl: string;
  webUrl: string;
  commit: string;
  timeoutMs?: number;
  pollMs?: number;
  log?: (line: string) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const trim = (url: string) => url.replace(/\/+$/, '');

async function servedCommits(api: string, web: string) {
  const [v, page] = await Promise.all([
    fetch(`${api}/version`)
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({})) as Promise<{ commit?: string }>,
    fetch(`${web}/login`, { method: 'HEAD' }).catch(() => null),
  ]);
  return { api: v.commit, web: page?.headers.get('x-reco-commit') ?? undefined };
}

export async function runSmoke(opts: SmokeOptions): Promise<void> {
  const api = trim(opts.apiUrl);
  const web = trim(opts.webUrl);
  const log = opts.log ?? console.log;
  const until = Date.now() + (opts.timeoutMs ?? 25 * 60_000);

  for (;;) {
    const served = await servedCommits(api, web);
    if (served.api === opts.commit && served.web === opts.commit) break;
    if (Date.now() > until) {
      throw new Error(
        `Staging never started serving ${opts.commit} (api: ${served.api ?? 'no answer'}, web: ${served.web ?? 'no answer'}). ` +
          'The deploy failed or is stuck: check the deploy logs in Render. A failed migration keeps the old version serving.',
      );
    }
    log(`waiting for ${opts.commit.slice(0, 7)}: api=${served.api?.slice(0, 7) ?? '-'} web=${served.web?.slice(0, 7) ?? '-'}`);
    await sleep(opts.pollMs ?? 15_000);
  }

  const ready = await fetch(`${api}/readyz`);
  if (ready.status !== 200) throw new Error(`API /readyz answered ${ready.status}`);
  const login = await fetch(`${web}/login`);
  const html = await login.text();
  if (login.status !== 200 || !html.includes('Sign in to Reco')) throw new Error(`Login page answered ${login.status} without the sign-in form`);
  const proxied = await fetch(`${web}/api/readyz`);
  if (proxied.status !== 200) throw new Error(`Dashboard could not reach the API: /api/readyz answered ${proxied.status}`);
  log(`staging is serving ${opts.commit}: /readyz, /login and the dashboard-to-API proxy are healthy`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { API_URL, WEB_URL, EXPECTED_COMMIT } = process.env;
  if (!API_URL || !WEB_URL || !EXPECTED_COMMIT) {
    console.error('Set API_URL, WEB_URL and EXPECTED_COMMIT.');
    process.exit(1);
  }
  await runSmoke({ apiUrl: API_URL, webUrl: WEB_URL, commit: EXPECTED_COMMIT }).catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
