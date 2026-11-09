# FIX-RISK-013 - Trust & Risk: compliance decisions

**Status:** READY  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 07 (approved 2026-11-07)  
**Priority:** P0  
**Owner:** trust-risk  
**Participating domains:** Trust & Risk; Marketplace Supply  
**Client applications:** none  
**Dependencies:** FIX-RISK-002, FIX-RISK-010, FIX-SUP-004  
**Required reading:** Trust & Risk Domain Specification; ADR-0010; `docs/execution/wave-3/founder-decisions-needed.md`

> Early draft from the Wave 3 outline, READY for planning: its place in the sequence was approved by the owner on 2026-11-07. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the outline's, not the catalog's (W3-C2, a proposal).

## Business Objective

Decide credential and insurance compliance from a versioned policy, so requirement sets reach Supply as data.

## User / Actor

Trust & Risk policy evaluation.

## Primary Flow

1. Define the policy shape for required credentials and insurance.
2. Return requirement sets with policy name and version.
3. Record each decision.

## Business Rules / Invariants

- Real values need OD-W3-02 and OD-W3-03. Without an active policy the answer is "no requirement set", which Supply treats as not eligible.

## Policy Decisions

The compliance policy itself; values are the founder's. Planned in `docs/implementation/FIX-RISK-013-plan.md`: the policy `trust-risk.technician-compliance` (two list parameters, no value in code), recorded as a policy decision (no new table), read by Supply through `GetComplianceRequirements`.

## Authorization

Server-side.

## API Contracts

No route. One Trust & Risk operation for Supply, `GetComplianceRequirements` (public entry `createComplianceRequirementsReader`); see the plan.

## Events Published

None (plan D-8): the policy decision row is the record.

## Events Consumed

As the plan states.

## Background Jobs

None.

## Data Changes

No migration (plan D-1). One system actor, `trust-risk.compliance-requirements` (registry version 13).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] A decision records policy name, version, reason codes and time.
- [ ] No active policy never yields a pass.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The values themselves.

## Open Decisions

OD-W3-02, OD-W3-03

Register: `docs/execution/wave-3/founder-decisions-needed.md`, and `docs/execution/wave-2/founder-decisions-needed.md` section 4. No value here is invented.

## Definition of Done

As the Wave 2 requirement files, with independent review at tier HIGH (compliance decisions). DONE only by the reconciliation after merge.
