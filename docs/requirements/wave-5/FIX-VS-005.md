# FIX-VS-005 - Service execution end-to-end Vertical Slice

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 23 of 24 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`). Two parts, as FIX-VS-001, 003 and 004 were: a server-side part, then a browser and Staging part. Waits for FIX-VS-004 Part 2 (an arrived technician on Staging).
**Priority:** P0
**Owner:** service-execution
**Participating domains:** Service Execution, Marketplace Fulfillment, Trust & Risk, Diagnosis & AI, Home Intelligence
**Client applications:** Homeowner / Technician / Ops (the Ops side is the interim fallback of OD-W5-02, not the Operations app)
**Dependencies:** FIX-SVC-001, FIX-SVC-002, FIX-SVC-003, FIX-SVC-004, FIX-SVC-005, FIX-TECH-007, FIX-TECH-008, FIX-TECH-010, FIX-TECH-011, FIX-TECH-012, FIX-TECH-016, FIX-TECH-017, FIX-HO-011, FIX-VS-004
**Required reading:** Revised roadmap section 13 (Phase G); FIX-VS-001, FIX-VS-003 and FIX-VS-004 records (the two-part pattern); the requirement files above; `docs/execution/wave-5/outline.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove the first half of the Phase G exit gate: a technician records findings, confirms scope, records parts and evidence and completes work, with the server holding the record and a person resolving what automation cannot.

## User / Actor

A homeowner, an arrived technician, and the person running the interim fallback.

## Preconditions

- Every dependency is DONE and the Wave 5 plan is approved.
- FIX-VS-004 is DONE including Part 2 (an arrived technician exists on Staging).
- A named person exists for the fallback (OD-W5-02).
- Completion evidence conditions are configured in Staging, or the run proves the unconfigured refusal (OD-W5-08).

## Primary Flow

1. Part 1, server-side: an API-level run of work order, finding, scope confirmation, tasks, parts, evidence and completion in CI against a real PostgreSQL and Redis, including concurrency, duplicate delivery, refusal for missing evidence and the assignment-end hand-off.
2. Part 2, browser and Staging: technician and homeowner browsers complete the journey, including the offline queue and Sync Center on a throttled connection; a second run forces automation failure and a person resolves it through the interim fallback.
3. Record the evidence with the actor, time and outcome for each step; no real customer data.

## Business Rules / Invariants

- The slice passes only if automation failure reaches a person (specification section 17).
- A technician-confirmed finding is shown apart from the AI hypothesis throughout.
- The run uses test data and no real customer, technician or location data.
- No payment appears, and no amount other than the technician's scope price, which is test data (amended 2026-12-01, G-VS-005-1, adopted provisionally by the lead under the owner's standing rule of 2026-12-01 to take the recommended option: OD-SVC-006-02 option B, applied by FIX-TECH-021, refuses an unpriced scope; earlier text: "No price, payment or amount appears anywhere in the run.").

## Policy Decisions

Uses the policy versions the earlier requirements built; creates none.

## Authorization

Each actor acts only through its own session; cross-actor reads are negative-tested.

## API Contracts

No new routes.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

Proves the FIX-SVC-004 jobs run on Staging.

## Data Changes

Test data only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan following the FIX-VS-001, FIX-VS-003 and FIX-VS-004 records.

## Acceptance Criteria

- [x] CI run of the full journey passes.
  Evidence: `apps/api/src/vs-005-service-execution.integration.test.ts`, 19 tests, passed in CI run 52978685468 on `main` at `a69a60279` (job `integration (api-2)`); which test is which step: `docs/implementation/FIX-VS-005-plan.md`, section 4. The Staging run is the other boxes.
- [ ] Staging run passes in both browsers.
- [ ] Forced-failure run reaches the fallback and ends in a recorded manual resolution.
- [ ] Completion with evidence missing is refused on Staging.
- [ ] Completion ends the assignment and the technician's customer-data access as OD-W5-11 decides.
- [ ] Completion record lists evidence, the fallback path used and any gap for later waves (notifications, payment, sign-off screen).

## Tests

Set by the plan: the slice tests are the acceptance criteria.

## Out of Scope

- Scope-change approval (FIX-VS-006).
- Payment (Wave 6).
- Notifications and the sign-off screen (Wave 7).
- The Operations workbench (Wave 8).

## Open Decisions

OD-W5-02 (blocks the fallback proof), OD-W5-08, OD-W5-11.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As FIX-VS-003 and FIX-VS-004: independent review at the tier the plan assigns, CI on the exact head, the Staging run recorded, completion record. DONE only by the reconciliation after merge.
