# FIX-VS-010 - Transactional engagement/notifications

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 18 of 19 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). Two parts: CI, then browsers and Staging with a forced-failure run.
**Priority:** P0
**Owner:** engagement
**Participating domains:** Engagement, Customer & Identity; Diagnosis & AI, Marketplace Fulfillment and Service Execution as event producers
**Client applications:** Homeowner (catalog: All; narrowed by correction W7-C4 unless OD-W7-18 adds technician notices)
**Dependencies:** FIX-ENG-001, FIX-ENG-002, FIX-ENG-003, FIX-ENG-004, FIX-ENG-005, FIX-HO-017, FIX-SVC-004, FIX-FUL-004, FIX-DIAG-004, FIX-ENG-006, FIX-ID-008
**Required reading:** Engagement Domain Specification (`docs/04-domains/09-engagement.md`); Day-4 target architecture section 28; Architecture Constitution sections 23 and 24; Client Experience Standard section 19; FIX-VS-001 to FIX-VS-005 records (the slice pattern); `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove that a business event reaches the right person as a consent-checked notification through Engagement, once, and that a delivery failure never undoes the business fact and reaches a person.

## User / Actor

A homeowner, the actors whose actions produce the events (a technician, the system), and the person running the interim fallback.

## Preconditions

- Every dependency is DONE and the Wave 7 plan is approved.
- OD-W7-18 and OD-W7-19 are decided; the channels proved are those OD-W7-03 switches on, in-app at minimum.

## Primary Flow

1. Part 1, server-side: for each notice of the catalogue (OD-W7-18), an API-level run from the producing command to the notification in CI against real PostgreSQL and Redis: consent and preference rechecked at delivery, a withdrawn consent sending nothing, duplicate events sending once, a forced delivery failure leaving the business record unchanged and reaching the fallback.
2. Part 2, browser and Staging: the homeowner sees the notice in the inbox (FIX-HO-017) after a real action on Staging (for example a technician assignment or a completed job); a preference change stops the next notice; a forced failure ends in a recorded manual resolution. With an external channel switched on, the run uses test addresses only and the provider's test mode.
3. Record the evidence with the actor, time and outcome for each step; no real customer data.

## Business Rules / Invariants

- Delivery failure never rolls back the business transaction (invariant 3); provider ambiguity never becomes success (section 17).
- Nothing marketing is sent; no payment notice exists (W7-C10).
- The run uses test data and no real person, address or phone number.

## Policy Decisions

Uses the policy versions and configuration the earlier requirements built; creates none.

## Authorization

Each actor acts only through its own session; cross-actor reads of notifications are negative-tested.

## API Contracts

No new routes.

## Events Published

None new.

## Events Consumed

Proves the FIX-ENG-004 consumers of the catalogue.

## Background Jobs

Proves `SendNotification` and `RetryDelivery` on Staging.

## Data Changes

Test data only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan following the FIX-VS-001 to FIX-VS-005 records.

## Acceptance Criteria

- [x] CI run of every catalogue notice passes, including consent withdrawal and duplicate delivery. Evidence: `apps/api/src/vs-010-notifications.integration.test.ts`, tests 0 (the proof is held to Engagement's own catalogue), 1 (every notice from its producer), 2 (duplicates), 3a and 3b (withdrawal), each over every entry.
- [ ] Staging run passes in the browsers the plan names.
- [ ] Forced delivery failure leaves the business record unchanged and ends in a recorded manual resolution. Proved in the repository for every catalogue notice (test 4 of the same suite) and on screens (`tests/e2e/src/specs/vs-010-notifications.spec.ts` test 4); the Staging run is left (plan section 8 item 4).
- [ ] Completion record lists the channels proved, the consumers handed on (payment, campaign) and any notice not yet covered.

## Tests

Set by the plan: the slice tests are the acceptance criteria.

## Out of Scope

- Marketing and lifecycle campaigns (FIX-VS-011, Wave 9).
- Payment notifications (Wave 6, not yet planned).
- Technician, contractor and operations notification screens unless OD-W7-18 adds them.

## Open Decisions

OD-W7-03, OD-W7-12, OD-W7-18, OD-W7-19.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As FIX-VS-004 and FIX-VS-005: independent review at the tier the plan assigns, CI on the exact head, the Staging run recorded, completion record. DONE only by the reconciliation after merge.
