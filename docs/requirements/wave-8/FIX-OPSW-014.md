# FIX-OPSW-014 - Realtime queue refresh

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** 20 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Operations; Platform realtime
**Client applications:** Operations
**Dependencies:** FIX-API-006, FIX-OPS-004, FIX-OPSW-002
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); specification section 12; `@fixora/platform-realtime` README; the FIX-API-006 record; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Keep queues and cases fresh without a timer: a server notice says something changed and the screen refetches authoritative state.

## User / Actor

Staff with a queue or case open.

## Preconditions

- Every dependency is DONE.
- OD-W8-20 decided or its placeholder accepted (manual refresh).

## Primary Flow

1. Subscribe to the Operations notice stream the plan adds over `@fixora/platform-realtime` (SSE).
2. On a notice, refetch the affected queue or case; on reconnect or stream restart, refetch everything shown ("rather than assuming no events were missed", section 12).

## Business Rules / Invariants

- Notices are non-authoritative; nothing is shown as changed until the refetch answers.
- No polling interval is invented (FIX-OPSW-001 D7).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

An SSE route the plan adds for Operations notices (identifiers only), and the queue and case reads.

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

- [ ] A lost notice is recovered by the reconnect refetch (tested).
- [ ] No notice carries personal detail or note text.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Push or external notifications (OD-W8-25).

## Hand-offs Carried In

- FIX-OPSW-001 D7: "A polling interval would be an invented figure" (`docs/implementation/FIX-OPSW-001-plan.md`).

## Open Decisions

OD-W8-20, OD-W8-25.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
