# FIX-SUP-004 - Marketplace Supply: canonical events and consumers

**Status:** READY  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 05 (approved 2026-11-07)  
**Priority:** P0  
**Owner:** marketplace-supply  
**Participating domains:** Marketplace Supply; Trust & Risk events consumed  
**Client applications:** none  
**Dependencies:** FIX-SUP-002, FIX-ID-004, FIX-RISK-004, FIX-DATA-007, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004  
**Required reading:** Marketplace Supply Domain Specification; ADR-0011, ADR-0012; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`; Canonical Event Catalog

> Early draft from the Wave 3 outline, READY for planning: its place in the sequence was approved by the owner on 2026-11-07. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal).

## Business Objective

Publish the fourteen events of specification section 9 through the outbox, consume the section 10 events idempotently, and run the expiry scans.

## User / Actor

The outbox, consumers and scheduled jobs.

## Primary Flow

1. Register the event schemas and fill `contracts/events.ts`.
2. Write each event in the transaction of its state change.
3. Consume `POLICY_VERSION_ACTIVATED`, `ELIGIBILITY_BLOCK_CREATED` and `ELIGIBILITY_BLOCK_CLEARED`.
4. Add `CredentialExpirationScan` and `InsuranceExpirationScan`, taking each credential through `EXPIRING` to `EXPIRED`; the warning window is a governed setting.
5. Register `supply.aggregate_operations` for expiry (FD-14 statement 8, 30 days; FIX-SUP-001 D-17).

## Business Rules / Invariants

- `CLAIM_OPENED` has no producer before Wave 6: the consumer waits (G-8).
- No event carries a licence or policy number.
- `TECHNICIAN_AVAILABILITY_CHANGED` is supply intent only.

## Policy Decisions

The warning window before expiry has no founder value yet: a governed placeholder.

## Authorization

None.

## API Contracts

None.

## Events Published

The fourteen events of section 9.

## Events Consumed

Section 10, except `CLAIM_OPENED` for now.

## Background Jobs

`CredentialExpirationScan`, `InsuranceExpirationScan`, `EligibilityRecalculation`, `TechnicianActivationReviewProjection`. `BackgroundCheckStatusSync` waits for OD-W3-04.

## Data Changes

Set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] Each event is written atomically with its state change.
- [ ] A duplicate delivery changes nothing.
- [ ] A scan is safe to repeat and moves a credential past its expiry to `EXPIRED`.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Vendor status sync (OD-W3-04).

## Open Decisions

OD-W3-04, OD-W3-09

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier HIGH (personal data and retention). DONE only by the reconciliation after merge.
