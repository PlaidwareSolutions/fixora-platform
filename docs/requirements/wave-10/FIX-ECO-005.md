# FIX-ECO-005 - Ecosystem Platform: authorization, policy, audit and failure tests

**Status:** READY
**Wave:** 10 - Ecosystem
**Sequence:** 06 of 8 (approved, founder round 24 (2026-11-27); see `docs/execution/wave-10/execution-sequence.md`). Before any screen uses the routes.
**Priority:** P0
**Owner:** ecosystem
**Participating domains:** Ecosystem Platform; Customer & Identity (authorization); Trust & Risk (policy)
**Client applications:** -
**Dependencies:** FIX-ECO-002, FIX-ECO-004, FIX-ECO-006, FIX-ID-005, FIX-RISK-002
**Required reading:** Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`), sections 6, 14, 15, 17, 18, 20 and 22; Architecture Constitution sections 23 and 33; ADR-0012, ADR-0014, ADR-0015; the FIX-ENG-005 and FIX-ID-005 records (the matrix pattern); `docs/execution/wave-10/outline.md`; `docs/execution/wave-10/founder-decisions-needed.md`

> Early draft from the Wave 10 outline (`docs/execution/wave-10/outline.md`). **READY for planning: the owner approved the Wave 10 sequence in founder round 24 (2026-11-27) (OD-W10-01 A, OD-W10-02 A; `docs/01-business/founder-decisions/founder-round-24.md`), and the catalog edit lands in the same change.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (`FIX-ECO-002`; correction W10-C1, approved in founder round 24 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W10-nn` stub in `docs/execution/wave-10/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove that only authorized staff can change an integration, that a partner receives only what it is entitled to, that no secret ever leaks, and that a partner's outage, duplicate or ambiguous answer never corrupts core state or becomes a false success, with every failure that needs a person reaching one.

## User / Actor

Staff with and without the integration permissions; a homeowner, a technician and a contractor administrator (all refused); the scripted partner.

## Preconditions

- Every dependency is DONE; OD-W10-14 was adopted at A in founder round 24 (2026-11-27).

## Primary Flow

1. Write `docs/implementation/FIX-ECO-005-plan.md` with the matrix and the failure battery.
2. Authorization matrix: every route refused to non-staff, to staff without the key, without the staff factor or recent sign-in (ADR-0014), and with a malformed or missing resource.
3. Entitlement battery: deny by default, revoked entitlement stops the next delivery, an entitlement for one event type never covers another (invariant 6).
4. Secret battery: no secret or credential value in any response, log, audit row, event, error or metric (invariant 5; section 18).
5. Failure battery: duplicate inbound, duplicate outbound, timeout, lost answer, slow partner, partner down during a homeowner journey, each ending in the right state and, where a person is needed, in the OD-W10-14 fallback (sections 17 and 20).
6. Policy-version test for the OD-W10-11 rule hook (section 22).

## Business Rules / Invariants

- Invariants 1 to 6 hold under every failure the battery injects.
- A partner outage never rolls back, blocks or changes a core record (invariant 4).

## Policy Decisions

The OD-W10-11 hook, tested at its unresolved placeholder (no automatic transition).

## Authorization

The subject of this requirement.

## API Contracts

None new.

## Events Published

None new.

## Events Consumed

None new.

## Background Jobs

None new; the interim fallback's staff list query, if the plan places it here.

## Data Changes

None expected.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The interim fallback (OD-W10-14): a staff list of items needing a person, resolved through governed commands, audited.

## Acceptance Criteria

- [ ] The authorization matrix passes, each negative case named.
- [ ] No secret appears anywhere the battery inspects.
- [ ] The failure battery passes against real PostgreSQL and Redis with the scripted partner.
- [ ] A core command runs to completion while the scripted partner is down (tested).
- [ ] Each failure needing a person appears in the fallback list.

## Hand-off from FIX-ECO-004 (2026-12-01)

Carried from FIX-ECO-004 (`docs/implementation/FIX-ECO-004-plan.md`, decisions D-14 and D-15, and its review round 1). They add to the criteria above; the dependencies and the rest of the scope of this requirement are unchanged.

- [ ] The staff list of the items needing a person (`ecosystem.attention_items`, OD-W10-14 A: closed kinds and reason codes, ids only) and a governed, audited resolution command, with their staff routes. This amends "API Contracts: None new" above: the list and the resolution are new contracts of this requirement.
- [ ] Resolution is added by an expand migration (the resolution columns) and, in the same migration, `attention_items_open_key` (unique on kind, subject and reason) becomes a partial unique index `WHERE resolved_at IS NULL`, so a resolved item can be raised again. The append-only guard is relaxed for the resolution write only.
- [ ] The battery over the delivery attempt and the six integration-lane jobs (FIX-ECO-004 plan section 6).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The screen (FIX-MGMT-009); the Staging proof (FIX-VS-012).
- Operations cases (Wave 8).

## Open Decisions

OD-W10-11, OD-W10-12, OD-W10-14.

Register: `docs/execution/wave-10/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan written and recorded before it starts, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
