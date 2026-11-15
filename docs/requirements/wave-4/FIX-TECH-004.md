# FIX-TECH-004 - Schedule and appointment detail

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 08 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`). Moved here from Wave 3 by W3-C3 (2026-11-08)  
**Priority:** P0  
**Owner:** platform  
**Participating domains:** Marketplace Fulfillment and Marketplace Supply through the API  
**Client applications:** Technician  
**Dependencies:** FIX-FUL-002, FIX-FUL-004, FIX-TECH-002, FIX-TECH-003  
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Show a technician their upcoming appointments and one appointment's detail, and (if OD-W4-11 chooses so) let the technician set their own availability.

## User / Actor

Approved, active technicians.

## Preconditions

- Every dependency is DONE.
- The generated API client carries the DTOs this screen needs (FIX-HO-002 pattern).

## Primary Flow

1. List upcoming appointments with their state.
2. Show appointment detail: window, state, area, and the full address and contact once the assignment rules allow (OD-W4-09).
3. Show reschedule and cancel states the server reports; actions appear only if OD-W4-10 and FUL-002 allow them.
4. If OD-W4-11 selects the technician app, add an availability editor that calls the Supply `SetAvailability` command through the API and shows the result; if not, show read-only availability.

## Business Rules / Invariants

- Appointments are Fulfillment's; availability is Supply's. The client calls each through its owner's API and holds neither (Technician App Specification section 8).
- Availability is supply intent and creates no assignment (Supply invariant 5).
- Times are shown in the market's time zone as the server states (the plan sets the source).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

Reads `GetAppointment` and a schedule list; possibly Supply `SetAvailability`. List queries: ambiguity A-5.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour (polling or SSE through FIX-API-006), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Acceptance Criteria

- [ ] Schedule and detail render from server state.
- [ ] Availability entry (if chosen) round-trips and fires `TECHNICIAN_AVAILABILITY_CHANGED` through Supply.
- [ ] Address and contact appear only after assignment.
- [ ] Accessibility baseline met.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- En-route and arrival actions (FIX-TECH-005).
- Work, scope, evidence (Wave 5).
- Calendar sync with external calendars (no source).

## Open Decisions

OD-W4-04, OD-W4-09, OD-W4-10, OD-W4-11.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 and Wave 3 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
