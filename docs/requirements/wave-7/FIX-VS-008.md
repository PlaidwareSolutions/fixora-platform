# FIX-VS-008 - Completion -> Digital Twin learning

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 13 of 19 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). Two parts: CI, then browsers and Staging with a forced-failure run.
**Priority:** P0
**Owner:** home-intelligence/service-execution
**Participating domains:** Home Intelligence, Service Execution
**Client applications:** Homeowner, Technician
**Dependencies:** FIX-VS-005, FIX-SVC-004, FIX-HOME-004, FIX-HOME-008, FIX-SVC-008 (added 2026-11-27: it carries FIX-HOME-008 Part 2, the equipment facts), FIX-HO-015
**Required reading:** Revised roadmap section 15 (Phase I); Day-4 target architecture section 63 (Journey 5); Home Intelligence Domain Specification sections 5, 6, 10, 17 and amendments; Service Execution Domain Specification sections 6 (invariant 6) and 9; Architecture Constitution section 8; FIX-VS-001 to FIX-VS-005 records (the slice pattern); FIX-HOME-004 record (no consumer built); `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove the Phase I exit gate: "Every completed professional job leaves behind structured, provenance-aware learning data", and that a failure of that learning never undoes the completed job.

## User / Actor

A homeowner, a technician completing work, and the person running the interim fallback.

## Preconditions

- Every dependency is DONE and the Wave 7 plan is approved.
- FIX-VS-005 (Wave 5) is DONE including Part 2 (a completed job exists on Staging).
- OD-W7-08 and OD-W7-22 are decided.

## Primary Flow

1. Part 1, server-side: an API-level run from a completed work order (findings, parts, outcome) to the twin in CI against real PostgreSQL and Redis: technician-confirmed facts recorded with provenance, installed parts and a history entry projected, the earlier AI-inferred facts kept and superseded but not erased; duplicate and out-of-order event delivery; a forced projection failure.
2. Part 2, browser and Staging: a technician completes a job, the homeowner sees the resulting history (FIX-HO-015) and the updated equipment facts (FIX-HO-003); a second run forces the projection to fail and a person resolves it through the interim fallback while the work order stays completed.
3. Record the evidence with the actor, time and outcome for each step; no real customer data.

## Business Rules / Invariants

- AI-inferred facts never silently become confirmed facts; technician-confirmed facts supersede but do not erase prior inference (Home Intelligence invariants 2 and 3).
- "Digital Twin enrichment may continue asynchronously; failure must not roll back a completed repair" (section 17).
- Nothing is computed that needs an open value: no AI scoring, estimate variance, technician quality or maintenance recalculation (W7-C9).
- The run uses test data and no real customer, technician or location data; no price appears.

## Policy Decisions

Uses the policy versions the earlier requirements built; creates none.

## Authorization

Each actor acts only through its own session; cross-actor and cross-property reads are negative-tested.

## API Contracts

No new routes.

## Events Published

None.

## Events Consumed

Proves the FIX-HOME-008 consumers of `TECHNICIAN_FINDING_RECORDED`, `PART_INSTALLED`, `WORK_COMPLETED` and `SERVICE_OUTCOME_RECORDED`.

## Background Jobs

Proves the FIX-HOME-008 projection jobs run on Staging.

## Data Changes

Test data only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan following the FIX-VS-001 to FIX-VS-005 records.

## Acceptance Criteria

- [x] CI run of the full chain passes, including duplicate and out-of-order delivery. Evidence: `apps/api/src/vs-008-twin-learning.integration.test.ts`, tests 1 (the chain), 2 (duplicates, all six consumers) and 3 (out of order, and a late replay).
- [x] Every fact written from the job carries source, actor, observed time and status. Evidence: `apps/api/src/vs-008-twin-learning.integration.test.ts`, test 6 (every record of four jobs against its authority) and test 1.
- [ ] Staging run passes; the homeowner sees the history and the updated facts.
- [ ] Forced projection failure leaves the work order completed and ends in a recorded manual resolution. Proven in CI (the same suite, tests 4 and 5) and in the browser (`tests/e2e/src/specs/vs-008-twin-learning.spec.ts`, test 5); the Staging run of the plan's section 9 is left.
- [ ] Completion record lists the evidence and the Phase I items carried by W7-C9.

## Tests

Set by the plan: the slice tests are the acceptance criteria.

## Out of Scope

- AI-versus-outcome evaluation, estimate variance, technician quality, maintenance recalculation (W7-C9).
- Warranties (FIX-HO-016).
- Payment (Wave 6).

## Open Decisions

OD-W7-08, OD-W7-09, OD-W7-19, OD-W7-22.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As FIX-VS-004 and FIX-VS-005: independent review at the tier the plan assigns, CI on the exact head, the Staging run recorded, completion record. DONE only by the reconciliation after merge.
