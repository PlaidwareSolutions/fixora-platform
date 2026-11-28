# FIX-RISK-014 - Trust & Risk: staff routes for eligibility blocks, override history, policy version lists and the policy preview

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** unnumbered row (`-`) before sequence 07 of the Wave 8 sequence (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Needed by FIX-OPSW-007, FIX-MGMT-004 (the version list) and FIX-MGMT-005 (the preview as simulation).
**Priority:** P0
**Owner:** trust-risk
**Participating domains:** Trust & Risk
**Client applications:** none directly (consumed by FIX-OPSW-007, FIX-MGMT-004, FIX-MGMT-005)
**Dependencies:** FIX-RISK-005, FIX-RISK-010, FIX-RISK-012, FIX-ID-005, ADR-0014; OD-W8-21, OD-W8-24
**Required reading:** Trust & Risk Domain Specification (`docs/04-domains/08-trust-risk.md`); ADR-0010 (PE-19, PE-22), ADR-0014; `docs/implementation/FIX-RISK-010-plan.md` (D-10, H-2); `docs/implementation/FIX-RISK-012-plan.md`; `docs/implementation/FIX-RISK-002-plan.md` (D10, H-11, H-12); `domains/trust-risk/src/application/queries/preview-policy.ts`; `apps/api/src/staff-routes.test.ts` (the power-action list); `docs/execution/wave-8/outline.md` (G-3, H-10, A-6, W8-C7); `docs/execution/wave-8/founder-decisions-needed.md` (OD-W8-21, OD-W8-24)

> Draft written with correction W8-C7 (`docs/execution/wave-8/outline.md` section 8), approved in founder round 23 (2026-11-27) (OD-W8-01 A; `docs/01-business/founder-decisions/founder-round-23.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.6). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give the staff screens the Trust & Risk routes earlier waves deferred to "Operations (Wave 8)": create and read eligibility blocks, read override history, list policy versions, and the policy preview (`previewPolicy`) as the simulation of the Management policy journey.

## User / Actor

Staff holding the Trust & Risk staff permissions (`platform_admin`; `ops_agent` holds no policy action under OD-W8-03 B, and whether it reads blocks for credential review is set by the plan within that answer).

## Preconditions

- Every dependency is DONE.
- OD-W8-21 adopted (A, including the preview route here): simulation is the existing `previewPolicy`, the evaluation without persistence, behind a staff route and permission (FIX-RISK-002 hand-off H-12).
- OD-W8-24 adopted (A): creating an eligibility block is a new staff power action on a technician's eligibility, added to the ADR-0014 list with the founder told.

## Primary Flow

1. Write `docs/implementation/FIX-RISK-014-plan.md`.
2. Staff routes for eligibility-block create (a power action with a reason) and read (FIX-RISK-010 H-2); clearing stays the governed override of FIX-RISK-012.
3. A staff route for `GetOverrideHistory` (FIX-RISK-012).
4. A staff route for `ListPolicyVersions`.
5. A staff route for `previewPolicy`, with its specification row and permission (FIX-RISK-002 H-12), returning the evaluation without persisting anything.
6. The permissions in the FIX-ID-005 seed.

## Business Rules / Invariants

- The preview gates nothing and persists nothing (ADR-0010 PE-22).
- Policy version approval needs a second person who is not the author (ADR-0010 PE-19; OD-W8-04 B); this row adds no approval route.
- An eligibility override is one person with a recorded reason and a fresh sign-in (OD-W8-04 B).

## Policy Decisions

None new. Existing policy values are read, never invented.

## Authorization

Server-side; block creation is a power action (sign-in within 15 minutes, ADR-0014, OD-W8-24); every route carries the staff factor and session rules.

## API Contracts

The four staff routes the plan adds to `contracts/api/openapi.yaml`, with stable error codes.

## Events Published

Whatever the existing block command already publishes; no new event type unless the plan finds one is needed.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected (the commands and queries exist); the permission seed migration.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Block creation is idempotent under its operation id and audited with actor and reason.
- The preview's input and result are not logged with personal detail.

## Acceptance Criteria

- [ ] A staff member creates and reads an eligibility block through the routes; creation without a recent sign-in or a reason is refused (tested).
- [ ] Override history and the policy version list are readable by the permitted staff only (negative-tested).
- [ ] The preview returns the evaluation and writes no row (tested).
- [ ] The power-action list test includes block creation.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The screens (FIX-OPSW-007, FIX-MGMT-004, FIX-MGMT-005).
- A rollback command (OD-W8-22 A: rollback is a new governed change through the existing lifecycle).

## Hand-offs Carried In

- FIX-RISK-010 H-2: "No route for create, clear or the staff read ... Operations (Wave 8)".
- FIX-RISK-012 H-2 and D-13: the staff routes deferred to Operations (Wave 8) (outline section 2.6).
- FIX-RISK-002 H-12: "the requirement that first exposes it adds its specification row and, for a route, its permission".

## Open Decisions

OD-W8-21 (adopted A), OD-W8-24 (adopted A).

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan recorded, independent review at tier HIGH (staff authority over eligibility and policy), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
