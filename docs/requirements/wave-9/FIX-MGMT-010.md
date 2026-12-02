# FIX-MGMT-010 - Campaign/growth configuration

**Status:** DONE
**Wave:** 9 - Growth + Intelligence
**Sequence:** 10 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Moved here from Wave 8 by correction W8-C9, approved in founder round 23 (2026-11-27) (W9-C10); formerly 29 of 30 in Wave 8.
**Priority:** P1
**Owner:** platform
**Participating domains:** Growth & Demand Orchestration (Wave 9, not built)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-MGMT-014, FIX-SEC-005 (Wave 8, round 23), FIX-GROW-002, FIX-GROW-005 (Wave 9 outline section 2.4, correction W9-C10; the catalog row keeps the column #447 set)
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`), sections 4 and 8; Growth Domain Specification (`docs/04-domains/10-growth.md`); Architecture Constitution section 24; the catalog rows FIX-GROW-001 to 005 and FIX-VS-011 (Wave 9); `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: correction W8-C9 (approved in founder round 23, 2026-11-27) moved this row to Wave 9, and the owner approved the Wave 9 sequence in founder round 27 (2026-11-28).** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` or `OD-W9-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` or `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

> **Moves to Wave 9 (W8-C9, approved in founder round 23 (2026-11-27)).** This row configures campaigns of the Growth domain, which is Wave 9 and has no code on `main` (FIX-GROW-001 to 005, FIX-VS-011 "Lifecycle growth campaign").

> **Founder round 27 (2026-11-28).** Only `platform_admin` holds the campaign permissions (OD-W9-06, lead-adopted); a campaign send needs approval by a second staff member, different from the proposer; the only campaign type is the seasonal maintenance reminder (OD-W9-04 (i)); campaigns are information only (OD-W9-08 A); and nothing promotional reaches a real person until counsel answers and the owner switches marketing on (OD-W9-03 C, OD-W9-22).

## Business Objective

Let authorized staff configure growth campaigns through the Growth domain's governed commands, once that domain exists.

## User / Actor

Staff holding the Growth administration permissions the Growth rows declare.

## Preconditions

- FIX-GROW-002 and FIX-GROW-005 are DONE (Wave 9).

## Primary Flow

1. Set by the plan once the Growth domain exists: campaign list, draft, targeting, scheduling and activation through Growth commands.

## Business Rules / Invariants

- "Growth decides who/why/when; Engagement decides how" (Engagement Domain Specification section 1).
- No marketing send before counsel and consent rules allow (OD-W7-12).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

Growth routes (Wave 9); none exist today.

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

- [x] AC-1 The campaigns and audiences the server lists are shown, a page at a time.
- [x] AC-2 A campaign goes from a draft to a completed run in the browser tests, with a second person approving.
- [x] AC-3 The approver is never the drafter.
- [x] AC-4 No gated attribute, no other campaign type, no offer and no person appears.
- [x] AC-5 Offline and stale reads switch every change off; a conflict reads again and keeps what was typed.
- [x] AC-6 Accessibility checks pass the agreed gates.

Set by the plan (`docs/implementation/FIX-MGMT-010-plan.md` section 3).

## Tests

As the plan's section 5: unit tests of the rules, the calls and the refusals; a stateful browser stub and seven browser tests; the axe baseline; server integration tests of the two list reads. Each key rule was broken by hand once and its named test failed (B1 to B7).

## Out of Scope

- Everything in Wave 8: no Growth route exists.

## Hand-offs Carried In

None addressed to this row.

## Open Decisions

OD-W8-01 (W8-C9).

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

Gaps raised by the plan (`docs/execution/wave-9/founder-decisions-needed.md` section 10): G-MGMT-010-1 (no withdraw or cancel route), G-MGMT-010-2 (the marketing switch is stated, not shown) and G-MGMT-010-3 (no index for the two list reads).

## Implementation

Plan and implementation record: `docs/implementation/FIX-MGMT-010-plan.md` (decisions D-1 to D-15, acceptance criteria to tests, gaps, break by hand, review). Screens `/manage/campaigns` and `/manage/campaigns/{campaignId}` over twelve Growth staff routes, two of them added here as additive reads (`listCampaigns`, `listAudiences`). Built and proven on stubs (rule R-1).

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
