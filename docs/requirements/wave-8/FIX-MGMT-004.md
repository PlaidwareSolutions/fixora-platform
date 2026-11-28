# FIX-MGMT-004 - Policy version management

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 09 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** platform
**Participating domains:** Trust & Risk (policy definitions and versions)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-RISK-005, FIX-RISK-014 (approved, W8-C7, the version list route)
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern); journey 1 ("Create Policy Version"); ADR-0010 (PE-5, PE-12, PE-18, PE-19, PE-21, OD-0010-1); Trust & Risk Domain Specification; `docs/requirements/wave-1/FIX-RISK-002.md`; the FIX-RISK-002 and FIX-RISK-005 records; `docs/implementation/FIX-VS-003-plan.md` (fixture policies on Staging); `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Let administrators see every declared policy and its versions, and author a draft version with its scope, effective period and values through the governed Trust & Risk commands, instead of the staff script.

## User / Actor

Staff holding `policy-version.create` and `policy-version.read` (today `platform_admin`).

## Preconditions

- Every dependency is DONE.
- OD-W8-21 decided or its placeholder accepted (read-only screens).

## Primary Flow

1. `/manage/policies`: declared policies (`listPolicies`).
2. `/manage/policies/:id`: a policy's versions with state, scope and effective period (the `ListPolicyVersions` route FIX-RISK-014 adds); one version's detail (`getPolicyVersion`).
3. Create a version (`createPolicyVersion`): a form generated from the policy's own value schema (OD-W8-21), the scope and effective period chosen from what the server accepts; no back-dating (ADR-0010).
4. A decision record by id (`getPolicyDecision`) for investigation.

## Business Rules / Invariants

- "No silent in-place mutation of historical policy" (journey 1).
- Policy versions are never created by migration or seed (ADR-0010 PE-21).
- Distinguish policy from feature flags and ordinary configuration (section 3; Constitution section 13).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

`listPolicies`, `getPolicyVersion`, `createPolicyVersion`, `getPolicyDecision` (existing); `ListPolicyVersions` route (FIX-RISK-014).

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

- [ ] A version can be created for each declared policy against the stubbed API; the server's validation refusals are shown field by field.
- [ ] No historical version can be edited from the screen.
- [ ] With OD-W8-21 on its placeholder the screens are read-only.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Validate, approve, activate and retire (FIX-MGMT-005).
- Rollback (FIX-MGMT-014).
- Feature flags (FIX-MGMT-006, Wave 9).

## Hand-offs Carried In

- FIX-RISK-002: "policy administration screens are FIX-MGMT-004 and FIX-MGMT-005 (Management Web, Wave 8)" (`docs/requirements/wave-1/FIX-RISK-002.md`).
- FIX-RISK-002 H-11: "no edit-draft or rollback command exists; if FIX-MGMT-004/005 need one, it is a specification amendment and a requirement" (`docs/implementation/FIX-RISK-002-plan.md`).
- FIX-PLAT-006 P-10: catalog owner `platform` versus Trust & Risk (`docs/implementation/FIX-PLAT-006-plan.md`): W8-C12.
- FIX-VS-003: Staging fixture versions are authored through the staff script by two staff members (`docs/implementation/FIX-VS-003-plan.md`, line 175).

## Open Decisions

OD-W8-21, OD-W8-22, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
