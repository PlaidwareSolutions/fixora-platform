# FIX-OPSW-012 - Audit history UX

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 18 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Platform (audit read, FIX-PLAT-009); Operations (manual-action history)
**Client applications:** Operations
**Dependencies:** FIX-PLAT-009 (approved, W8-C4), FIX-OPS-002, FIX-OPSW-011
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); Architecture Constitution section 21; `platform/audit/src/index.ts`; the FIX-SEC-003 record; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Show staff the audit trail of a case, a manual action and the record a case concerns, so every high-impact action can be traced to its actor, reason and result.

## User / Actor

Administrators (`platform_admin`) only (OD-W8-08 A, founder round 23 (2026-11-27)).

## Preconditions

- Every dependency is DONE.
- OD-W8-08 decided in founder round 23 (2026-11-27) (A): administrators only, every audit read itself logged.

## Primary Flow

1. A history tab on the case and on a manual action from `GetManualActionHistory`.
2. The record's audit trail from the platform read FIX-PLAT-009 adds: action, actor, time, reason where allowed, before/after version references.

## Business Rules / Invariants

- Audit records are append-oriented and never edited (Constitution section 21).
- Every audit read is itself audited (OD-W8-08 A).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

`GetManualActionHistory` (FIX-OPS-002); the audit read of FIX-PLAT-009.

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

- [ ] With OD-W8-08 on its placeholder the audit tab is absent and no route exists.
- [ ] Every value shown comes from the server; nothing is reconstructed client-side.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Administrative change history in Management (FIX-MGMT-013).

## Hand-offs Carried In

- `@fixora/platform-audit` is "Write-only: there is no read, update or delete function" (`platform/audit/src/index.ts`).
- FIX-RISK-012 D-13: `GetOverrideHistory` carries "no free-text reason (RESTRICTED, left to the audit trail)" and has "No route (staff surface: Wave 8)" (`docs/implementation/FIX-RISK-012-plan.md`).

## Open Decisions

OD-W8-08, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
