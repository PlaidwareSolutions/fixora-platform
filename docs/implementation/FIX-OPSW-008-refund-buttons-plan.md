# FIX-OPSW-008: the staff buttons for a refund that did not go through (plan)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-008.md`. It stays IN PROGRESS.
**Review tier:** HIGH (staff buttons that refund money). **Test money only.** No contract, migration or permission change.
**Follows:** `FIX-OPSW-008-plan.md` (the screens, D-1 to D-15). **Needs first:** #821 (record as paid), #836 (withdraw) and #888 (the charge step, and a refund the provider did not take), in that order. #795 (send again) is merged.

## 1. Example

Ana refunds $50. Stripe declines it, or Fixora stops it before it is sent, or nobody knows what happened. The server can already settle each case, but the payment's page has no button for it.

## 2. What the page offers

The server decides; the fields only say what to show. `refund` is one entry of `refunds`, and `request` is the entry of `intents` that names it (`refund_id`). Every button also needs `refund` to read `REQUESTED` and `request.resolution` to be `RECONCILIATION`. A request that is still open keeps the buttons it had.

| Button | When | Command | Permission |
| --- | --- | --- | --- |
| Send the refund again | The provider declined it or did not take it, it was not given up, and the latest read does not show it as paid | `RetryDeclinedRefund` | `payment.refund` |
| Withdraw the refund that was never sent | The provider was never asked, and it was not given up | `WithdrawUnsentRefund` | `payment.refund` |
| Check with the provider | The provider was asked and the call is not running, also for a refund that was given up | `ReconcilePayment`, `READ` | `payment.reconcile` |
| Confirm that the refund was paid | As for the check, and the latest read shows it as paid | `ReconcilePayment`, `CONFIRM`, with the id of that read | `payment.reconcile` |

Each needs two sign-in steps, a sign-in from the last 15 minutes and a reason.

## 3. Decisions

| # | Decision | Reason |
| --- | --- | --- |
| B-1 | The rule is one pure function, `refundOffer`, tested as a table | Same form as `offer.ts`, and easy to read against the server's rules |
| B-2 | A refund is tied to its request only by `refund_id`, never by its amount | Two refunds may have the same amount |
| B-3 | "Confirm" shows the time of the read and the amount of the request | The server records a read as paid only when the provider shows exactly that amount. Nothing is typed in this step |
| B-4 | Who may not press is the server's answer, shown in words (payer, member of the paid company, whoever closed an item about conflicting answers) | The page cannot know all of it (D-9) |
| B-5 | "Send again" is not kept over a reload, unlike a new refund (D-15) | The first press ends the declined refund in the same step that asks for the new one, so a second press is refused. It can never make a second refund |
| B-6 | While a new refund of this person waits for its answer, "Send again" is not offered | D-15: no refund beside one that may be unanswered |
| B-7 | A refund that was given up reads "given up", not "asked for" | It is not waited for any more |
| B-8 | The answer to "Check" says that the result is not known yet. Until Refresh brings a newer read, the older one is named as older and cannot be confirmed | The server reads the provider after it answers. An older read must never look like the new one. No timer (OD-W8-20) |
| B-9 | "Send again" is also offered for a refund that the provider refused for another reason than a decline, and that button does not call it declined | The server takes such a refund since #888 (G-COM-005-17). Without the button it had no way out on the page. Whether it really took no money is the server's answer (`DECLINE_NOT_PROVEN`), as for "charge the card again" |
| B-10 | "Send again" names the other refunds the payment lists, with the words of the ordinary refund form. The refund itself and one given up are left out | A colleague may have made a separate refund of the same amount meanwhile, and the customer would get both |

## 4. Tests

| Rule | Test |
| --- | --- |
| Which button in which case | `refund-offer.test.ts` |
| The buttons per permission, beside an unanswered refund, and the words | `refunds.test.tsx` |
| Each button's request, a refusal in words, a lost answer and a reload, an old sign-in, an older read, a read replaced meanwhile, accessibility | `e2e/specs/refunds.spec.ts` |
| Permissions and forwarded operations | `seed.contract.test.ts`, `source-scan.test.ts` |

## 5. Not here

- The same check and confirmation for a charge and a hold: `FIX-OPSW-008-provider-reads-plan.md`, in the same pull request.
- A screen against the real server. Rule R-1: stubs only.
