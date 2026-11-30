# Train 3: combined-head record

Status: frozen for one pull request and one CI run. Lead: session A. Written 2026-11-30.

Base: `main` at `4d1b50ee` (trains 1 and 2 and their reconciliations, merged in after the gate; the merge was clean). Head gated: `1219a31c`. Preconditions met: train 2 is deployed in Development and Staging at `4d1b50ee` (every code service `SUCCESS` at that commit; smoke 50 of 50 in each), so claim withdrawal Part A's worker is live before Part B deploys (`docs/runbooks/claim-withdrawal.md`).

## Contents (merge order)

| Branch | Head | What |
| --- | --- | --- |
| `fix/tech-own-load-after-renewal` (contains `fix/auth-client-renewal-subject` `f641038a`) | `432d7111` | `packages/auth-client`: a renewal, restore or sign-in that changes the person, or cannot name the same person, runs the sign-out cleanups, remounts, and does not resend; a call is tied to the sign-in generation it was sent under. Technician tests and closure of the own-load exposure (FIX-TECH-OWNER-BIND-3) |
| `req/FIX-RISK-009-claim-withdrawal-b` | `bf1ddfd8` | Claim withdrawal Part B: `WithdrawClaim`, one staff route, migration 0099 |
| `req/FIX-HO-014-client-controls` | `5db131a8` | FIX-HO-014 client controls H-6 (sign-off) and H-8 (report a problem), with the `can_report_problem` read |
| `fix/command-retry-person-bound` | `76e54425` | G-CMD-RETRY-PERSON-1: `SessionController.bind()` and `runCommand`'s `stillCurrent`; homeowner, contractor and operations bind once per mounted screen or user action |
| `fix/tech-cmd-retry-person` | `8ca6905f` | G-CMD-RETRY-PERSON-1, technician half: one bound runner; the offline replayer and the invitation page no longer send or write back for another person |
| `test/tech-015-reload-wait` | `e3e1f674` | The technician update test waits for the reload by a page marker and names the page state on failure (G-TECH-015-FLAKE-1) |
| `docs/tech-wave5-round31` | `1b99a513` | Criteria state of FIX-TECH-016, 017, 018 under founder round 31 and the lead's rulings on G-TECH-016-1 and 2 |
| `req/FIX-OPSW-007-credential-workbench` | `b011da7e` | FIX-OPSW-007 Part 1: credential review workbench in the Operations app (no server change) |
| `req/FIX-OPS-002-queue-case-commands` | `7c73fd1c` | FIX-OPS-002 Part 1: Operations case and queue commands and reads; 11 staff routes; migrations 0100 and 0101 |
| `docs/founder-round-32` | `f3c0c01e` | Founder round 32 record |
| `fix/ops-manifest-queries` | `3792a295` | Operations specification amendment wording (a scripts test read it as a query name) |
| `req/FIX-OPSW-entry-credential-only` | `34b2399f` | The Operations app admits on `diagnostic.review.read` or `credential.review.read`, each surface gated by its own key (founder round 32) |
| `req/FIX-OPS-003-manual-actions` | `a0e1b25b` | FIX-OPS-003: case and manual-action state machines and separation of duties (domain rules; one new refusal `OPERATIONS_CASE_NOT_TAKEN`) |
| `ci/e2e-failure-artifacts` | `0e6228e9` | A failed browser job uploads its Playwright traces for 7 days (founder round 32); `scripts/check-ci-workflow.mjs` allows exactly that step and now fails closed on step forms it cannot read |

Migrations 0099 to 0101. System-actor registry unchanged at version 33.

**Not on this train:** FIX-ID-009 (pull request #506, owner-merged; migrations 0102 and 0103) lands on `main` after this train and before train 4. Train 4 so far: FIX-OPSW-006 Part 1, FIX-OPS-004 Part A1, FIX-TECH-019 Part 2.

## Statuses expected at reconciliation

- FIX-TECH-016, FIX-TECH-017, FIX-TECH-018: DONE with the deferrals named (founder round 32).
- FIX-OPS-003: decided from its requirement file.
- FIX-HO-014 (Part 4 waits on OD-ENG-001-01), FIX-OPS-002 (Part 2), FIX-OPSW-007 (Parts 2 and 3), FIX-TECH-019 (Part 2): stay IN PROGRESS.
- FIX-HOME-008: to be checked (session B reads it as complete since train 2).

## Local gate (head `1219a31c`)

| Step | Result |
| --- | --- |
| `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `build`, `bundles:check`, `contracts:validate`, `test:contract`, `events:validate`, `db:validate`, planning-docs check | pass |
| `node --test scripts/*.test.mjs` | pass (264) |
| `pnpm test --continue` | 92 of 93 tasks; one time-out under load (below) |
| `pnpm test:integration --concurrency=2` | 65 of 65 tasks, 36 min 40 s |
| `pnpm test:integration:recovery` | pass |
| `pnpm test:e2e` (one run) | e2e-tests 838 passed, management-web 28, operations-web 78; 50 of 50 tasks |

The unit time-out: `domains/marketplace-fulfillment` `visit-allowance.test.ts` "for every generated state, allowed(action) is exactly ..." (6673 ms beside the full run; the package alone, uncached, 345 of 345). It is the third train on which this property test timed out under load and passed alone; no timeout was changed here.

Earlier on this base (head `8843a1fc`, before the Operations lanes and the CI change were stacked) the same full gate was clean, and the sign-in and retry lanes each had a whole browser run of their own.

Not run locally: the PostgreSQL 18 integration pass. The upload step of `ci.yml` cannot be exercised locally; its first real run is the next failed browser job.

## After the merge

Main's CI is left to finish on the train's merge commit before the reconciliation merges: a cancelled run makes Railway skip the deployment of every service (found after train 2). Then: confirm a `SUCCESS` deployment at the merge commit for the API and worker in both environments, smoke, reconcile.
