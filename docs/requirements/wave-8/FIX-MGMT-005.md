# FIX-MGMT-005 - Policy validate/activate/retire

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 10 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** platform
**Participating domains:** Trust & Risk
**Client applications:** Management
**Dependencies:** FIX-MGMT-004, FIX-RISK-005, ADR-0010; simulation: FIX-RISK-014 (approved, W8-C7, the preview route, if OD-W8-21 adopts it)
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern); journey 1; ADR-0010 (PE-12, PE-19, OD-0010-1); ADR-0012 R12; ADR-0014; the FIX-RISK-003 to FIX-RISK-005 records; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Let administrators move a draft through validation, approval by a second person, activation and retirement, each step stating what it will change, so the two-person rule of ADR-0010 has a screen.

## User / Actor

The author of a version and a second staff member who approves it (PE-19; policy version approval is on the OD-W8-04 second-person list, founder round 23 (2026-11-27)); in Development a sole administrator may self-approve with a recorded reason (OD-0010-1).

## Preconditions

- Every dependency is DONE.
- OD-W8-21 decided or its placeholder accepted.

## Primary Flow

1. Validate (`validatePolicyVersion`): the server's result shown. The "simulation" of journey 1: recommended (OD-W8-21), the existing Trust & Risk query `previewPolicy` (`domains/trust-risk/src/application/queries/preview-policy.ts`; ADR-0010 PE-22; FIX-RISK-002 H-12), exposed by FIX-RISK-014, shows the outcome a chosen request would get without recording a decision; if not adopted, simulation is validation only.
2. Approve (`approvePolicyVersion`, a power action): refused by the server for the author in Staging and Production; the screen says who may approve.
3. Activate (`activatePolicyVersion`, a power action): the scope, effective period and the version it supersedes shown before confirmation.
4. Retire (`retirePolicyVersion`, a power action) with what stops applying.

## Business Rules / Invariants

- "Separate draft, validation, approval, activation, and rollback" (section 3).
- The approver is never the author outside Development (ADR-0010 PE-19, ADR-0012 R12).
- An ambiguous scope fails closed (ADR-0010 PE-5); the screen shows the server's refusal.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

`validatePolicyVersion`, `approvePolicyVersion`, `activatePolicyVersion`, `retirePolicyVersion` (existing).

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

- [ ] An author's own approval is refused outside Development and the screen shows why (browser test against the stub).
- [ ] Each power action needs a sign-in within 15 minutes and the screen offers it.
- [ ] The full lifecycle of a fixture version can be run from the screens by two staff members against the stubbed API.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Rollback as its own control (FIX-MGMT-014, OD-W8-22).
- Any policy value (each is the founder's).

## Hand-offs Carried In

- ADR-0012 R12: "approving a policy needs two people holding `platform_admin` in Staging and Production; in Development a sole holder may approve their own version with a recorded reason".

## Open Decisions

OD-W8-21, OD-W8-22, OD-W8-24.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
