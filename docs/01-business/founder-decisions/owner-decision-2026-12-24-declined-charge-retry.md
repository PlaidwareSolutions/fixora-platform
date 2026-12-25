# Owner Decision 2026-12-24: Trying a Declined Charge Again

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | One question card with two options. The recommended option was chosen |
| Applies to | Test money only |
| Related | OD-COM-003-03, OD-W6-03 and OD-W6-08 (`docs/execution/wave-6/founder-decisions-needed.md`), ADR-0021 |

## Decision

**When the bank declines the charge for a finished repair, staff may try again.** Example shown on the card: the repair is finished, staff charge the customer's card $300, and the bank says no. What the chosen option said:

- the same card and the same amount;
- a reason each time;
- Fixora never tries again by itself;
- the contractor is not paid until the charge works.

## Options considered

1. "Staff may try again (Recommended)". Chosen.
2. No second try yet: the case stays with a staff member until the owners decide what happens next.

## Consequences (engineering reading)

- The rule is the Commerce specification's amendment of 2026-12-24, "a declined charge may be tried again".
- Fixora offers a second try only when the payment company proved that the first one took no money. After an unclear answer there is no second try.
- **Not put to the part-owner:** how the payment company's error is recognised as a refused card (ADR-0021 SC-8). The lead adopted that for test money. It must be proven in the payment company's sandbox before live keys (G-COM-005-11).
- Still open: what happens when the second try fails too, another card, and what the homeowner is told.

## Addition 2026-12-24: a charge that was sent more than once

**Lead-adopted at the recommended option, under a part-owner's standing instruction of the same day. This was not a separate question to an owner.** Test money only.

- **Rule.** When the same request to charge was sent more than once, a "declined" at the end does not allow another try. An earlier send may have reached the payment company, and its last answer says nothing about that one. This is asked of every earlier request to charge the payment.
- **Example.** Staff charge $300, the payment company cannot be reached, staff send it again, and the answer is "declined". Fixora offers no new try.
- **What staff do.** The charge stays with a staff member. They look at the payment company's own records to see whether the customer was charged. The payment does not move and the contractor is not paid. Fixora has no button yet that records what they found (G-COM-005-12).
