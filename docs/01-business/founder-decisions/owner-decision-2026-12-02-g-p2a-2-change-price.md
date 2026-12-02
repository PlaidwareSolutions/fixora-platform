# Owner Decision 2026-12-02: The Homeowner's Change Page Shows the Price (Gap G-P2a-2)

| Record | |
| --- | --- |
| Date | 2026-12-02 (UTC) |
| Decided by | The owner's standing rule for this project (2026-12-02: the recommended option of every decision card is taken, except Production, spend, owner-only values and irreversible outward actions), applied to the decision card on this gap in the project chat |
| How reached | The verification lane's FIX-VS-006 Part 2a work found gap G-P2a-2 (`docs/implementation/FIX-VS-006-plan.md` section 10.4): FIX-VS-006 section 8 item 2 reads "the homeowner sees both prices and approves", the server serves both prices and the change between them to the request's creator (`getCustomerApprovalStatus`, FIX-SVC-006, FIX-TECH-021), and the FIX-HO-012 screen showed none |
| Related | `docs/requirements/wave-6/FIX-HO-022.md`; `docs/implementation/FIX-HO-022-plan.md`; `docs/execution/wave-6/execution-sequence.md`; `docs/06-build/master-requirements-catalog.md` section 4 |

## Decision

1. **Show the price on the change page.** The option as put to the owner: "The Homeowner lane adds the price delta, and VS-006 Part 2 passes as written." This was the recommended option; its reason on the card: "Approving a change without seeing its price is a trust and dispute risk."

## Options considered

- **Chosen:** show the price on the change page (FIX-HO-022).
- **Not chosen:** amend the FIX-VS-006 expectation (no product change; the proof drops the price check, and homeowners approve without seeing a price).

## Consequences (engineering reading, marked as such)

- FIX-HO-022 is added to Wave 6 as sequence 13 (the price exists since Wave 6: FIX-SVC-006 and FIX-TECH-021); FIX-TECH-013, FIX-CON-010 and FIX-VS-007 move to 14, 15 and 16. The catalog grows from 257 to 258 rows, Wave 6 from 15 to 16.
- OD-W5-04 option A (no amount, price or payment field) bound the Wave 5 screens and was amended for Wave 6 by founder round 18; it is not reopened. The other homeowner service screens (the scope and its history, the completion page) still show no amount.
- No price, fee, tax, minimum or threshold is set by this decision: the page shows only what the server already sends, to the reader the server already sends it to (the request's creator, OD-SVC-006-03 option C). The wording stays placeholder text marked "not for release" until counsel confirms the approval wording (OD-W5-03).
- FIX-VS-006 Part 2b item 2 is shown on the real page once FIX-HO-022 is DONE.

## Counsel status

The decision itself needs none: a product scope decision. The approval wording that carries a price is consumer-facing and stays marked "not for release" until counsel confirms it, as the rest of the page's answer wording.
