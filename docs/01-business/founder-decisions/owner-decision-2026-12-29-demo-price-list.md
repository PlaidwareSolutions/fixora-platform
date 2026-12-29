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

- **What can be built now.** The pricing half of FIX-MGMT-008, for this list: a draft, its validation, the approval by a second person, the start, and going back to an earlier price.
- **What stays to be built.** The other half of the requirement, general business configuration (`/manage/config`): G-MGMT-008-1. The part-owner was not asked about it, and nobody approved leaving it out. FIX-MGMT-008 is not DONE without it.
- **Who enters the amounts.** Staff do, on the screen. No migration, seed or script does.

## Unchanged

- Production refuses these amounts. With no approved amount, no minimum applies there (OD-W6-05).
- No price already agreed changes, and nobody is charged.

## Still open

| Item | Owner | When |
| --- | --- | --- |
| The real amounts, and whether each covers the card fee | Owner | Before live money |
| Whether a running job keeps the lowest price of the day it was agreed (OD-W6-05) | Owner | Before live money |
| General business configuration (G-MGMT-008-1) | Engineering | Before FIX-MGMT-008 is DONE |

## Counsel status

None needed for demo amounts.
