# G-FUL-DEL-1 plan: the Marketplace Fulfillment held report in the ADR-0017 account-deletion run

Status: Phase 1 plan (2026-11-29). First stopped before implementation: the retention registry did not cover every table in the `fulfillment` schema (section 1). The lead's rulings with session A (section 2) unblocked it: commit 1 registers the classes, commit 2 builds the held report.

Decision being built: the reporting half of G-FUL-DEL-1 (`docs/execution/wave-5/founder-decisions-needed.md`), on the shape of G-SVC-DEL-1 (`docs/implementation/G-SVC-DEL-1-plan.md` section 2), as already built for Service Execution and Operations.

## 1. Finding: the registry covers 1 of 12 `fulfillment` tables

Tables in the `fulfillment` schema (migrations `0041_fulfillment-foundation.sql`, `0042_fulfillment-booking-inputs.sql`, `0047_fulfillment-calendar-and-reschedules.sql`; no later migration drops or renames one):

| Table | Retention class in `platform/retention/src/registry.ts` |
| --- | --- |
| `fulfillment.aggregate_operations` | `fulfillment-aggregate-operation` (active, window copied from the registry) |
| `fulfillment.appointment_reschedules` | none |
| `fulfillment.appointments` | none |
| `fulfillment.assignments` | none |
| `fulfillment.dispatch_attempts` | none |
| `fulfillment.eta_records` | none |
| `fulfillment.fulfillment_decisions` | none |
| `fulfillment.job_offers` | none |
| `fulfillment.match_candidates` | none |
| `fulfillment.request_availability_windows` | none |
| `fulfillment.service_requests` | none |
| `fulfillment.technician_operational_locations` | none |

The only class owned by `@fixora/domain-marketplace-fulfillment` is `fulfillment-aggregate-operation`. Eleven tables, which hold the requests, offers, assignments, appointments and location projections of a homeowner and a technician, have no class at all.

Consequence for the agreed shape: the report lists each table with `retention_class` and `blocked_by` or `window` copied verbatim from the registry. A table without a class has nothing to copy, and the required test (report table set equals `information_schema.tables WHERE table_schema = 'fulfillment'`) fails by design. Building the report now would either omit eleven tables (a report that understates what is kept) or require new registry classes, which this builder may not invent.

## 2. Lead rulings (session A, 2026-11-29) and commit 1

**Finding (found 2026-11-29).** Eleven Fulfillment tables shipped since Wave 4 with no retention class (migrations 0041, 0042, 0047).

**Commit 1: the classes.**

- Each of the eleven tables is registered in `platform/retention/src/registry.ts` under a `deferred` class owned by `@fixora/domain-marketplace-fulfillment` (the package's name), through a `fulfillmentRecord` helper on the pattern of Service Execution under OD-W5-11: no window, no operation, nothing purged, no value invented. Classifications are the table comments'.
- The blocker is the new open decision OD-FUL-RET-01 (`docs/execution/wave-4/founder-decisions-needed.md`), founder with counsel; placeholder "deferred class, never purged, reported held in a deletion run"; cross-referenced to FD-14, OD-W5-11 and G-FUL-DEL-1. `fulfillment.eta_records` is blocked by OD-W4-06 and OD-FUL-RET-01, `fulfillment.technician_operational_locations` by OD-W4-05 and OD-FUL-RET-01 (option A for the alpha, founder round 31: nothing is written to them).
- Each reason states exactly what the schema refuses: DELETE and TRUNCATE on `service_requests`, `match_candidates`, `job_offers`, `assignments`, `appointments`; UPDATE, DELETE and TRUNCATE on `request_availability_windows`, `fulfillment_decisions`, `dispatch_attempts`, `appointment_reschedules`; UPDATE only on `eta_records` (it does not refuse DELETE or TRUNCATE); nothing on `technician_operational_locations` (the repository has an expired-position delete that no job calls). A domain test checks each reason against the migration's triggers.
- Lists updated: the registry contract test (all classes; deferred blockers; reason patterns), `registry.test.ts` (the webhook binding index), the worker start-up list of deferred classes (`apps/worker/src/bootstrap.integration.test.ts`), the Fulfillment boundary test (the position was pending; it is now deferred on OD-W4-05), a new `domains/marketplace-fulfillment/src/infrastructure/repositories/retention.test.ts` (one class per table, the service-execution pattern), and the retention README.
- Cross-domain test `platform/retention/src/table-coverage.contract.test.ts`: every `CREATE TABLE` of a domain schema (all but `platform`) has a class or is listed, table by table, under its gap; the list may only shrink and every gap named must be a registered heading. What failed on 2026-11-29: `supply` (21 tables, G-SUP-DEL-1), and `diagnosis` (19), `home` (17), `identity` (21) and `risk` (9), which no registered gap names; those four are marked as reported to the lead for a gap id. Commerce, ecosystem, engagement, operations and service are fully covered.

## 3. Commit 2: the held report (the G-SVC-DEL-1 section 2 shape)

- Consumer `marketplace-fulfillment.erasure-held-report` on `ACCOUNT_ERASURE_REQUESTED` v1, applied with `consumeOnce`; a second claim in the same transaction under `marketplace-fulfillment.erasure-held-report.intent`, keyed by a name-based id of `intent_id` and `generation`.
- One `platform.audit_events` row: action `account-erasure.held`, resource `user`, report `account-erasure-held.v1`, domain `marketplace-fulfillment`, `erased` 0, tables from `RETENTION_CLASSES` filtered by owner `@fixora/domain-marketplace-fulfillment`, in registry order, `HELD` with `blocked_by` or `EXPIRES` with `window`, copied verbatim.
- System actor version 31 `marketplace-fulfillment.erasure-held-report` (kind consumer, owner `marketplace-fulfillment`); manifest `consumes` gains `ACCOUNT_ERASURE_REQUESTED`; spec amendment in `docs/04-domains/05-marketplace-fulfillment.md`; runbook expected list; coverage test moves the domain from exempt to held report; Wave 5 register "Built" line (reporting half only).
- No migration, no event, no `fulfillment` table read or written.

### As built (commit 2, 2026-11-29)

- `domains/marketplace-fulfillment/src/application/commands/erasure-held-report.ts`: the consumer and the pure builder `fulfillmentHeldTables(registry)`; added to `createFulfillmentConsumers` and `FULFILLMENT_CONSUMER_NAMES`; exported from `contracts/application.ts`. The second claim's key is the domain's `derivedOperationId` of the intent and generation (a stable name-based id, as Service Execution's).
- The consumer name keeps the domain's full name (`marketplace-fulfillment.`), as the brief and the shared contract say, although the five older Fulfillment consumers use the prefix `fulfillment.`.
- The authority is the lead's ruling with session A (2026-11-29), on the pattern founder round 31 decided for Service Execution and Operations; round 31 itself does not name Fulfillment.
- The worker end-to-end suite `apps/worker/src/identity-deletion.integration.test.ts` composes the consumer beside Service Execution's: a vetoed then re-opened intent is reported once per generation by each.

## 4. Pins, tests, risks

- Pins: worker consumer set and route tests, the domain's consumer-name list, system-actor registry tests (count, version 31), the coverage test, the workspace domain validation.
- Tests: as the task lists (unit full-shape, integration on the audit row and both claims, rollback, schema equality, worker end-to-end, coverage), plus break-by-hand of each guard.
- Risks: merge conflicts with the Marketplace Supply sibling (actor 30) in shared lists; kept to this domain's lines.

Proposed review tier: HIGH.
