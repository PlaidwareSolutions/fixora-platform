# FIX-INT-003 - Intelligence Platform: state-machine and invariant enforcement

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** 05 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P0
**Owner:** intelligence
**Participating domains:** Intelligence Platform
**Client applications:** -
**Dependencies:** FIX-INT-001
**Required reading:** Intelligence Platform Domain Specification sections 5, 6 and 17 (`docs/04-domains/12-intelligence.md`); Architecture Constitution section 25; the FIX-ENG-003 record (the pattern); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make every projection, experiment and (if in scope) forecast state change an explicit, guarded operation, and every Intelligence invariant a tested rule.

## User / Actor

Engineers; no end user.

## Preconditions

- FIX-INT-001 is DONE.

## Primary Flow

1. Implement the `Projection` machine (`PENDING -> CURRENT`, `CURRENT -> STALE -> REBUILDING -> CURRENT`) as pure operations with tests.
2. Implement the `Experiment` machine (`DRAFT -> RUNNING -> PAUSED -> COMPLETED`) only if OD-W9-11 keeps experiments; under the placeholder `RUNNING` is refused for any experiment on real people.
3. Implement the `Forecast` machine (`GENERATED -> ACTIVE -> SUPERSEDED`) only if OD-W9-16 brings forecasts in (placeholder: not built).
4. Express invariants 1 to 6 as pure rules: analytics never produces a command to another domain (1); a derived fact without a source event reference is refused (2); a metric value names the definition version it was computed with (3); assignment is a deterministic function of subject and experiment version (4); an evaluation record refuses merged stages (5); a projection's rebuild replaces it only when complete (6).

## Business Rules / Invariants

- A stale projection is marked `STALE`, never silently served as current.
- No rule holds a threshold, target or band (FD-16 is Wave 11).

## Policy Decisions

None.

## Authorization

None: no route.

## API Contracts

None.

## Events Published

None (FIX-INT-004).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan.

## Acceptance Criteria

- [ ] Every transition in scope has an explicit operation and a test; illegal transitions are refused with stable codes.
- [ ] Each invariant has a test that fails when the rule is broken by hand.
- [ ] Deterministic assignment returns the same variant for the same subject and version across processes (tested), if experiments are in scope.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commands, queries and routes (FIX-INT-002); consumers and jobs (FIX-INT-004).

## Hand-offs Carried In

None addressed to this row.

## Open Decisions

OD-W9-11, OD-W9-16.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
