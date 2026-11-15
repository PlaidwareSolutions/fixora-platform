# FIX-FUL-005 - Marketplace Fulfillment: authorization, policy, audit and failure tests

**Status:** IN PROGRESS  
**Wave:** 4 - Booking / Matching / Dispatch  
**Sequence:** 05 of 14 (approved 2026-11-09; see `docs/execution/wave-4/execution-sequence.md`)  
**Priority:** P0  
**Owner:** marketplace-fulfillment  
**Participating domains:** Marketplace Fulfillment (owner of the `fulfillment` schema)  
**Client applications:** none  
**Dependencies:** FIX-FUL-002, FIX-FUL-004, FIX-SUP-005, FIX-RISK-010, FIX-ID-005  
**Required reading:** Marketplace Fulfillment Domain Specification (`docs/04-domains/05-marketplace-fulfillment.md`) (sections 1 to 8, 12, 13, 17 to 19, 22, 24); Data Architecture sections 5 to 10, 15 to 17 and 25; FIX-SUP-001 to FIX-SUP-005 records (the pattern to repeat); ADR-0010, ADR-0011, ADR-0012; `docs/execution/wave-4/outline.md`; `docs/execution/wave-4/founder-decisions-needed.md`; FIX-SUP-005 record

> Early draft from the Wave 4 outline (`docs/execution/wave-4/outline.md`), READY for planning: its place in the sequence was approved by the owner on 2026-11-09 (pull request #291) and OD-W4-13 was decided in founder round 11 on 2026-11-10. The draft has no plan yet and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 3), not the catalog's column (correction W4-C1, applied 2026-11-10). No founder, legal or commercial value is invented here: every unknown is an `OD-W4-nn` stub in `docs/execution/wave-4/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove, with a matrix of tests, that every Fulfillment command and query is authorised server-side, evaluates policy, writes audit where required and fails closed.

## User / Actor

No end-user actor.

## Preconditions

- FIX-FUL-002 and FIX-FUL-004 are DONE.

## Primary Flow

1. Write `docs/implementation/FIX-FUL-005-plan.md`.
2. Build the authorization matrix: every command against every actor kind (owner homeowner, other homeowner, offered technician, other technician, contractor administrator of the offered technician's company, other organization, dispatch staff, other staff, system), with a negative test per cell that matters.
3. Add policy-version tests (decision, version and reason codes are retained), audit tests for manual dispatch and any override, failure tests for dependency timeouts and unknown answers, and a duplicate-delivery and retry battery.
4. Add the ops-fallback test: an automation failure produces a visible dispatch exception.

## Business Rules / Invariants

- Customer address and contact reach a technician only as the policy allows (OD-W4-09); a test reads every technician-facing DTO for leaked fields.
- No unknown dependency answer becomes a candidate.
- Manual dispatch audits actor, authority, reason, before and after.
- Nothing in this requirement changes behaviour; it adds tests and the small fixes the tests force, each named in the completion record.

## Policy Decisions

Tests of the matching policy only; no new value.

## Authorization

This requirement is the matrix.

## API Contracts

No new routes; contract tests for the existing ones.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

Failure tests of the FIX-FUL-004 jobs.

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SUP-001 and FIX-SUP-003 records.

## Acceptance Criteria

- [ ] Matrix covers every command and query of sections 7 and 8; every denied cell is tested.
- [ ] Audit rows exist for each manual action and none holds an address or coordinates.
- [ ] Dependency failure, timeout and unknown answer each end in manual dispatch.
- [ ] The retry and duplicate-delivery battery passes on a real PostgreSQL and Redis.
- [ ] Architecture dependency tests pass.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- New features.
- Client screens.
- Load testing at scale (no source sets a target).

## Open Decisions

OD-W4-01, OD-W4-09.

Register: `docs/execution/wave-4/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
