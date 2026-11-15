# FIX-TECH-003 - Job-offer accept/decline

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 07 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`). Moved here from Wave 3 by W3-C3 (2026-11-08)  
**Priority:** P0  
**Owner:** platform  
**Participating domains:** Marketplace Fulfillment through the API  
**Client applications:** Technician  
**Dependencies:** FIX-FUL-002, FIX-FUL-004, FIX-TECH-002  
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let a technician accept or decline an offer, with the server's atomic acceptance as the only truth.

## User / Actor

Approved, active technicians.

## Preconditions

- Every dependency is DONE.
- The generated API client carries the DTOs this screen needs (FIX-HO-002 pattern).

## Primary Flow

1. Open an offer; show the context the policy allows.
2. Accept: send `AcceptJobOffer` with an idempotency key and show a pending state until the server confirms.
3. If another technician won, or the offer expired, show that plainly and return to the inbox.
4. Decline: send `DeclineJobOffer` with the closed reason list the server provides (OD-W4-02).
5. After acceptance show the assignment and what is revealed to the technician (OD-W4-09).

## Business Rules / Invariants

- Local acceptance is not final until confirmed (Technician App Specification journey 1).
- Retrying after a lost response returns the prior result, never a second assignment.
- A conflict is shown as a conflict, not silently merged.
- Decline reasons are a closed list from the server; free text only if the plan finds a source.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`AcceptJobOffer`, `DeclineJobOffer` (idempotent, versioned).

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

- [ ] Accept, decline, lost-race and expired states render correctly.
- [ ] A double-tap and a retry create one assignment (test against a real API).
- [ ] Pending state survives a reload and reconciles.
- [ ] E2E: two browsers accept the same offer; one wins.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Reschedule or cancel by the technician (OD-W4-10).
- Counter-offers or time proposals (no source).

## Open Decisions

OD-W4-02, OD-W4-09, OD-W4-10.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 and Wave 3 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
