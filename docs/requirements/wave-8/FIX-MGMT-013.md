# FIX-MGMT-013 - Audit/change history

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 22 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Platform (audit read, FIX-PLAT-009)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-PLAT-009 (approved, W8-C4)
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern); Architecture Constitution section 21; `platform/audit/src/index.ts`; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Show administrators the history of administrative changes: markets, trades, policy versions, roles and accounts, with actor, time, reason and before/after references.

## User / Actor

Administrators (`platform_admin`) only (OD-W8-08 A, founder round 23 (2026-11-27)).

## Preconditions

- Every dependency is DONE.
- OD-W8-08 decided in founder round 23 (2026-11-27) (A): administrators only, every audit read itself logged.

## Primary Flow

1. `/manage/audit`: administrative audit events from the FIX-PLAT-009 read, filtered by area, actor and time.
2. Each entry links to the record it changed.

## Business Rules / Invariants

- "Preserve immutable change history" (section 3).
- Every audit read is itself audited (OD-W8-08 A).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

The audit read of FIX-PLAT-009.

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Online-only for authoritative actions: "If disconnected, all mutation controls become unavailable. After reconnect, refetch the current version before allowing edits or activation" (specification section 11).
- Every high-impact change states what it will change, asks for a reason and confirmation (section 17), and is idempotent with an expected version; a conflict refetches.
- Accessibility, analytics (section 15, actor and action accountability) and observability are set by the plan against OD-W8-26.

## Acceptance Criteria

- [ ] A staff member without `platform_admin` cannot reach the screen or the audit read (server refusal shown), and every read writes its own audit row.
- [ ] Entries come only from the server; nothing is reconstructed.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Operations case history (FIX-OPSW-012).

## Hand-offs Carried In

- `@fixora/platform-audit`: "Write-only: there is no read" (`platform/audit/src/index.ts`).

## Open Decisions

OD-W8-08, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
