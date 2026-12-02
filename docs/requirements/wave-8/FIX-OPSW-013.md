# FIX-OPSW-013 - SLA-at-risk visibility

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 19 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Operations (`SLA`, `SLAMonitor`, `GetSLAStatus`)
**Client applications:** Operations
**Dependencies:** FIX-OPS-004, FIX-OPSW-002
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); Operations Domain Specification sections 3, 8, 9, 16; FD-15 in the master business plan decision register; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Show how long each case and queue has waited and, once the founder names targets, which cases are at risk of missing them.

## User / Actor

Staff.

## Preconditions

- Every dependency is DONE.
- Correction (FIX-OPSW-013 plan D-0, 2026-12-02): the row uses the SLA status read and the queue ages FIX-OPS-004 and FIX-OPS-002 have merged. FIX-OPS-004 stays IN PROGRESS for Part B, which adds nothing read here.
- OD-W8-05 decided in founder round 23 (2026-11-27) (B, age only): no at-risk mark and no reminder until the FD-15 values are named.

## Primary Flow

1. Each case and queue shows its age and the oldest open case (from `GetSLAStatus` or `ListOpsQueues`).
2. When a target exists in governed configuration: the server's at-risk status, never computed by the client.

## Business Rules / Invariants

- No target, colour or threshold the founder has not named (Constitution section 13 rule 6).
- The client never computes "at risk".

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

`GetSLAStatus` (FIX-OPS-002); `SLA_AT_RISK` arrives as a realtime notice once FIX-OPSW-014 exists.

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

- [ ] With OD-W8-05 on its placeholder, the screens show age only and no at-risk mark.
- [ ] An at-risk mark appears only when the server returns one.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Setting targets (governed configuration, a founder value).
- External alerts (OD-W8-25).

## Hand-offs Carried In

- OD-W2-05: the review turnaround target "stays open and is the founder's number" (`docs/execution/wave-2/founder-decisions-needed.md`).
- FIX-OBS-003: "Every 'stuck', backlog-age or failure threshold, where alerts go, and when a failure opens an OpsCase" stay with the owner (`docs/implementation/FIX-OBS-003-plan.md`).

## Open Decisions

OD-W8-05, OD-W8-25, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
