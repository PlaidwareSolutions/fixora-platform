# FIX-HO-008 - Create service request / booking

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 09 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`)  
**Priority:** P1  
**Owner:** platform  
**Participating domains:** Marketplace Fulfillment, Diagnosis & AI and Home Intelligence through the API  
**Client applications:** Homeowner  
**Dependencies:** FIX-FUL-002, FIX-FUL-004, FIX-FUL-005, FIX-HO-007, FIX-DIAG-005, FIX-HOME-006  
**Required reading:** Homeowner App Specification (sections 2 to 8, 10, 11, 14, 16 to 22); Client Experience Standard; FIX-HO-001 and FIX-HO-007 records; ADR-0013; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let a homeowner turn a diagnosis result into a service request and choose availability and preferences, with no price, payment or promise of a technician the system cannot yet make.

## User / Actor

Homeowners who own the case and the property.

## Preconditions

- Every dependency is DONE.
- The generated API client carries the DTOs this screen needs (FIX-HO-002 pattern).

## Primary Flow

1. From a result where the server offers professional help (FIX-HO-007 step 5), start a request. The booking action stays hidden when the server does not offer it.
2. Collect availability windows and preferences in the shape OD-W4-04 sets; show only server-allowed choices.
3. Confirm: send `CreateServiceRequest` with an idempotency key; show 'looking for a technician' with honest wording about what is and is not yet confirmed.
4. Show the outcome states: matching, waiting for a person (manual dispatch), no technician available, cancelled.

## Business Rules / Invariants

- Out-of-area homeowners keep the waitlist path (FD-01 statement 7); the request is refused outside the served zones.
- The screen shows no price, estimate or payment request (OD-W2-06, decided in Wave 2: no figures; OD-W4-08).
- Safety escalations and non-supported trades never reach booking (OD-W4-12).
- 'Booking' wording is governed server data and not for release until approved (OD-W4-08, counsel).
- The client does not infer a successful booking from a client event (Homeowner App Specification section on state).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`CreateServiceRequest`, `GetServiceRequest`; cancel the request is OD-W4-10 and ambiguity A-1.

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

- [ ] A request can be created from an eligible result and not from an ineligible one.
- [ ] Retry creates one request.
- [ ] Out-of-area and unsupported cases show the correct alternative and create nothing.
- [ ] No price or payment text appears anywhere.
- [ ] Accessibility baseline met.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Payment, deposits, price ranges (Wave 6; OD-W4-08).
- Choosing a specific technician (no source).
- Notifications (Wave 7).

## Open Decisions

OD-W4-04, OD-W4-08, OD-W4-10, OD-W4-12.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 and Wave 3 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
