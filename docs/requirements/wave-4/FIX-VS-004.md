# FIX-VS-004 - Book + Match + Dispatch end-to-end

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 22 of 22 (approved 2026-11-09 as 14 of 14; the eight rows before it were added by founder round 20 on 2026-11-24; see `docs/execution/wave-4/execution-sequence.md`). Two parts, as FIX-VS-001 and FIX-VS-003 were: a server-side part, then a browser and Staging part; Part 2 splits into Part 2a (local) and Part 2b (Staging) since round 20  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment, Marketplace Supply, Trust & Risk, Diagnosis & AI, Home Intelligence  
**Client applications:** Homeowner / Technician / Ops (the Ops side is the interim fallback of OD-W4-01, not the Operations app)  
**Dependencies:** All FIX-FUL rows (FIX-FUL-001 to 009), FIX-HO-008 to FIX-HO-010, FIX-TECH-002 to FIX-TECH-006 and FIX-TECH-020, FIX-DIAG-009, FIX-DIAG-010, FIX-SUP-006, FIX-VS-003 (an active, eligible technician exists in Staging), FIX-VS-002 (a result to book from), the OD-W4-01 path  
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
2. Part 2a, browser on the local stack (added by founder round 20, D-1): the whole journey in the homeowner and technician browsers against the real local composition (Diagnosis, Supply, Trust & Risk, Home Intelligence, Fulfillment) with no mocked server, before any Staging run; the scope is in `docs/execution/wave-4/exit-readiness-plan.md` section 2.9 and is written into the plan's Part 2 addendum before the build.
3. Part 2b, browser and Staging: homeowner and technician browsers on Staging complete the journey through the real screens (the owner's choice of 2026-11-24, Option A; the staff side stays on the audited script, OD-W4-01); a second run forces automation failure and a person resolves it through the interim fallback.
4. Record the evidence with the actor, time and outcome for each step; no real customer data.

## Business Rules / Invariants

- The slice passes only if automation failure reaches a person (specification section 17).
- Eligibility is never relaxed to make the slice pass.
- The run uses test data and no real customer, technician or location data.
- **No mocked server on the exit journey (founder round 20, D-12, lead-adopted).** A browser spec of this journey (`tests/e2e/src/specs/vs-*.spec.ts`) never mocks or stubs the API origin: no `page.route` or `route.fulfill` against it and no stub route set in its composition. Inputs no route creates may be seeded through the control server only, each named in the spec header. Part 2a adds a small source scan in `tests/e2e` that fails when a `vs-*` spec breaks this rule.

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
- [ ] Part 2a: the local two-browser journey passes in CI against the real composition, and the no-mock source scan passes.
- [ ] Staging run passes in both browsers.
- [ ] Forced-failure run reaches the fallback and ends in a recorded manual dispatch.
- [ ] Two simultaneous accepts yield one assignment on Staging. Known limit (founder round 20, D-10): on Staging this is one technician pressing accept twice; the race between two technicians is proven by Part 1 test 3 and by `tests/e2e/src/specs/tech-003-accept-decline.spec.ts`.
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

OD-W4-01 (decided, round 11). Founder round 20 (2026-11-24) decided D-1, D-2a, D-3, D-4 and D-10 and recorded D-2b, D-5, D-6, D-7, D-9 and D-12 as lead-adopted (`docs/01-business/founder-decisions/founder-round-20.md`); OD-W4-09 goes to counsel and does not block the exit.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As FIX-VS-003: independent review at the tier the plan assigns, CI on the exact head, the Staging run recorded, completion record. DONE only by the reconciliation after merge.
