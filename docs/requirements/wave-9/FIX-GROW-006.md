# FIX-GROW-006 - Growth & Demand Orchestration: a failed campaign run opens an Operations case

**Status:** READY
**Wave:** 9 - Growth + Intelligence
**Sequence:** unnumbered row, before 16 (FIX-VS-011 Part 2) (added on 2026-12-02 under the owner's standing rule, gap G-VS-011-3; see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P0
**Owner:** growth
**Participating domains:** Growth & Demand Orchestration (the failure signal, published by the job that pauses the run); Operations (the case intake opens a case for it, OD-W9-24 A)
**Client applications:** Operations (the existing case queue and case screens; no new screen unless the plan finds one needed)
**Dependencies:** FIX-GROW-004, FIX-OPS-002, FIX-OPS-004 (the case intake)
**Required reading:** Growth & Demand Orchestration Domain Specification (`docs/04-domains/10-growth.md`), sections 7, 9, 16, 17 and the FIX-GROW-004 amendment; Operations Domain Specification (`docs/04-domains/11-operations.md`), sections 3, 9, 10 and the FIX-OPS-004 Part A1 amendment (the case intake); ADR-0011; the FIX-GROW-004 record (`docs/implementation/FIX-GROW-004-plan.md`, D-10 and hand-off H-6); the FIX-OPS-004 record (the case intake and its linking rule); the FIX-VS-011 record (`docs/implementation/FIX-VS-011-plan.md`, G-VS-011-3, L3 and section 8); `docs/execution/wave-9/founder-decisions-needed.md` (OD-W9-24, G-VS-011-3); `docs/execution/wave-8/founder-decisions-needed.md` (OD-W8-14, OD-W8-15); `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-vs-011-3-run-failure-case.md`

> Added on 2026-12-02 by the decision on gap G-VS-011-3 (option A, the engineering recommendation of the FIX-VS-011 plan), taken under the owner's standing rule (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible). It has no plan; sections left at "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here. Review tier: HIGH proposed.

## Business Objective

Make a campaign run that a job failure paused reach a person through Operations, as OD-W9-24 A asks once FIX-OPS-002 is merged (it is). Today a paused run leaves only an audit row `growth.campaign.run_failed` and a `PAUSED` campaign on the Management screen; no `OpsCase` is opened (FIX-GROW-004 hand-off H-6), so FIX-VS-011 Part 2 cannot end its forced failure with a person working a case.

## User / Actor

The Growth job system actors (`growth.evaluate-campaign-audience`, `growth.process-campaign-recipients`) as the only publishers; the Operations case intake as the consumer; a staff member holding the Operations case permissions (`ops_agent`) who takes, notes and resolves the case.

## Preconditions

- FIX-GROW-004 (the jobs and their pause on a terminal failure), FIX-OPS-002 (case commands) and FIX-OPS-004 (the case intake) are DONE (all on `main`).

## Primary Flow

1. Growth registers one new canonical event, the campaign run failure signal (name, version and payload set by the plan; identifiers and closed codes only: the campaign, the run, the failure code such as `AUDIENCE_SOURCE_UNAVAILABLE` or `STEP_CONTRACT_FAULT`, and the instant; no person, no recipient, no content).
2. The job that pauses a campaign with cause `RUN_FAILED` writes the event through the outbox in the same transaction as the pause and its audit row. A pause by staff publishes nothing.
3. The Operations case intake consumes the event and opens (or links, by the intake's linking rule) one case about the campaign run; the case kind and queue are set by the plan (a new kind seeded by migration, or an existing queue, under OD-W8-15 A).
4. An `ops_agent` takes, notes and resolves the case through the existing case routes. Resolving the case changes nothing in Growth: a paused campaign stays paused (no resume, G-GROW-003-2); completing it stays a Growth staff step.

## Business Rules / Invariants

- No cross-domain table write: Operations records the case only; Growth records the pause only (ADR-0011 P1).
- The event is written once per pause, in the pause's transaction; the consumer is idempotent (`consumeOnce`), so a redelivered event opens no second case.
- A campaign failure never touches service operations (Growth section 17): the case is about the campaign run, never about a service record.

## Policy Decisions

None. No threshold, retry count or wait is invented; the job's existing terminal-failure rule (FIX-GROW-004 D-10) decides when a run fails.

## Authorization

No new route or permission expected: the case is read and worked with the existing Operations case keys. The plan confirms; any new permission is negative-tested.

## API Contracts

None new expected; the case reads carry the new subject kind if the plan adds one. Contract and generated client updated with it.

## Events Published

One new Growth event, the campaign run failure signal (set by the plan), registered with its schema and classification.

## Events Consumed

Operations' case intake consumes the new Growth event.

## Background Jobs

None new; the two Growth jobs gain the event write on their pause path.

## Data Changes

Set by the plan: at most an expand migration seeding the case kind and queue, taking the next free migration number on `main`.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The event in the pause's transaction; the intake's consumer marker; the case's own audit rows (FIX-OPS-002). The OD-W9-24 A interim (the audit row and the paused campaign read by a named engineer) stays as the fallback if the intake is down.

## Acceptance Criteria

- [ ] A run paused `RUN_FAILED` by either job writes exactly one failure event with its audit row, in the pause's transaction; a staff pause writes none.
- [ ] The intake opens exactly one case for it, also on a redelivered event.
- [ ] An `ops_agent` takes and resolves the case; no Growth row and no service record changes.
- [ ] The event carries no person, recipient or content.
- [ ] FIX-GROW-005's duplicate-delivery and failure battery and FIX-OPS-005's battery cover the new event and case.

## Tests

Set by the plan, following FIX-GROW-004 (`jobs.integration.test.ts`) and FIX-OPS-004 (`case-intake.integration.test.ts`).

## Out of Scope

- Resuming a paused campaign (G-GROW-003-2).
- Failure signals for analytics or other Growth jobs not built.
- FIX-VS-011 Part 2 itself.
- Production.

## Hand-offs Carried In

- H-6 of the FIX-GROW-004 record (a catalogued Growth failure signal for the Operations intake).
- G-VS-011-3 (`docs/execution/wave-9/founder-decisions-needed.md`), option A; a gate for FIX-VS-011 Part 2 (L3).

## Open Decisions

None new. OD-W9-24 A (adopted), OD-W8-14 and OD-W8-15 (adopted). Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Independent review at the tier the plan assigns (HIGH proposed: a new cross-domain event and a staff case path), CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
