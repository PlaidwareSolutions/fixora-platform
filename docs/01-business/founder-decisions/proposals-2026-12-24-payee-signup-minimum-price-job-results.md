# Proposals for the Owner, 2026-12-24: Contractor Bank Details, Minimum Job Price, Job Results

**Status: proposals. Nothing here is decided, and nothing is built from it.** A team member was asked for a view on three open questions. This page sets out that view, what is already decided and what the owner would need to choose. Each open question keeps its placeholder until the owner answers.

| # | Question | Proposed answer | Record |
| --- | --- | --- | --- |
| 1 | How does a contractor give their bank details? | On Stripe's own page, started from the contractor app | OD-W6-21, options B and C |
| 2 | Is there a minimum job price? | Decide what the minimum does first; the amount can follow | OD-W6-05, remainder |
| 3 | What results can a job have? | Resolved; resolved, check-up advised; not resolved | OD-SVC-002-02 |

## 1. Contractor bank details

**The view given:** contractors enter their routing and account number and are paid directly, like direct deposit.

**Already decided:** Stripe Connect is the provider, each contractor company has its own Stripe account, and Stripe's hosted page collects identity, business and bank details. Fixora stores only the account reference. For now a staff member starts that page for each company. So the view fits what is decided, as long as the numbers are typed on Stripe's page and not on Fixora's.

| Option | What the contractor does | Consequence |
| --- | --- | --- |
| A. Today's way | Opens a link a staff member started | Works for test mode; staff time for every company |
| B. A contractor screen (proposed) | Presses a button in the contractor app and finishes on Stripe's page | A new requirement; needed before real payouts |
| C. B, plus Stripe's status replaces the manual payment confirmation | The same | Also changes the Supply domain; can follow B |
| Not proposed: a Fixora form for bank numbers | Types the numbers into Fixora | Fixora would hold bank details, against the decided design |

**For the owner:** B before real payouts, yes or no; and whether C comes with it or later.

## 2. Minimum job price

**The view given:** use a placeholder with made-up data now; the real amount can change later.

**Already decided:** Fixora's fee is 15% of the job, taken from the contractor's share, and the contractor also pays the card fee. No minimum exists. The table uses the published card price recorded in `payment-provider-evidence-2026-12.md` (2.9% plus 30 cents), rounded to a cent. The job prices are examples, not proposals.

| Job price | Fixora's 15% | Card fee | Contractor receives |
| --- | --- | --- | --- |
| $20 | $3.00 | $0.88 | $16.12 |
| $50 | $7.50 | $1.75 | $40.75 |
| $100 | $15.00 | $3.20 | $81.80 |
| $200 | $30.00 | $6.10 | $163.90 |

The fees leave the contractor most of the price even on a small job. The reason for a minimum is therefore the cost of the visit (travel and time), which only the owner and contractors can judge.

**What has to be chosen before a placeholder can be built:** what the minimum does.

- **A. Stops the quote (proposed).** A contractor cannot send a quote below it, and sees why. Simple, and the homeowner never sees a price that changes.
- **B. Raises the price** to the minimum. The homeowner may pay more than the work was quoted at.
- **C. Warns only.** Nothing is enforced.

**For the owner:** A, B, C or no minimum; later, the amount, and whether it differs by trade or market. Once the choice is made, engineering can build the rule with a test value only. With no approved amount, no minimum applies.

## 3. Job results

**The view given:** "resolved", and something like "resolved, but needs a check-up", with a note to the homeowner so that they can book the next visit early.

**Today:** the system can store a result with a short note, and the homeowner app can already read it. No list of results is approved, so recording one is refused.

| Result (working name) | What it tells the homeowner | What could follow |
| --- | --- | --- |
| `RESOLVED` | The problem is fixed | Nothing |
| `RESOLVED_CHECK_UP_ADVISED` | It works now, and a check is advised; the note says what and roughly when | The homeowner is offered a new booking |
| `NOT_RESOLVED` (added here) | The problem is not fixed; the note says why | A person at Fixora follows up |

The third result is not part of the view given. Without it, a job that did not work could only be recorded as resolved or left blank.

**For the owner:**

1. Approve the list, or change it.
2. Who chooses the result. Today only staff may record it, on the homeowner's instruction, and no screen or route does so. A technician choosing it would be new.
3. Whether a check-up only shows the note at first, or also offers a booking. The note alone is the smaller first step. A booking is new work, and a check-up is a new job with its own price, never an automatic charge.
4. For `NOT_RESOLVED`: what happens to the payment. This belongs with the open refund rules (OD-W6-06).

## What happens after an answer

The answer is recorded as an owner decision, the open-question entry is updated, and engineering plans the work as a requirement of its own.
