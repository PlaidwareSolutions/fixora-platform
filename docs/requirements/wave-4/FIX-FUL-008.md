# FIX-FUL-008 - Marketplace Fulfillment: the suspended-assignee rule and the staff takeover (GAP-1, GAP-2)

**Status:** IN PROGRESS (built on `req/FIX-FUL-008-gap1-gap2`; plan `docs/implementation/FIX-FUL-008-plan.md`)  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 20 of 22 (approved 2026-11-24, founder round 20; see `docs/execution/wave-4/execution-sequence.md` and the lane plan in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner), Marketplace Supply (technician status, read port)  
**Client applications:** none (staff through the audited script, OD-W4-01)  
**Dependencies:** FIX-FUL-005, FIX-FUL-007, FIX-TECH-006  
**Required reading:** `docs/01-business/founder-decisions/founder-round-17.md` (the suspended-but-assigned rule); `docs/implementation/FIX-VS-004-plan.md` section 7; OD-W4-10 (`docs/execution/wave-4/founder-decisions-needed.md`); OD-SVC-003-01 (`docs/execution/wave-5/founder-decisions-needed.md`); `docs/implementation/FIX-SVC-003-plan.md` D-5; Marketplace Fulfillment Domain Specification A-9

> Added to Wave 4 by founder round 20 on 2026-11-24 (`docs/01-business/founder-decisions/founder-round-20.md`, D-1), from the Wave 4 exit-readiness plan (`docs/execution/wave-4/exit-readiness-plan.md`; the owner's choice of 2026-11-24, Option A: the exit runs through the real screens). **READY for planning.** It has no plan and its body is not approved as written; sections left at "Set by the plan" are decided when it is planned. Dependencies are the real ones. No founder, legal or commercial value is invented here: every unknown is a register item with a fail-closed placeholder. Migration numbers are allotted by the lead, never picked by the builder.

## Business Objective

A suspended technician cannot move a visit forward, and a person can take over a flagged assigned request and give it to another technician.

## User / Actor

Platform staff; the (suspended) assigned technician.

## Preconditions

- FIX-FUL-007 merged.

## Primary Flow

1. Write the plan and the specification amendment.
2. GAP-1: schedule, reschedule, cancel, en route and arrived refuse a non-`ACTIVE` assignee with the brief route's proof; the allowed actions reflect it; the frozen visit is listed for a person.
3. GAP-2: one audited staff transition `ASSIGNED`/`SCHEDULED -> MANUAL_DISPATCH` under `/manage/` (actor, reason): the assignment ends with a stated end reason, open offers are withdrawn, a scheduled appointment is cancelled by the system; `assignTechnician` then resolves.
4. The two `test.fails` pins of `apps/api/src/vs-004-book-match-dispatch.integration.test.ts` become matrix rows; staff script entry.

## Business Rules / Invariants

- Eligibility is checked again on the new assignment, never waived.
- **Why an assignment ended is exposed** (a closed end reason on the assignment read and on the event that ends it, distinguishing the staff takeover from the other ends). Service Execution's cancellation rule N, decided by the founder on 2026-11-24 and being recorded by the FIX-SVC-002 change (OD-SVC-003-01), closes a superseded work order only when Fulfillment has ended its assignment through this takeover; it depends on this field. The plan confirms the wording with the FIX-SVC-002 record before the contract is fixed.

## Policy Decisions

None new.

## Authorization

The takeover needs a dispatch staff permission and a recent sign-in; set by the plan.

## API Contracts

One new staff route; refusal codes on five technician routes.

## Events Published

Set by the plan (the existing assignment-ended and manual-dispatch events, if they fit).

## Events Consumed

None new.

## Background Jobs

None.

## Data Changes

Set by the plan (an assignment end reason, if not already stored).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The takeover is audited with actor, authority, reason, before and after.

## Acceptance Criteria

- [ ] A suspended assignee is refused on all five routes and sees no buttons.
- [ ] Staff take over a `SCHEDULED` flagged request and assign another eligible technician.
- [ ] The two pins are matrix rows and green.
- [ ] The assignment read and the ending event state why the assignment ended; a test pins the takeover's reason.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The Service Execution half (rule N, Wave 5 plans).
- *Amended 2026-11-24 (FIX-FUL-008 review m4):* except the narrowing of Service Execution's existing supersession predicate to the takeover's end reason, which the FIX-SVC-002 amendment and its hand-off H-4 assign to this builder (plan D-14).
- Cancellation, no-show and unfulfilled rules (OD-W4-10 rest).

## Open Decisions

None blocking. The rule is round 17's; building it now is D-6, lead-adopted in round 20. OD-SVC-003-01 (rule N) is consumed by Wave 5 (FIX-SVC-002, FIX-SVC-004), which depends on the end reason above.

## Definition of Done

Plan approved, independent review at tier HIGH, CI on the exact head, contracts, matrix and specification amendment updated, completion record. DONE only by the reconciliation after merge to `main`.
