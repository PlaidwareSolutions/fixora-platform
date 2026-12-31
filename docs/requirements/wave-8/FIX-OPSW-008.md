# FIX-OPSW-008 - Payment/payout exception workbench

**Status:** DONE
**Wave:** 8 - Operations Hardening
**Sequence:** 26 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). Waits for FIX-COM-002, 004, 005 (Wave 6). Required before real money (Wave 11), not before the Wave 8 exit (W8-C11).
**Priority:** P1
**Owner:** platform
**Participating domains:** Commerce; Operations (cases)
**Client applications:** Operations
**Dependencies:** FIX-COM-002, FIX-COM-004, FIX-COM-005 (Wave 6), FIX-OPS-004 (Part B), FIX-OPSW-011
**Required reading:** Operations App Specification (`docs/03-apps/operations-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/operations/README.md`; the FIX-OPSW-001 and FIX-OPSW-005 records (`docs/implementation/FIX-OPSW-001-plan.md`, `docs/implementation/FIX-OPSW-005-plan.md`); journey 4 ("Resolve Payment Exception"); Commerce Domain Specification; Architecture Constitution section 15; `docs/01-business/founder-decisions/founder-round-18.md`; `docs/requirements/wave-6/FIX-COM-002.md`, `FIX-COM-005.md`; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Give staff the small payment screen OD-W6-08 option B requires before real money moves: the payment and payout exceptions, the provider and internal timeline, and only the Commerce actions Commerce allows.

## User / Actor

Staff holding the Commerce staff permissions (`platform_admin`; `ops_agent` holds no money action, OD-W8-03); a second person where OD-W8-04 requires one.

## Preconditions

- Every dependency is DONE.
- OD-W8-04 decided in founder round 23 (2026-11-27) (B): a second person for policy version approval and staff role changes; for money, a second person above an amount the founder names before real money moves (Wave 11). **The amount is not named**: until it is, money actions follow OD-W6-08 (round 18: a named engineer uses the audited staff script, test money only, with a sign-in within 15 minutes, a reason and an audit record); a second person for money applies above the owner's amount, which is not yet named; the placeholder is unchanged from OD-W6-08 and Wave 8 adds no money rule.

## Primary Flow

1. `/ops/payments`: the payment and payout exception cases (FIX-OPS-004 Part B consumes `PAYMENT_CAPTURE_FAILED`, `PAYOUT_FAILED`) and Commerce's reconciliation items.
2. A payment's workbench: the Commerce record and its provider and internal timeline; the allowed Commerce commands (for example the staff capture round 18 describes, a refund or a payout retry as Wave 6 builds them), each with the amount and effect stated first.
3. Every money action is sent straight from the payment to Commerce's own staff command, with a sign-in within 15 minutes, a reason and an audit record (round 18 item 5). Corrected 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-staff-money-actions.md`, G-OPSW-008-4). Earlier text, superseded: "Every money action is a manual action (FIX-OPSW-011) with a sign-in within 15 minutes, a reason and an audit record (round 18 item 5)."

## Business Rules / Invariants

- "No arbitrary financial state edits" (journey 4).
- Test money only until Wave 11 (round 18 item 1).
- Provider ambiguity is never shown as success.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-OPSW-001); every action is authorized by its route with the staff factor and session rules; the client hides what the server refuses and never grants.

## API Contracts

The Commerce staff routes FIX-COM-002 adds; Operations case and manual-action routes.

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; drafts and caches follow amendment A-43 and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Online-required for authoritative work: no offline mutation queue; on disconnect authoritative actions are switched off and the workspace refetches before re-enabling them (specification section 11; amendment A-43).
- Every action states what it will change and asks for confirmation (section 3); every refusal has its own text; a version conflict refetches.
- Idempotency keys per submission and correlation ids per user action, as the FIX-OPSW-005 screens do; set by the plan.
- Accessibility, analytics events (section 15, identifiers and categories only) and observability are set by the plan against OD-W8-26.

## Acceptance Criteria

- [x] No screen control sets a financial state directly; every action is a server command.
- [x] While no money amount is named (OD-W8-04), money actions follow OD-W6-08 as decided in round 18 (test money only, a sign-in within 15 minutes, a reason and an audit record; server refusals shown); the screen assumes no second-person rule for money.

Evidence, box by box: `docs/implementation/FIX-OPSW-008-plan.md`, section 5. The Definition of Done asks for no Staging run, and the row has no `live:` entry; OD-OPSW-006-01 (FIX-OPSW-006, a part-owner, 2026-12-25) is the precedent. Rule R-1 above still holds.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Fee, refund and payout policy values (FD-12, OD-W6-06, OD-W6-07).
- Pricing administration (FIX-MGMT-008, Wave 9).

## Hand-offs Carried In

- OD-W6-08 (round 18): "a small Operations payment screen is built before any real money moves"; "whether a second person confirms a money action" not decided (`docs/01-business/founder-decisions/founder-round-18.md`).
- FIX-COM-002 and FIX-COM-005: "The Operations workbench (FIX-OPSW-008, Wave 8)" (`docs/requirements/wave-6/`).

## Open Decisions

OD-W6-08, OD-W8-04, OD-W8-17, OD-W8-24.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE is set in the completing pull request (owner decision 2026-11-29).
