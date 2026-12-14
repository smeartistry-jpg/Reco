# Reco

Reco is a B2B technician marketplace: businesses post Jobs, the engine recommends Technicians, and payments move through escrow, milestone Payouts and Disputes. Engineering rules live in [AGENTS.md](AGENTS.md); read it before contributing.

## Layout

| Path | What it is |
| --- | --- |
| `packages/domain` (`@reco/domain`) | Pure domain core: state machines, the `Marketplace` workflow, recommendation engine, feedback loop and simulator. No runtime dependencies, imports nothing outside itself. See [its README](packages/domain/README.md). |
| `packages/db` (`@reco/db`) | Postgres access: Drizzle schema, SQL migrations (`packages/db/migrations`), the connection pool, the money lint and the integration-test harness. |
| `packages/telemetry` (`@reco/telemetry`) | Removes personal data and secrets before logs and Sentry events leave a process. Shared by api, worker and web. |
| `apps/api` | Fastify HTTP API: health checks, OpenAPI, one-time-code login, role and ownership checks, Idempotency-Key handling. |
| `apps/worker` | Background worker (pg-boss): relays the outbox to handlers, retries, dead letters, scheduled jobs. |
| `apps/web` | Next.js business dashboard (`/`) and ops console (`/ops`). |
| `apps/mobile` | Expo technician app. |

`@reco/domain` ships TypeScript source. Node runs it directly (type stripping), Next compiles it through `transpilePackages`, and Expo's Metro bundles it like app code. Entry points: `@reco/domain` (machines, lifecycles, `Marketplace`), `@reco/domain/engine`, `@reco/domain/feedback`, `@reco/domain/sim`.

## Run it on your computer

These steps take you from a fresh clone to signing in. Each command runs from the repo's root folder (the one with `package.json` in it). On Windows use **PowerShell**; where a command differs, the Windows version is given too.

### 1. Install the tools (once)

