# FIX-TECH-002 - Job-offer inbox

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 06 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`). Moved here from Wave 3 by W3-C3 (2026-11-08)  
**Priority:** P0  
**Owner:** platform  
**Participating domains:** Marketplace Fulfillment and Marketplace Supply through the API  
**Client applications:** Technician  
**Dependencies:** FIX-FUL-001 to FIX-FUL-005, FIX-SUP-005, FIX-TECH-001  
**Required reading:** Technician App Specification (sections 1 to 8, 10, 11, 14, 16 to 22); Client Experience Standard; FIX-HO-001 and FIX-TECH-001 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Show an approved, active technician the job offers that are open to them, how long each stays open, and a clear empty or blocked state, in the Technician app.

## User / Actor

Approved, active technicians (a contractor administrator does not see a technician's offers unless the plan finds a source that says so).

## Preconditions

- Every dependency is DONE.
- The generated API client carries the DTOs this screen needs (FIX-HO-002 pattern).

## Primary Flow

1. Fetch the technician's open offers through the generated client and render them with the expiry the server states.
2. Render an offer list that shows area-level information only until acceptance, as the server DTO carries it (OD-W4-09).
3. Show a blocked state with the reason when the technician is not eligible (credential or insurance state, suspension), so no one travels unnecessarily (Technician App Specification section 3).
4. Refresh by polling or SSE; the badge count is a projection that reconciles with the server.
5. Show a plain empty state when there are no offers; this is the normal state while no matching policy is active.

## Business Rules / Invariants

- Offers do not exist before Fulfillment; the screen shows only what FUL-002's queries return.
- An expired or withdrawn offer is shown as such and cannot be acted on.
- No distance, price or earnings figure is displayed unless the DTO carries one (OD-W4-03, OD-W4-08).
- The client never computes eligibility.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

Reads `GetJobOffer` and an offer-list query. A list query is not in specification section 8; the plan records whether FUL-002 adds it by amendment (ambiguity A-5).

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

- [ ] Open offers render with server-stated expiry; expired ones are inert.
- [ ] Blocked and empty states render with the server's reason.
- [ ] No address beyond the policy allowance appears in DOM, network response or logs.
- [ ] Accessibility and responsive baseline met for the new screens.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Accept or decline (FIX-TECH-003).
- Notifications and push (Wave 7; OD-W4-07).
- Earnings (Wave 6).

## Open Decisions

OD-W4-02, OD-W4-07, OD-W4-09.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 and Wave 3 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
