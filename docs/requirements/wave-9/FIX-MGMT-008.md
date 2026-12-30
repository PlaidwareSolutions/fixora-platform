# FIX-MGMT-008 - Pricing/configuration administration

**Status:** DONE
**Wave:** 9 - Growth + Intelligence
**Sequence:** 15 of 16 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Held in Wave 9, blocked until a price list exists (OD-W9-19, correction W9-C9): a move needs a destination wave, and no later wave has a price list either.
**Priority:** P1
**Owner:** platform
**Participating domains:** service-execution (the rule), trust-risk (the versions), marketplace-supply (the trades). As drafted: none identified: "Pricing config | Relevant policy/config owners | governed commands" (Management App Specification section 8) names no owner
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-MGMT-004, FIX-MGMT-005, FIX-MGMT-014, FIX-SEC-005 (Wave 8, round 23); a pricing or configuration owner that does not exist
**Required reading:** Management App Specification sections 3, 4, 5, 7 and 8 (`docs/03-apps/management-app-specification.md`); Architecture Constitution sections 13 and 33; founder round 21 (`docs/01-business/founder-decisions/founder-round-21.md`); `docs/execution/wave-6/outline.md` (G-1, "With Wave 9"); ADR-0018; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft from the Wave 9 outline (`docs/execution/wave-9/outline.md`). **READY for planning: the owner approved the Wave 9 sequence in founder round 27 (2026-11-28), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 8 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W9-C2, approved in founder round 27 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

> **Nothing to administer today (outline G-7).** No price list exists: the technician enters the price per job on the scope version (FIX-SVC-006; the technician's price entry that round 21 asked for is FIX-TECH-021, DONE, #459). The fee percentage is FD-12 (OPEN) and money policy values are entered as policy versions through the policy authoring routes (`docs/execution/wave-6/outline.md`, "With Wave 9"), whose screens are FIX-MGMT-004 and 005 (Wave 8, round 23). The API specification lists no pricing route. Operational configuration is load-once environment configuration (FIX-PLAT-007 discrepancy 3). The founder decides the scope (OD-W9-19).

> **Hold lifted 2026-12-29, for a demo price list only** (OD-W9-19; `docs/01-business/founder-decisions/owner-decision-2026-12-29-demo-price-list.md`). Plan: `docs/implementation/FIX-MGMT-008-plan.md`. **Part 1: the demo price list; no real price is approved.** The sections below that say "set by the plan" are set there; the text above is the draft as it stood.

> **Part 2: general business configuration (`/manage/config`), for one setting, the support contact.** Plan: `docs/implementation/FIX-MGMT-008-part-2-plan.md`; ADR-0024. The title and the objective below name it, and nobody approved leaving it out, so this requirement is not DONE without it (G-MGMT-008-1). The real contact is not decided (FD-15, OD-W11-09).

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

Part 1, for the demo price list; no real price is approved.

- [x] 1. The page shows each active trade's lowest price in force, its placeholder mark, the wider price that counts where a row has none of its own, and the trades with none.
- [x] 2. A draft is entered in dollars; zero, a negative amount and more than two decimals are refused before anything is sent, and the server refuses zero, less, and a currency without prices at validation, approval and activation.
- [x] 3. Two staff identities take the three demo prices from draft to active; the author's own approval is refused outside Development.
- [x] 4. An earlier price comes back as a new version through the same steps.
- [x] 5. A price one cent below the lowest price of its trade is refused and the exact price accepted, each trade by its own.
- [x] 6. Starting, stopping or going back to a price changes no agreed price and creates no payment.
- [x] 7. Production refuses to approve or start a placeholder, and one that is active all the same sets no minimum.
- [x] 8. A missing permission, an old sign-in, a changed version and a conflicting scope each show a clear message.

Part 2, general business configuration, for the demo support contact; no real contact is approved.

- [x] 9. `/manage/config` shows the contact in use, its placeholder mark, the open change with its one next step, and the contact before.
- [x] 10. Two staff identities take a contact from draft to active; the person who drafted it cannot approve it, in the API and in the database.
- [x] 11. A phone number, email address or hours in the wrong form, and an example that is not marked, are refused by the page, the API and the database.
- [x] 12. An earlier contact comes back as a new version through the same steps; every step leaves one audit row with its reason.
- [x] 13. A changed version, a missing permission and an old sign-in are refused, each with a clear message.
- [x] 14. Production neither approves, activates nor shows a contact marked as a placeholder.
- [x] 15. The public read gives the phone, email, hours and mark, and nothing about who wrote or approved them.
- [x] 16. Both support pages show the contact in use at phone width; with none, or when the read fails, they show no number and the rest of the page stays.

**Not delivered:** any real or approved price or contact; a second business setting; a contact per market; whether an amount covers the card fee; what the page needs before live money (G-MGMT-008-2); fees, memberships, dispatch and diagnostic charges; a Staging run.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The fee percentage and any money value (FD-12, the founder).
- Policy version screens (FIX-MGMT-004, 005, Wave 8).
- Membership pricing (Constitution section 33; Wave 6 W6-C7).

## Hand-offs Carried In

- H-11 (pricing administration, `docs/execution/wave-6/outline.md` G-1 and "With Wave 9"; `docs/execution/wave-6/execution-sequence.md`, Not in this wave).

## Open Decisions

OD-W9-01 (W9-C9). OD-W9-19: hold lifted 2026-12-29 for demo money. G-MGMT-008-1: Part 2, general business configuration, closed when it merges. FD-15 and OD-W11-09 (open): the real contact. G-MGMT-008-2 (open): before live money. G-MGMT-008-3 (open): the contact page enters examples only. OD-W6-05 (open): the real amounts.

Register: `docs/execution/wave-9/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 8 Management drafts: plan recorded, independent review at tier HIGH (money configuration), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
