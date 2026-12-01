# FIX-MGMT-009 - Partner/integration administration

**Status:** IN PROGRESS (Part 1 of 2: the screen over the FIX-ECO-002 and FIX-ECO-005 routes; Part 2 is the "send a test delivery" producer of the FIX-ECO-004 hand-off, which needs a new route)
**Wave:** 10 - Ecosystem
**Sequence:** 07 of 8 (approved, founder round 24 (2026-11-27); see `docs/execution/wave-10/execution-sequence.md`). Moved from Wave 9 by correction W10-C4. Waits for FIX-MGMT-001 (Wave 8); its live use waits for FIX-SEC-005 (Wave 8).
**Priority:** P1
**Owner:** platform
**Participating domains:** Ecosystem Platform (commands and queries)
**Client applications:** Management
**Dependencies:** FIX-ECO-002, FIX-ECO-005, FIX-MGMT-001, FIX-SEC-004, ADR-0014, ADR-0015; live: FIX-SEC-005 (Wave 8, approved round 23, PR #447); OD-W10-13
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`) sections 1, 5, 7 (journey 5), 8, 11, 13 and 17; Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern) and the FIX-MGMT-001 requirement (Wave 8, PR #447); Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`) sections 7, 8 and 18; the FIX-ECO-002 and FIX-ECO-005 requirements; ADR-0012, ADR-0014, ADR-0015; `docs/01-business/founder-decisions/founder-round-24.md`; `docs/execution/wave-10/outline.md`; `docs/execution/wave-10/founder-decisions-needed.md`

> Draft written with correction W10-C4 (`docs/execution/wave-10/outline.md` section 8), approved in founder round 24 (2026-11-27) (OD-W10-01 A; `docs/01-business/founder-decisions/founder-round-24.md`); the catalog row moves to Wave 10 in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.3), not the catalog's former column (`-`). No founder, legal or commercial value is invented here: every unknown is an `OD-W10-nn` stub in `docs/execution/wave-10/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (Wave 8, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Replace the audited-script administration of integrations (OD-W10-13) with a screen: a staff member creates a partner, configures an integration with a credential reference, tests, activates, watches its health, rotates its credential and disables it (Management journey 5), and a secret is never shown after it is created.

## User / Actor

Staff holding the Ecosystem administration permissions FIX-ECO-002 declares (`platform_admin`: founder round 23, OD-W8-03, gave `ops_agent` no policy, money, role-change or account-closure action, and no separate `management` role exists; whether `ops_agent` holds any integration permission is set by the FIX-ECO-002 plan within that answer).

## Preconditions

- Every dependency is DONE.
- OD-W10-13 was adopted at A in founder round 24: until this screen is live, a named engineer administers integrations through the audited script, test data only.

## Primary Flow

1. `/manage/partners`: partners and their integrations with state and last health result, from the FIX-ECO-002 list queries.
2. Create a partner; configure an integration with a credential reference (the name of a Railway variable, OD-W10-06 A); the secret value is never entered, shown or returned by the screen.
3. Test, activate, degrade, recover, rotate and disable, each a governed command with a reason and confirmation; the server's answer is shown, never assumed.
4. Grant or revoke an entitlement from the closed list of keys (OD-W10-12 A); register an endpoint, refused by the server when the destination guard refuses it (FIX-ECO-006).
5. The list of items needing a person (OD-W10-14 A), each resolved through its governed command.

## Business Rules / Invariants

- Secrets are never returned after storage (Ecosystem section 18; invariant 5).
- Nothing about homeowners, homes or jobs is exposable to a partner (OD-W10-04 A); the screen offers only the entitlement keys the server lists.
- Only the scripted partner exists (OD-W10-03 A); the screen shows no Production integration.

## Policy Decisions

None: the client holds no policy. The health threshold (OD-W10-11) is unresolved, so the screen shows recorded health results and offers staff commands; it shows no automatic state change.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules (ADR-0014) and, for power actions, a sign-in within 15 minutes; the host sits behind Cloudflare Access with origin lock (ADR-0015); the client hides what the server refuses and never grants.

## API Contracts

The `/api/v1/manage/integrations` and partner routes of FIX-ECO-002; no new route.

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
- Accessibility, analytics and observability are set by the plan against the Wave 8 baselines (OD-W8-26).

## Acceptance Criteria

- [ ] Every integration leg of the audited script (OD-W10-13) can be done from the screen against the stubbed API.
- [ ] No secret value appears on any screen, in any response the client receives, or in any client log.
- [ ] A recent sign-in is required by the server for power actions and its refusal is shown.
- [ ] A refused endpoint registration shows the server's stable error code.

## Hand-off from FIX-ECO-004 (2026-12-01)

Carried from FIX-ECO-004 (`docs/implementation/FIX-ECO-004-plan.md`, decision D-5, and its review round 1). They add to the criteria above; the dependencies and the rest of the scope of this requirement are unchanged.

- [ ] The "send a test delivery" action is the only producer of `WEBHOOK_TEST` (admitted by the FIX-ECO-004 migration on `partner_entitlements_entitlement_key_check` and `webhook_deliveries_event_type_check`; listed in the partner contract version 1). It creates the delivery through an Ecosystem operation, never a table write, only under the partner's current `WEBHOOK_TEST` entitlement. No canonical event exists for it, so `source_event_id` is a fresh uuid for each action (the partner contract's `event_id` is "a canonical event's id, or a fresh id for WEBHOOK_TEST"), `subject_integration_id` is the integration under test and `source_occurred_at` is the instant of the action. The integration lane sends it like any other delivery.
- [ ] The console shows the items needing a person once FIX-ECO-005 provides their list.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- A real partner (OD-W10-03 A, founder round 24); partner people's sign-in or screens (outline G-15).
- A partner-facing API (OD-W10-08 A).
- Any partner data in a home record (OD-W10-05 A).

## Open Decisions

OD-W10-11 (health threshold, unresolved), OD-W10-13.

Register: `docs/execution/wave-10/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and secrets), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
