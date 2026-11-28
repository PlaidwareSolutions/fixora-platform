# FIX-GROW-005 - Growth & Demand Orchestration: authorization, policy, audit and failure tests

**Status:** READY
**Wave:** 9 - Growth + Intelligence
**Sequence:** 09 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Runs on FIX-GROW-004 Part A; Part B's consumers join its duplicate-delivery battery as Part B lands.
**Priority:** P0
**Owner:** growth
**Participating domains:** Growth & Demand Orchestration; Customer & Identity and Trust & Risk through ports
**Client applications:** -
**Dependencies:** FIX-GROW-002, FIX-GROW-004, FIX-ID-005, FIX-RISK-002, FIX-SEC-003
**Required reading:** Growth & Demand Orchestration Domain Specification sections 13 to 22 (`docs/04-domains/10-growth.md`); Architecture Constitution sections 13, 21, 23 and 24; ADR-0012, ADR-0014; the FIX-ENG-005 and FIX-FUL-005 requirement files (the pattern); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C1, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove, before any screen or slice uses the Growth routes, that only authorized staff can change a campaign, that every send request was preceded by a live consent, preference, suppression and frequency check, and that a campaign failure is isolated, audited and reaches a person.

## User / Actor

Engineers and reviewers; the actors of the authorization matrix.

## Preconditions

- FIX-GROW-002 and FIX-GROW-004 Part A are DONE.

## Primary Flow

1. Build the authorization matrix for every Growth route and actor kind (homeowner, technician, contractor admin, each staff role, system), deny by default; negative tests for each cell.
2. Prove the consent recheck: withdraw marketing consent, change a preference or add a suppression at each point between evaluation and send request; each results in `SUPPRESSED` and no send request.
3. Prove "if consent/eligibility is uncertain, suppress" for each port's failure (timeout, error, malformed answer).
4. Prove the policy integration: no active frequency policy suppresses everyone; a policy version change applies to the next evaluation only; each decision record carries the section 14 fields.
5. Prove the audit of every staff action (creation, version, validation, approval, schedule, start, pause), with the actor, reason and version, and no message content or contact data in the audit payload.
6. Prove failure isolation: a failing campaign job never blocks or slows a service request, assignment, work order or payment path; a terminal failure pauses the run and reaches the fallback (OD-W9-24).
7. Prove the authorization OD-W9-06 decides: only `platform_admin` holds the campaign permissions and the operations-agent role holds none; prove the second-person rule for a campaign send (founder round 27): the proposer can never approve their own send.

## Business Rules / Invariants

- Authorization is server-side; a flag never grants a Growth permission (Constitution section 13 rule 1).
- An LLM never decides whom Fixora may contact (Constitution section 24).

## Policy Decisions

Tests only; the policy versions used are test fixtures, never values the founder has not named.

## Authorization

The matrix of step 1.

## API Contracts

No new routes; contract tests for FIX-GROW-002's routes.

## Events Published

None new.

## Events Consumed

Duplicate-delivery battery over FIX-GROW-004's consumers.

## Background Jobs

Failure and retry tests for FIX-GROW-004's jobs.

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Concurrency tests for exclusive transitions (two schedules, start and pause racing); idempotent retries return the prior result. The interim fallback is OD-W9-24.

## Acceptance Criteria

- [ ] The authorization matrix is complete and every refused cell is tested.
- [ ] Every path to `SEND_REQUESTED` is shown to pass a live consent, preference, suppression and frequency check (tested by breaking each).
- [ ] Failure isolation from service operations is tested.
- [ ] Audit rows exist for every staff action and carry no message content.

## Tests

As above. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Delivery-side rechecks (FIX-ENG-007 carries its own).
- The Management screen (FIX-MGMT-010).

## Hand-offs Carried In

None addressed to this row.

## Open Decisions

OD-W9-05, OD-W9-06, OD-W9-24.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns (HIGH proposed: consent and contact eligibility), CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
