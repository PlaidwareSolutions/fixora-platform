# FIX-FUL-006 - Marketplace Fulfillment: booking from a published result (the booking offer)

**Status:** IN PROGRESS (plan `docs/implementation/FIX-FUL-006-plan.md`; built on `req/FIX-FUL-006-booking-offer`)  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 18 of 22 (approved 2026-11-24, founder round 20; see `docs/execution/wave-4/execution-sequence.md` and the lane plan in `docs/execution/wave-4/exit-readiness-plan.md`)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner), Diagnosis & AI (case status and trade, read port), Home Intelligence (property area, read port), Trust & Risk (the scheduling version)  
**Client applications:** Homeowner (the offer's source only)  
**Dependencies:** FIX-FUL-002, FIX-FUL-005, FIX-HO-008, FIX-HOME-006, FIX-DIAG-010, FIX-SUP-006  
**Required reading:** Marketplace Fulfillment Domain Specification (`docs/04-domains/05-marketplace-fulfillment.md`) sections 7, 8, 12 and amendments; ADR-0010, ADR-0011 (S4); `docs/implementation/FIX-HO-008-plan.md` (D1, D3, H-1 to H-3); `apps/homeowner/src/lib/booking/offer.ts`; OD-W4-04, OD-W4-08, OD-W4-12; `docs/execution/wave-4/exit-readiness-plan.md` gaps G-2, G-7, G-8, G-12 and decisions D-2b, D-4, D-9

> Added to Wave 4 by founder round 20 on 2026-11-24 (`docs/01-business/founder-decisions/founder-round-20.md`, D-1), from the Wave 4 exit-readiness plan (`docs/execution/wave-4/exit-readiness-plan.md`; the owner's choice of 2026-11-24, Option A: the exit runs through the real screens). **READY for planning.** It has no plan and its body is not approved as written; sections left at "Set by the plan" are decided when it is planned. Dependencies are the real ones. No founder, legal or commercial value is invented here: every unknown is a register item with a fail-closed placeholder. Migration numbers are allotted by the lead, never picked by the builder.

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
   *Note 2026-11-24 (FIX-FUL-006 plan D-1):* `fulfillment.scheduling` is frozen from its first merge (ADR-0010 PE-17), so the blocks are the separate, versioned, geography-scoped policy `fulfillment.booking-blocks`; founder round 20 asked only for policy or configuration values that can differ per region.
4. The homeowner app reads the offer from this route; `lib/booking/offer.ts` keeps every rule; the result page lists existing requests with a link.
5. Contract, matrix rows, Fulfillment specification amendment.

## Business Rules / Invariants

- The offer never promises what the create command would refuse: both use the same scheduling evaluation.
- No price, payment or commitment text (OD-W4-08 fails closed).
- Diagnosis's response is not extended with Fulfillment data.

## Policy Decisions

The homeowner's booking blocks (OD-W4-17, founder round 20, D-4): **decided shape**, a morning and an afternoon block per day; **owner-accepted starting values**, 8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday. The values are a new field of the versioned `fulfillment.scheduling` policy (ADR-0010), scoped so they can differ per region, never a code constant; the lead confirms the exact hours and days with the owner before real homeowners book. The technician then places the 120-minute arrival window inside a chosen block (OD-W4-04).

*Note 2026-11-24 (FIX-FUL-006 plan D-1):* the values are held in the separate policy `fulfillment.booking-blocks`, not as a field of `fulfillment.scheduling` (frozen from its first merge, ADR-0010 PE-17); this satisfies round 20's "held as policy or configuration values, never as code constants, so they can differ per region".

**Time zone (an item for this requirement's plan).** The blocks are in the local time of the property's service region. The data model holds an IANA zone on the market, not on the region (`home.markets.time_zone`, migration `0017_home-geography.sql`; a service region belongs to one market through `market_id`), and the property geography read already exposes `time_zone`. The plan settles how the booking offer reads it (through the Home Intelligence port the route already uses for the property's area) and states the rule for a property with no resolvable zone (fail closed: no offer).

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
- [ ] A homeowner returns from the result to their existing request (this is the homeowner's way back to a request; no separate request list is built).
- [ ] The offered blocks follow the active scheduling version's values in the property's local time, and a new version changes them without a deploy.
- [ ] The homeowner booking browser test runs against the real server (no stubbed origin).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Preferences (FIX-HO-008 H-2); urgent booking; a per-case limit (unless D-9 is B).

## Open Decisions

None blocking. D-4 decided (OD-W4-17, round 20); D-2b and D-9 lead-adopted (round 20: the reviewer names the trade; no per-result limit, existing requests shown). OD-W4-08 stays fail-closed (`notice` null).

## Definition of Done

Plan approved, independent review at tier HIGH, CI on the exact head, contracts, policy schema and specification amendment updated, completion record. DONE only by the reconciliation after merge to `main`.