- **Node 22.18 or newer** (Node 22 or 24 LTS from [nodejs.org](https://nodejs.org)). The floor is pinned in the root `package.json` `engines` field, and `.npmrc` makes pnpm refuse an older Node. Check with `node -v`.
- **pnpm 10.** Run `corepack enable` once (on Windows, in a PowerShell opened with "Run as administrator"); it then uses the exact version in `packageManager`. If `corepack` is missing, `npm install -g pnpm@10` works too. Check with `pnpm -v`.
- **Docker Desktop**, for the database. On Windows it needs WSL 2, which its installer offers to set up. Open Docker Desktop and wait until it says it is running before step 3.
- Optional, for the technician app: the Expo Go app on a phone, or an Android emulator / iOS simulator.

You do **not** need to install Postgres or `psql`: the database and its command-line client both run inside Docker.

### 2. Install the packages

```sh
pnpm install
```

A boxed warning about "Ignored build scripts: esbuild" is expected and safe to ignore.

### 3. Create your `.env` file

The API, the migrations and the web app read their settings from a `.env` file in the root folder. Git ignores it, so it never gets committed. Start from the example, whose values already match the local database:

```sh
cp .env.example .env               # macOS / Linux
Copy-Item .env.example .env        # Windows PowerShell
```

### 4. Start the database

```sh
docker compose up -d --wait
```

This starts Postgres 16 with PostGIS (the same image CI uses) on port 5432, with user `reco`, password `reco_local_only` and database `reco`. Your data survives restarts. `docker compose down` stops it; `docker compose down -v` stops it **and wipes the data**.

### 5. Create the tables

```sh
pnpm db:migrate
```

It should end with `"msg":"migrations applied"`. Run it again whenever you pull new code; if nothing is new it does nothing.

### 6. Run the checks CI runs

```sh
pnpm lint
pnpm typecheck
pnpm test
```

The fourth CI check, the integration tests, needs the database's address in the terminal itself (it doesn't read `.env`):

```sh
# macOS / Linux
DATABASE_URL=postgres://reco:reco_local_only@localhost:5432/reco pnpm test:integration

# Windows PowerShell (two lines; the first lasts until you close that window)
$env:DATABASE_URL = "postgres://reco:reco_local_only@localhost:5432/reco"
pnpm test:integration
```

Every test should pass, with `# fail 0` at the end of each block. These are the same four checks that must be green before a PR can merge.

### 7. Start the API

```sh
pnpm --filter @reco/api start
```

Leave this terminal open: it is the API, and its log is where login codes appear. Stop it with Ctrl+C. In a browser, check:

- http://localhost:3000/healthz shows `{"status":"ok"}` (the API is up)
- http://localhost:3000/readyz shows `{"status":"ready"}` (and it can reach the database)
- http://localhost:3000/openapi.json lists every route

### 8. Start the business dashboard

In a **second** terminal:

```sh
pnpm --filter @reco/web dev
```

It serves http://localhost:3001 and forwards anything under `/api/` to the API on port 3000.

### 9. Sign in

There is no sign-up yet, so first add yourself as a user. In a **third** terminal:

```sh
docker compose exec postgres psql -U reco -d reco -c "insert into users (role, email) values ('business', 'you@example.com')"
```

It prints `INSERT 0 1`. Then:

1. Open http://localhost:3001/login, enter `you@example.com` and press **Send code**.
2. Look in the API's terminal (step 7) for a line like `[dev otp] email to you@example.com: 123456`. No email or SMS is sent yet; this line is the code.
3. Enter the 6 digits and press **Sign in**. You land on the dashboard.
4. To confirm, open http://localhost:3001/api/auth/me. It shows your user id and `"role":"business"`. Before signing in it says `Sign in first.`

Use Chrome, Edge or Firefox for this; the sign-in cookie is marked secure, which those browsers allow on `localhost`.

Technicians sign in by phone through the mobile app. To add one:

```sh
docker compose exec postgres psql -U reco -d reco -c "insert into users (role, phone) values ('technician', '+2348031234567')"
```

Code rules: 6 digits, valid for 10 minutes from the first request, 5 tries. Asking for a new code inside those 10 minutes replaces the code but keeps the clock and the tries already used.

### 10. See ownership checks

A business user only ever sees their own business. Create two businesses with easy-to-type IDs and make yourself the owner of the first:

```sh
docker compose exec postgres psql -U reco -d reco -c "insert into businesses (id, name) values ('11111111-1111-4111-8111-111111111111', 'My Solar Co'), ('22222222-2222-4222-8222-222222222222', 'Someone Else Ltd'); insert into business_members (business_id, user_id, role) select '11111111-1111-4111-8111-111111111111', id, 'owner' from users where email = 'you@example.com'"
```

While signed in (step 9):

- http://localhost:3001/api/businesses/11111111-1111-4111-8111-111111111111 shows `My Solar Co` and `"yourRole":"owner"`.
- http://localhost:3001/api/businesses/22222222-2222-4222-8222-222222222222 says `Not Found`, exactly like an ID that doesn't exist, so nobody can discover other businesses by guessing IDs.

Who may do what is one table in `packages/domain/src/access.ts`.

### 11. See idempotency keys

Routes that move money or book work will require an `Idempotency-Key` header: one key per user action, reused on every retry, so a double-click or a dropped connection can never charge twice. A retry with the same key gets the first answer back; the same key with a different body gets 422. No such route exists yet (payments and offers arrive in later milestones), so the tests show it working. Run `pnpm db:migrate` first if you haven't since pulling, then, with `DATABASE_URL` set as in step 6:

```sh
node --test apps/api/test/integration/idempotency.test.ts
```

Each test name says what it proves, for example that two parallel requests with one key produce one charge. To look at the table the keys live in:

```sh
docker compose exec postgres psql -U reco -d reco -c "\d idempotency_keys"
```

### 12. Start the background worker

The worker runs timed jobs and delivers outbox messages: when the API changes something (later, a job is posted or an offer is made), it writes a message to the `outbox` table in the same transaction, and the worker hands it to the right handler, retrying failures with growing waits and parking a message in a dead-letter queue after 5 failed retries. Run `pnpm db:migrate` first if you haven't since pulling, then in a new terminal:

```sh
pnpm --filter @reco/worker start
```

It prints `worker started`, then a `heartbeat` line every minute. The first start also creates pg-boss's own tables in a `pgboss` schema. Press Ctrl-C: it finishes any job it's running, prints `worker stopped` and exits (pnpm then adds a `Command failed with signal "SIGINT"` line, which is normal). No feature sends outbox messages yet, so the tests show the rest. With `DATABASE_URL` set as in step 6:

```sh
node --test apps/worker/test/integration/worker.test.ts
```

Each test name says what it proves: a message is handled once even if relayed twice, a handler that keeps failing is retried and then dead-lettered, one failing message doesn't hold up others, and Ctrl-C lets a running job finish.

### 13. See the staging banner and error tracking

The dashboard shows an orange banner on every page when `RECO_ENV` is `staging`. Stop the dashboard (Ctrl-C) and start it with that setting:

```sh
# macOS / Linux
RECO_ENV=staging pnpm --filter @reco/web dev
# Windows PowerShell (the first line lasts until you close that window)
$env:RECO_ENV = "staging"
pnpm --filter @reco/web dev
```

Open http://localhost:3001/login: the banner says STAGING. In PowerShell, `Remove-Item Env:RECO_ENV` turns it off again. With the API running, `GET /debug/error` throws on purpose (it exists locally and on staging, never in production):

```sh
curl -i -H "x-request-id: my-test-1" http://localhost:3000/debug/error
```

You get a 500 whose body has `"requestId":"my-test-1"` and no error message, and the API terminal logs `unhandled error` with the same `requestId`. Locally `SENTRY_DSN` is empty, so nothing is sent; on staging the same call shows up in Sentry tagged `requestId: my-test-1`. (On Windows PowerShell, use `curl.exe` instead of `curl`.)

### When something goes wrong

| What you see | What to do |
| --- | --- |
| `ERR_PNPM_UNSUPPORTED_ENGINE` from pnpm | Your Node is older than 22.18. Install a newer one and open a new terminal. |
| `docker: command not found`, or "cannot connect to the Docker daemon" / `dockerDesktopLinuxEngine` | Docker Desktop isn't running. Open it, wait for "running", try again. |
| `port is already allocated` on 5432 | Another Postgres is already using the port (often one installed directly on Windows). Stop it (Windows: Services, find "postgresql", Stop), or change `'5432:5432'` to `'5433:5432'` in `compose.yaml` and `5432` to `5433` in your `.env` and in `DATABASE_URL`. |
| `ECONNREFUSED 127.0.0.1:5432` from `db:migrate` or `/readyz` | The database isn't running: `docker compose up -d --wait`. |
| API exits with `AUTH_SECRET must be set` | There's no `.env` in the root folder. Do step 3. |
| `EADDRINUSE` on 3000 or 3001 | That app is already running in another terminal, or something else holds the port. Close the other one. |
| `relation "users" does not exist` | Run `pnpm db:migrate`. |
| The login page says the code didn't work | Copy the newest `[dev otp]` line; each new request replaces the previous code. After 5 wrong tries, wait 10 minutes. |
| You want a clean slate | `docker compose down -v`, then `docker compose up -d --wait` and `pnpm db:migrate`. |

## Running each app locally

| App | Command | Then |
| --- | --- | --- |
| API | `pnpm --filter @reco/api start` | Serves http://localhost:3000 (`/healthz`, `/readyz`, `/openapi.json`, `/auth/*`). Reads `.env`. |
| Business dashboard and ops console | `pnpm --filter @reco/web dev` | Open http://localhost:3001 (dashboard), http://localhost:3001/login and http://localhost:3001/ops. `/api/*` is forwarded to the API. |
| Technician app | `pnpm --filter @reco/mobile start` | Scan the QR code with Expo Go, or press `a` (Android) / `i` (iOS). On a real phone set `EXPO_PUBLIC_API_URL` to your computer's LAN address. |
| Worker | `pnpm --filter @reco/worker start` | Relays the outbox to job handlers and runs scheduled jobs; a `heartbeat` log line every minute. Reads `.env`. Ctrl-C finishes running jobs first. |
| Domain examples | `cd packages/domain && node examples/itel.ts` | Runs the engine on the Itel solar job. |

## Staging (Render)

Staging runs on [Render](https://render.com) in Frankfurt, described in [`render.yaml`](render.yaml): a Postgres 16 database (paid plan, so it has point-in-time recovery backups, reachable only from Render's private network), the API (`reco-api`), the worker (`reco-worker`) and the dashboard (`reco-web`). Errors from all three go to [Sentry](https://sentry.io) with emails, phone numbers, codes, cookies and auth headers scrubbed out first.

**How a deploy works.** Merge to `main` → CI runs → once it's green Render builds all three services → the api and worker run `db:migrate` before starting → each new version takes traffic only after its health check passes (`/readyz` for the API). If a migration fails, Render stops that deploy and the old version keeps serving. Then the **Staging smoke test** workflow waits until both the API (`/version`) and the dashboard (`x-reco-commit` header) serve the merged commit, and checks `/readyz`, the login page and the dashboard-to-API link. A red smoke test means staging did not take the new version: open the service's **Events** in Render to see why.

Because the old version keeps serving while a migration runs, a migration must not break the code that's currently live: add columns and tables first, start using them in code, and drop old ones in a later PR.

**Secrets** live only in Render, never in the repo: `AUTH_SECRET` is generated by Render in the `reco-staging-api-secrets` environment group, `DATABASE_URL` is wired from the database, and `SENTRY_DSN` is typed in once when the Blueprint is created.

**Signing in on staging doesn't work yet.** Staging runs with `OTP_SENDER=disabled`: there's no email/SMS provider yet, and printing codes (the local `console` sender) would put them in Render's logs. The login page loads and asks for a code, but no code is sent.

### One-time setup

1. **Sentry:** create a free account and a project (platform: Node.js). Copy its DSN (Settings → Client Keys). One project for all three apps is fine; events are tagged `service: api|worker|web`.
2. **Render:** create an account, connect GitHub and give it access to this repo. Then **New → Blueprint**, pick the repo, and Render reads `render.yaml`. It asks for `SENTRY_DSN` three times (api, worker, web): paste the same DSN each time. Approve the plan; staging costs roughly $25–30 a month (one small database, two web services, one worker).
3. When the first deploy is green, copy the two public URLs from Render (they look like `https://reco-api-xxxx.onrender.com` and `https://reco-web-xxxx.onrender.com`).
4. **GitHub:** Settings → Secrets and variables → Actions → **Variables** tab → add `STAGING_API_URL` and `STAGING_WEB_URL` with those URLs. Then Actions → **Staging smoke test** → Run workflow, and it should go green.
5. **Check Sentry:** open `<STAGING_API_URL>/debug/error` in a browser. Within a minute Sentry shows "Sentry test error" in the `staging` environment with a `requestId` tag that matches the `requestId` in the page you got back.

## Working on the database

- **Changing the schema:** edit `packages/db/src/schema`, run `pnpm db:generate`, commit the new SQL file in `packages/db/migrations`. For SQL Drizzle can't express, `pnpm --filter @reco/db exec drizzle-kit generate --custom --name=<what>` makes an empty migration to fill in.
- **Forward-only:** never edit, delete or reorder a migration that has been merged; `db:migrate` refuses to run if you do. Fix mistakes with a new migration. All pending migrations apply in one transaction, so a failure leaves the database as it was.
- **Money:** declare money with `moneyColumns('amount')` (`amount_minor bigint` + `amount_currency char(3)`). `pnpm lint` fails on money stored as a float, decimal or `money` type.
- **Outbox:** to tell the worker about a change, call `writeOutbox(client, 'entity.event', { ids })` from `@reco/db` on the same client and inside the same transaction as the change, then add a handler for the topic in `apps/worker/src/jobs.ts`. Payloads carry IDs only, never PII. Handlers must be safe to run twice; use the message's `outboxId` as the idempotency key for outside calls.
- **Integration tests** call `createTestDatabase()` from `@reco/db/testing`: each gets its own freshly migrated database (copied from a template, so it's fast) and deletes it with `drop()`. Tests never share rows and can run in parallel.

## Continuous integration

Every PR and every push to `main` runs four GitHub Actions jobs (`.github/workflows/ci.yml`): **Lint**, **Typecheck**, **Unit tests** and **Integration tests** (against a throwaway Postgres 16 + PostGIS). CI uses the Node floor from `engines` (22.18.0) and the pnpm version from `packageManager`. `main` is protected: a PR can merge only when all four are green. After a push to `main` passes CI, the **Staging smoke test** workflow (`.github/workflows/staging-smoke.yml`) checks the staging deploy; see [Staging](#staging-render).
