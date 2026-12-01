# FIX-GROW-003 - Growth & Demand Orchestration: state-machine and invariant enforcement

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** 02 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P0
**Owner:** growth
**Participating domains:** Growth & Demand Orchestration
**Client applications:** -
**Dependencies:** FIX-GROW-001
**Required reading:** Growth & Demand Orchestration Domain Specification sections 5, 6 and 17 (`docs/04-domains/10-growth.md`); Architecture Constitution sections 5, 13 and 24; the FIX-ENG-003 and FIX-SVC-003 records (the pattern); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make every campaign and recipient state change an explicit, guarded operation, so that no controller sets a status and every invariant of the specification is a tested rule.

## User / Actor

Engineers; no end user.

## Preconditions

- FIX-GROW-001 is DONE.

## Primary Flow

1. Implement the `Campaign` machine (`DRAFT -> VALIDATED -> SCHEDULED -> RUNNING -> PAUSED -> COMPLETED`, `SCHEDULED -> CANCELLED`) and the `Recipient` machine (`CANDIDATE -> ELIGIBLE -> SEND_REQUESTED -> SENT -> CONVERTED`; `SUPPRESSED`, `INELIGIBLE`, `FAILED`) of specification section 5 as pure operations, each with its test.
2. Model the approval step between `VALIDATED` and `SCHEDULED` as an explicit operation carrying the approver, and refuse an approver who drafted the version: founder round 27 put campaign sends on the second-person list beside round 23's policy version approval and staff role changes (the ADR-0010 PE-19 shape recorded in ADR-0012 R12).
3. Express invariants 1 to 6 as pure rules: Growth never delivers (1); a recipient becomes `SEND_REQUESTED` only from `ELIGIBLE` with a consent and preference read whose time the rule checks (2); no rule takes eligibility from AI output (3); a version is immutable once a run starts (4); attribution never changes a transactional record (5); a capacity-driven campaign is refused while economics rules are undecided (6; outline A-9).
4. Refuse with stable codes: a campaign type other than the seasonal maintenance reminder (OD-W9-04 (i), founder round 27), an inactive frequency policy (OD-W9-05 placeholder), a segment attribute outside the allowlist, or equipment type or past service before counsel's purpose-limitation answer (OD-W9-07, founder round 27).

## Business Rules / Invariants

- "If consent/eligibility is uncertain, suppress" (section 17): an unknown or failed read moves a recipient to `SUPPRESSED`, never `ELIGIBLE`.
- `PAUSED` stops further send requests in the same transaction that pauses.
- Machine definitions hold no threshold, window or count (Constitution section 13 rule 5).

## Policy Decisions

None evaluated here; the rules take policy decisions as inputs (FIX-GROW-002 evaluates them).

## Authorization

None: no route.

## API Contracts

None.

## Events Published

None (FIX-GROW-004).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected; the plan records any constraint FIX-GROW-001 must add.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-ENG-003 record.

## Acceptance Criteria

- [ ] Every transition of both machines has an explicit operation and a test; every illegal transition is refused with a stable code.
- [ ] Each invariant has a test that fails when the rule is broken by hand.
- [ ] An uncertain consent or eligibility input yields `SUPPRESSED` (tested).
- [ ] No route, event or job exists.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commands and routes (FIX-GROW-002); events (FIX-GROW-004).
- `Offer`, `Promotion` and experiment machines (none in the specification; OD-W9-08, OD-W9-11).

## Hand-offs Carried In

None addressed to this row.

## Open Decisions

OD-W9-04 (campaign type), OD-W9-05 (frequency), OD-W9-06 (approval step), OD-W9-07 (segment attributes).

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
