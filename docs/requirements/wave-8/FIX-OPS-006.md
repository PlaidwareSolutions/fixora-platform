# FIX-OPS-006 - Operations: manual actions with recorded input

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** unnumbered row, before FIX-VS-009 (added on 2026-12-02 under the owner's standing rule, gap G-OPS-002-4; see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** operations
**Participating domains:** Operations (the action and its recorded input); Marketplace Fulfillment, Marketplace Supply and Engagement (the owning commands, unchanged except where the plan names a missing staff command)
**Client applications:** Operations (the manual-action screen of FIX-OPSW-011 shows what will change)
**Dependencies:** FIX-OPS-002, FIX-OPS-003, FIX-OPS-004, FIX-OPS-005, FIX-OPSW-011, FIX-FUL-005, FIX-FUL-008, FIX-SUP-004, FIX-SUP-007, FIX-ENG-004
**Required reading:** Operations Domain Specification (`docs/04-domains/11-operations.md`), sections 6, 13, 17; ADR-0011 (S2, S3 and the amendment of 2026-12-01); the FIX-OPS-002 record (`docs/implementation/FIX-OPS-002-plan.md`, Part 2, D-19 to D-28); the FIX-OPSW-011 record; `docs/execution/wave-8/founder-decisions-needed.md` (OD-W8-04, OD-W8-17, OD-W8-24, G-OPS-002-4); the FIX-VS-009 requirement

> Added on 2026-12-02 by the decision on gap G-OPS-002-4 (option A, the engineering recommendation), taken under the owner's standing rule (take the recommended option on every decision that is not Production, spend, an owner-only value or irreversible). It has no plan; sections left at "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here.

## Business Objective

Let a person resolve the three failures FIX-VS-009 proves (a request matching could not place, a rejected credential, a notice that could not be delivered) through a manual action that runs the owning domain's command, so that none of them needs the staff script. Today only three kinds exist (the dispatch takeover, the rejection-path confirm, the stranded work-order close); every other kind is refused `OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN` (G-OPS-002-4).

## User / Actor

A staff member who proposes, a staff member who authorizes (the same person where the kind's duty is `STANDARD`; a second person where OD-W8-04 asks for one), and the executor; the owning domains' commands as the only writers.

## Preconditions

- FIX-OPS-002 Part 2 and FIX-OPSW-011 are DONE (both on `main`).
- The owning commands exist: Fulfillment's staff assign (`assignTechnician`, `dispatch.assign`), Supply's credential decisions (`verifyCredential`, `rejectCredential`). Whether Engagement has a staff command that re-sends a failed notice is set by the plan; if none exists, the plan names the smallest Engagement command or records the source as resolved without an action.

## Primary Flow

1. An expand migration adds a recorded-input column to `operations.manual_actions`: a closed, kind-specific shape validated by the kind's declaration at proposal, never changed after it.
2. New kinds, each with its declaration, its port in the composition root and its owning permission (FIX-OPS-002 D-22, D-26): the dispatch assign (input: the technician), the credential verify and reject (input: the decision and, for a reject, its reason from Supply's own list), and the notice re-send (as the plan sets).
3. Authorization shows "what will change" from the recorded input (FIX-OPS-001 D-8); the executor runs exactly the recorded input; a changed record between proposal and execution is the owning domain's refusal (`REJECTED`), never a silent re-read.
4. The FIX-OPSW-011 screen gains the input fields of each new kind and shows the recorded input at authorization.

## Business Rules / Invariants

- No table edit in another domain; each port calls the owning domain's application in its own transaction (ADR-0011 P1).
- The recorded input is part of what the authorizer approves: it is fixed at proposal and shown at authorization.
- A refusal leaves the action `REJECTED` and the record unchanged; a timeout or unknown answer leaves it `EXECUTING` until reconciled (FIX-OPS-003 D-9, D-10).

## Policy Decisions

Set by the plan. Each new kind's duty (`STANDARD` or a second person) follows OD-W8-04 and OD-W8-17; none is invented here.

## Authorization

The manual-action keys of FIX-OPS-002 D-25 (held by `ops_agent` since founder round 34, G-OPS-002-5 B); execution also needs the kind's owning key and a recent sign-in (D-26, D-28). Cross-role refusals are negative-tested.

## API Contracts

The proposal body gains the kind's input; the action and history reads return the recorded input. Set by the plan; contract and generated client updated with it.

## Events Published

None new: the owning commands publish their own events; the manual-action events stay as FIX-OPS-002 left them.

## Events Consumed

None new.

## Background Jobs

None.

## Data Changes

One expand migration (the recorded-input column), taking the next free migration number on `main`.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

As FIX-OPS-002 Part 2: the claim before the call, the execution operation id as the owning command's operation id, an audit row per step. Set by the plan for the input itself.

## Acceptance Criteria

- [ ] The dispatch assign, credential verify, credential reject and the notice re-send (or the plan's recorded alternative) can be proposed with their input, authorized with the input shown, and executed through the owning command.
- [ ] An input of the wrong shape for its kind is refused at proposal and writes nothing.
- [ ] A refused owning command leaves the action `REJECTED` and the record unchanged; a timeout leaves it `EXECUTING`.
- [ ] The authorization matrix and the FIX-OPS-005 battery cover the new kinds.
- [ ] The FIX-OPSW-011 screen proposes each new kind and shows the recorded input at authorization.

## Tests

Set by the plan, following FIX-OPS-002 Part 2 (`manual-action-commands.integration`, `operations-manual-actions.integration`, the D-26 map test).

## Out of Scope

- The eligibility override and the stranded-review hand-over (other OD-W8-17 kinds; they stay refused until a later row).
- Payment and payout actions (FIX-OPSW-008).
- Production.

## Hand-offs Carried In

- G-OPS-002-4 (`docs/execution/wave-8/founder-decisions-needed.md`), engineering recommendation A.
- FIX-VS-009 Part 1 needs these kinds to prove its three named sources end to end.

## Open Decisions

OD-W8-04, OD-W8-17 (duties of the new kinds). Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Independent review at the tier the plan assigns (HIGH: staff authority over other domains' records), CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
