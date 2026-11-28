# FIX-ID-009 - Customer & Identity: staff administration reads and the Wave 8 staff roles

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** unnumbered row (`-`) before sequence 17 of the Wave 8 sequence (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Needed by FIX-OPSW-003 and FIX-MGMT-012.
**Priority:** P0
**Owner:** customer-identity
**Participating domains:** Customer & Identity
**Client applications:** none directly (consumed by FIX-MGMT-012 and FIX-OPSW-003)
**Dependencies:** FIX-ID-002, FIX-ID-005, FIX-SEC-004, ADR-0012; OD-W8-03, OD-W8-06
**Required reading:** Customer & Identity Domain Specification (`docs/04-domains/01-customer-identity.md`); ADR-0012 (R8, R9, R12, the role table near line 102, OD-0012-3 near line 144); ADR-0014; the FIX-ID-002 and FIX-ID-005 records (roles, assignments, the permission seed); `platform/database/migrations/0007_identity-reference-data.sql`; `docs/01-business/founder-decisions/founder-round-23.md` (OD-W8-03, OD-W8-04, OD-W8-06); `docs/execution/wave-8/outline.md` (G-3, G-6, H-18, W8-C5); `docs/execution/wave-8/founder-decisions-needed.md`

> Draft written with correction W8-C5 (`docs/execution/wave-8/outline.md` section 8), approved in founder round 23 (2026-11-27) (OD-W8-01 A; `docs/01-business/founder-decisions/founder-round-23.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.6). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give staff administration the server reads it lacks (no route lists users or role assignments today) and seed the Wave 8 staff role the founder chose: `ops_agent` beside `platform_admin`, with the ADR-0012 amendment that records it.

## User / Actor

Staff holding `platform_admin`; staff to whom `ops_agent` is assigned. Who holds each role is the owner's when staff are added.

## Preconditions

- Every dependency is DONE.
- OD-W8-03 decided in founder round 23 (2026-11-27) (B): `ops_agent` holds cases, queues, dispatch and credential reviews, and no money, policy, role-change or account-closure action; it is seeded at platform scope until a second market. OD-0012-3 answered: no separate `management` role now.
- OD-W8-06 decided (A): identifiers, status and the facts needed by default; contact details only on an explicit logged reveal.

## Primary Flow

1. Write `docs/implementation/FIX-ID-009-plan.md`, with the ADR-0012 amendment (an amendment, not a note): the role table row for `ops_agent` changes from "staff, market" to platform scope until a second market (OD-W8-03 B).
2. An identity migration seeds `ops_agent` (staff, platform) and grants it the Operations permissions OD-W8-03 lists, as the other domains' permission seeds did; `platform_admin` keeps every other staff permission.
3. Staff reads: list and find users, and list role assignments, paged, authorized and audited; by default identifiers, status and role assignments only (OD-W8-06 A).
4. Declare the read routes and their permissions.

## Business Rules / Invariants

- `ops_agent` holds no money, policy, role-change or account-closure permission (OD-W8-03 B).
- No `management` role is seeded (OD-0012-3, not now).
- A staff role change needs a second person who did not propose it (OD-W8-04 B); the plan states where that check is enforced (the Identity role command or the Operations manual-action authorization of FIX-OPS-003) so that it is enforced once.
- A user list is personal data: no contact detail is returned except on an explicit, audited reveal (OD-W8-06 A).

## Policy Decisions

None.

## Authorization

Server-side: the reads are held by `platform_admin`; whether `ops_agent` reads any user field is set by the plan within OD-W8-03 and OD-W8-06. Staff factor, session rules and recent sign-in for power actions (ADR-0014).

## API Contracts

The staff read routes the plan adds to `contracts/api/openapi.yaml`; the existing `assignRole`, `revokeRole`, `suspendUser`, `reinstateUser`, `closeUserAccount` are unchanged except for the second-person rule above.

## Events Published

None new.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

An identity migration seeding `ops_agent` and its permission grants (migration number reserved per lane).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Every read of a user list or a reveal writes an audit row.
- The seed is idempotent and re-runnable.

## Acceptance Criteria

- [ ] `ops_agent` exists at platform scope with exactly the permissions OD-W8-03 lists; a test fails if it gains a money, policy, role-change or account-closure permission.
- [ ] ADR-0012's role table records the amendment.
- [ ] The user and role-assignment reads return identifiers, status and assignments only; a reveal is audited (tested).
- [ ] A staff role change proposed and authorized by the same person is refused (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- `market_admin` and market scope (wait for a second market; OD-W8-09 deferred).
- A `management` role (OD-0012-3, not now).
- Naming who holds any role (the owner's).

## Hand-offs Carried In

- ADR-0012: `ops_agent` and `market_admin` "proposed default, Wave 8" (outline H-18).
- OD-ID-005-02: a staff support view of households arrives with the operations screens, audited (outline H-13), read under OD-W8-06.

## Open Decisions

OD-W8-03 (decided B), OD-W8-04 (decided B), OD-W8-06 (decided A).

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan recorded with the ADR-0012 amendment, independent review at tier HIGH (staff roles and personal data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
