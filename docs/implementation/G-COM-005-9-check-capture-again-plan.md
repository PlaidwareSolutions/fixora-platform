# G-COM-005-9: a payout never set up because the charged amount differs (plan)

**Requirement:** FIX-COM-002 (stays IN PROGRESS). **Tier:** HIGH (payments). Test money only.
**Decided by:** the lead approved it on 2026-12-24. It is a recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer from them; looked at again before live keys.

## 1. Example

A homeowner is charged $100. Stripe's record shows $95, so Fixora sets no payout up and opens a `PAYOUT_NOT_CREATED` item. Until now nothing ever read that record again, also when Stripe corrected it, and staff could close the item. The contractor's payout was then lost without a trace.

## 2. What changes

A staff member asks Fixora to read Stripe's record once more. **The payout is set up only when the two amounts are equal.** Nobody types an amount and nothing is sent. The payout starts as `NOT_ELIGIBLE`, and a person still releases it after every check.

## 3. Decisions

| # | Question | Decision | Rejected |
| --- | --- | --- | --- |
| K-1 | **Who** | One staff member with `payment.reconcile`, two factors within 15 minutes and a reason; never the payer, never a member of the company being paid | A second person: the read decides, not the person |
| K-2 | **When it applies** | An item shows a difference, open or closed before this rule, and no card fee is recorded for that charge. Otherwise `NOTHING_TO_CHECK` | An unreadable fee: the job already reads it every 5 minutes (rule E) |
| K-3 | **The amounts are equal** | The fee and the payout are recorded by the same code as the job's, in one transaction. The open items about the missing payout are closed under that person | Leaving them open: a second step with nothing left to decide |
| K-4 | **They still differ** | Nothing is recorded. The same difference opens no second item; another one opens an item that shows it | |
| K-5 | **The read fails, finds nothing or shows no fee** | Nothing changes. The audit says `not_read`, and the person may ask again | Treating it as an answer |
| K-6 | **Closing the item** | Refused (`AMOUNT_DIFFERS`) while the amounts differ and no fee is recorded | Allowing it: nothing else shows that payout |
| K-7 | **Equal amounts, but the fee is as large as the share or larger** | The fee is recorded, the old item is closed and a new one shows the shortfall. Staff can close that one and decide case by case (2026-12-02) | |
| K-8 | **Twice, or two people at once** | The payment is locked first. Whoever comes second finds the fee recorded | |

**One new route** (`POST /api/v1/manage/payments/{paymentId}/capture/check-again`). No migration, permission, item kind or event change. **Way back:** the old release has no such command and lets staff close the item again; a payout that was set up stays.

**Limits**

- **An amount that Stripe never corrects stays with a person for good.** No command settles it. This blocks live keys (register, G-COM-005-9).
- Once joined with OD-COM-003-03 (#795), a declined refund of such a payment cannot be sent again while this item is open, until Stripe's amount is corrected.
- Two reads at once: a difference opened after a read began stands, and that read saves nothing; the person asks again. A read that shows the **same** difference as the open item opens no new one, so an equal read of the same moment still sets up the payout.
- The button is on the payment's page: "Read the charge again at the provider" (FIX-OPSW-008, its own pull request).
- Nothing was run against Stripe. Whether Stripe ever corrects such a record is not known.

## 4. Acceptance mapped to tests

`payout-creation.integration.test.ts`, "G-COM-005-9: a staff member asks to read a capture again whose amount differs": equal now; still different, three amounts in a row; a read that fails, finds nothing or shows no fee; a fee larger than the share; every refusal; two people at once; an equal read that began before another one saved a new difference. The route: `commerce.test.ts` (after the commit, on a replay, no amount in the body) and the access table in `commerce-matrix.integration.test.ts`.

**Broken by hand:** 18 rules, one at a time; at least one test failed for each. A first round missed two (a check that names another charge; a job run that decides after another one saw a difference); both have a test now. After the review four more were broken the same way (a newer difference is ignored; every difference counts as new; the payout's audit row names the job; the result's audit row loses the failure code); a test failed for each.

**Changed test:** "a later read that shows another amount ..." closed the item that shows the difference. It now expects the refusal.
