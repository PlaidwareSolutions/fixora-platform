# FIX-MGMT-014 - Rollback/confirmation UX

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 23 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Trust & Risk, Home Intelligence, Marketplace Supply, Customer & Identity (through their existing commands)
**Client applications:** Management
**Dependencies:** FIX-MGMT-002, FIX-MGMT-003, FIX-MGMT-005, FIX-MGMT-012
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern); sections 3 and 17; ADR-0014; `docs/implementation/FIX-RISK-002-plan.md` (H-11); `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Give every high-impact Management change one confirmation pattern (what changes, why, a recent sign-in) and a rollback that is itself a new governed change, never an edit of history.

## User / Actor

Administrators.

## Preconditions

- Every dependency is DONE.
- OD-W8-22 decided or its placeholder accepted (history shown, no rollback control).

## Primary Flow

1. One shared confirmation component used by FIX-MGMT-002 to 005 and 012: the change in words, the reason, the recent sign-in when the server requires it.
2. Rollback per OD-W8-22: for policy, "author from this earlier version" opens a new draft prefilled from it, which then goes through the full lifecycle; for coverage lists, re-apply an earlier list as a new change; for roles, revoke.

## Business Rules / Invariants

- "Make dangerous changes difficult to perform accidentally" (section 3).
- No rollback edits or deletes a historical record.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

None new; the existing commands of the rows named.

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

- [ ] Every high-impact control in Management uses the shared confirmation.
- [ ] A rollback always produces a new governed change with its own audit row.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- A dedicated reactivation command (OD-W8-22 option B, a Trust & Risk amendment).

## Hand-offs Carried In

- FIX-RISK-002 H-11: "no edit-draft or rollback command exists" (`docs/implementation/FIX-RISK-002-plan.md`).

## Open Decisions

OD-W8-22, OD-W8-24.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
