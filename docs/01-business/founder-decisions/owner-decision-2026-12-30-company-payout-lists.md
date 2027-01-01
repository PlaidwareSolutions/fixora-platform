# Owner Decision 2026-12-30: What a Company Sees About Its Own Jobs Beside Its Payouts

| Record | |
| --- | --- |
| Date | 2026-12-30 (Central time) |
| Decided by | A part-owner |
| How reached | Asked in the working session; answered in the words below |
| Applies to | Test money only |
| Related | OD-W6-20 option A; `docs/implementation/FIX-CON-010-plan.md` D-6 and 6.1.2; FIX-CON-010 acceptance criterion 2 |

## Question

May a company see, for its own jobs only and never what the customer paid:

1. that a payment is still waiting, and since when;
2. which jobs were stopped, how and when;
3. that Fixora is checking a payout?

OD-W6-20 option A gives a company its own payout amounts and statuses. It does not name these three.

## Decision

The answer, word for word: "yes, companies may see all three".

## Reading (engineering)

Exactly these fields, in the answer of `listContractorPayoutsV2`, for the company's own jobs and its administrators only:

| List | Field | What it tells |
| --- | --- | --- |
| `pay_waiting` | `work_order_id` | The company's own job |
| | `since` | Since when its pay waits for a person at Fixora |
| `unfinished_jobs` | `work_order_id` | The company's own job |
| | `outcome` | `NOTHING_CHARGED`, `BEING_CHARGED`, `BEING_CHECKED` or `CHARGED` |
| | `decided_at` | When staff decided it; for a charge that the provider reported by itself, the time of the charge |
| `payouts` | `with_fixora` | Yes or no: Fixora has this payout, so it does not go on by itself. **Not built on the day of this decision**; it stays open as G-CON-010-3 |

- **What is built is narrower than the words of question 2.** The question names "which jobs were stopped, how and when". The list tells which jobs ended unfinished, **what happened to the card payment** and when. It does not tell how or why the job itself was stopped, or when that was.
- Never an amount of the customer: not what was authorized, charged or given back.
- Never the reason, who decided it, or anything about the customer.
- The retired first version of the answer (`listContractorPayouts`) keeps `pay_waiting` with the same two fields. Its `unfinished_jobs` stays always empty, and it does not get `with_fixora`.
- The same rows may be in the company's CSV file, without an amount.
- Any further field needs its own decision.

## Consequences

- FIX-CON-010, criterion 2 ("the answer holds only the named fields") is met with the first two lists. It does not wait for the third item: a named field that is not answered yet is no unnamed field in the answer.

## Not decided

- How and when the job itself was stopped, as a plain word: allowed by the answer above, not built, and not claimed by FIX-CON-010.
- The wording of the sentences on the page, drafts with OD-W6-12.
- Whether another role in the company may read the report (G-CON-010-1).
- Any of this for real money.

## Counsel status

Not asked. It changes no price, fee or customer wording.
