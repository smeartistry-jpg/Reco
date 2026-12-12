<!-- One Linear issue = one PR, ideally under 400 changed lines. Title: [RECO-XX] Short description -->

Linear issue: RECO-

## Changes Made

-

## State Transitions/Edge Cases Handled

<!-- Which machines and transitions this touches, which guards can fail (422), which transitions are illegal (409), and which races or retries you handled. Write "None" and why if this PR has no state changes. -->

-

## Tests Added

<!-- Name each test by the invariant it protects. Integration tests run against a real Postgres. -->

-

## Checklist

- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:integration` pass locally
- [ ] No `.only`, `.skip` or `.todo` left in tests
- [ ] No secrets, OTP codes, phone numbers, emails, bank details or end-customer names in logs
- [ ] Money is integer minor units (kobo) plus a currency code
