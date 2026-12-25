# FIX-PROD-005 Privacy export and deletion drill: plan (Part 1)

Requirement: `docs/requirements/wave-11/FIX-PROD-005.md` (Wave 11, P0, tier HIGH: personal data and destructive operations). Part 1 runs on a developer's machine and in CI only. It touches no hosted environment, no provider and no real person.

## 1. What exists and what is missing

- The export, the ADR-0017 deletion protocol, the hold and each domain's erasure are built and tested one by one (`apps/worker/src/privacy-export`, `identity-deletion`, `deletion-protocol`, `waitlist-deletion` integration tests; the domains' own suites).
- Nothing takes one person through all of it and then looks everywhere for what is left. G-SVC-DEL-2 asks this requirement to assert completeness: every place that holds the person's data either erased it or is named as still holding it.

## 2. The drill

`apps/worker/src/privacy-drill.integration.test.ts`, a worker integration suite, so CI runs it on every pull request against a real PostgreSQL and a real Redis. Every clock is the test's own, and its days lie in the past: the database checks an erasure's window with its own clock, so an erasure dated in the future is refused there.

1. **Plant.** One synthetic homeowner (who is also a technician, so that Supply is covered) gets one row in every table that can name a person. The rows are generated from the database's own catalogue (section 3).
2. **Export.** The person asks for a copy through `RequestDataExport`; Home Intelligence, Diagnosis and Engagement write their sections and Identity builds the bundle. The bundle holds the person's data and nothing of a second person. After seven days it expires and its files go.
3. **Close and wait.** The person closes the account; the deletion becomes due after the decided 14 days.
4. **Hold.** A legal hold on the person vetoes the deletion everywhere; every planted row and file is still there. The hold is released and the run starts again.
5. **Erase.** After the 24-hour window every participant's own pass runs.
6. **Search** every table, every Redis key and every stored file.
7. **Expire.** Every active retention operation runs as of 400 days later and the search runs again, for what a decision keeps for 30 days or one year only.

Events travel through the real outbox, the real BullMQ publisher and the worker's own consumer router.

## 3. The search

- **What it looks for** (each kind reported separately): the internal account id; the sign-in subject, e-mail address and phone number; the street address; free text. Each is a random value made for the run. Each is also looked for in hexadecimal and Base64, and e-mail, phone and subject by their SHA-256.
- **Where in PostgreSQL:** every base table of every schema that the database reports, each row read whole as text. The list comes from the database, never from the repository.
- **Where in Redis:** every key and value of the run's logical database, of every Redis type; an unknown type fails.
- **Where in storage:** every key and every byte the in-memory bucket holds.
- **What it reports:** table, kind and count. Never a value.

**It must be able to fail.** Before the erasure the same search must find the person in every table where a row was planted. After it, a leftover is planted on purpose in a table that was clean, in Redis and in storage; the search must report exactly those.

**New tables.** Every table needs a line in the register (section 4). A table without one fails, and so does a line without a table. The rows are generated: every column whose name says it holds a person's id gets the person's id, and every text column that could hold a sentence or an e-mail address gets one, unless the register says why not. So a new column on an old table is planted, found and reported without anyone remembering it.

## 4. The register

`apps/worker/src/test-support/privacy-drill-register.ts` names each table once:

| Answer | Meaning | What the drill demands |
|---|---|---|
| `erased` | the run removes the person | planted, found before, nothing after |
| `expires` | a decision keeps it for a short time | found after the erasure, gone after the expiry |
| `kept` | a decision allows keeping it | exactly the listed kinds, with the decision |
| `open` | no period or rule is decided: this blocks real customers | exactly the listed kinds, with the open question |
| `no person` | it cannot hold the person | never contains anything |

The kinds found must equal the kinds listed, both ways: a new leftover fails, and so does a listed one that is gone. A deferred retention class is **not** a decision that allows keeping: it is listed as open under its question. No period or legal rule is set here.

## 5. Decisions

| # | Decision | Why |
|---|---|---|
| D-1 | The test composes the Trust & Risk half itself | No deployable composes it (`domains/trust-risk/src/contracts/application.ts`). Switching it on is the owner's step in the runbook, not this change |
| D-2 | Rows are planted with triggers and foreign keys off for that one transaction, as the test's superuser | Reaching about 200 tables through commands is not practical. CHECK, NOT NULL and unique rules stay on. The erasure itself runs with every guard on |
| D-3 | References between planted rows follow the real foreign keys | An erasure that deletes through a join has to find its rows |
| D-4 | A staff member's own ids are out of the drill, column by column, with the reason | The drill is about a homeowner and technician. Erasing a staff account is not asked for here |
| D-5 | The hold on a related work order (step 4, second half) is recorded as blocking, and the drill shows what happens today | OD-ENG-004-02 is open |

