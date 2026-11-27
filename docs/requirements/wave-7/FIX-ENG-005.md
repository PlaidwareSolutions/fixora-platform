# FIX-ENG-005 - Engagement: authorization, policy, audit and failure tests

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 05 of 18 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). Runs on FIX-ENG-004 Part A; Part B's consumers join its duplicate-delivery battery as they land.
**Priority:** P0
**Owner:** engagement
**Participating domains:** Engagement
**Client applications:** -
**Dependencies:** FIX-ENG-002, FIX-ENG-004, FIX-ID-005, FIX-RISK-002
**Required reading:** Engagement Domain Specification (`docs/04-domains/09-engagement.md`), sections 6, 15, 17, 20, 22; Architecture Constitution sections 21 to 24; ADR-0010, ADR-0011, ADR-0012, ADR-0014; FIX-SVC-005 and FIX-FUL-005 records (the pattern); `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove the authorization matrix, consent rechecks, policy-version behaviour, audit, failure and duplicate-delivery behaviour of the domain, so it is safe to put homeowners on its endpoints and events through its consumers.

## User / Actor

Engineers; no end user.

## Preconditions

- FIX-ENG-002 and FIX-ENG-004 (Part A) are DONE.
- OD-W7-19 (the delivery-failure fallback) is decided.

## Primary Flow

1. Build the authorization matrix: every route against every actor kind (the recipient, another homeowner, a household member, technician, contractor, staff roles, no session) with enumeration resistance compared byte for byte.
2. Test consent and preference behaviour: withdrawn, never granted, port failure, port timeout, lagging projection; each sends nothing.
3. Test policy-version behaviour for any founder value read from configuration (none configured, a changed version, an unknown answer).
4. Test audit: template versions, suppressions, manual resends and fallback actions leave a summary without copying message content.
5. Test failure paths: provider ambiguity stub, retry exhaustion, terminal failure, and the OD-W7-19 fallback resolving a failed notice through the same commands; prove the triggering business record never changes.

## Business Rules / Invariants

- Each key rule is broken by hand once and the named test must fail.
- The matrix has two-way inventories so a new route without a row fails the build.
- No test uses a real provider, a real address or a real person.

## Policy Decisions

Tests only.

## Authorization

The subject of the requirement.

## API Contracts

None new.

## Events Published

None new.

## Events Consumed

Duplicate-delivery tests for every consumer of FIX-ENG-004.

## Background Jobs

Failure tests for `SendNotification` and `RetryDelivery`.

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The subject of the requirement; set by the plan following the FIX-SVC-005 and FIX-FUL-005 records.

## Acceptance Criteria

- [ ] The authorization matrix covers every route and actor kind with two-way inventories.
- [ ] Every consent and preference failure mode sends nothing (tested).
- [ ] A forced failure ends in the OD-W7-19 fallback and a recorded resolution, with the business record unchanged.
- [ ] Duplicate delivery of every consumed event is proved idempotent.

## Tests

Set by the plan: the battery is the acceptance criteria.

## Out of Scope

- Live provider tests (FIX-ENG-006, FIX-VS-010 Part 2).
- The homeowner screens (FIX-HO-017).

## Open Decisions

OD-W7-12 (what counts as essential), OD-W7-19.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
