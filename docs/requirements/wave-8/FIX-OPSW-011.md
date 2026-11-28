# FIX-OPSW-011 - Authorized manual actions

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 15 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Operations; every owning domain whose staff command a kind calls (Marketplace Fulfillment, Marketplace Supply, Trust & Risk, Service Execution, Diagnosis & AI)
**Client applications:** Operations
**Dependencies:** FIX-OPS-002, FIX-OPS-005, FIX-OPSW-010, FIX-FUL-008, FIX-SVC-007 (approved, W8-C8), ADR-0014; staff-close kind: OD-SVC-003-02 follow-up (Wave 5, not merged)
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); Operations Domain Specification sections 5 to 7, 15, 17; ADR-0014; `docs/runbooks/staff-script.md` (the service and rejection-path legs); the G-TECH-009-1 and FIX-SVC-005 records; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Let staff resolve a case by proposing, authorizing and executing a manual action of a closed kind, each calling exactly one owning-domain command, with what it will change stated first and the result recorded.

## User / Actor

A proposing staff member and, where OD-W8-04 asks for it (the founder's list: policy version approval and staff role changes; money above an amount not yet named), a second authorizing staff member.

## Preconditions

- Every dependency is DONE.
- OD-W8-17 adopted (A); OD-W8-04 decided in founder round 23 (2026-11-27) (B): a second person for policy version approval and staff role changes; account closure and an eligibility override are one person with a recorded reason and a fresh sign-in; money kinds are FIX-OPSW-008's, and money actions follow OD-W6-08 (round 18: a named engineer uses the audited staff script, test money only, with a sign-in within 15 minutes, a reason and an audit record); a second person for money applies above the owner's amount, which is not yet named; the placeholder is unchanged from OD-W6-08 and Wave 8 adds no money rule. OD-W8-16 (A) places this row in the minimal surface before invited users.

## Primary Flow

1. From a case: choose a kind offered for its subject; the screen shows the owning command, the current state and what will change; enter the closed reason code (and text where allowed); propose (`ProposeManualAction`).
2. Authorize (`AuthorizeManualAction`) by the person OD-W8-04 requires; the server refuses the proposer where a second person is required.
3. Execute (`ExecuteManualAction`, a power action per OD-W8-24); show `SUCCEEDED`, `REJECTED` with the owning domain's refusal, `FAILED`, or `EXECUTING` while an answer is unknown.
4. The service-exception kinds: confirm a rejection path (`confirmRejectionPath`) and, once the Wave 5 follow-up of OD-SVC-003-02 merges, the staff close of a work order whose assignment ended (a manual-action kind calling that follow-up's command, with its list of frozen work orders as a case source; no fee, refund or other money consequence, round 21). FIX-SVC-007's needs-person and refused-completion lists are further case sources.

## Business Rules / Invariants

- "Every manual action states what it will change before execution"; "Reason capture for overrides" (section 3).
- Manual actions invoke owning-domain operations; direct writes are prohibited (invariant 2).
- An unknown outcome is never shown as success (specification section 17).
- The staff close is done "by a staff member independent of the job" (founder round 21).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

`ProposeManualAction`, `AuthorizeManualAction`, `ExecuteManualAction`, `GetManualActionHistory` (FIX-OPS-002); the owning commands are called by the server, never by the client.

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; drafts and caches follow amendment A-43 and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Online-required for authoritative work: no offline mutation queue; on disconnect authoritative actions are switched off and the workspace refetches before re-enabling them (specification section 11; amendment A-43).
- Every action states what it will change and asks for confirmation (section 3); every refusal has its own text; a version conflict refetches.
- Idempotency keys per submission and correlation ids per user action, as the FIX-OPSW-005 screens do; set by the plan.
- Accessibility, analytics events (section 15, identifiers and categories only) and observability are set by the plan against OD-W8-26.

## Acceptance Criteria

- [ ] The client never calls an owning-domain command directly for a manual action; the server executes it (tested by the API stub).
- [ ] A refused, failed and unknown execution each show their state and leave a retry only where the server offers it.
- [ ] For a kind on the OD-W8-04 list the proposer cannot authorize (server refusal shown); an eligibility override is executed by one person with a recorded reason and a fresh sign-in.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Money actions (FIX-OPSW-008).
- Complaint and claim actions (FIX-OPSW-009).
- Any kind with no owning-domain command.

## Hand-offs Carried In

- OD-W5-02 note of 2026-11-25: option B must carry a staff read of the needs-person audit rows and `job_failures`, a list of work orders frozen because their assignment ended or their technician is not `ACTIVE`, a list of refused completions, and a prompt to look (`docs/execution/wave-5/founder-decisions-needed.md`). Homes: the frozen list comes with the Wave 5 follow-up of OD-SVC-003-02; FIX-SVC-007 builds the needs-person read and the refused-completion record and list; FIX-PLAT-009 the `job_failures` read; this screen shows them.
- OD-SVC-003-02: "Not built: the staff action, the list, and the specification amendment that adds the edge into `CANCELLED`" (same register): all three are the Wave 5 follow-up already queued after founder round 21 (owner item 6, 2026-11-26: "audited staff action plus a list of frozen work orders"); this row only offers the close as a kind. The closed list of close reasons is not decided (round 21) and is asked by whichever builds the close first.
- Staff script runbook: "A work order whose assignment ended while it waited ... is on no list ... until the Operations surface exists (OD-W5-02 option B)"; `FROZEN_ASSIGNMENT_ENDED` "cannot be confirmed and no operation resolves it today" (`docs/runbooks/staff-script.md`).
- G-TECH-009-1: "No Operations screen ... Nothing prompts a person to look" (`docs/implementation/G-TECH-009-1-rejection-paths-plan.md`).

## Open Decisions

OD-W8-04, OD-W8-16, OD-W8-17, OD-W8-24, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