## 6. Also in this change

Two comments said the hold check is not used in production and that the worker wires an "unresolved" port. FIX-ID-006 Part B replaced that: the check is Trust & Risk's own consumer and the port is accepted and ignored. Comments only: `apps/worker/src/retention-holds.ts`, `domains/customer-identity/src/application/ports/retention-holds.ts`.

## 7. Not in Part 1

Stytch, the AI, e-mail and payment providers; logs and the observability sink; backups and what a restore brings back (OD-DATA-006-05); what counsel accepts as proof (OD-W11-14); the run on Staging. All four acceptance boxes stay open and the requirement stays IN PROGRESS.

## 8. Verification

The drill; hand breaks (an erasure statement removed, a register line removed or added, a new table, a new column, a search that skips a schema); the worker's integration suites; `pnpm exec turbo run test`; typecheck, lint, format, architecture and progress checks.

## 9. Rollback

Test code, two comments and documents. Reverting the pull request restores the previous state; no migration, contract, configuration or running behaviour changes.

## 10. What the drill found (synthetic data, this repository's code, no hosted environment)

The run works end to end: the export arrives and expires, a hold stops everything, and after its release every participant erases. Of 239 tables, 146 cannot hold the person and 93 can. **25 of the 93 are clean after the erasure and 68 still hold something.** The account id is anonymous by then, and a table counts as holding free text when it can hold a person's words, not because a real one was seen.

| What is left | Where | Why it may stay |
|---|---|---|
| The payment, the claims, the facts about the home and serial numbers | `commerce.payments`, `risk.claim*`, `home.facts`, `home.equipment_identifiers` | Decided: FD-14 statement 2 |
| The audit record | `platform.audit_events` | Decided: FD-14 statement 3 |
| The anonymous account row | `identity.users` | Decided: ADR-0011 |
| Sent events; solved failures | `platform.outbox_events`; `platform.job_failures` | Decided: FD-14 statement 8, 30 days and one year; gone when the retention run is made |
| **The street address of the home** | `home.property_addresses` | **Open:** G-HOME-RET-1 |
| What the person typed about warranties and maintenance | `home.warranties`, `home.maintenance_records` | Open: G-HOME-009-3 (they stay with the home; what happens to the typed text is not decided) |
| Who said a fact about the home | `home.fact_provenance`, `home.fact_disputes` | Open: G-HOME-RET-1 |
| Consents, terms, memberships, invitations, access and roles, and the records of the request itself | 12 `identity` tables | Open: G-ID-RET-1 |
| Estimate and scope text, the media-use block | 3 `diagnosis` tables | Open: G-DIAG-RET-1 |
| Work order text, evidence photos and signatures | 10 `service` tables and the files | Open: OD-W5-11 (kept until counsel names a period) |
| Requests and reschedules | 2 `fulfillment` tables | Open: OD-FUL-RET-01 |
| Notes and manual actions | 2 `operations` tables | Open: OD-W8-12 (kept until counsel names a period) |
| Technician and company records, credential documents | 6 `supply` tables and the files | Open: OD-SUP-RET-01, OD-W3-09 |
| The link to the payment provider's customer | 2 `commerce` tables | Open: OD-W6-14 |
| Home history, "do not contact" entries, erasure records | `home`, `engagement` | Open: OD-W7-14 |
| Erasure records of marketing and analytics | `growth`, `intelligence` | Open: OD-W9-21 |
| Incidents, complaints, holds and other risk records | 7 `risk` tables | Open: OD-RISK-007-01, OD-RISK-008-03, G-RISK-RET-1 |
| Finished queue jobs with the account id | Redis | At most 30 days: **G-PROD-005-1 (new)**, the recommended option, taken under the part-owner's standing instruction of 2026-12-24 |

**Three things matter most:**

1. **The anonymous id still leads to the address.** The access grant names the account and the home, and the home names its street. The drill follows that path after the erasure and finds the address.
2. **A hold on the person's work order does not stop the erasure** (OD-ENG-004-02). The drill records this as today's behaviour, not as approved.
3. **Nothing erases by itself.** No deployable composes the Trust & Risk half, and no pass is scheduled; both are the owner's "Switching it on" steps in `docs/runbooks/account-erasure.md`.

**What the export holds:** sections from Identity, Home Intelligence, Diagnosis and Engagement only. Whether that is complete against FD-14 is acceptance box 1 and is not claimed here.
