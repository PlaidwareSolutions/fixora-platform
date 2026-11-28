# FIX-MGMT-003 - Trade/service category configuration

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 07 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** platform
**Participating domains:** Marketplace Supply (trades and skills)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-SUP-006; the retire control: FIX-SUP-007 (approved, W8-C6)
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern); Marketplace Supply Domain Specification with the FIX-SUP-006 amendments; `docs/runbooks/staff-script.md` (the trades and skills section); `docs/01-business/founder-decisions/founder-round-20.md` (D-2a, D-5); the FIX-SUP-006 and FIX-DIAG-010 records; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Replace the staff-script leg for trades and skills with a screen: list them, create a trade or a skill with the code checked before it is sent, and retire a mistyped or obsolete code once Supply supports it.

## User / Actor

Staff holding `trade.manage` (today `platform_admin`).

## Preconditions

- Every dependency is DONE except the retire control, which waits for FIX-SUP-007.
- OD-W8-23 decided or its placeholder accepted (no retirement).

## Primary Flow

1. `/manage/trades`: every trade in code order with its skills (`listTradesWithSkills`).
2. Create a trade (`createTrade`) or a skill (`createSkill`): a power action; the code is shown back in full before confirmation ("a code cannot be corrected"), checked against the server's pattern, and a duplicate is shown as the server's `409 SUPPLY_WRITE_CONFLICT`.
3. Retire a trade or skill (FIX-SUP-007), once built, with a reason; retired codes shown as retired, never deleted.

## Business Rules / Invariants

- A code is opaque and upper case, never renamed and never deleted (the runbook).
- The pilot trades are entered as data per environment, never seeded (founder round 20 D-2a, D-5).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

`listTradesWithSkills`, `createTrade`, `createSkill`; the retire command of FIX-SUP-007.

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

- [ ] Every trades-and-skills leg of the staff-script runbook can be done from the screen against the stubbed API.
- [ ] The confirmation shows the exact code to be created; a recent sign-in is required by the server and its refusal is shown.
- [ ] Until FIX-SUP-007 merges, no retire control is shown.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- A contractor skill picker (`docs/execution/wave-4/exit-readiness-plan.md`, "Not proposed").
- Per-trade licensing requirements (counsel, OD-W3-02).

## Hand-offs Carried In

- Founder round 20 D-5: "Staff maintain trades and skills through the audited script now; the screen is Wave 8 (FIX-MGMT-003)" (`docs/01-business/founder-decisions/founder-round-20.md`).
- G-SUP-006-1: "Remedy: a retire flag with the Wave 8 trade screen (FIX-MGMT-003)" (`docs/implementation/FIX-SUP-006-plan.md`).
- FIX-DIAG-010 H-3: "a retire flag on trades must make `listTradeCodes` answer active codes only, so a retired code is refused for new results" (`docs/implementation/FIX-DIAG-010-plan.md`).

## Open Decisions

OD-W8-23, OD-W8-24, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
