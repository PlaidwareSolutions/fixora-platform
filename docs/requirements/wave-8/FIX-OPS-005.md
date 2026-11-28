# FIX-OPS-005 - Operations: authorization, policy, audit and failure tests

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 05 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** operations
**Participating domains:** Operations; Customer & Identity (authorizer)
**Client applications:** none directly
**Dependencies:** FIX-OPS-002, FIX-OPS-004, FIX-ID-005, FIX-RISK-002, FIX-SEC-004
**Required reading:** Operations Domain Specification (`docs/04-domains/11-operations.md`), sections 6, 15, 17, 22; ADR-0014; `apps/api/src/authorization-matrix.integration.test.ts`; the FIX-ENG-005 and FIX-SVC-005 records; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove, as one battery, that every Operations route and job is authorized, audited, idempotent and fail-closed, and that no manual action can change another domain except through its declared command.

## User / Actor

Every staff role that exists, a homeowner, a technician and a contractor administrator (negative cases), and the system actors.

## Preconditions

- FIX-OPS-002 and FIX-OPS-004 (Part A) are DONE.

## Primary Flow

1. Authorization matrix: every route against every role, including the staff factor and session rules and the recent sign-in on power actions; non-staff roles refused.
2. Invariant battery: a manual action without a port, a forced transition the owning domain does not support, a high-impact action without a reason, an authorization by the proposer where OD-W8-04 forbids it: each refused and audited.
3. Duplicate and out-of-order delivery for every Part A consumer; Part B consumers join as Part B lands.
4. Failure battery: a port timeout, a database failure mid-execution, an outbox failure; the owning record unchanged in each.
5. Audit inventory: every command's audit action listed and asserted.

## Business Rules / Invariants

- No refusal is bypassed by a direct database action (the FIX-RISK-005 wording).
- Each key rule is broken by hand once and the named test must fail.

## Policy Decisions

None of its own.

## Authorization

This row is the proof of FIX-OPS-002's authorization.

## API Contracts

No new routes.

## Events Published

None new.

## Events Consumed

None new.

## Background Jobs

None new.

## Data Changes

Test data only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan.

## Acceptance Criteria

- [ ] The matrix covers every Operations route and every seeded role.
- [ ] Every invariant of section 6 has a named failing test when broken by hand.
- [ ] A forced failure of each kind leaves the owning domain's record unchanged.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Screens (FIX-OPSW rows).
- The slice (FIX-VS-009).

## Hand-offs Carried In

None addressed to this row.

## Open Decisions

OD-W8-03, OD-W8-04, OD-W8-24.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan recorded, independent review at the tier the plan assigns (HIGH expected: staff authority), CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
