# FIX-PROD-005 Privacy export and deletion drill: plan (Part 1)

Requirement: `docs/requirements/wave-11/FIX-PROD-005.md` (Wave 11, P0, tier HIGH: personal data and destructive operations). Part 1 runs on a developer's machine and in CI only. It touches no hosted environment, no provider and no real person.

## 1. What exists and what is missing

- The export, the ADR-0017 deletion protocol, the hold and each domain's erasure are built and tested one by one (`apps/worker/src/privacy-export`, `identity-deletion`, `deletion-protocol`, `waitlist-deletion` integration tests; the domains' own suites).
- Nothing takes one person through all of it and then looks everywhere for what is left. G-SVC-DEL-2 asks this requirement to assert completeness: every place that holds the person's data either erased it or is named as still holding it.

## 2. The drill

`apps/worker/src/privacy-drill.integration.test.ts`, a worker integration suite, so CI runs it on every pull request against a real PostgreSQL and a real Redis. Every clock is the test's own.

1. **Plant.** One synthetic homeowner (who is also a technician, so that Supply is covered) gets one row in every table that can name a person. The rows are generated from the database's own catalogue (section 3).
2. **Export.** The person asks for a copy through `RequestDataExport`; Home Intelligence, Diagnosis and Engagement write their sections and Identity builds the bundle. The bundle holds the person's data and nothing of a second person. After seven days it expires and its files go.
3. **Close and wait.** The person closes the account; the deletion becomes due after the decided 14 days.
4. **Hold.** A legal hold on the person vetoes the deletion everywhere; every planted row and file is still there. The hold is released and the run starts again.
5. **Erase.** After the 24-hour window every participant's own pass runs.
6. **Search** every table, every Redis key and every stored file.
7. **Expire.** The retention operations run 31 days later and the search runs again, for what a decision keeps for 30 days only.

Events travel through the real outbox, the real BullMQ publisher and the worker's own consumer router.

## 3. The search

- **What it looks for** (each kind reported separately): the internal account id; the sign-in subject, e-mail address and phone number; the street address; free text. Each is a random value made for the run. Each is also looked for in hexadecimal and Base64, and e-mail, phone and subject by their SHA-256.
- **Where in PostgreSQL:** every base table of every schema that the database reports, each row read whole as text. The list comes from the database, never from the repository.
- **Where in Redis:** every key and value of the run's logical database, of every Redis type; an unknown type fails.
- **Where in storage:** every key and every byte the in-memory bucket holds.
- **What it reports:** table, kind and count. Never a value.

**It must be able to fail.** Before the erasure the same search must find the person in every table where a row was planted. After it, a leftover is planted on purpose in a table that was clean, in Redis and in storage; the search must report exactly those.

**New tables.** Every table needs a line in the register (section 4). A table without one fails, and so does a line without a table. The rows are generated: every column whose name says it holds a person's id gets the person's id and every text column the database does not restrict gets the marker, unless the register says why not. So a new column on an old table is planted, found and reported without anyone remembering it.

## 4. The register

`apps/worker/src/test-support/privacy-drill-register.ts` names each table once:

| Answer | Meaning | What the drill demands |
|---|---|---|
| `erased` | the run removes the person | planted, found before, nothing after |
| `expires` | a decision keeps it for a short time | found after the erasure, gone after the expiry |
| `kept` | a decision allows keeping it | exactly the listed kinds, with the decision |
| `blocking` | nobody has decided | exactly the listed kinds, with the open question |
| `no person` | it cannot hold the person | never contains anything |

The kinds found must equal the kinds listed, both ways: a new leftover fails, and so does a listed one that is gone. A deferred retention class is **not** a decision that allows keeping: it is listed as blocking under its open question. No period or legal rule is set here.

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
