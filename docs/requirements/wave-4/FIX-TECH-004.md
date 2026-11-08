# FIX-TECH-004 - Schedule and appointment detail

**Status:** DRAFT  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** moved out of Wave 3 by correction W3-C3 (founder round 8, 2026-11-08); sequenced when its wave is planned  
**Priority:** P0  
**Owner:** platform  
**Participating domains:** Marketplace Fulfillment through the API  
**Client applications:** Technician  
**Dependencies:** FIX-FUL (Wave 4)  
**Required reading:** Technician App Specification; Client Experience Standard; FIX-HO-001 record; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`

> Early draft from the Wave 3 outline. It is not approved and has no plan. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal). Its move out of Wave 3 is a proposal (W3-C3, OD-W3-12); the sequence approval of 2026-11-07 does not cover it.

## Business Objective

As the catalog title. **Cannot be finished in Wave 3.** Appointments are Fulfillment's. Availability entry could join it (G-3).

## User / Actor

Technicians.

## Primary Flow

1. Proposed: move to Wave 4 (W3-C3), or keep an empty-state screen (OD-W3-12).

## Business Rules / Invariants

- Appointments are Fulfillment's. Availability entry could join it (G-3).

## Policy Decisions

None.

## Authorization

Server-side.

## API Contracts

Waits for Fulfillment.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] Written when OD-W3-12 is answered.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Everything until OD-W3-12 is answered.

## Open Decisions

OD-W3-12

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.
