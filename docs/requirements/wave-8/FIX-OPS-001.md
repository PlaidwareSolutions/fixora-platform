# FIX-OPS-001 - Operations: schema, aggregate and repository foundation

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** 01 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). First and alone in `domains/operations`: it sets the package layout.
**Priority:** P0
**Owner:** operations
**Participating domains:** Operations
**Client applications:** none directly (Operations through FIX-OPSW rows)
**Dependencies:** FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012
**Required reading:** Operations Domain Specification (`docs/04-domains/11-operations.md`), sections 1 to 6, 12, 13, 18; Data Architecture Specification (`docs/05-platform/data-architecture.md`); Initial Deployment Specification section on the `operations` schema (`ops_cases`, `ops_queues`, `ops_assignments`, `ops_escalations`, `internal_notes`, `manual_actions`, `slas`, `runbook_references`); `domains/operations/manifest.yaml`; the FIX-ENG-001 and FIX-SVC-001 records (the foundation pattern); ADR-0011, ADR-0012, ADR-0017; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give the Operations domain its tables, aggregates and repositories, so that cases, queues, assignments, escalations, notes, manual actions, SLAs and runbook references exist as owned, versioned records inside the `operations` schema.

## User / Actor

None directly; later rows act through the repositories (staff through FIX-OPS-002, system consumers through FIX-OPS-004).

## Preconditions

- Every dependency is DONE (they are, on `main`).
- OD-W8-01 and OD-W8-02 decided in founder round 23 (2026-11-27) (A and A): the wave is open and group 1 may start.
- OD-W8-12 has its placeholder: every table takes a deferred retention class.

## Primary Flow

1. One migration declaring `-- owner: operations` creates the tables for the eight entities of specification section 3 in the existing `operations` schema (`platform/database/migrations/0001_approved-schema-baseline.sql`), with globally unique ids, explicit business timestamps, a version column on concurrency-sensitive aggregates, and indexes on state, time and foreign-reference fields (section 12).
2. Cross-domain references (the subject of a case: a diagnostic case, a service request, a technician, a work order, a notification, a payment) are opaque typed identifiers with no foreign key into another schema (ADR-0011).
3. Aggregates and repositories inside `domains/operations` (section 4): `OpsCase` with its assignments, escalations and notes; `ManualAction`; `OpsQueue`; `SLA`; `RunbookReference`. Set by the plan: the aggregate boundaries and which entity is its own aggregate.
4. Register every table with the retention registry (FIX-DATA-007) under a deferred class (OD-W8-12).
5. Repository integration tests against real PostgreSQL.

## Business Rules / Invariants

- Operations owns the human case, not the underlying business entity (invariant 1): no column copies another domain's state as truth.
- Other domains never write `operations` tables (section 1); the architecture suite already refuses a cross-domain import.
- Manual-action rows are append-oriented records of what was proposed, authorized and executed; no update removes an earlier step (section 12, "immutable/version records for historically significant decisions").
- Internal notes are RESTRICTED data; no free-text column is indexed for search until OD-W8-06 and OD-W8-07 say so.

## Policy Decisions

None here (FIX-OPS-002 evaluates policy where it applies).

## Authorization

None here: no route. Repositories are reachable only from the domain's application layer.

## API Contracts

None.

## Events Published

None (FIX-OPS-004).

## Events Consumed

None (FIX-OPS-004).

## Background Jobs

None (FIX-OPS-004).

## Data Changes

One migration in `platform/database/migrations/` owned by `operations`; retention registry entries; no seed rows (queues are created by FIX-OPS-002 commands or by a plan-named reference migration, decided at planning under OD-W8-15).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-ENG-001 and FIX-SVC-001 records: version columns for optimistic concurrency (FIX-API-004); no idempotency table of its own (FIX-API-003 stores keys).

## Acceptance Criteria

- [ ] The migration applies and validates (`pnpm migrate` and the migration validator), touches only the `operations` schema, and holds no foreign key into another schema.
- [ ] Each repository round-trips its aggregate against real PostgreSQL, including a version conflict.
- [ ] Every table is in the retention registry with a deferred class.
- [ ] The architecture suite passes: no import of another domain's repository or infrastructure.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commands, queries and routes (FIX-OPS-002).
- State machines and invariants as rules (FIX-OPS-003).
- Events, consumers and jobs (FIX-OPS-004).
- Any screen.

## Hand-offs Carried In

- "No `OpsCase` until Wave 8" (`docs/implementation/FIX-DIAG-005-plan.md`, D-17); "the audit row is the record until Operations, Wave 8" (`docs/implementation/FIX-SVC-004-plan.md`, D-14). This row creates the tables those records will link to; it links nothing itself.

## Open Decisions

OD-W8-06, OD-W8-07, OD-W8-12, OD-W8-15.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan recorded, independent review at the tier the plan assigns (HIGH expected: staff authority), CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
