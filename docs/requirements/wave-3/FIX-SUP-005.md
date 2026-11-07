# FIX-SUP-005 - Marketplace Supply: authorization, policy, audit and failure tests

**Status:** READY  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 09 (approved 2026-11-07)  
**Priority:** P0  
**Owner:** marketplace-supply  
**Participating domains:** Marketplace Supply; Customer & Identity; Trust & Risk  
**Client applications:** none  
**Dependencies:** FIX-SUP-002, FIX-SUP-004, FIX-ID-005, FIX-RISK-010, FIX-RISK-013  
**Required reading:** Marketplace Supply Domain Specification; ADR-0011, ADR-0012; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`

> Early draft from the Wave 3 outline, READY for planning: its place in the sequence was approved by the owner on 2026-11-07. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal).

## Business Objective

Prove the whole path: organization-scoped authorization, policy versions, audit and failure behaviour, before the screens are built.

## User / Actor

Tests against the real `Authorizer`.

## Primary Flow

1. Add the authorization matrix for every route.
2. Prove invariant 4 end to end.
3. Prove the Ops fallback: an undetermined gate reaches a person.
4. Add failure tests per specification section 22.

## Business Rules / Invariants

- Organization scope is in the `Authorizer` (ADR-0012 R9 as amended).

## Policy Decisions

Policy version tests.

## Authorization

The matrix is the deliverable.

## API Contracts

None new.

## Events Published

None new.

## Events Consumed

None new.

## Background Jobs

None.

## Data Changes

Set by the plan.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] Every route has allow and deny cases.
- [ ] A contractor administrator cannot approve their own eligibility, by any route.
- [ ] Ambiguity fails closed and reaches a person.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Screens.

## Open Decisions

OD-W3-07, OD-W3-11

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier HIGH (authorization). DONE only by the reconciliation after merge.
