# FIX-INT-006 - Intelligence Platform: model evaluation agreement read

**Status:** DONE
**Wave:** 9 - Growth and Intelligence
**Sequence:** unnumbered row, before 14 (added on 2026-12-02 under the owner's standing rule, gap G-MGMT-007-1; see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P1
**Owner:** intelligence
**Participating domains:** Intelligence (the read); Diagnosis & AI (the version ids, by reference only)
**Client applications:** none in this row (Management reads it in FIX-MGMT-007 Part 2)
**Dependencies:** FIX-INT-002, FIX-INT-004, FIX-INT-005, FIX-ID-005
**Required reading:** Intelligence Domain Specification (`docs/04-domains/12-intelligence.md`); the FIX-INT-002 record (queries, the minimum group size, `DisplayedValue`); the FIX-INT-004 record (D-10, the stage codes; G-INT-004-5); the FIX-INT-005 record; `docs/execution/wave-9/founder-decisions-needed.md` (OD-W9-13, OD-W9-14, OD-W9-15, G-MGMT-007-1); `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-mgmt-007-1-ai-evidence-reads.md`

> Added on 2026-12-02 by the decision on gap G-MGMT-007-1 (the engineering recommendation), taken under the owner's standing rule. Sections left at "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here: the minimum group size stays undecided (OD-W9-15), so every figure is withheld.

## Business Objective

Let an authorized administrator see, for one AI version set (model, prompt and rule version), how often the AI's prediction agreed with the human review, as an aggregate and never as per-case records. Today only `GetModelEvaluation` exists: one record by id, person-linked and audited.

## User / Actor

Staff holding an Intelligence analytics permission (`platform_admin` only, OD-W9-06 as corrected).

## Preconditions

- FIX-INT-004 (evaluation records from canonical events) and FIX-INT-005 are DONE.

## Primary Flow

1. A staff read takes one exact version set: a model version id, a prompt version id and a rule version id.
2. It answers three figures for the evaluations recorded under that set, each a `DisplayedValue` under the composed minimum group size: the evaluations, the share whose prediction outcome equals the human review's outcome among those reviewed, and the evaluations a technician confirmed.
3. While the minimum group size is undecided every figure is `WITHHELD`; once named, a figure is withheld when any count it is made of is below it.

## Business Rules / Invariants

- The read returns no person, no case, no evaluation id and no source event id.
- A version set with no evaluation answers the same shape as any other small group: it is not revealed as empty.
- Only the exact set is read, so the answers of two sets at one instant cannot be subtracted to reveal a smaller group. (The same set read at two instants: G-INT-006-1.)
- The read is not used by any transactional decision (Intelligence invariant 1).
- Withdrawn or erased evaluations are not counted: the read counts what is stored now.

## Policy Decisions

None.

## Authorization

Server-side: `analytics.read` (plan D-4), with the staff session rules. Cross-role refusals are negative-tested.

## API Contracts

One additive staff read: `GET /api/v1/manage/analytics/model-evaluation-agreement` (`getModelEvaluationAgreement`, plan D-6); contract and generated client updated with it.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected (an index if the plan finds the read needs one).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

A read: nothing to make idempotent. No audit row (plan D-5: the answer holds no person); observed as the other queries are.

## Acceptance Criteria

- [x] With the minimum group size undecided, every figure is `WITHHELD` for any version set, with or without evaluations.
- [x] With a size composed in a test, figures at or above it are shown and correct, and figures below it are withheld.
- [x] Agreement counts only evaluations with a review stage; the technician figure is a count, not an agreement.
- [x] The answer holds no person, case, evaluation or event identifier.
- [x] Only the permitted staff role reads it; every other role is refused.

## Tests

The query on seeded evaluations, the suppression boundaries at unit and HTTP level, the authorization matrix (plan section 4).

## Out of Scope

- Agreement with the technician's finding or the final outcome (no coded content exists, G-INT-004-5).
- Any listing of version sets, trend or per-market split.
- The Management screen (FIX-MGMT-007 Part 2).
- Naming the minimum group size.

## Hand-offs Carried In

- G-MGMT-007-1 (`docs/execution/wave-9/founder-decisions-needed.md`).

## Open Decisions

OD-W9-15 (the minimum group size; founder with counsel). No value here is invented.

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.

## Implementation

Built as `docs/implementation/FIX-INT-006-plan.md` records: the query `GetModelEvaluationAgreement`, the staff route `GET /api/v1/manage/analytics/model-evaluation-agreement` on the key `analytics.read`, no migration and no audit row. The agreement is also withheld when the disagreeing remainder is below the minimum group size (plan D-3). One question registered for OD-W9-15: G-INT-006-1.
