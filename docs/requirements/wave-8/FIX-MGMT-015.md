# FIX-MGMT-015 - Privileged security baseline

**Status:** IN PROGRESS (Part 1 of 2: the repository evidence, `docs/implementation/FIX-MGMT-015-plan.md`; Part 2, the Staging and screen-reader checks, waits on FIX-SEC-005)
**Wave:** 8 - Operations Hardening
**Sequence:** 28 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Last in lane C: it audits the screens that exist.
**Priority:** P1
**Owner:** platform
**Participating domains:** none (client baseline)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-MGMT-002, FIX-MGMT-003, FIX-MGMT-004, FIX-MGMT-005, FIX-MGMT-012, FIX-MGMT-013, FIX-MGMT-014, FIX-SEC-005, FIX-OBS-002
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern); sections 15 to 17, 20 to 22; ADR-0013, ADR-0014, ADR-0015; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Make the Management application meet its release criteria: the strongest RBAC of all clients, recent sign-in on high-impact actions, CSRF and XSS protections, no secret re-display, accessibility and documented analytics.

## User / Actor

Administrators, including keyboard and screen-reader users.

## Preconditions

- The screens named in the dependencies are DONE.
- OD-W8-26 decided or its placeholder accepted.

## Primary Flow

1. Security checks: the content security policy, the backend-for-frontend session (FIX-SEC-005), CSRF on every mutation, no data outside the gate, no secret or session in storage.
2. Accessibility: axe on every screen and state plus a recorded keyboard and screen-reader pass.
3. Analytics events of section 15 documented with actor and action accountability.
4. Section 22 items 1 to 10 checked against Staging.

## Business Rules / Invariants

- "Strongest RBAC of all clients" (section 17).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

None new.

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

- [ ] Every screen passes the agreed gates.
- [ ] Section 22 items 1 to 10 are each evidenced.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- New screens.
- The Wave 9 Management rows.

## Hand-offs Carried In

None addressed to this row.

## Open Decisions

OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
