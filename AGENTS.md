# AGENTS.md: Reco engineering rules

Every agent and human contributor follows these rules. If an issue conflicts with them, stop and ask.

## Core philosophy
- Build in **thin vertical slices** (DB schema, domain logic, API, UI, tests) per Linear issue. Never build horizontal layers in isolation. "UI: none" is allowed for webhooks and workers; skipping DB changes or tests is not.
- Domain rules, state machines and matching logic live in `packages/domain`. It imports nothing from `apps/*`, the database or HTTP, and has zero runtime dependencies.
- Use Reco's vocabulary: Job, Quote, Assignment, Transaction, Payout, Dispute, Technician, Business, Site.
- Apps: `apps/api` (Fastify), `apps/worker` (pg-boss), `apps/web` (Next.js business dashboard and ops console), `apps/mobile` (Expo technician app). Clients never hold business rules; the API is the source of truth.

## Marketplace and financial guardrails
- **State machines:** every stateful entity (Job, Assignment, Transaction, Payout, Dispute, Technician, Quote, Incident) changes status only through its machine in `packages/domain`. Never set a status column with a plain UPDATE. Illegal transitions return 409; failed guards return 422 listing the failed rules.
- **Atomic operations:** each cross-entity `Marketplace` operation runs in one database transaction, and writes its `entity_transitions` rows and any `outbox` rows in that same transaction.
- **Idempotency:** every mutation involving payments, offers, bookings or external webhooks requires an `Idempotency-Key`. A replay returns the first response; the same key with a different body returns 422.
- **Ledger integrity:** money lives in an append-only double-entry ledger (`journal_entries`, `journal_lines`). Every entry sums to zero, enforced by the database. Balances are computed from lines, never stored as editable numbers. Corrections are reversing entries.
- **Money format:** integer minor units (kobo) plus a currency code. No floats anywhere money is stored or computed.
- **Concurrency:** use `SELECT ... FOR UPDATE` where a race costs money or double-books: escrow, payouts, offers, availability slots, job status during matching. Use a `version` column check on every other update. Back critical rules with database constraints (unique indexes, exclusion constraints) as well as code.
- **Webhooks:** verify the signature, store the event in `webhook_inbox` unique by provider event ID, return 200 fast, process on the queue. Re-verify amounts and references with the provider API before acting. Ignore (and log) events that would move a state backwards.
- **Provider calls:** go through the `PaymentProvider` port. Retries reuse the same provider reference, so a retry can never create a second charge, transfer or refund.
- **Timers:** every timed rule (offer expiry, bid close, 72-hour release, payment cutoff, job expiry) is a scheduled worker job, and running it twice has the same effect as once.

## Security, testing and observability
- Every endpoint declares an authorization policy; a route without one fails at startup. Check ownership against the database row. Cross-tenant reads return 404.
- Every PR includes unit tests for domain and decision rules, and integration tests against a real Postgres for state transitions, failure paths, races named in the issue, and unauthorised access. Test names state the invariant they protect.
- Structured JSON logs with `requestId`, `userId` and entity IDs. Never log secrets, OTP codes, phone numbers, emails, bank details or end-customer names.
- The technician app keeps tokens only in the device's secure storage. Push notifications carry no PII or amounts, and the app reloads state from the API rather than trusting a push.
- Ops actions require a reason and write an `audit_log` row in the same transaction.

## GitHub and Linear workflow
- Branch naming: `feat/RECO-<issue-number>-short-description` or `fix/RECO-<issue-number>-short-description`.
- One Linear issue = one PR, ideally under 400 changed lines.
- Before writing code, state the schema changes, state transitions and edge cases you will handle.
- Run lint, typecheck and the full test suite before opening the PR.
- Every PR description has: Changes Made, State Transitions/Edge Cases Handled, Tests Added.
