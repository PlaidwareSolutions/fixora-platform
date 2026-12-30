# Owner Decision 2026-12-29: Two People Correct a Payout from the Provider's Own Record

| Record | |
| --- | --- |
| Date | 2026-12-29 |
| Decided by | The engineering lead, at the recommended option, under a part-owner's standing instruction |
| How reached | Recommended option taken under the standing instruction. The owner did not answer this question separately. **The owner confirms it before live keys** |
| Applies to | Test money only |
| Related | `owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md`, statement 1; G-COM-005-19 and G-COM-005-26 (`docs/execution/wave-6/founder-decisions-needed.md`); FIX-COM-005 box 4; the amendment of 2026-12-29 in `docs/04-domains/07-commerce.md` |

## Question

The provider's reports about one payout can contradict each other. The decision of 2026-12-02 covers a released payout that is reported failed. It does not say what happens to a payout that is recorded as paid and then turns out failed, or the other way round. Until now such a payout stayed as it was and nobody could correct it.

## Decision

Staff may correct both, from "paid" to "failed" and from "failed" to "paid". It records a fact that the provider's own record shows, and sends nothing.

- One person reads the provider's record, another person confirms exactly that read. Neither pays for the job or belongs to the paid company.
- "Paid" only for exactly the asked amount and currency, and only when exactly one payout was paid.
- When an earlier request turns out to be the paid one, the payout is recorded with that request's own reference. The database allows this only with the confirmed check of two people. Both requests and what became of them stay readable for staff.
- If two requests of one payout may both have paid, neither is recorded: it stays open for people.
- After "failed" no new money goes out by itself. Another person than the one who confirmed starts it, by the existing retry.
- Both steps are recorded, and the company sees the true state.

**Added on 2026-12-29, the same standing instruction and limits:** the same two people may also settle a request for which nobody named a payout, or fewer than it was sent. The provider's complete list of the company's payouts then takes the place of the named ones. A list that shows no payout of the request settles nothing.

## Why this goes beyond 2026-12-02

That decision let a report move a released payout. Here a payout that was already recorded as paid moves too. So a report is not enough: it needs two people and the provider's own record.

## Not decided

- A payout that was paid with another amount, and two payouts paid for one request: what happens with the difference.
- Any of this for real money.

## Counsel status

Not asked. It changes no customer wording, price or fee.
