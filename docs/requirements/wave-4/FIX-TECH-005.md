# FIX-TECH-005 - En-route/arrival workflow

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 11 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`)  
**Priority:** P0  
**Owner:** platform  
**Participating domains:** Marketplace Fulfillment through the API  
**Client applications:** Technician  
**Dependencies:** FIX-TECH-004, FIX-FUL-002, FIX-FUL-003, FIX-FUL-004  
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let a technician mark themselves en route and arrived through explicit state transitions, so that the homeowner's tracking has authoritative events behind it.

## User / Actor

Approved, active technicians with a scheduled appointment.

## Preconditions

- Every dependency is DONE.
- The generated API client carries the DTOs this screen needs (FIX-HO-002 pattern).

## Primary Flow

1. From appointment detail, offer `MarkTechnicianEnRoute` when the server says the appointment can start.
2. Show navigation hand-off to the device's maps app by address (no routing vendor; OD-W4-06).
3. Offer `MarkTechnicianArrived` and show the server-confirmed arrival.
4. If OD-W4-05 allows location capture, ask for permission at the moment of use, send location only while en route, and stop on arrival; otherwise send none.

## Business Rules / Invariants

- Location supports operations but does not replace explicit state transitions (Technician App Specification journey 2).
- Location is purpose-limited and ephemeral (Fulfillment invariant 5); the default is none (OD-W4-05).
- A transition refused by the server is shown with its reason; the client does not guess.
- Queued offline taps carry their original time and are re-validated on reconnect; a stale one is reviewed, not merged silently (Technician App Specification journey 7).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`MarkTechnicianEnRoute`, `MarkTechnicianArrived`, and `UpdateOperationalLocation` only if OD-W4-05 allows.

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

- [ ] En-route and arrival transitions round-trip and publish their events.
- [ ] With location disallowed, the app requests no permission and sends no coordinates (tested).
- [ ] Offline queue replays correctly or surfaces a conflict.
- [ ] Accessibility baseline met.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Findings, scope, evidence, completion (Wave 5).
- Background location (a native-client question per the Day-4 architecture).

## Open Decisions

OD-W4-05, OD-W4-06.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 and Wave 3 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
