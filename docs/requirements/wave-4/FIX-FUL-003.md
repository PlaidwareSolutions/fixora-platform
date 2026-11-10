# FIX-FUL-003 - Marketplace Fulfillment: state-machine and invariant enforcement

**Status:** DONE (merged with its pull request; see the plan's review chain)  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 02 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner of the `fulfillment` schema)  
**Client applications:** none  
**Dependencies:** FIX-FUL-001  
**Required reading:** Marketplace Fulfillment Domain Specification (`docs/04-domains/05-marketplace-fulfillment.md`) (sections 1 to 8, 12, 13, 17 to 19, 22, 24); Data Architecture sections 5 to 10, 15 to 17 and 25; FIX-SUP-001 to FIX-SUP-005 records (the pattern to repeat); ADR-0010, ADR-0011, ADR-0012; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Enforce the three state machines of specification section 5 and the six invariants of section 6 inside the domain, so that no caller can set a status directly.

## User / Actor

No end-user actor. Callers are the application layer of FIX-FUL-002.

## Preconditions

- FIX-FUL-001 is DONE.

## Primary Flow

1. Write `docs/implementation/FIX-FUL-003-plan.md`.
2. Implement the `ServiceRequest` machine (`CREATED -> MATCHING -> OFFERING -> ASSIGNED -> SCHEDULED`, with `MANUAL_DISPATCH`, `CANCELLED`, `UNFULFILLED` exits), the `JobOffer` machine (`CREATED -> OFFERED -> ACCEPTED | DECLINED | EXPIRED | WITHDRAWN`) and the `Appointment` machine (`UNSCHEDULED -> SCHEDULED -> CONFIRMED -> EN_ROUTE -> ARRIVED`, with `RESCHEDULED`, `CANCELLED`, `NO_SHOW`) as pure functions with an explicit operation per transition.
3. Implement invariants 1 to 6 as checks that take their inputs (eligibility result, scope, actor kind) as arguments, as FIX-SUP-003 took the decider scope.
4. Record every refused transition with a stable machine-readable code.

## Business Rules / Invariants

- Every transition has an explicit operation and a test; a status is never set outside it (specification section 5).
- A transition not in the specification is refused. Where the specification lists a state with no entering operation (for example `WITHDRAWN`, `UNFULFILLED`), the plan records the gap and builds the entry only if a source defines it (ambiguities A-1 and A-2 in the outline).
- Acceptance of an offer succeeds for exactly one technician when two accept together (invariant 3); the guard is a compare-and-set or unique constraint, not an in-memory check.
- Ranking input cannot change an eligibility refusal (invariant 4).
- Manual dispatch applies the same eligibility checks unless an explicitly authorised, audited policy override exists (invariant 6). The override path is defined here as an input; it is built only if the plan finds a source that authorises it, and until then the check cannot be bypassed.

## Policy Decisions

None decided here: eligibility and rule values arrive as inputs.

## Authorization

None: pure domain rules. Authorization is FIX-FUL-002 and FIX-FUL-005.

## API Contracts

None.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None beyond FIX-FUL-001. A small expand migration only if the plan finds a missing constraint.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] Every allowed transition has a passing test and every disallowed pair a refusal test.
- [ ] A concurrency test shows exactly one of two simultaneous acceptances wins.
- [ ] A test shows a low-ranked eligible candidate and a high-ranked ineligible one are treated by eligibility first.
- [ ] Manual dispatch of an ineligible technician is refused in a test.
- [ ] Architecture dependency tests pass.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Persistence of operations and events (FIX-FUL-002, 004).
- Cancellation consequences (OD-W4-10).
- Appointment window shape (OD-W4-04).

## Open Decisions

OD-W4-04 and OD-W4-10 supply values to inputs only; none blocks the machines.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
