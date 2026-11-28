# FIX-MGMT-012 - Access/role administration

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 21 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P1
**Owner:** platform
**Participating domains:** Customer & Identity
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-ID-009 (approved, W8-C5)
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern); journey 6 ("Administer Privileged Access"); ADR-0012 (R6, R9 to R12, R16 to R19, the role table, OD-0012-3); ADR-0014; `docs/implementation/staff-grant-authorization-plan.md`; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Let administrators find a staff user, see their role assignments, assign and revoke roles, and suspend, reinstate or close an account, with least privilege and no shared identity.

## User / Actor

Staff holding `role.assign`, `role.revoke`, `user.suspend`, `user.reinstate`, `user.close`.

## Preconditions

- Every dependency is DONE.
- OD-W8-03 decided in founder round 23 (2026-11-27) (B): `platform_admin` and `ops_agent` (platform scope, seeded by FIX-ID-009); `ops_agent` holds no role-change or account-closure action. OD-W8-04 decided (B): a staff role change (assign or revoke) needs a second person who did not propose it, enforced by the server (the row that adds the server rule is set at planning, FIX-ID-009 the candidate); account closure is one person with a recorded reason and a fresh sign-in.

## Primary Flow

1. `/manage/access`: find a user and list role assignments (the staff reads FIX-ID-009 adds).
2. Assign a role (`assignRole`) or revoke one (`revokeRole`), each a power action with a reason.
3. Suspend (`suspendUser`), reinstate (`reinstateUser`) or close (`closeUserAccount`), each a power action, with the effect stated.

## Business Rules / Invariants

- "No shared admin identity; least privilege" (journey 6).
- A role name is never an authorization decision in the client (ADR-0012 R10, R19).
- A staff member cannot grant themselves a relationship that would act as authority (ADR-0012 note of 2026-11-09, OD-SEC-H-S1-01).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

`assignRole`, `revokeRole`, `suspendUser`, `reinstateUser`, `closeUserAccount` (existing); the user and role-assignment reads of FIX-ID-009.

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

- [ ] Every existing identity administration operation can be done from the screen against the stubbed API.
- [ ] Each is a power action and the screen offers the recent sign-in.
- [ ] Only roles the server lists are offered.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Impersonation (both application specifications, section 23; ADR-0012 R6).
- Household roles (never `Role` rows, ADR-0012 R13).

## Hand-offs Carried In

- ADR-0012: `ops_agent` and `market_admin` "proposed default, Wave 8"; "management; Founders/admin | ... | OD-0012-3".
- FIX-ID-001 plan: "OD-0012-2 and OD-0012-3 open (Wave 3 and Wave 8; those roles are not seeded)" (`docs/implementation/FIX-ID-001-plan.md`).

## Open Decisions

OD-W8-03, OD-W8-24, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
