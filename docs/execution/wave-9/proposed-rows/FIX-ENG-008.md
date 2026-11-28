# FIX-ENG-008 - Engagement: referrals

**Status:** PROPOSED (correction W9-C7; not in the catalog; exists only if OD-W9-09 brings referrals into Wave 9)
**Wave:** 9 - Growth + Intelligence (proposed)
**Sequence:** none until added; would follow FIX-GROW-004, whose `Attribution` consumes the referral events.
**Priority:** P1 (proposed)
**Owner:** engagement
**Participating domains:** Engagement; Growth (attribution, consuming `REFERRAL_CREATED` and `REFERRAL_QUALIFIED`); Customer & Identity (sign-up carries the referral reference)
**Client applications:** Homeowner (the share link screen and the sign-up landing that accepts a referral reference; homeowner client changes, set by their own part or row if the founder adds one)
**Dependencies:** FIX-ENG-002, FIX-ENG-003, FIX-ENG-004, FIX-ID-005, FIX-GROW-004; the Customer & Identity sign-up change (owner customer-identity); OD-W9-09
**Required reading:** Engagement Domain Specification sections 3, 5, 7 to 9 (`Referral`, `CreateReferral`, `GetReferral`, `REFERRAL_CREATED`, `REFERRAL_QUALIFIED`) and the Wave 7 notes ("Referral is not built: round 19 moved referrals to Wave 9 with Growth"); `docs/01-business/founder-decisions/founder-round-19.md`; Holistic Business Capabilities addendum Q and R; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft of a **proposed** row (Wave 9 outline section 2.6 and section 8). **PROPOSED: no catalog row exists and the founder has not approved it.** It lives here, not under `docs/requirements/`, because a requirement file with no catalog row fails the progress metrics. If the founder approves its correction, the catalog row is added and this file moves to `docs/requirements/wave-9/` as a DRAFT, then READY with the sequence. No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Let a homeowner share a referral link that Fixora attributes when a neighbour signs up through it, with no message sent by Fixora to the invitee and no reward unless the founder names one.

## Primary Flow

1. Build `Referral` with the machine `CREATED -> SHARED -> ATTRIBUTED -> QUALIFIED/EXPIRED`; the expiry and the qualifying event are the founder's (OD-W9-09 placeholder: no expiry job, no qualification).
2. `CreateReferral` and `GetReferral` for the referrer only; a sign-up through the link records the attribution; publish `REFERRAL_CREATED` and `REFERRAL_QUALIFIED` (Growth's `Attribution` consumes them, a Growth section 10 amendment, outline section 9).

## Named parts outside this row

- **Customer & Identity sign-up change (owner customer-identity).** Sign-up accepts and records an opaque referral reference; Identity owns the account and never learns who referred whom beyond that reference.
- **Homeowner client changes.** The share link screen and the sign-up landing; owned by the homeowner client.
- **Growth consumer.** `Attribution` consumes `REFERRAL_CREATED` and `REFERRAL_QUALIFIED` (amendment to Growth section 10).

## Business Rules / Invariants

- Fixora never contacts the invitee; the referrer shares the link themselves.
- `GetReferral` never tells the referrer which neighbour joined: it returns the referrer's own link and its state, never a name, address or account (OD-W9-09; a point of the counsel annex, OD-W9-22).
- No reward, credit or money (OD-W9-08, OD-W9-09).

## Out of Scope

Technician referrals; rewards; the homeowner screen.

## Open Decisions

OD-W9-08, OD-W9-09, OD-W9-22.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
