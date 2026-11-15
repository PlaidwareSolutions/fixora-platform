# FIX-VS-003 - Technician onboarding end-to-end

**Status:** IN PROGRESS  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 21 (approved 2026-11-07)  
**Priority:** P0  
**Owner:** marketplace-supply  
**Participating domains:** Marketplace Supply, Customer & Identity, Trust & Risk  
**Client applications:** Technician, Contractor, Operations  
**Dependencies:** All FIX-SUP rows, FIX-RISK-010, 012, 013, FIX-CON-001 to 007, FIX-TECH-001, FIX-ID-007  
**Required reading:** Marketplace Supply Domain Specification; ADR-0011, ADR-0012; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`; revised roadmap section 11; FIX-VS-001 record

> Early draft from the Wave 3 outline, READY for planning: its place in the sequence was approved by the owner on 2026-11-07. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal).

## Business Objective

Prove the wave: a contractor is invited, invites a technician, submits credentials and insurance, and the technician is checked and activated, with a manual fallback.

## User / Actor

A contractor administrator, a technician, a reviewer.

## Primary Flow

1. Part 1: the server-side path in CI.
2. Part 2: browser and Staging, as FIX-VS-001 did.

## Business Rules / Invariants

- A contractor administrator cannot approve their own eligibility.
- Ambiguity fails closed and reaches a person ("Operations fallback", roadmap section 11).

## Policy Decisions

Fixture policies in tests; real values need OD-W3-02 and OD-W3-03 before real people.

## Authorization

The real `Authorizer`.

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

- [x] The outline's section 6 exit criteria pass in CI (Part 1, `apps/api/src/technician-onboarding.integration.test.ts`).
- [x] The same in the browser on the local stack, nothing mocked (Part 2a, `tests/e2e/src/specs/vs-003-onboarding.spec.ts`; plan section 7).
- [ ] The same on Staging (Part 2b: the checklist is in the plan, section 7.1; gated on the owner's Staging sign-in sealing, the technician-web public token cue and the Staging identities. Open follow-up).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Real technicians before OD-W3-01 and the other gates.

## Open Decisions

OD-W3-01, OD-W3-02, OD-W3-03, OD-W3-06, OD-W3-11

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier HIGH (touches every sensitive path). DONE only by the reconciliation after merge.
