# G-SUP-DEL-1 plan: the Marketplace Supply held report in the ADR-0017 account-deletion run

Status: Phase 1 plan, 2026-11-29. The first pass stopped before implementation because the retention registry gave one `supply` table of twenty-two a class (section 1, a finding of its own). The lead's rulings (session A, 2026-11-29) are in section 2: the registry is completed first, in its own commit, and the held report is built on top in later commits; one HIGH review covers both.

Scope asked: the reporting half of G-SUP-DEL-1 on the shape of `docs/implementation/G-SVC-DEL-1-plan.md` section 2, as built for Service Execution (G-SVC-DEL-1) and Operations (G-OPS-001-1). The erasure half stays open and blocks real customers.

Sources read: `docs/implementation/G-SVC-DEL-1-plan.md` (sections 2 and 7); `domains/operations/src/application/commands/erasure-held-report.ts` and `domains/operations/src/contracts/application.ts`; `platform/retention/src/registry.ts`; `platform/retention/src/erasure-coverage.contract.test.ts`; `docs/execution/wave-5/founder-decisions-needed.md` G-SUP-DEL-1; `docs/execution/wave-3/founder-decisions-needed.md` OD-W3-09; `docs/implementation/FIX-SUP-001-plan.md` D-7 and D-17; the `supply` migrations under `platform/database/migrations/`.

## 1. Finding: the registry covers one `supply` table of twenty-two

The `supply` schema has 22 tables (migrations 0029, 0031, 0033 and 0038). `RETENTION_CLASSES` holds exactly one class owned by `@fixora/domain-marketplace-supply`: `supply-aggregate-operation` on `supply.aggregate_operations` (active, the FD-14 statement 8 window, FIX-SUP-004 D-12).

| Table | Migration | Registry class |
| --- | --- | --- |
| `supply.aggregate_operations` | 0029 | `supply-aggregate-operation` (active) |
| `supply.trades` | 0029 | none |
| `supply.skills` | 0029 | none |
| `supply.contractors` | 0029 | none |
| `supply.technicians` | 0029 | none |
| `supply.service_profiles` | 0029 | none |
| `supply.technician_skills` | 0029 | none |
| `supply.equipment_expertise` | 0029 | none |
| `supply.job_preferences` | 0029 | none |
| `supply.minimum_tickets` | 0029 | none |
| `supply.availability` | 0029 | none |
| `supply.background_checks` | 0029 | none |
| `supply.training_records` | 0029 | none |
| `supply.service_zones` | 0029 | none |
| `supply.credentials` | 0029 | none |
| `supply.licenses` | 0029 | none |
| `supply.insurance_policies` | 0029 | none |
| `supply.evidence_objects` | 0029 | none |
| `supply.manual_confirmations` | 0031 | none |
| `supply.eligibility_recalculation_requests` | 0033 | none |
| `supply.eligibility_decisions` | 0033 | none |
| `supply.contractor_agreement_acceptances` | 0038 | none |

Twenty-one tables have no class. The only retention statement for them is OD-W3-09 (keep everything until decided), adopted as the column value `SUPPLY_RETENTION_UNDECIDED` on `supply.evidence_objects.retention_policy` only; it is not a registry class and names no blocker the report could copy. Unlike Service Execution and Operations, no schema test ties the `supply` tables to the registry.

Consequence for the shared shape: the report lists tables "from the retention registry by owner" and must equal the schema. Built now, it would either name one table (a report that is silent on technician, credential, background-check and evidence records, which is the gap itself) or need a hand-written list or invented class values, which the shape and the task forbid.

## 2. Rulings (lead, session A, 2026-11-29) and commit 1: the registry completed

Finding, recorded with the date found (2026-11-29): 21 Supply tables shipped since Wave 3 (migrations 0029, 0031, 0033 and 0038) with no retention class.

Rulings: register every uncovered table first under a deferred class owned by `@fixora/domain-marketplace-supply`, with a reason and a `blockedBy`, no period named and nothing invented, on the `serviceRecord` and `commerceRecord` pattern; cite OD-W3-09 where it truly covers the records and register a new open decision OD-SUP-RET-01 for the rest; state exactly what the schema does; add a per-domain test that every `supply` table has a registry class; actor version 30 stays reserved for the held report.

