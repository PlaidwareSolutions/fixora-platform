# FIX-MGMT-008 - Pricing/configuration administration

**Status:** BLOCKED
**Wave:** 9 - Growth + Intelligence
**Sequence:** 15 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Held in Wave 9, blocked until a price list exists (OD-W9-19, correction W9-C9): a move needs a destination wave, and no later wave has a price list either.
**Priority:** P1
**Owner:** platform
**Participating domains:** none identified: "Pricing config | Relevant policy/config owners | governed commands" (Management App Specification section 8) names no owner
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-MGMT-004, FIX-MGMT-005, FIX-MGMT-014, FIX-SEC-005 (Wave 8, round 23); a pricing or configuration owner that does not exist
**Required reading:** Management App Specification sections 3, 4, 5, 7 and 8 (`docs/03-apps/management-app-specification.md`); Architecture Constitution sections 13 and 33; founder round 21 (`docs/01-business/founder-decisions/founder-round-21.md`); `docs/execution/wave-6/outline.md` (G-1, "With Wave 9"); ADR-0018; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C2, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

> **Nothing to administer today (outline G-7).** No price list exists: the technician enters the price per job on the scope version (FIX-SVC-006; the technician's price entry that round 21 asked for is FIX-TECH-021, DONE, #459). The fee percentage is FD-12 (OPEN) and money policy values are entered as policy versions through the policy authoring routes (`docs/execution/wave-6/outline.md`, "With Wave 9"), whose screens are FIX-MGMT-004 and 005 (Wave 8, round 23). The API specification lists no pricing route. Operational configuration is load-once environment configuration (FIX-PLAT-007 discrepancy 3). The founder decides the scope (OD-W9-19).

## Business Objective

Set by OD-W9-19. As catalogued: let authorized administrators govern pricing configuration and non-policy business configuration with draft, validation, approval, activation and rollback.

## User / Actor

Staff with the authority OD-W9-19 and OD-W9-06's shape decide.

## Preconditions

- OD-W9-19 is decided (founder round 27, option A: held in Wave 9 until a price list exists); a price list or other pricing configuration exists, and a domain owns whatever is administered.
- FIX-SEC-005 (Wave 8, round 23) is merged and its live proof recorded before real data (Rule R-1).

## Primary Flow

1. Set by the plan once a price list exists. OD-W9-19 is decided at option A (founder round 27): the row stays in Wave 9 and waits for a price list; fee and money values stay policy versions on the Wave 8 policy screens meanwhile.

## Business Rules / Invariants

- "Distinguish policy from feature flags and ordinary configuration" (specification section 3; Constitution section 13).
- "Market configuration should not hardcode unapproved commercial/risk thresholds" (journey 4); no price, fee, discount or threshold is invented (Constitution section 33).
- Money is shown in whole minor units with its currency (ADR-0018).

## Policy Decisions

None: the client holds no policy.

## Authorization

Server-side; recent sign-in for any activation (ADR-0014).

## API Contracts

None exist; set by OD-W9-19.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

As FIX-MGMT-006 once a scope exists.

## Acceptance Criteria

- [ ] Set by the plan once a price list exists (OD-W9-19 A, founder round 27).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The fee percentage and any money value (FD-12, the founder).
- Policy version screens (FIX-MGMT-004, 005, Wave 8).
- Membership pricing (Constitution section 33; Wave 6 W6-C7).

## Hand-offs Carried In

- H-11 (pricing administration, `docs/execution/wave-6/outline.md` G-1 and "With Wave 9"; `docs/execution/wave-6/execution-sequence.md`, Not in this wave).

## Open Decisions

OD-W9-01 (W9-C9), OD-W9-19.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 8 Management drafts: plan recorded, independent review at tier HIGH (money configuration), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
