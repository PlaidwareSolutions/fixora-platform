# Owner Decision 2026-12-02: Failed Payout Retry, Disputes, Payee Onboarding and a Card Fee Above the Payee Share

| Record | |
| --- | --- |
| Date | 2026-12-02 (UTC) |
| Decided by | The owner, by four decision cards in the Commerce project thread |
| How reached | Four cards were posted shortly after 12:51 UTC, each with three options and a recommended one. The owner chose the recommended option on each between 16:19:04 and 16:19:32 UTC |
| Related | `docs/execution/wave-6/founder-decisions-needed.md` (OD-COM-003-03, OD-W6-13, OD-W6-21, G-COM-002-7, G-COM-002-6); `FD-11-merchant-of-record.md` (F-6); `founder-round-34.md` (OD-W6-07 option A); `docs/implementation/FIX-COM-002-plan.md`; `docs/implementation/FIX-COM-005-plan.md` |

## Decision

1. **OD-COM-003-03, the failed payout case only: a staff member retries a failed payout, with a reason.** The staff member has two factors and a recent sign-in. Every retry is audited. Nothing retries by itself.
2. **OD-W6-13, for now: staff handle each dispute and no evidence is sent automatically.** Every dispute goes to a staff member, who records the provider's outcome. Fixora sends no photos or records to the bank automatically.
3. **G-COM-002-7 (OD-W6-21): a staff member starts the provider's hosted onboarding for each contractor company.** Fixora records the resulting account. No contractor screen yet.
4. **A card fee at or above the payee share: staff decide each case.** No payout is created and a staff member settles it by hand, as built.

## Options considered

1. Retry: (A) staff retries with a reason; (B) automatic retries, then staff; (C) no retry in the system, staff pay by hand at the provider. Chosen: A.
2. Disputes: (A) staff handle each, no automatic evidence; (B) staff may send evidence through Fixora, after counsel's answer; (C) never contest. Chosen: A.
3. Onboarding: (A) staff start onboarding; (B) a contractor screen now; (C) a contractor screen and the provider's status replacing the manual payment confirmation in Supply. Chosen: A.
4. Fee above the share: (A) staff decide each case; (B) Fixora absorbs the shortfall; (C) the contractor owes the difference. Chosen: A.

## Consequences (engineering reading)

- **Retry.** The payout machine gains one exit from `FAILED`, by a dated amendment to the Commerce specification, and `RetryFailedPayout` becomes a staff power action that re-evaluates eligibility as a release does. OD-W6-07 option A is unchanged: a person sends every payout. The other cases of OD-COM-003-03 (a declined capture, a declined refund, a refund completed after a dispute, a dispute on a partly refunded payment, a reversed payout, settlement) are not decided here.
- **Disputes.** `ResolveDispute` is built as a staff command that records the provider's outcome. No evidence submission is built. Counsel's answer on what evidence Fixora may send (the round-18 package) is still open and can widen this later. Who carries a chargeback loss (FD-11 F-6) is not decided here.
- **Onboarding.** An onboarding command for staff through the provider port, and the payee's provider status read at evaluation (the G-COM-002-7 remedy). A contractor screen is still needed before real payouts (OD-W6-21 options B and C stay open).
- **Fee above the share.** No build: the `PAYOUT_NOT_CREATED` item of FIX-COM-002 Part 4 stands. The wider F-6 question (chargeback and refund losses, recovery after payout) stays open.

## Follow-ups

| Item | Owner | When |
| --- | --- | --- |
| A minimum job price (asked in the same thread; a dollar amount or none) | Owner | Open |
| Counsel's answer on dispute evidence (OD-W6-13) | Owner, with counsel | Before real money |
| A contractor onboarding screen (OD-W6-21 B or C) | Owner | Before real payouts |

## Note 2026-12-02 (engineering, FIX-COM-002 Part 12): how the dispute outcome is recorded

The consequence line above says "`ResolveDispute` is built as a staff command that records the provider's outcome". As built, the provider's own verified report records the outcome (`WON`, `LOST`, `OTHER`) on the dispute, and a staff member handles each case and closes its item with a reason. Reason: Commerce's money rules accept only a fact the provider reported (FIX-COM-003 invariant 6; ADR-0019 PC-7), so a typed outcome would need an ADR amendment. Statement 2 holds as decided: staff handle each dispute, and no evidence is sent automatically. The owner was told on delivery and may ask for the typed form.

