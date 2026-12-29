# Owner Decision 2026-12-29: A Demo Price List Lifts the Hold on Pricing Administration

| Record | |
| --- | --- |
| Date | 2026-12-29 |
| Decided by | A part-owner of Fixora |
| How reached | The engineering lead asked the part-owner for the lowest acceptable job price for plumbing, electrical, and heating and cooling. The part-owner answered that real numbers do not matter now, because this is a demo test, and to go ahead with numbers that are not real. **The part-owner named no amount** |
| Applies to | Demo and test money only |
| Related | OD-W9-19 and G-MGMT-008-1 (`docs/execution/wave-9/founder-decisions-needed.md`); OD-W6-05 (`docs/execution/wave-6/founder-decisions-needed.md`); FIX-MGMT-008; founder round 27; `founder-direction-2026-12-28-business-policies.md`, point 6; `owner-decision-2026-12-26-placeholder-wording.md` |

## Decision

**OD-W9-19: the hold on FIX-MGMT-008 is lifted for demo and test money only.** A demo price list counts as the price list that founder round 27 waited for. It holds one lowest job price for each trade, each marked "(Placeholder)":

| Trade | Example amount |
| --- | --- |
| Plumbing | $95 (Placeholder) |
| Electrical | $110 (Placeholder) |
| Heating and cooling | $120 (Placeholder) |

**The amounts are examples chosen by engineering. They are not approved prices.** Nobody checked them against the market or the card fee.

## Consequences (engineering reading)

- **What FIX-MGMT-008 covers.** This list only: a draft, its validation, the approval by a second person, the start, and going back to an earlier price.
- **What it does not cover, and what is not delivered.** General business configuration (`/manage/config`), fees and memberships. The first is an open item of its own, G-MGMT-008-1. Narrowing the requirement in this way is engineering's reading, not the part-owner's words.
- **DONE** means: done for the demo price list; no real price is approved. It needs a passing test for every acceptance box.
- **Who enters the amounts.** Staff do, on the screen. No migration, seed or script does.

## Unchanged

- Production refuses these amounts. With no approved amount, no minimum applies there (OD-W6-05).
- No price already agreed changes, and nobody is charged.

## Still open

| Item | Owner | When |
| --- | --- | --- |
| The real amounts, and whether each covers the card fee | Owner | Before live money |
| Whether a running job keeps the lowest price of the day it was agreed (OD-W6-05) | Owner | Before live money |
| General business configuration (G-MGMT-008-1) | Owner | When something needs it |

## Counsel status

None needed for demo amounts.
