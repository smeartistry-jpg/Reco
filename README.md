# Reco

Reco is a B2B technician marketplace: businesses post Jobs, the engine recommends Technicians, and payments move through escrow, milestone Payouts and Disputes. Engineering rules live in [AGENTS.md](AGENTS.md); read it before contributing.

## Layout

| Path | What it is |
| --- | --- |
| `packages/domain` (`@reco/domain`) | Pure domain core: state machines, the `Marketplace` workflow, recommendation engine, feedback loop and simulator. No runtime dependencies, imports nothing outside itself. See [its README](packages/domain/README.md). |
| `packages/db` (`@reco/db`) | Postgres access: Drizzle schema, SQL migrations (`packages/db/migrations`), the connection pool, the money lint and the integration-test harness. |
| `apps/api` | HTTP API (placeholder; Fastify arrives in RECO-M0-04). |
| `apps/worker` | Background worker (placeholder; pg-boss and the outbox arrive in RECO-M0-08). |
| `apps/web` | Next.js business dashboard (`/`) and ops console (`/ops`). |
| `apps/mobile` | Expo technician app. |

`@reco/domain` ships TypeScript source. Node runs it directly (type stripping), Next compiles it through `transpilePackages`, and Expo's Metro bundles it like app code. Entry points: `@reco/domain` (machines, lifecycles, `Marketplace`), `@reco/domain/engine`, `@reco/domain/feedback`, `@reco/domain/sim`.

## Prerequisites

- **Node 22.18 or newer.** This is pinned once, in the root `package.json` `engines` field, and `.npmrc` makes pnpm refuse an older Node.
- **pnpm 10** (`corepack enable` picks up the version in `packageManager`).
- For the technician app: the Expo Go app on a phone, or an Android emulator / iOS simulator.

```sh
pnpm install
```

## Checks

```sh
pnpm test        # 74 domain tests + repo boundary tests
pnpm typecheck   # every workspace
pnpm lint        # keeps packages/domain pure and bans .only/.skip/.todo in tests
pnpm test:integration   # needs DATABASE_URL pointing at Postgres 16 + PostGIS
```

## Database

Local Postgres 16 + PostGIS runs in Docker (the same image CI uses):

```sh
docker compose up -d          # start Postgres (data survives restarts; `docker compose down -v` wipes it)
cp .env.example .env          # DATABASE_URL and pool settings for local work
pnpm db:migrate               # apply every pending migration
DATABASE_URL=postgres://reco:reco_local_only@localhost:5432/reco pnpm test:integration
```

- **Changing the schema:** edit `packages/db/src/schema`, run `pnpm db:generate`, commit the new SQL file in `packages/db/migrations`. For SQL Drizzle can't express, `pnpm --filter @reco/db exec drizzle-kit generate --custom --name=<what>` makes an empty migration to fill in.
- **Forward-only:** never edit, delete or reorder a migration that has been merged; `db:migrate` refuses to run if you do. Fix mistakes with a new migration. All pending migrations apply in one transaction, so a failure leaves the database as it was.
- **Money:** declare money with `moneyColumns('amount')` (`amount_minor bigint` + `amount_currency char(3)`). `pnpm lint` fails on money stored as a float, decimal or `money` type.
- **Integration tests** call `createTestDatabase()` from `@reco/db/testing`: each gets its own freshly migrated database (copied from a template, so it's fast) and deletes it with `drop()`. Tests never share rows and can run in parallel.

## Continuous integration

Every PR and every push to `main` runs four GitHub Actions jobs (`.github/workflows/ci.yml`): **Lint**, **Typecheck**, **Unit tests** and **Integration tests** (against a throwaway Postgres 16 + PostGIS). CI uses the Node floor from `engines` (22.18.0) and the pnpm version from `packageManager`. `main` is protected: a PR can merge only when all four are green.

## Running each app locally

| App | Command | Then |
| --- | --- | --- |
| Business dashboard and ops console | `pnpm --filter @reco/web dev` | Open http://localhost:3001 (dashboard), http://localhost:3001/login and http://localhost:3001/ops. `/api/*` is forwarded to the API. |
| Technician app | `pnpm --filter @reco/mobile start` | Scan the QR code with Expo Go, or press `a` (Android) / `i` (iOS). On a real phone set `EXPO_PUBLIC_API_URL` to your computer's LAN address. |
| API | `pnpm --filter @reco/api start` | Serves http://localhost:3000 (`/healthz`, `/readyz`, `/openapi.json`, `/auth/*`). Reads `.env`. |
| Worker | `pnpm --filter @reco/worker start` | Prints one JSON log line and exits (placeholder). |
| Domain examples | `cd packages/domain && node examples/itel.ts` | Runs the engine on the Itel solar job. |

## Signing in locally

There is no sign-up yet, so add yourself as a user, then ask for a code. In development the code is
printed in the API's terminal as `[dev otp] ...` instead of being emailed or texted.

```sh
psql "$DATABASE_URL" -c "insert into users (role, email) values ('business', 'you@example.com')"
psql "$DATABASE_URL" -c "insert into users (role, phone) values ('technician', '+2348031234567')"
```

Rules: codes are 6 digits, last 10 minutes from the first request, and allow 5 tries. Asking for a
new code inside those 10 minutes replaces the code but keeps the clock and the tries used.
