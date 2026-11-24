# FIX-SVC-003 - Service Execution: state-machine and invariant enforcement

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 02 of 23 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`).
**Priority:** P0
**Owner:** service-execution
**Participating domains:** Service Execution
**Client applications:** -
**Dependencies:** FIX-SVC-001
**Required reading:** Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`); Marketplace Fulfillment Domain Specification (boundary); Data Architecture Specification; ADR-0010, ADR-0011, ADR-0012; FIX-FUL-001 to FIX-FUL-005 records (the pattern); `docs/execution/wave-5/outline.md`; `docs/execution/wave-5/founder-decisions-needed.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Implement the `WorkOrder` state machine and the scope-change branch of specification section 5, and enforce invariants 1 to 6 as pure rules with explicit operations, so no controller can set a status directly.

## User / Actor

Engineers; the rules are used by the command layer.

## Preconditions

- FIX-SVC-001 is DONE.

## Primary Flow

1. Write the plan, including how `SCHEDULED`, `EN_ROUTE` and `ARRIVED` relate to Fulfillment's `Appointment` (outline G-8, A-1) and which states have no command (A-2).
2. Implement each legal transition as an explicit operation returning a transition record for the outbox; refuse every other transition.
3. Enforce: technician finding distinct from AI diagnosis (1); an approved scope references an immutable version (2); no extra work needing approval without a current approval (3); stale-version approval returns a conflict (4); completion needs configured evidence (5); parts and outcome append-only (6).

## Business Rules / Invariants

- Every state transition has an explicit operation and a test (specification section 5).
- A transition not in the machine is refused with a stable code; none is invented without a source (A-2).
- The scope-change branch: `IN_PROGRESS` to `SCOPE_CHANGE_PENDING` to `CUSTOMER_APPROVED` or `CUSTOMER_REJECTED`; the rejection outcome is OD-W5-06.
- Rules are pure functions over data the caller passes; they read no other domain.

## Policy Decisions

Rules take policy decisions as input; none is evaluated here.

## Authorization

None: pure rules.

## API Contracts

None.

## Events Published

None directly: transition records are handed to FIX-SVC-004 for the outbox.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

No new tables; the rules guard the FIX-SVC-001 tables.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-FUL-001 and FIX-FUL-002 records.

## Acceptance Criteria

- [ ] Every legal transition has an operation and a passing test; every illegal one is refused.
- [ ] Each of invariants 1 to 6 has a test that fails when the rule is removed.
- [ ] Concurrency-sensitive transitions are protected by version check, constraint or lock.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commands and routes (FIX-SVC-002).
- Events (FIX-SVC-004).
- Notifications (Wave 7).

## Open Decisions

OD-W5-03, OD-W5-06.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 and Wave 4 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
