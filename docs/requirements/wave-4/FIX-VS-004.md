# FIX-VS-004 - Book + Match + Dispatch end-to-end

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 14 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`). Two parts, as FIX-VS-001 and FIX-VS-003 were: a server-side part, then a browser and Staging part  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment, Marketplace Supply, Trust & Risk, Diagnosis & AI, Home Intelligence  
**Client applications:** Homeowner / Technician / Ops (the Ops side is the interim fallback of OD-W4-01, not the Operations app)  
**Dependencies:** All FIX-FUL rows, FIX-HO-008 to FIX-HO-010, FIX-TECH-002 to FIX-TECH-006, FIX-VS-003 (an active, eligible technician exists in Staging), FIX-VS-002 (a result to book from), the OD-W4-01 path  
**Required reading:** Revised roadmap section 12 (Phase F); FIX-VS-001 and FIX-VS-003 records (the two-part pattern); the requirement files above; `docs/execution/wave-4/outline.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove the exit gate of Phase F: Fixora can fulfil a real job with automated matching and a manual Operations fallback, from a homeowner's request to the technician's arrival.

## User / Actor

A homeowner, an onboarded eligible technician, and the person running the interim dispatch fallback.

## Preconditions

- Every dependency is DONE and the Wave 4 plan is approved.
- A named person exists for the fallback (OD-W4-01).
- A matching policy version is active in Staging (or the run proves the no-policy path).

## Primary Flow

1. Part 1, server-side: an API-level run of request, candidates, offer, accept, schedule, en route, arrive in CI against a real PostgreSQL and Redis, including the concurrency, expiry, suspension and no-eligible-technician paths.
2. Part 2, browser and Staging: homeowner and technician browsers on Staging complete the journey; a second run forces automation failure and a person resolves it through the interim fallback.
3. Record the evidence with the actor, time and outcome for each step; no real customer data.

## Business Rules / Invariants

- The slice passes only if automation failure reaches a person (specification section 17).
- Eligibility is never relaxed to make the slice pass.
- The run uses test data and no real customer, technician or location data.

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

Proves the FIX-FUL-004 jobs run on Staging.

## Data Changes

Test data only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan following the FIX-VS-001 and FIX-VS-003 records.

## Acceptance Criteria

- [ ] CI run of the full journey passes.
- [ ] Staging run passes in both browsers.
- [ ] Forced-failure run reaches the fallback and ends in a recorded manual dispatch.
- [ ] Two simultaneous accepts yield one assignment on Staging.
- [ ] An ineligible technician is never offered the job.
- [ ] Completion record lists evidence, the fallback path used and any gap for later waves (Service Execution, notifications, payment).

## Tests

Set by the plan: the slice tests are the acceptance criteria.

## Out of Scope

- Service execution (Wave 5).
- Payment (Wave 6).
- Notifications (Wave 7).
- The Operations app dispatch workbench (Wave 8, FIX-OPSW-006).

## Open Decisions

OD-W4-01 (blocks the fallback proof).

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As FIX-VS-003: independent review at the tier the plan assigns, CI on the exact head, the Staging run recorded, completion record. DONE only by the reconciliation after merge.
