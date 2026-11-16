# FIX-HO-010 - Technician ETA/status

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 12 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`)  
**Priority:** P1  
**Owner:** platform  
**Participating domains:** Marketplace Fulfillment through the API  
**Client applications:** Homeowner  
**Dependencies:** FIX-HO-009, FIX-TECH-005, FIX-FUL-004, FIX-API-006  
**Required reading:** Homeowner App Specification (sections 2 to 8, 10, 11, 14, 16 to 22); Client Experience Standard; FIX-HO-001 and FIX-HO-007 records; ADR-0013; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Show the homeowner when the technician is on the way and has arrived, with an ETA only if its source is decided.

## User / Actor

Homeowners who own the request.

## Preconditions

- Every dependency is DONE.
- The generated API client carries the DTOs this screen needs (FIX-HO-002 pattern).

## Primary Flow

1. Subscribe to status through polling or SSE (FIX-API-006) and show 'on the way' and 'arrived' from authoritative events.
2. Show an ETA only if the server provides one and OD-W4-06 has a source; otherwise show only the appointment window.
3. Show a stale or unknown state honestly ('we don't have an update') instead of a guess.

## Business Rules / Invariants

- Realtime is a projection; assignment and arrival are server authoritative (Homeowner App Specification journey 4).
- The map and live location are shown only if OD-W4-05 allows; the default is none.
- No ETA invented client-side.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`GetTechnicianETA`, status stream.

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

- [ ] En-route and arrival appear within the polling or SSE interval after the technician acts (E2E with FIX-TECH-005).
- [ ] With no ETA source, no ETA is shown.
- [ ] A dropped connection degrades to polling and then to a stale notice.
- [ ] Accessibility baseline met.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Live map (unless OD-W4-05 allows it and the plan says so).
- Push or SMS (Wave 7).

## Open Decisions

OD-W4-05, OD-W4-06.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 and Wave 3 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
