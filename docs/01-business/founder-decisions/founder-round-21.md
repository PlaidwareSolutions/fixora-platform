# Founder Round 21: the Price on a Confirmed Scope, Who Sees It, Where Price Entry Is Built, and Closing a Stuck Work Order

| Record | |
| --- | --- |
| Date | 2026-11-25 (US Central; 2026-11-26 UTC) |
| Decided by | The owner (question round in chat; every answer the recommended option) |
| Related | OD-SVC-006-02, OD-SVC-006-03 and gap G-TECH-008-1 (`docs/execution/wave-6/founder-decisions-needed.md`); OD-SVC-003-01, the new OD-SVC-003-02 and gap G-TECH-009-1 (`docs/execution/wave-5/founder-decisions-needed.md`); round 18 (OD-W6-03, OD-W6-04); OD-HO-011-01 and ADR-0019, answered in the same round and already recorded (pull requests #430 and #422) |

The same round also answered OD-HO-011-01 (household members may read the technician-written scope) and accepted ADR-0019 with PC-5a option B (a person confirms). Both were recorded when their pull requests merged; this record holds the four answers that were not yet written down. Values the owner did not name stay undecided.

## The owner's answers

- **OD-SVC-006-02, must every confirmed scope carry a price: option B.** The price stays **optional until the technician's price screen exists**, and is required from then on, through a new versioned operation with the old one retired in place. Until then the placeholder built by FIX-SVC-006 stands: a scope confirmed without a price has nothing for Commerce to authorize or capture, and once a version is priced every later proposal must be priced.
- **OD-SVC-006-03, who in a household may see the price: the request's creator only** (option C). The creator alone approves and pays (OD-W5-05, OD-W6-18). Household owners and members who did not create the request see the scope words (OD-HO-011-01) without the price. Today the server serves the price to every holder of `work-order.read`, so a server change is needed **before any screen shows a price**; no screen shows one yet.
- **G-TECH-008-1, where the technician's price entry is built: a new Wave 6 requirement**, not FIX-TECH-013 (earnings and payout status) and not the card-hold requirement. It adopts the items held under G-TECH-008-1 as acceptance items. Adding the row changes the catalog (241 to 242) and the Wave 6 execution sequence; that change is a governance pull request the owner approves. The answer here decides where the work goes, not its position in the sequence.
- **OD-SVC-003-02, closing a work order whose assignment ended during the visit: staff close it.** A homeowner can reject a scope change and then cancel the request while the visit is under way; the assignment ends and the work order waits in `CUSTOMER_REJECTED` with no command that moves it (OD-SVC-003-01 gives a started work order no general cancel). The owner's answer: **an audited staff action closes such a work order, with a recorded reason, by a staff member independent of the job**, so a person looks at every case. Until an operations screen exists, the named engineer finds these work orders through a staff list (the OD-W5-02 path). OD-SVC-003-01 is otherwise unchanged: this adds no general cancel.

## Not decided here

- Any fee, refund or other money consequence of a cancellation during a visit. The question was set aside in the round; it stays with Commerce and FD-09.
- The closed list of reasons a staff member may record when closing a stuck work order, and how long the record is kept.
- The wording a homeowner or technician sees for a price (counsel, OD-W6-12).
- The position of the new price-entry requirement in the Wave 6 sequence.

## What follows (engineering, no further decision)

1. A draft of the new Wave 6 requirement and the sequence and catalog change, as one `needs-owner` pull request.
2. The server change that limits the price to the request's creator, before FIX-HO-012 or any other screen shows a price.
3. The staff close action and the list of work orders whose assignment has ended while they are open, in Service Execution, with the specification amendment that adds the edge into `CANCELLED`.
