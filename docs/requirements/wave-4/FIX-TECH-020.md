# FIX-TECH-020 - Technician: my jobs and setting the visit time

**Status:** IN PROGRESS (built on `req/FIX-TECH-020-my-jobs-visit-time`; plan `docs/implementation/FIX-TECH-020-plan.md`)  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 19 of 22 (approved 2026-11-24, founder round 20; see `docs/execution/wave-4/execution-sequence.md` and the lane plan in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Priority:** P0  
**Owner:** platform (client)  
**Participating domains:** Marketplace Fulfillment (through its routes)  
**Client applications:** Technician  
**Dependencies:** FIX-FUL-007, FIX-TECH-003, FIX-TECH-004  
**Required reading:** Technician App Specification (`docs/03-apps/technician-app-specification.md`); Client Experience Standard; `docs/implementation/FIX-TECH-003-plan.md`; `docs/implementation/FIX-TECH-004-plan.md` (D1 to D10, H1, H5); OD-W4-04; `docs/execution/wave-4/exit-readiness-plan.md` gaps G-3 (availability consumer), G-6

> Added to Wave 4 by founder round 20 on 2026-11-24 (`docs/01-business/founder-decisions/founder-round-20.md`, D-1), from the Wave 4 exit-readiness plan (`docs/execution/wave-4/exit-readiness-plan.md`; the owner's choice of 2026-11-24, Option A: the exit runs through the real screens). **READY for planning.** It has no plan and its body is not approved as written; sections left at "Set by the plan" are decided when it is planned. Dependencies are the real ones. No founder, legal or commercial value is invented here: every unknown is a register item with a fail-closed placeholder. Migration numbers are allotted by the lead, never picked by the builder.

## Business Objective

A technician finds every job assigned to them, including one a person assigned, and sets the visit time in the app.

## User / Actor

The assigned technician.

## Preconditions

- FIX-FUL-007 merged (`ListMyAssignments`, allowed actions).

## Primary Flow

1. Write the plan.
2. "My jobs": a list from `ListMyAssignments` (unscheduled first), linked from the header and the accepted-offer page; each job shows area, trade and the homeowner's windows.
3. "Set the visit time": on an unscheduled job, the technician picks a start inside a homeowner window; the client sends `scheduleAppointment` with the start and the end the server's arrival length implies only if the server states it, otherwise both ends typed (FIX-TECH-004 H5); the server decides lead time, overlap and eligibility; the outcome follows the existing settle table and intent store.
4. After scheduling, the job links to its appointment page (whose buttons come from the server).
5. Unit tests; browser tests against the real E2E composition.

## Business Rules / Invariants

- The client computes no allowance and no lead time; every refusal reads the server's code.
- No address, location or ETA.

## Policy Decisions

None.

## Authorization

Server-side; the screens show only the caller's own jobs.

## API Contracts

Consumes FIX-FUL-007's reads and the existing `scheduleAppointment`.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The TECH-003 and TECH-004 intent store (one key per submission, retried unchanged).

## Acceptance Criteria

- [ ] Against the real server, a technician accepts an offer, finds the job in "My jobs", sets the visit time, and sees the appointment with its allowed buttons.
- [ ] A staff-assigned job appears and can be scheduled.
- [ ] A double tap or a lost response schedules once.
- [ ] Accessibility baseline (axe) on the new screens.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Accept and decline (FIX-TECH-003); offline queueing of scheduling (only the two progress taps queue, FIX-TECH-005).

## Open Decisions

None blocking. OD-W4-04 A (round 12): the technician sets the visit time. Times stay shown in UTC with a label (FIX-TECH-004 H1) unless the FIX-FUL-007 reads carry the request's local zone, in which case the plan may show local time beside UTC (small); otherwise H1 stays registered and is not built here.

## Definition of Done

Plan approved, independent review at tier STANDARD, CI on the exact head, completion record. DONE only by the reconciliation after merge to `main`.
