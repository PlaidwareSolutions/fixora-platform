# FIX-FUL-007 - Marketplace Fulfillment: the visit read model (allowed actions, the request's appointment, the technician's jobs)

**Status:** IN PROGRESS (built on `req/FIX-FUL-007-visit-read-model`; plan `docs/implementation/FIX-FUL-007-plan.md`)  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 16 of 22 (approved 2026-11-24, founder round 20; see `docs/execution/wave-4/execution-sequence.md` and the lane plan in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner)  
**Client applications:** Homeowner (the appointment taken from the request); Technician (no change: it already reads the words)  
**Dependencies:** FIX-FUL-002, FIX-FUL-003, FIX-FUL-005, FIX-HO-009, FIX-HO-010, FIX-TECH-004, FIX-TECH-005  
**Required reading:** Marketplace Fulfillment Domain Specification sections 5, 7, 8 and amendments; `docs/implementation/FIX-TECH-004-plan.md` (D3, H2, H4); `docs/implementation/FIX-TECH-005-plan.md` (D2, H2); `docs/implementation/FIX-HO-009-plan.md` (H-1, H-3); `docs/implementation/FIX-HO-010-plan.md`; OD-W4-04, OD-W4-10; `docs/execution/wave-4/exit-readiness-plan.md` gaps G-4, G-6, G-7

> Added to Wave 4 by founder round 20 on 2026-11-24 (`docs/01-business/founder-decisions/founder-round-20.md`, D-1), from the Wave 4 exit-readiness plan (`docs/execution/wave-4/exit-readiness-plan.md`; the owner's choice of 2026-11-24, Option A: the exit runs through the real screens). **READY for planning.** It has no plan and its body is not approved as written; sections left at "Set by the plan" are decided when it is planned. Dependencies are the real ones. No founder, legal or commercial value is invented here: every unknown is a register item with a fail-closed placeholder. Migration numbers are allotted by the lead, never picked by the builder.

## Business Objective

The screens already built for the visit work against the real server: the technician sees "I'm on my way" and "I've arrived" when they are allowed, the homeowner sees reschedule and cancel when allowed and finds the appointment from the request, and a technician can list every job assigned to them.

## User / Actor

The assigned technician; the homeowner.

## Preconditions

None beyond the dependencies.

## Primary Flow

1. Write the plan.
2. One Fulfillment function computes the allowed actions of an appointment for a viewer from the state machines, the scheduling version's reschedule allowance and the assignee (so FIX-FUL-008 changes one place).
3. Technician appointment reads (`listMyAppointments` and a new technician single read, closing FIX-TECH-004 H4) carry a list of words (`MARK_EN_ROUTE`, `MARK_ARRIVED`, `RESCHEDULE`, `CANCEL`); the homeowner's `getAppointment` carries the object shape of FIX-HO-009 H-3; the contract names a schema per audience.
4. The homeowner's `ServiceRequestResponse` carries the current appointment id (FIX-HO-009 H-1); the homeowner request page reads it instead of the address.
5. `ListMyAssignments` for the technician: active assignments, offer-born and staff-assigned, with area, trade and the homeowner's windows (area-level only, OD-W4-09).
6. Contract, matrix rows, specification amendment.

## Business Rules / Invariants

- An action is listed only when the command would accept it now; a test compares both for every state.
- No address, contact, location or ETA (OD-W4-05, 06, 09 fail closed).
- The client still infers nothing from a state word.

## Policy Decisions

Reads the scheduling version's reschedule allowance; no new value.

## Authorization

Technician reads for the assignee only; homeowner reads for the household; set by the plan with matrix rows.

## API Contracts

Additive fields on existing responses, one or two new technician reads; set by the plan.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Reads only; set by the plan.

## Acceptance Criteria

- [ ] Against the real server, the technician appointment page shows exactly the server-allowed buttons in every state, and the homeowner sees reschedule and cancel exactly when allowed.
- [ ] The homeowner appointment card appears from the request with no appointment id in the address.
- [ ] A staff-assigned request appears in the technician's assignments.
- [ ] The allowed actions never list an action the command refuses (matrix).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Technician screens for jobs and scheduling (FIX-TECH-020).
- GAP-1 and GAP-2 (FIX-FUL-008).

## Open Decisions

None blocking (OD-W4-09, OD-W4-10 stay fail-closed). Raised by the plan: OD-FUL-007-01 (how a homeowner is offered a replacement time; fails closed: no replacement window is offered).

## Definition of Done

Plan approved, independent review at tier HIGH, CI on the exact head, contracts and specification amendment updated, completion record. DONE only by the reconciliation after merge to `main`.
