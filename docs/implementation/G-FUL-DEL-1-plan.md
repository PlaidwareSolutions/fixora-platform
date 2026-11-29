# G-FUL-DEL-1 plan: the Marketplace Fulfillment held report in the ADR-0017 account-deletion run

Status: Phase 1 plan, STOPPED before implementation (2026-11-29). The retention registry does not cover every table in the `fulfillment` schema, so the held report cannot be built on the agreed shape without inventing classes. This is a finding of its own, reported to the lead.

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

## 2. What would unblock it (for the lead)

- One reviewed registry change that registers each of the eleven tables under a `deferred` class owned by `@fixora/domain-marketplace-fulfillment`, with a `reason` and a `blockedBy` that name the actual blocking decision (no period named). Service Execution did this under OD-W5-11 (`serviceRecord(...)`, FIX-SVC-001 D-14). For Fulfillment no equivalent decision is recorded: the lead or the owner names the blocker text (for example the G-FUL-DEL-1 counsel answer on FD-14, and OD-W4-05 for `technician_operational_locations`). That wording is not invented here.
- Optionally, a schema test in the domain, as Service Execution has, that every `fulfillment` table has a registry class, so the gap cannot reopen.
- Either that change lands on this branch first (lead's ruling) or on its own branch that this one rebases on.

## 3. Design once unblocked (unchanged from G-SVC-DEL-1 section 2)

- Consumer `marketplace-fulfillment.erasure-held-report` on `ACCOUNT_ERASURE_REQUESTED` v1, applied with `consumeOnce`; a second claim in the same transaction under `marketplace-fulfillment.erasure-held-report.intent`, keyed by a name-based id of `intent_id` and `generation`.
- One `platform.audit_events` row: action `account-erasure.held`, resource `user`, report `account-erasure-held.v1`, domain `marketplace-fulfillment`, `erased` 0, tables from `RETENTION_CLASSES` filtered by owner `@fixora/domain-marketplace-fulfillment`, in registry order, `HELD` with `blocked_by` or `EXPIRES` with `window`, copied verbatim.
- System actor version 31 `marketplace-fulfillment.erasure-held-report` (kind consumer, owner `marketplace-fulfillment`); manifest `consumes` gains `ACCOUNT_ERASURE_REQUESTED`; spec amendment in `docs/04-domains/05-marketplace-fulfillment.md`; runbook expected list; coverage test moves the domain from exempt to held report; Wave 5 register "Built" line (reporting half only).
- No migration, no event, no `fulfillment` table read or written.

## 4. Pins, tests, risks

- Pins: worker consumer set and route tests, the domain's consumer-name list, system-actor registry tests (count, version 31), the coverage test, the workspace domain validation.
- Tests: as the task lists (unit full-shape, integration on the audit row and both claims, rollback, schema equality, worker end-to-end, coverage), plus break-by-hand of each guard.
- Risks: merge conflicts with the Marketplace Supply sibling (actor 30) in shared lists; kept to this domain's lines.

Proposed review tier: HIGH.
