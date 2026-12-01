# FIX-INT-002 - Intelligence Platform: command/query application layer

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** 06 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P0
**Owner:** intelligence
**Participating domains:** Intelligence Platform
**Client applications:** - (staff reads used later by Management)
**Dependencies:** FIX-INT-001, FIX-INT-003, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011, ADR-0012
**Required reading:** Intelligence Platform Domain Specification sections 7, 8, 11, 13 to 18 (`docs/04-domains/12-intelligence.md`); Initial Deployment Specification section 48 (business health metrics); Management App Specification sections 4, 8 and 15; API and Contract Specification; the FIX-OBS-003 record (existing workflow metrics); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give authorized staff governed commands to define metrics and record evaluations and experiments, and authorized queries for metrics, dashboards and model evaluations, all derived and none authoritative.

## User / Actor

Staff holding the analytics read permissions the plan proposes (OD-W9-06 shape); the system for recording.

## Preconditions

- FIX-INT-001 and FIX-INT-003 are DONE.
- OD-W9-12, OD-W9-13 and OD-W9-15 are decided or their placeholders accepted for build.

## Primary Flow

1. Implement the commands of specification section 7 in scope: `DefineMetric` (versioned), `RecordModelEvaluation`, `RebuildProjection`; `RecordExperiment` and `AssignExperimentVariant` as OD-W9-11 decides; `GenerateDemandForecast` and `GenerateSupplyForecast` not while OD-W9-16's placeholder stands.
2. Implement the queries of section 8 in scope: `GetMetric`, `GetDashboardProjection`, `GetModelEvaluation`, `GetExperimentAssignment` (if in scope); `GetGeoDensity` only at the service-region level under OD-W9-15's placeholder; `GetDemandForecast` and `GetSupplyForecast` not built.
3. Define the initial metric list OD-W9-13 adopts (values only; no target, band or colour); the plan states for each its source events and its definition version, and does not duplicate FIX-OBS-003's workflow health metrics.
4. Apply small-group suppression to every count, rate or density read, at every level including the service region: below the founder's minimum N the value is withheld; N is not named (founder round 27: no count shown until the owner names it), so every count is withheld, as round 23 did for waitlist counts, and nothing below service-region level is ever returned (OD-W9-15).
5. Expose staff read routes under `/api/v1/manage/` (names set by the plan; OpenAPI updated), idempotent writes with an expected version.

## Business Rules / Invariants

- No query result is used by a transactional decision (invariant 1); routes are read-only for every domain but Intelligence.
- Every value names its metric definition version (invariant 3).
- No metric, evaluation or dashboard carries media, free text, contact data or an address.

## Policy Decisions

None.

## Authorization

Server-side, deny by default; staff only; no homeowner, technician or contractor route. Negative tests for every route and actor kind.

## API Contracts

New staff routes; the plan lists them.

## Events Published

None here (FIX-INT-004).

## Events Consumed

None.

## Background Jobs

None (FIX-INT-004).

## Data Changes

The permission seed rows the plan names.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

`DefineMetric` and `RebuildProjection` are audited (actor, reason, version). Set by the plan otherwise.

## Acceptance Criteria

- [ ] Each command and query in scope is implemented and tested against real PostgreSQL.
- [ ] A small group is withheld on every count and density read (tested at the boundary).
- [ ] No route returns media, free text or contact data (contract test).
- [ ] Routes are in the OpenAPI contract with authorization negative tests.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Consumers and jobs (FIX-INT-004); the dashboards (FIX-MGMT-011, moved here by W8-C10, approved in founder round 23; sequence 12).
- Targets and thresholds (FD-16, Wave 11).

## Hand-offs Carried In

- H-13 (HOME6-F2, minimum cell size): OD-W9-15.

## Open Decisions

OD-W9-11, OD-W9-13, OD-W9-15, OD-W9-16.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