What OD-W3-09 covers (read 2026-11-29 in `docs/execution/wave-2/founder-decisions-needed.md` section 4, the Wave 3 register, FIX-SUP-001 and counsel annex A-4): "How long are licence, insurance and background-check documents kept, and what happens when a technician leaves?" It covers the credential documents and their records only: `supply.credentials`, `supply.licenses`, `supply.insurance_policies`, `supply.background_checks` and `supply.evidence_objects`. It does not cover technician or contractor records, profiles, skills, zones, availability, training records, confirmations, eligibility records, agreement acceptances or the reference codes, so OD-SUP-RET-01 is registered for them in `docs/execution/wave-3/founder-decisions-needed.md` section 2 (where the tables were built). Overlap (review MINOR-2): the Wave 2 register says OD-W3-09 also blocks "deletion rules for technicians (they are users too)", which overlaps OD-SUP-RET-01; the OD-SUP-RET-01 entry, its registry blocker and every OD-SUP-RET-01 reason say the two are answered together, so counsel's answer cannot be split across the two registers. Credentials of kind OTHER (review MINOR-4) sit under OD-W3-09 because its title is credential and insurance documents, although counsel annex A-4 names only licence documents, insurance certificates and background-check outcomes; the `supply-credential` reason says so. The Supply README's older sentence that the eligibility tables are "kept until OD-W3-09 is decided" is corrected to OD-SUP-RET-01.

Commit 1 (registry only, no migration, nothing in the Supply runtime):

