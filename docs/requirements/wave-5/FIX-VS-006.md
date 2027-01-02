# FIX-VS-006 - Scope change approval end-to-end Vertical Slice

**Status:** IN PROGRESS
**Wave:** 5 - Service Execution / Scope Change
**Sequence:** 24 of 24 (approved 2026-11-16; see `docs/execution/wave-5/execution-sequence.md`). Two parts, as FIX-VS-005. The payment-adjustment half of the roadmap gate is Wave 6 evidence unless W5-C6 decides otherwise.
**Priority:** P0
**Owner:** service-execution
**Participating domains:** Service Execution, Customer & Identity, Trust & Risk
**Client applications:** Homeowner / Technician / Ops (the Ops side is the interim fallback of OD-W5-02, not the Operations app)
**Dependencies:** FIX-VS-005, FIX-TECH-009, FIX-HO-012, FIX-HO-022 (Wave 6, added 2026-12-02 by the owner's decision on gap G-P2a-2: the price on the homeowner's change page, for Part 2b item 2)
**Required reading:** Revised roadmap section 13 (Phase G); FIX-VS-005 record; the requirement files above; `docs/execution/wave-5/outline.md`

> Early draft from the Wave 5 outline (`docs/execution/wave-5/outline.md`). **READY for planning: the owner approved the sequence and OD-W5-01 in founder round 17 on 2026-11-16** (`docs/01-business/founder-decisions/founder-round-17.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W5-C1 to W5-C5, applied 2026-11-16). No founder, legal or commercial value is invented here: every unknown is an `OD-W5-nn` stub in `docs/execution/wave-5/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove the scope-change half of the Phase G exit gate: a scope change is versioned, requested by the technician, approved or rejected by the homeowner and auditable, and a stale approval conflicts.

## User / Actor

A homeowner, a technician mid-job, and the person running the interim fallback.

## Preconditions

- Every dependency is DONE and FIX-VS-005 is DONE.
- A named person exists for the fallback (OD-W5-02).

## Primary Flow

1. Part 1, server-side: an API-level run of scope change request, approval, resumed work; request, rejection and the outcome OD-W5-06 decides; a stale-version approval; two concurrent approvals; extra work refused without approval.
2. Part 2, browser and Staging: technician and homeowner browsers complete the cycle in both outcomes; a forced-failure run (an unanswered change, a conflict) ends in the interim fallback.
3. Record the audit trail for each approval and rejection and the event Commerce will consume in Wave 6.

## Business Rules / Invariants

- No extra work proceeds without a current valid approval; a stale version returns a conflict and writes nothing (invariants 3 and 4).
- Every approved scope references an immutable version (invariant 2).
- The run uses test data; no payment appears, and no amount other than the technician's scope prices, which are test data (OD-W5-04) (amended 2026-12-01, G-VS-005-1, adopted provisionally by the lead under the owner's standing rule of 2026-12-01 to take the recommended option: OD-SVC-006-02 option B, applied by FIX-TECH-021, refuses an unpriced scope; earlier text: "no price or payment appears").

## Policy Decisions

Uses the policy versions the earlier requirements built; creates none.

## Authorization

Each actor acts only through its own session; a non-entitled homeowner and a colleague technician are negative-tested.

## API Contracts

No new routes.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

Proves the stale scope-change reminder behaves as OD-W5-06 decides (off under the placeholder).

## Data Changes

Test data only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan following the FIX-VS-005 record.

## Acceptance Criteria

- [x] CI run passes for approval, rejection, stale conflict and concurrent approval.
  Evidence: `apps/api/src/vs-006-scope-change.integration.test.ts`, 20 tests, passed in CI run 52978685468 on `main` at `a69a60279` (job `integration (api-1)`): approval 2f and 2g, rejection 3a to 3d, stale 2e and 3a, two approvals at once 2f (`docs/implementation/FIX-VS-006-plan.md`, section 4). The Staging run is the other boxes.
- [ ] Staging run passes in both browsers for both outcomes.
- [ ] Forced-failure run reaches the fallback.
- [x] The approval event exists with its audit record; nothing in Wave 5 applies a payment adjustment.
  Evidence: test 2h of the same file and run: one audit row for the approval, `SCOPE_CHANGE_APPROVED` with its approved total, and Commerce, told by the real worker, applies nothing. The job had no payment; the adjustment of a payment is FIX-VS-007's. `docs/implementation/FIX-VS-006-plan.md`, section 4, gives this box to Part 1; section 8, item 5 is a second reading on Staging.
- [ ] Completion record states how the payment-adjustment half of the gate is carried (W5-C6).

## Tests

Set by the plan: the slice tests are the acceptance criteria.

## Out of Scope

- Payment adjustment and capture (Wave 6, FIX-VS-007).
- Notifications (Wave 7).
- The Operations workbench (Wave 8).

## Open Decisions

OD-W5-02, OD-W5-03, OD-W5-04 (W5-C6), OD-W5-05, OD-W5-06.

Register: `docs/execution/wave-5/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As FIX-VS-003 and FIX-VS-004: independent review at the tier the plan assigns, CI on the exact head, the Staging run recorded, completion record. DONE only by the reconciliation after merge.
