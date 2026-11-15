# FIX-HO-009 - Assignment and appointment tracking

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 10 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`)  
**Priority:** P1  
**Owner:** platform  
**Participating domains:** Marketplace Fulfillment through the API  
**Client applications:** Homeowner  
**Dependencies:** FIX-HO-008, FIX-FUL-002, FIX-FUL-004  
**Required reading:** Homeowner App Specification (sections 2 to 8, 10, 11, 14, 16 to 22); Client Experience Standard; FIX-HO-001 and FIX-HO-007 records; ADR-0013; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Show the homeowner their service request's progress, the assigned technician as far as policy shows them, and the appointment.

## User / Actor

Homeowners who own the request.

## Preconditions

- Every dependency is DONE.
- The generated API client carries the DTOs this screen needs (FIX-HO-002 pattern).

## Primary Flow

1. Show request state (matching, offering, assigned, scheduled, needs a person) with plain words.
2. On assignment, show the technician's name and the fields the policy allows, and the appointment window.
3. Show reschedule and cancel only as the server allows (OD-W4-04, OD-W4-10).
4. Show the manual-dispatch state honestly: a person at Fixora is working on it.

## Business Rules / Invariants

- Assignment and appointment are server authoritative; realtime is projection (Homeowner App Specification journey 4).
- Technician personal data shown to the homeowner is limited to what policy allows (the plan lists the fields; no value is invented).
- No ETA or live location in this requirement (FIX-HO-010).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`GetServiceRequest`, `GetAssignment`, `GetAppointment`; `RescheduleAppointment` and `CancelAppointment` if allowed.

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

- [ ] States render from server data; the page matches the server after reload.
- [ ] Only the owning homeowner can read; others are refused.
- [ ] Cancel and reschedule appear only when allowed and round-trip correctly.
- [ ] Accessibility baseline met.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- ETA and live status (FIX-HO-010).
- Scope and approvals (Wave 5).
- Reminder messages (Wave 7).

## Open Decisions

OD-W4-04, OD-W4-09, OD-W4-10.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 and Wave 3 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
