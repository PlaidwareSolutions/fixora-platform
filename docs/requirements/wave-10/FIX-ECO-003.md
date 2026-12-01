# FIX-ECO-003 - Ecosystem Platform: state-machine and invariant enforcement

**Status:** IN PROGRESS
**Wave:** 10 - Ecosystem
**Sequence:** 02 of 8 (approved, founder round 24 (2026-11-27); see `docs/execution/wave-10/execution-sequence.md`). May run beside FIX-ECO-006.
**Priority:** P0
**Owner:** ecosystem
**Participating domains:** Ecosystem Platform
**Client applications:** -
**Dependencies:** FIX-ECO-001
**Required reading:** Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`), sections 5, 6, 13, 17 and 22; Architecture Constitution section 23; the FIX-ENG-003 and FIX-COM-003 records (the pattern); `docs/execution/wave-10/outline.md` (A-1, A-2); `docs/execution/wave-10/founder-decisions-needed.md`

> Early draft from the Wave 10 outline (`docs/execution/wave-10/outline.md`). **READY for planning: the owner approved the Wave 10 sequence in founder round 24 (2026-11-27) (OD-W10-01 A, OD-W10-02 A; `docs/01-business/founder-decisions/founder-round-24.md`), and the catalog edit lands in the same change.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2). No founder, legal or commercial value is invented here: every unknown is an `OD-W10-nn` stub in `docs/execution/wave-10/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Make every `Integration` and `WebhookDelivery` transition an explicit, tested rule, and the six invariants pure functions the commands must pass, so no controller or job can set a status directly.

## User / Actor

Engineers; no end user.

## Preconditions

- FIX-ECO-001 is DONE; the Wave 10 sequence is approved.

## Primary Flow

1. Write `docs/implementation/FIX-ECO-003-plan.md`, closing ambiguities A-1 and A-2 by a proposed specification amendment: the source of `FAILED` (from `TESTING`, and whether also from `CONFIGURED`), the way out of `FAILED` (reconfigure or retest), whether `DEGRADED -> DISABLED` and `DISABLED -> CONFIGURED` exist, the `RETRYING -> SENT` edge of a retry, and what `ACKNOWLEDGED` means.
2. Implement the two machines as pure transition functions with stable machine-readable error codes for refused transitions.
3. Implement invariants 1 to 6 as pure rules the application layer calls: an adapter-only provider access (1, structural, proven by the architecture tests), external provenance completeness (2), idempotent delivery and inbound processing (3, as a rule on the delivery id and the partner's event id), outage isolation (4, a rule that no Ecosystem transition is a precondition of a core command), secret non-disclosure (5) and entitlement before delivery (6).

## Business Rules / Invariants

- `ACKNOWLEDGED` is reachable only from a confirmed partner answer; a timeout, a lost answer or an unknown status never reaches it (Constitution section 23; specification section 17).
- `FAILED_FINAL` is terminal for automation; only a person acts on it (OD-W10-14).
- `ACTIVE -> DEGRADED` by automation only under a named policy value (OD-W10-11); until then only by a staff command.
- A `DISABLED` integration delivers nothing and accepts no inbound event.
- No delivery leaves without a current entitlement for its event type (invariant 6; OD-W10-12).

## Policy Decisions

The rule hook for the OD-W10-11 health threshold, unresolved: no automatic transition.

## Authorization

None: no route.

## API Contracts

None.

## Events Published

None (FIX-ECO-004).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None expected; a constraint the plan shows the machines need may be added in a numbered migration.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Concurrency-sensitive transitions use the aggregate version (specification section 13).

## Acceptance Criteria

- [ ] Every allowed edge has a test; every disallowed edge is refused with its stable code.
- [ ] A timeout or an unknown answer can never produce `ACKNOWLEDGED` (tested).
- [ ] Each invariant has a test that fails when the rule is removed by hand.
- [ ] The specification amendment for A-1 and A-2 is drafted with the plan.

## Hand-off from FIX-ECO-001 (2026-11-28)

Carried from the FIX-ECO-001 review (`docs/implementation/FIX-ECO-001-plan.md`, sections 6 and 7). They add to the criteria above; nothing above is changed, and the dependencies and scope of this requirement are unchanged.

- [ ] Hold "the entitlement is current when a delivery is created" as a pure rule (invariant 6). The FIX-ECO-001 composite key `webhook_deliveries_entitlement_fkey` proves only that a delivery names an entitlement of its partner for its event type, not that the entitlement was unrevoked at creation; a revoked entitlement must stop the next delivery.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Commands, queries and routes (FIX-ECO-002).
- Jobs and events (FIX-ECO-004).

## Open Decisions

OD-W10-11 (automatic degrade), OD-W10-12 (entitlements).

Register: `docs/execution/wave-10/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan written and recorded before it starts, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
