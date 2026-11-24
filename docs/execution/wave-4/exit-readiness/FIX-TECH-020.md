# FIX-TECH-020 - Technician: my jobs and setting the visit time

**Status:** DRAFT  
**Wave:** 4 - Booking / Matching / Dispatch (proposed in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Sequence:** PROPOSED (lane D, after FIX-FUL-007; on the critical path)  
**Priority:** P0  
**Owner:** platform (client)  
**Participating domains:** Marketplace Fulfillment (through its routes)  
**Client applications:** Technician  
**Dependencies:** FIX-FUL-007, FIX-TECH-003, FIX-TECH-004  
**Required reading:** Technician App Specification (`docs/03-apps/technician-app-specification.md`); Client Experience Standard; `docs/implementation/FIX-TECH-003-plan.md`; `docs/implementation/FIX-TECH-004-plan.md` (D1 to D10, H1, H5); OD-W4-04; `docs/execution/wave-4/exit-readiness-plan.md` gaps G-3 (availability consumer), G-6

> DRAFT from the Wave 4 exit-readiness plan (owner decision of 2026-11-24, Option A). Not in the catalog yet. Who sets the visit time is decided (OD-W4-04 A: the assigned technician picks the 2-hour arrival window inside the homeowner's windows).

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

None blocking.

## Definition of Done

Plan approved, independent review at tier STANDARD, CI on the exact head, completion record. DONE only by the reconciliation after merge to `main`.
