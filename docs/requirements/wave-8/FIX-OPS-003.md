# FIX-OPS-003 - Operations: state-machine and invariant enforcement

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** 02 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** operations
**Participating domains:** Operations
**Client applications:** none
**Dependencies:** FIX-OPS-001
**Required reading:** Operations Domain Specification (`docs/04-domains/11-operations.md`), sections 5 and 6; Architecture Constitution sections 5 and 19; the FIX-ENG-003 and FIX-SVC-003 records; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make the `OpsCase` and `ManualAction` state machines and the six invariants pure, tested domain rules, so no controller or job can set a status field directly.

## User / Actor

None directly (pure rules used by FIX-OPS-002 and FIX-OPS-004).

## Preconditions

- FIX-OPS-001 is DONE.

## Primary Flow

1. `OpsCase`: `OPEN -> ASSIGNED -> IN_PROGRESS -> WAITING_EXTERNAL/WAITING_CUSTOMER -> RESOLVED -> CLOSED`, with `ESCALATED` as drawn (section 5). Set by the plan: the arrows the drawing leaves implicit (for example back from a waiting state to `IN_PROGRESS`, from `ESCALATED` onward), each added only by a dated specification amendment (W8-C14).
2. `ManualAction`: `PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED`, and `-> FAILED / REJECTED` as drawn.
3. Each transition is one named function with a test; an undrawn transition is refused with a stable code.
4. Invariants 1 to 6 as rules: Operations owns the case, not the entity; a manual action names one owning-domain operation (invariant 2, with OD-W8-17); a high-impact action records actor, reason, authorization and result (3); the timeline decides nothing (4); assignment grants nothing (5); a forced transition needs owning-domain support (6).
5. The separation-of-duties rule of OD-W8-04 as a pure check (who may authorize what who proposed): decided in founder round 23 (2026-11-27), a second person who did not propose it for the founder's list (policy version approval and staff role changes); for money kinds, money actions follow OD-W6-08 (round 18: a named engineer uses the audited staff script, test money only, with a sign-in within 15 minutes, a reason and an audit record); a second person for money applies above the owner's amount, which is not yet named; the placeholder is unchanged from OD-W6-08 and Wave 8 adds no money rule; other kinds one person with a recorded reason.

## Business Rules / Invariants

- Controllers MUST NOT set status fields directly (section 5).
- A provider or network ambiguity never becomes `SUCCEEDED` (section 17): an unknown execution answer leaves the action `EXECUTING` for reconciliation.
- A `REJECTED` or `FAILED` action changes nothing in the owning domain.

## Policy Decisions

OD-W8-04 (who authorizes) as a pure rule: the founder's list (policy version approval and staff role changes) needs a second person (founder round 23 (2026-11-27)). For money kinds, money actions follow OD-W6-08 (round 18: a named engineer uses the audited staff script, test money only, with a sign-in within 15 minutes, a reason and an audit record); a second person for money applies above the owner's amount, which is not yet named; the placeholder is unchanged from OD-W6-08 and Wave 8 adds no money rule; the money threshold is a slot that stays empty until the owner names the amount.

## Authorization

None here (rules only).

## API Contracts

None.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None, unless the plan finds a column the machines need (an expand migration).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-ENG-003 record. Every refusal has a stable machine-readable code (section 17).

## Acceptance Criteria

- [ ] Every drawn transition has a passing test and every undrawn one a refusal test.
- [ ] An unknown execution answer leaves a manual action `EXECUTING`, never `SUCCEEDED` (tested).
- [ ] Authorization by the proposer is refused for every kind on the OD-W8-04 list (policy version approval and staff role changes), and allowed with a recorded reason for the other kinds (tested); no second-person rule for money kinds is applied while no amount is named (OD-W6-08 unchanged).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commands and persistence wiring (FIX-OPS-002).
- Jobs that move cases (FIX-OPS-004).

## Hand-offs Carried In

None addressed to this row.

## Open Decisions

OD-W8-04, OD-W8-17.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan recorded, independent review at the tier the plan assigns (HIGH expected: staff authority), CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

## Hand-off from FIX-OPS-001 (2026-11-28)

Carried from the FIX-OPS-001 record (`docs/implementation/FIX-OPS-001-plan.md`, section 7, decisions D-3 and D-8). They add to the criteria above; dependencies and scope are unchanged.

- [ ] **The `REJECTED` arrows.** The schema allows `REJECTED` with or without an authorization or an execution, and requires only a finish (`manual_actions_state_steps_check`). This row decides where `REJECTED` may be reached from (the drawing branches it under `EXECUTING`), each arrow by a dated specification amendment, and whether a person rejecting needs a column (an expand migration; none exists).
- [ ] **The second-person rule** (OD-W8-04 B) as a pure check over `proposed_by_user_id` and `authorized_by_user_id`: a second person who did not propose it for policy version approval and staff role changes only; account closure and an eligibility override are one person with a recorded reason and a fresh sign-in; money follows OD-W6-08 unchanged (Wave 8 adds no money rule).
- [ ] **What the schema already holds.** Each manual-action step is written once and never cleared; an execution needs an authorization; an ambiguous answer may stay `EXECUTING`. The machines must not need a step to be rewritten.
- [ ] **Proposal and case version.** `proposeAction` does not compare the case version (D-1); whether a proposal on a moved case is legal is stated here as a rule or enforced by FIX-OPS-002 taking the case version (see the FIX-OPS-002 hand-off).
