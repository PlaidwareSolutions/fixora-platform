# FIX-FUL-008 - Marketplace Fulfillment: the suspended-assignee rule and the staff takeover (GAP-1, GAP-2)

**Status:** DRAFT  
**Wave:** 4 - Booking / Matching / Dispatch (proposed in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Sequence:** PROPOSED (lane B, after FIX-SUP-006; off the critical path)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner), Marketplace Supply (technician status, read port)  
**Client applications:** none (staff through the audited script, OD-W4-01)  
**Dependencies:** FIX-FUL-005, FIX-FUL-007 (the allowed-actions function), FIX-TECH-006 (the active-assignee proof)  
**Required reading:** `docs/01-business/founder-decisions/founder-round-17.md` (the suspended-but-assigned rule); `docs/implementation/FIX-VS-004-plan.md` section 7; OD-W4-10 (`docs/execution/wave-4/founder-decisions-needed.md`); OD-SVC-003-01 (`docs/execution/wave-5/founder-decisions-needed.md`); `docs/implementation/FIX-SVC-003-plan.md` D-5; Marketplace Fulfillment Domain Specification A-9

> DRAFT from the Wave 4 exit-readiness plan (owner decision of 2026-11-24, Option A). Not in the catalog yet. The rule is decided (round 17); the specification amendment's wording is closed in this requirement's plan. No cancellation fee, no-show or unfulfilled rule is invented.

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
- The end reason of an assignment is exposed so Service Execution can key its own rule on it (OD-SVC-003-01).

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

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The Service Execution half (rule N, Wave 5 plans).
- Cancellation, no-show and unfulfilled rules (OD-W4-10 rest).

## Open Decisions

D-6 (lead, sequencing). OD-SVC-003-01 is consumed by Wave 5, not here.

## Definition of Done

Plan approved, independent review at tier HIGH, CI on the exact head, contracts, matrix and specification amendment updated, completion record. DONE only by the reconciliation after merge to `main`.
