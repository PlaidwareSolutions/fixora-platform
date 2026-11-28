# FIX-OPSW-002 - Queue dashboard

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 13 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** platform
**Participating domains:** Operations; Diagnosis & AI (the AI review queue tile)
**Client applications:** Operations
**Dependencies:** FIX-OPSW-001, FIX-OPS-002, FIX-OPS-004 (Part A), FIX-OPS-005
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); Operations Domain Specification sections 3, 8, 16; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Make the Operations home queue-first: show each queue, its open cases and their ages, and let a staff member open a queue, filter and sort it, and take or assign a case.

## User / Actor

Staff with the Operations read permissions.

## Preconditions

- Every dependency is DONE.
- OD-W8-15 adopted by the lead at option A (reported in founder round 23 (2026-11-27)).

## Primary Flow

1. `/ops`: queue health from `ListOpsQueues` (counts and oldest age per queue), the AI review queue of FIX-OPSW-005 as one tile (OD-W8-15), my assigned cases.
2. `/ops/queues/:id`: the cases of one queue, filtered and sorted server-side, each opening `/ops/cases/:id` (FIX-OPSW-010).
3. Take a case (`AssignOpsCase` to oneself) where the role allows.

## Business Rules / Invariants

- Badge counts are projections and must reconcile with server state (section 6).
- No SLA colour or "at risk" mark without a founder target (OD-W8-05); age only.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

`ListOpsQueues`, `GetOpsCase`, `AssignOpsCase` (FIX-OPS-002); `listHumanReviewQueue` for the tile.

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

- [ ] The dashboard shows only what the server returns for the signed-in staff member.
- [ ] Counts reconcile with the server on every load and refetch.
- [ ] No threshold or target is shown that the founder has not named.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- SLA targets (FIX-OPSW-013, OD-W8-05).
- Realtime refresh (FIX-OPSW-014).
- Market view (`/ops/markets/:id`, W8-C10).

## Hand-offs Carried In

- FIX-OPSW-001 D7: re-ask on visibility, online and session change, "No timer" (`docs/implementation/FIX-OPSW-001-plan.md`).

## Open Decisions

OD-W8-05, OD-W8-15, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