- `platform/retention/src/registry.ts`: a `supplyRecord` builder and 21 deferred classes (`supply-` plus the singular table name), appended after the Operations classes. `blockedBy` is `OD-W3-09 periods (founder with counsel; counsel annex A-4; FD-14 follow-up F-4)` for the five document tables and `OD-SUP-RET-01 (founder with counsel; FD-14 follow-up F-4; answered together with OD-W3-09, which covers the documents and also names deletion rules for technicians)` for the other sixteen. Each reason states what is true of its table: a trigger refuses DELETE and TRUNCATE only on `supply.trades`, `supply.skills` (migration 0090) and `supply.contractor_agreement_acceptances` (0038); on every other table no trigger refuses DELETE, although an in-schema foreign key may still refuse deleting a parent while child rows exist (review MINOR-3; the schema suite checks the guarded set against `pg_trigger`); UPDATE refused on `background_checks`, `training_records`, `manual_confirmations` and `eligibility_decisions`; guarded updates on `credentials` and `evidence_objects`; the domain's own replace commands delete the previous set of `technician_skills`, `equipment_expertise`, `job_preferences`, `minimum_tickets`, `availability` and `service_zones`; no command deletes any other row. Every reason ends with the shared placeholder: never purged by a retention job, an account erasure erases nothing in the table (G-SUP-DEL-1).
- Classification: the table's own comment where it has one (RESTRICTED for credentials, background checks, training records and evidence objects; CONFIDENTIAL for manual confirmations, eligibility decisions and agreement acceptances; INTERNAL for recalculation requests); FIX-SUP-001 D-19 for the rest (licences and insurance RESTRICTED; trades and skills INTERNAL; tables with a user id CONFIDENTIAL); CONFIDENTIAL for the technician's own profile tables (skills, equipment, preferences, minimum tickets, availability, service zones), which describe one person. The lead may lower any of these; the classification is documentation and drives nothing.
- Pins: `platform/retention/src/registry.contract.test.ts` (the full ordered list, the deferred blockers, the reason pattern), `apps/worker/src/bootstrap.integration.test.ts` (the start-up list of deferred classes), `platform/retention/README.md` (a Supply paragraph), `domains/marketplace-supply/README.md`.
- New tests: `domains/marketplace-supply/src/infrastructure/repositories/retention.test.ts` (unit: the Supply migrations create 22 tables, each has exactly one class, the record classes are deferred on the right blocker and name no period) and a test in `domains/marketplace-supply/src/infrastructure/repositories/schema.integration.test.ts` (the live `supply` tables equal the registry's Marketplace Supply tables). A cross-domain version of this check is being weighed by the Fulfillment builder; per-domain until the lead says otherwise.

## 3. Commits 2 and later: the held report (as agreed, unchanged)

- Consumer `marketplace-supply.erasure-held-report` on `ACCOUNT_ERASURE_REQUESTED` v1, composed beside the existing Supply consumers in `fixora-worker`; manifest `consumes` and spec section 10 gain the event; spec amendment dated, G-SUP-DEL-1.
- One `platform.audit_events` row per intent and generation: action `account-erasure.held`, report `account-erasure-held.v1`, domain `marketplace-supply`, `erased` 0, tables in registry order with `HELD` plus `blocked_by` or `EXPIRES` plus `window`, copied verbatim.
- Double claim in one transaction: the event id (`consumeOnce`) and the intent and generation key under `marketplace-supply.erasure-held-report.intent`.
- System actor `marketplace-supply.erasure-held-report`, kind consumer, owner `marketplace-supply`, registry version 30.
- Coverage test: `marketplace-supply` moves from exempt to held-report. Runbook: expected list and "held under class X" wording. Wave 5 register: dated "Built" line, reporting half only.
- Tests and break-by-hand as for Operations (unit full-shape, integration one row, only `platform.audit_events` and `platform.idempotency_records` touched, redelivery, new event id for same pair, higher generation, malformed payload, rolled-back audit write, table list equals schema).

### As built (commit 2, 2026-11-29)

- `domains/marketplace-supply/src/application/commands/erasure-held-report.ts`: the Operations consumer's code with the Supply names (`supplyHeldReport`, `createSupplyHeldReportConsumer`); the intent claim is a version 5 uuid of `intent_id:generation` in a fixed Supply namespace, under `marketplace-supply.erasure-held-report.intent`; an empty Supply class set throws.
- Composition: `createSupplyWorker` adds the consumer after `supply.claim-opened`, so `fixora-worker` runs it through the existing `...supply.consumers` with no bootstrap change. Two test-only options (`systemActors`, `retention`) as Operations has.
- `contracts/events.ts` gains `ACCOUNT_ERASURE_REQUESTED_EVENT_TYPE`; the manifest consumes `ACCOUNT_ERASURE_REQUESTED`; specification amendment of 2026-11-29 (section 10 and section 12 bullets only, so the workspace validator transcribes nothing into sections 7 to 9).
- System actor `marketplace-supply.erasure-held-report`, kind consumer, owner `marketplace-supply`, registry version 30, in `contracts/schemas/system-actors.json` and `platform/events/src/actors.ts`. The consumer name follows the shared `<domain>.erasure-held-report` rule (the coverage test looks the actor up by the domain directory), not the `supply.` prefix of the older Supply consumers.
- Pins changed: the Supply events-entry export list, the Supply worker consumer list (`application.contract.test.ts`, four to five), the worker bootstrap consumer list, the coverage test row (exempt to held-report), the actor registry version (29 to 30).
- Tests: unit (`erasure-held-report.test.ts`: the full 22-table report by `toEqual`, registry derivation, deferred and active dispositions, strict payload, claim key, the audit input); integration (`erasure-held-report.integration.test.ts`: one row of the exact shape with supply rows present and unchanged by fingerprint, only `platform.audit_events` and `platform.idempotency_records` named by any statement and no statement naming `supply.`, redelivery and a new event id for the same pair write nothing, a higher generation writes a second report, a malformed payload writes nothing and the same event then applies, a failing audit write releases both claims and the retry writes the row, the report equals the schema's 22 tables); end to end in `apps/worker/src/identity-deletion.integration.test.ts` (a vetoed then re-opened intent is reported by Supply once per generation, also when the generation-2 event is processed twice).
- Runbook: the Supply paragraph before step 4 ("`supply.technicians` held under class `supply-technician`") and `marketplace-supply` in the expected list. Wave 5 register: the dated "Found" and "Built" lines on G-SUP-DEL-1.

### Review fixes (HIGH review of 2b8f78f8, 2026-11-29; no BLOCKER or MAJOR)

- MINOR-1: the platform contract test anchors the Supply blockers (`/^OD-W3-09 periods /` against `/^OD-SUP-RET-01 /`, per class) and checks that no Supply reason or blocker names a period.
- MINOR-2 and MINOR-4: section 2 above; the OD-SUP-RET-01 entry, its blocker and reasons, and the `supply-credential` reason.
- MINOR-3: "no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist)" in every reason it applies to; the domain unit test checks each reason's wording and the schema suite checks the guarded set against `pg_trigger`.
- The log line is not added: the Operations consumer, the template of this one, writes none (Service Execution's does); cosmetic.

## 4. Risks

- Before commit 1, a report built on the registry would have made the coverage test pass for Supply while the run stayed silent on 21 tables: a false completeness signal for FIX-PROD-005. The per-domain tests now prevent a new `supply` table without a class.
- Registry version 30 for the actor is reserved for the held report (lead ruling).
- The replace commands delete a technician's previous profile sets; that is domain behaviour, not retention, and is stated in each reason so nobody reads "never purged" as "never deleted".

Proposed review tier: HIGH.

## Stacked (2026-11-29)

This branch was stacked on Marketplace Fulfillment's held report (G-FUL-DEL-1, branch `req/G-FUL-DEL-1-held-report`) in `req/G-DEL-held-reports-fulfillment-supply`. The system-actor registry `version` is 31 (Fulfillment's); this actor keeps `since: 30`, listed before Fulfillment's. Supply's 21 deferred classes stay where this branch placed them, after the Operations block and before Fulfillment's 11. The `supply` block of the cross-domain test `platform/retention/src/table-coverage.contract.test.ts` is deleted, since every `supply` table now has a class (snapshot total 87 to 66). Both domains are held reporters in the erasure coverage test; the runbook, the worker bootstrap list and the identity-deletion suite compose both consumers. See `docs/implementation/G-FUL-DEL-1-plan.md` section 5.
