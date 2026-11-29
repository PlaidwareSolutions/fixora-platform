# G-SUP-DEL-1 plan: the Marketplace Supply held report in the ADR-0017 account-deletion run

Status: Phase 1 plan, **stopped before implementation (2026-11-29)**. The precondition of the shared shape does not hold: the retention registry does not give every `supply` table a class, so a held report built from the registry by owner would name one table of twenty-two. Nothing beyond this plan is built on this branch.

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

## 2. What unblocks it (not done here)

A registry change, in its own reviewed requirement, that registers one class per missing `supply` table. On the precedent of Service Execution (`serviceRecord`, OD-W5-11) and Commerce (`commerceRecord`, OD-W6-14), each would be `deferred` with a `reason` and a `blockedBy` naming the open decision (OD-W3-09 as the candidate; the wording of `blockedBy` is a lead or owner call, not invented here), plus a schema test that the `supply` tables equal the registry's Marketplace Supply tables. That change touches the registry and its contract pins (`platform/retention/src/registry.contract.test.ts`), not the Supply domain. No retention period is named by it.

## 3. The held report, once the registry is complete (as agreed, unchanged)

- Consumer `marketplace-supply.erasure-held-report` on `ACCOUNT_ERASURE_REQUESTED` v1, composed beside the existing Supply consumers in `fixora-worker`; manifest `consumes` and spec section 10 gain the event; spec amendment dated, G-SUP-DEL-1.
- One `platform.audit_events` row per intent and generation: action `account-erasure.held`, report `account-erasure-held.v1`, domain `marketplace-supply`, `erased` 0, tables in registry order with `HELD` plus `blocked_by` or `EXPIRES` plus `window`, copied verbatim.
- Double claim in one transaction: the event id (`consumeOnce`) and the intent and generation key under `marketplace-supply.erasure-held-report.intent`.
- System actor `marketplace-supply.erasure-held-report`, kind consumer, owner `marketplace-supply`, registry version 30.
- Coverage test: `marketplace-supply` moves from exempt to held-report. Runbook: expected list and "held under class X" wording. Wave 5 register: dated "Built" line, reporting half only.
- Tests and break-by-hand as for Operations (unit full-shape, integration one row, only `platform.audit_events` and `platform.idempotency_records` touched, redelivery, new event id for same pair, higher generation, malformed payload, rolled-back audit write, table list equals schema).

## 4. Risks

- Building the report on the current registry would make the coverage test pass for Supply while the run stays silent on 21 tables: a false completeness signal for FIX-PROD-005.
- Registry version 30 for the actor is reserved for this change; if another lane takes it meanwhile, the number moves.

Proposed review tier: HIGH.
