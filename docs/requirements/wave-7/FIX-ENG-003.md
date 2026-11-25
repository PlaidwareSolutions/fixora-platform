# FIX-ENG-003 - Engagement: state-machine and invariant enforcement

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 02 of 18 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`).
**Priority:** P0
**Owner:** engagement
**Participating domains:** Engagement
**Client applications:** -
**Dependencies:** FIX-ENG-001
**Required reading:** Engagement Domain Specification (`docs/04-domains/09-engagement.md`), sections 5, 6, 13, 17; Architecture Constitution sections 5 and 23; ADR-0010, ADR-0011, ADR-0012; FIX-SVC-003 and FIX-FUL-003 records (the pattern); `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Enforce the Engagement state machines and invariants as pure rules with explicit operations, so no controller or job ever sets a status directly and a delivery is never recorded as more than the evidence shows.

## User / Actor

Engineers; no end user.

## Preconditions

- FIX-ENG-001 is DONE.

## Primary Flow

1. Implement the `Notification` machine `CREATED -> QUEUED -> SENT -> DELIVERED` with `SENT -> FAILED -> RETRYING -> FAILED_FINAL` (specification section 5), each transition an explicit operation with its guard.
2. Implement the `Review` machine only if OD-W7-06 brings reviews in, and `Referral` only if referrals are in; neither otherwise.
3. Express invariants 1 to 6 as pure rules: consent and preference rechecked before non-essential delivery, delivery failure never touching the triggering business transaction, template versions fixed per send, provider ids as metadata, critical failure flagged for escalation.

## Business Rules / Invariants

- "Provider/network ambiguity never becomes assumed success" (section 17): an unknown provider answer leaves the notification `SENT` at most, never `DELIVERED`.
- "Never broaden contact eligibility to improve delivery" (section 17): a retry never changes channel or recipient on its own.
- What counts as non-essential is OD-W7-12 and OD-W7-18; until decided every notice is treated as needing a positive preference and consent check (fails closed).
- Every transition has a test, and each key rule is broken by hand once.

## Policy Decisions

Retry counts and backoff are engineering configuration; quiet hours and frequency are founder values (OD-W7-10) read from versioned configuration, never constants.

## Authorization

None: no route.

## API Contracts

None.

## Events Published

None (events are FIX-ENG-004).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None, unless the plan finds a guard needs a database constraint.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SVC-003 and FIX-FUL-003 records.

## Acceptance Criteria

- [ ] Every transition of the machines in scope has an operation and a test; illegal transitions are refused with stable codes.
- [ ] An ambiguous provider outcome can never reach `DELIVERED` (tested).
- [ ] No status column is writable except through an operation.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commands, queries and routes (FIX-ENG-002).
- Events, consumers and jobs (FIX-ENG-004).

## Open Decisions

OD-W7-06, OD-W7-10, OD-W7-12, OD-W7-18.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
