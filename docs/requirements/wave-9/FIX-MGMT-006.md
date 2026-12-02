# FIX-MGMT-006 - Feature flag management

**Status:** DONE
**Wave:** 9 - Growth + Intelligence
**Sequence:** 13 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Needs the Wave 8 Management shell and FIX-PLAT-010.
**Priority:** P1
**Owner:** platform
**Participating domains:** the platform (flag store, through FIX-PLAT-010)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-MGMT-013, FIX-MGMT-014, FIX-SEC-005 (Wave 8, round 23), FIX-PLAT-007, FIX-PLAT-010 (correction W9-C4, approved in founder round 27)
**Required reading:** Management App Specification sections 3, 5, 7 (journey 2), 10, 11, 15 to 19 (`docs/03-apps/management-app-specification.md`); Architecture Constitution section 13; Initial Deployment Specification section 38; `platform/feature-flags/README.md`; `docs/implementation/FIX-PLAT-007-plan.md` (findings F-3, F-6 to F-10, F-13); the Wave 8 drafts FIX-MGMT-001 and FIX-MGMT-014 (branch `docs/wave-8-opening`); `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C2, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

> **Real data waits for the staff backend-for-frontend.** The Wave 8 drafts apply Rule R-1 of `apps/operations/README.md` to staff screens until FIX-SEC-005 (Wave 8, round 23) is merged and its live proof recorded; this screen may be built and proven on stubs before that.

## Business Objective

Let an authorized administrator roll a declared feature out by environment, market, trade, cohort and percentage, watch it and roll it back, through governed and audited commands, without a flag ever granting a permission or replacing consent or safety policy.

## User / Actor

Staff holding the flag administration permission OD-W9-18 decides (placeholder: `platform_admin` only; the operations-agent role of founder round 23 holds no flag permission; a second staff member approves every flag change, founder round 27).

## Preconditions

- FIX-MGMT-001, FIX-MGMT-013 and FIX-MGMT-014 (Wave 8) and FIX-PLAT-010 are DONE.

## Primary Flow

1. `/manage/flags` (the API is `/api/v1/manage/feature-flags`; FIX-PLAT-007 F-10): list declared flags with owner, description, current state version and last change.
2. Draft a new state: targeting rules over the five dimensions FIX-PLAT-007 D-3 fixed, a reason; show what the change will turn on or off before confirming (the FIX-MGMT-014 pattern).
3. Submit with an expected version; a second staff member, different from the proposer, approves (founder round 27); the change takes effect and is audited.
4. Roll back by applying the previous state as a new version, never an in-place edit.
5. Show exposure where FIX-OBS-002 telemetry provides it (FIX-PLAT-007 F-12); no business metric is inferred.

## Business Rules / Invariants

- "Flag cannot replace server authz/policy" (journey 2); the screen never offers a flag over a permission, consent or safety rule (Constitution section 13 rules 1 to 3).
- An undeclared flag cannot be created from the screen: flags are declared in code with no default (`platform/feature-flags/README.md`).
- Online-only: "If disconnected, all mutation controls become unavailable. After reconnect, refetch the current version before allowing edits or activation" (specification section 11).

## Policy Decisions

None: the client holds no policy.

## Authorization

Server-side; the client hides what the server refuses and never grants. Recent sign-in for an activation (ADR-0014).

## API Contracts

The routes of FIX-PLAT-010; none exist today.

## Events Published

None (the server writes the audit row; no flag event under OD-W9-18 placeholder).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Every change is idempotent with an expected version; a conflict refetches. `flag_changed` analytics with actor and action accountability (section 15; OD-W9-25). Accessibility gates as OD-W9-25.

## Acceptance Criteria

- [x] A flag rollout and its rollback complete end to end against the FIX-PLAT-010 routes in the browser tests.
- [x] A stale version is refused and refetched (tested).
- [x] No control appears for a permission, consent or safety rule (tested).
- [x] Accessibility checks pass the agreed gates.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The flag store and write commands (FIX-PLAT-010).
- AI model rollout (FIX-MGMT-007; outline A-6).
- Client delivery of resolved flags (FIX-PLAT-007 F-13), unless the plan of FIX-PLAT-010 adds it.

## Hand-offs Carried In

- H-9 (flag administration; FIX-PLAT-007 F-3, F-8, F-10).

## Open Decisions

OD-W9-18 (adopted A; the second person decided in founder round 27), OD-W9-25.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Implementation

Plan and implementation record: `docs/implementation/FIX-MGMT-006-plan.md` (decisions D-1 to D-13, acceptance criteria to tests, gap G-MGMT-006-1, break by hand). Client only; the four FIX-PLAT-010 routes as they are. Built and proven on stubs (rule R-1).

## Definition of Done

As the Wave 8 Management drafts: plan recorded, independent review at tier HIGH (staff authority over runtime behaviour), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
