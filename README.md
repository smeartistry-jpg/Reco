# Reco

Reco is a B2B technician marketplace: businesses post Jobs, the engine recommends Technicians, and payments move through escrow, milestone Payouts and Disputes. Engineering rules live in [AGENTS.md](AGENTS.md); read it before contributing.

## Layout

| Path | What it is |
| --- | --- |
| `packages/domain` (`@reco/domain`) | Pure domain core: state machines, the `Marketplace` workflow, recommendation engine, feedback loop and simulator. No runtime dependencies, imports nothing outside itself. See [its README](packages/domain/README.md). |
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

For integration tests locally (RECO-M0-03 replaces this with docker compose):

```sh
docker run -d --name reco-pg -p 5432:5432 -e POSTGRES_USER=reco -e POSTGRES_PASSWORD=reco_ci_only -e POSTGRES_DB=reco_test postgis/postgis:16-3.7
DATABASE_URL=postgres://reco:reco_ci_only@localhost:5432/reco_test pnpm test:integration
```

## Continuous integration

Every PR and every push to `main` runs four GitHub Actions jobs (`.github/workflows/ci.yml`): **Lint**, **Typecheck**, **Unit tests** and **Integration tests** (against a throwaway Postgres 16 + PostGIS). CI uses the Node floor from `engines` (22.18.0) and the pnpm version from `packageManager`. `main` is protected: a PR can merge only when all four are green.

## Running each app locally

| App | Command | Then |
| --- | --- | --- |
| Business dashboard and ops console | `pnpm --filter @reco/web dev` | Open http://localhost:3000 (dashboard) and http://localhost:3000/ops (ops console). |
| Technician app | `pnpm --filter @reco/mobile start` | Scan the QR code with Expo Go, or press `a` (Android) / `i` (iOS). |
| API | `pnpm --filter @reco/api start` | Prints one JSON log line and exits (placeholder). |
| Worker | `pnpm --filter @reco/worker start` | Prints one JSON log line and exits (placeholder). |
| Domain examples | `cd packages/domain && node examples/itel.ts` | Runs the engine on the Itel solar job. |
