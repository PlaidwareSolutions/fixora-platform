# Train 2: combined-head record

Status: frozen for one pull request and one CI run, to open after train 1 (`train/2026-12-01`) has merged, been reconciled and been smoked. Lead: session A. Written 2026-11-29 (CI off: the GitHub Actions budget reset is 2026-12-01 00:00 UTC).

Base: the train 1 head `47a323b3`. Head gated: `24f48f5b` (this record is the only later commit). 248 files changed against the train 1 head.

## Contents (merge order)

| Branch | Head | What |
| --- | --- | --- |
| `docs/founder-round-31` | `ae079ac2` | Founder round 31 record (eight answers) |
| `req/FIX-HO-014-part3-problem` | `33db3de1` | FIX-HO-014 Parts 2 and 3; migrations 0096 to 0098 |
| `req/FIX-SVC-008-technician-equipment-categories` | `b5091579` | Equipment id and category key for technicians (round 31) |
| `req/FIX-TECH-019-a11y-observability` | `238f5c26` | FIX-TECH-019 |
| `req/G-SVC-DEL-1-held-report` | `f308b16e` | Service Execution held report (actor 28) |
| `req/OD-SUP-007-01-reviewer-typed-detail` | `3ac873ba` | Reviewer read shows typed licence and policy detail |
| `req/FIX-OPS-001-erasure-report` | `1c063306` | Operations held report (actor 29) |
| `docs/g-del-gaps` | `c13210d3` | G-COM-DEL-1, G-FUL-DEL-1, G-SUP-DEL-1, G-ECO-DEL-1 registered |
| `req/FIX-SVC-008-part-b-fitted-to` | `be242636` | FIX-SVC-008 Part B (technician app) |
| `req/FIX-RISK-009-claim-withdrawal` | `6ca7923e` | Claim withdrawal Part A: `CLAIM_CLOSED` v2, Commerce reads versions 1 and 2 |
| `req/FIX-OPS-001-erasure-report-tests` | `08ae07ac` | Operations held report tests |
| `req/G-DEL-held-reports-fulfillment-supply` | `ceccdc6b` | Supply (actor 30) and Fulfillment (actor 31) held reports; deferred retention classes for 21 Supply and 11 Fulfillment tables; `table-coverage.contract.test.ts`; G-DIAG-RET-1, G-HOME-RET-1, G-ID-RET-1, G-RISK-RET-1 registered |
| `req/G-COM-DEL-1-held-report` | `1cbbfe5d` | Commerce held report (actor 32) |
| `req/FIX-ECO-001-erasure-report` | `94248c67` | Ecosystem held report (actor 33) |
| `docs/wave11-homendly-note` | `18b78a38` | One paragraph in the Wave 11 register |
| `req/FUL-audit-registry` | `381c814c` | Fulfillment staff-run audit writes pass the injected actor registry |
| `fix/tech-owner-bind-2-renewal` | `302bf04c` | G-OWNER-BIND-2: the four job-intent screens send a stored key only through the owner gate |

System-actor registry version 33, entries 28 to 33 in `since` order. Migrations 0096 to 0098. Pin lists against the train 1 head: routes +3, staff routes +1, permission keys +2; nothing removed.

Authority for the held reports of Supply, Fulfillment, Commerce and Ecosystem: the lead's extension of the founder round 31 pattern (report as held now, erase after counsel), 2026-11-29. It is not an owner decision; the owner has been asked and has not answered. All six erasure halves stay open and block real customers.

**Not on this train:** claim withdrawal Part B (`req/FIX-RISK-009-claim-withdrawal-b`, migration 0099) waits for train 3: it must not deploy before Part A's worker is live in each environment (`docs/runbooks/claim-withdrawal.md`). The auth-client renewal change (`fix/auth-client-renewal-subject`) is also train 3.

## Stacking conflicts and their resolution

- `contracts/schemas/system-actors.json`, `platform/events/src/actors.ts`: every lane added the next entry; all kept, in `since` order, version 33.
- `docs/runbooks/account-erasure.md`: every domain's paragraph kept; the expected-reporters line and the monitoring line name all six.
- `platform/retention/src/erasure-coverage.contract.test.ts`: all six are `held-report`; no domain is exempt, so the unused `GAP` helper was removed (the `exempt` role stays in the type).
- `apps/worker/src/bootstrap.integration.test.ts`: both consumer names kept.

## Local gate

Static, unit and integration ran on `d662a0c1`; the two merges after it (`381c814c`, `302bf04c`) touch only `domains/marketplace-fulfillment`, `apps/technician` and `tests/e2e`, which were re-run on `24f48f5b` together with the whole browser suite.

| Step | Head | Result |
| --- | --- | --- |
| `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `build`, `bundles:check`, `contracts:validate`, `test:contract`, `events:validate`, `db:validate`, planning-docs check | `d662a0c1` | pass |
| `node --test scripts/*.test.mjs` | `d662a0c1`, `24f48f5b` | pass (240) |
| `pnpm test --continue` | `d662a0c1` | 91 of 93 tasks; two time-outs under load (below) |
| `pnpm test:integration --concurrency=2` | `d662a0c1` | 65 of 65 tasks, 27 min 29 s |
| `pnpm test:integration:recovery` | `d662a0c1` | pass |
| unit, lint, typecheck: Fulfillment, Operations, technician | `24f48f5b` | pass |
| `format:check`, `test:architecture` (42 tasks) | `24f48f5b` | pass |
| Fulfillment integration | `24f48f5b` | pass (19 tasks) |
| `pnpm test:e2e` (one run) | `24f48f5b` | e2e-tests 805 passed, management-web 28, operations-web 60; 50 of 50 tasks, 19 min 40 s |

The two unit time-outs beside the full run, each passing when its package ran alone, no timeout changed:

- `domains/marketplace-fulfillment` `visit-allowance.test.ts` "for every generated state, allowed(action) is exactly ..." (8130 ms; the same test timed out under load on train 1).
- `domains/operations` `public.contract.test.ts` "the application entry exports the worker composition and the report names, nothing else" (5011 ms); alone, uncached, 71 of 71.

Not run locally: the PostgreSQL 18 integration pass and `pnpm e2e:install`.

## After the merge

One reconciliation by session A. FIX-TECH-019 completes; whether FIX-HO-014 and FIX-SVC-008 complete is decided there from their requirement files. Smoke both environments; then check each environment's deployed worker commit contains Part A before train 3 is opened.
