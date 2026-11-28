# FIX-OPSW-010 - Ops case notes/assignment/escalation

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 14 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Operations
**Client applications:** Operations
**Dependencies:** FIX-OPS-002, FIX-OPS-003, FIX-OPS-005, FIX-OPSW-002
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); Operations Domain Specification sections 5 to 7, 18; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Give a case its workspace: who has it, its state, its notes and its escalations, and let staff assign, add a note, escalate, mark waiting, resolve and close it through the server.

## User / Actor

Staff with the case permissions; the assignee and other staff of the queue.

## Preconditions

- Every dependency is DONE.
- OD-W8-07 decided in founder round 23 (2026-11-27) (A): free-text notes, staff only, never shown to customers, under a deferred retention class (no period named); whether notes go into a privacy export waits for counsel (OD-W8-12 annex).

## Primary Flow

1. `/ops/cases/:id`: state, subject identifiers, assignment history, escalations, notes (where OD-W8-07 allows), linked manual actions.
2. Assign or reassign (`AssignOpsCase`), escalate with a reason (`EscalateOpsCase`), add a note (`AddInternalNote`), resolve (`ResolveOpsCase`) and close (`CloseOpsCase`), each with the expected version.
3. Drafts of an unsent note survive a transient failure in memory only (amendment A-43).

## Business Rules / Invariants

- Assignment grants no permission beyond the actor's role (invariant 5).
- A note is never shown to the person it is about (OD-W8-07 placeholder and option A).
- Closing a case changes nothing in the owning domain.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

`GetOpsCase`, `AssignOpsCase`, `EscalateOpsCase`, `AddInternalNote`, `ResolveOpsCase`, `CloseOpsCase` (FIX-OPS-002).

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

- [ ] Every case command is reachable from the workspace and confirmed by the server before the screen shows it done.
- [ ] A stale version refetches and shows the current state.
- [ ] A note is written as free text, is never returned by any customer-facing route, and carries the deferred retention class.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Manual actions (FIX-OPSW-011).
- The cross-domain timeline (FIX-OPSW-004).

## Hand-offs Carried In

- FIX-DIAG-005 minor 6: a stranded review "Fails closed; a hand-over is a later decision" (`docs/implementation/FIX-DIAG-005-plan.md`); the hand-over is a manual action (OD-W8-17), shown from the case.

## Open Decisions

OD-W8-03, OD-W8-07, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
