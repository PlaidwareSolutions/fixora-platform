# FIX-ENG-008 - Engagement: referrals

**Status:** IN PROGRESS
**Wave:** 9 - Growth + Intelligence
**Sequence:** unnumbered row (`-`) after sequence 07 (approved, founder round 27 (2026-11-28); see `docs/execution/wave-9/execution-sequence.md`). Follows FIX-GROW-004, whose `Attribution` consumes the referral events.
**Priority:** P1
**Owner:** engagement
**Participating domains:** Engagement; Growth (attribution, consuming `REFERRAL_CREATED` and `REFERRAL_QUALIFIED`); Customer & Identity (sign-up carries the referral reference)
**Client applications:** Homeowner (the share link screen and the sign-up landing that accepts a referral reference; homeowner client changes, set by their own part or row if the founder adds one)
**Dependencies:** FIX-ENG-002, FIX-ENG-003, FIX-ENG-004, FIX-ID-005, FIX-GROW-004; the Customer & Identity sign-up change (owner customer-identity); OD-W9-09 (decided, founder round 27: option B)
**Required reading:** Engagement Domain Specification sections 3, 5, 7 to 9 (`Referral`, `CreateReferral`, `GetReferral`, `REFERRAL_CREATED`, `REFERRAL_QUALIFIED`) and the Wave 7 notes ("Referral is not built: round 19 moved referrals to Wave 9 with Growth"); `docs/01-business/founder-decisions/founder-round-19.md`; Holistic Business Capabilities addendum Q and R; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Draft written with correction W9-C7 (`docs/execution/wave-9/outline.md` section 8), approved in founder round 27 (2026-11-28) (OD-W9-01 A; `docs/01-business/founder-decisions/founder-round-27.md`); the catalog row lands in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2.6). No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

> **Part A built (2026-12-02; plan `docs/implementation/FIX-ENG-008-plan.md`).** The `Referral` aggregate, `CreateReferral`, `MarkReferralShared`, `GetReferral`, the attribution command, `REFERRAL_CREATED`, the three routes, the erasure participant and the export. **Part B** (the sign-up carries the reference; Engagement consumes the registration event) completes the requirement. Until Part B merges no sign-up is attributed.

## Business Objective

Let a homeowner share a referral link that Fixora attributes when a neighbour signs up through it, with no message sent by Fixora to the invitee and no reward unless the founder names one.

## Primary Flow

1. Build `Referral` with the machine `CREATED -> SHARED -> ATTRIBUTED -> QUALIFIED/EXPIRED`; the expiry and the qualifying event are the founder's: founder round 27 (OD-W9-09 option B) builds the share link now and leaves any reward, its amount and its qualifying event to a later money decision, so no expiry job runs and nothing qualifies until the owner names them.
2. `CreateReferral` and `GetReferral` for the referrer only; a sign-up through the link records the attribution; publish `REFERRAL_CREATED` and `REFERRAL_QUALIFIED` (Growth's `Attribution` consumes them, a Growth section 10 amendment, outline section 9).

## Named parts outside this row

- **Customer & Identity sign-up change (owner customer-identity).** Sign-up accepts and records an opaque referral reference; Identity owns the account and never learns who referred whom beyond that reference.
- **Homeowner client changes.** The share link screen and the sign-up landing; owned by the homeowner client.
- **Growth consumer.** `Attribution` consumes `REFERRAL_CREATED` and `REFERRAL_QUALIFIED` (amendment to Growth section 10).

## Business Rules / Invariants

- Fixora never contacts the invitee; the referrer shares the link themselves.
- `GetReferral` never tells the referrer which neighbour joined: it returns the referrer's own link and its state, never a name, address or account (OD-W9-09; a point of the counsel annex, OD-W9-22).
- No reward, credit or money (OD-W9-08 A, OD-W9-09 B, founder round 27): a reward is a later money decision, and nothing is built for it now.

## Out of Scope

Technician referrals; rewards; the homeowner screen.

## Open Decisions

OD-W9-08, OD-W9-09, OD-W9-22.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
