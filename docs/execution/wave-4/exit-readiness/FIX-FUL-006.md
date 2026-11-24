# FIX-FUL-006 - Marketplace Fulfillment: booking from a published result (the booking offer)

**Status:** DRAFT  
**Wave:** 4 - Booking / Matching / Dispatch (proposed in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Sequence:** PROPOSED (lane C, after FIX-DIAG-010)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner), Diagnosis & AI (case status and trade, read port), Home Intelligence (property area, read port), Trust & Risk (the scheduling version)  
**Client applications:** Homeowner (the offer's source only)  
**Dependencies:** FIX-FUL-002, FIX-HO-008, FIX-DIAG-010 (unless D-2b is B), FIX-SUP-006, FIX-HOME-006  
**Required reading:** Marketplace Fulfillment Domain Specification (`docs/04-domains/05-marketplace-fulfillment.md`) sections 7, 8, 12 and amendments; ADR-0010, ADR-0011 (S4); `docs/implementation/FIX-HO-008-plan.md` (D1, D3, H-1 to H-3); `apps/homeowner/src/lib/booking/offer.ts`; OD-W4-04, OD-W4-08, OD-W4-12; `docs/execution/wave-4/exit-readiness-plan.md` gaps G-2, G-7, G-8, G-12 and decisions D-2b, D-4, D-9

> DRAFT from the Wave 4 exit-readiness plan (owner decision of 2026-11-24, Option A). Not in the catalog yet. The offered-window shape and hours are the founder's (D-4): they are policy data in the scheduling version, never constants; Staging uses a labelled fixture until answered.

## Business Objective

A homeowner looking at a published result sees "Request a technician" exactly when the server will accept a booking, picks from times the server offers, and can get back to a request they already made.

## User / Actor

The homeowner (household owner of the property).

## Preconditions

- A scheduling version is active for the property's area (with the D-4 window shape).

## Primary Flow

1. Write the plan.
2. A Fulfillment read `GetBookingOffer` for a case, composed in `apps/api`: present only when the case awaits the decision, the result carries a bookable trade, the property is in an area with an active scheduling version, and at least one window exists; it returns `property_id`, `trade_code`, `urgency` (`STANDARD`, OD-W4-12), `max_windows`, `allowed_windows` (from the version's lead, horizon and offered-window shape), `notice` (null while OD-W4-08 is open) and the case's existing requests (id and state).
3. The scheduling policy schema gains the offered-window shape (additive, versioned).
4. The homeowner app reads the offer from this route; `lib/booking/offer.ts` keeps every rule; the result page lists existing requests with a link.
5. Contract, matrix rows, Fulfillment specification amendment.

## Business Rules / Invariants

- The offer never promises what the create command would refuse: both use the same scheduling evaluation.
- No price, payment or commitment text (OD-W4-08 fails closed).
- Diagnosis's response is not extended with Fulfillment data.

## Policy Decisions

The offered-window shape (new field of `fulfillment.scheduling`, founder value, D-4).

## Authorization

`service-request.create` on the property; another household is refused like an unknown case.

## API Contracts

One new read; set by the plan.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

A read; correlation ids as usual. Set by the plan.

## Acceptance Criteria

- [ ] With no active scheduling version, no offer and no button; with one, the button and the server's windows; a booking from any offered window is accepted.
- [ ] A homeowner returns from the result to their existing request.
- [ ] The homeowner booking browser test runs against the real server (no stubbed origin).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Preferences (FIX-HO-008 H-2); urgent booking; a per-case limit (unless D-9 is B).

## Open Decisions

D-2b, D-4, D-9 of the exit-readiness plan; OD-W4-08.

## Definition of Done

Plan approved, independent review at tier HIGH, CI on the exact head, contracts, policy schema and specification amendment updated, completion record. DONE only by the reconciliation after merge to `main`.
