# G-COM-002-23, addition: a refund asked for before the news is not sent after it

**Register:** `docs/execution/wave-6/founder-decisions-needed.md`, G-COM-002-23. **Review tier:** HIGH (money). **Test money only.** No migration, route, event, permission, state or wording changes. Recommended option taken under the part-owner's standing instruction (duplicate-refund prevention, 2026-12-28).

## 1. The rule

Staff ask for a second refund on the word that the first one took nothing. When something later says that the first may have been paid, that word is in doubt.

1. **While the news is open, the second refund waits.** As before. New: a report counts from the moment it is recorded, also before the scheduled check has joined it to a request and told a person. Until then no further refund of the payment is asked for either (`EARLIER_REQUEST_UNDECIDED`).
2. **Once a person has dealt with the news, the second refund is not sent.** New. Its request is closed (`PROVIDER_CALL_NOT_SENT`) and a person gets the item. Closing an alert says that somebody looked; it does not say that both refunds are meant.
3. **A refund asked for after the news was dealt with is sent.** Staff knew the news then.

News is an item about another ended refund of the payment that does not say "it took nothing", or a report that says anything but "declined" about it. The rule is the same for the full amount and for a part, whatever ended the first refund, and whether a report, an answer or the provider's own record brought the news.

| ID | Decision | Rejected |
| --- | --- | --- |
| RN-1 | Compare the time the news was dealt with against the time the second refund was asked for. Both are the start of a transaction by the database's clock | A mark on the second refund: a migration, and a person would still have to clear it |
| RN-2 | The second refund ends; staff ask again | It waits for a second press: no command or page for that exists, and a waiting refund stops every other refund |
| RN-3 | A read that shows the refund as paid for another amount, under another reference or as pending tells a person (`PROVIDER_ANSWER_CONFLICT`) | Keeping it as "nothing found", as before: nobody was told |

RN-1 holds because an item can be closed only by somebody who saw it, so by a transaction that began after the one that opened it. News that the asking did not see was therefore closed later than the asking began. When the two overlap in the other direction, the refund is not sent although staff saw the item closed: they ask again.

## 2. At the same moment

Every check runs in the claim, just before the send, under the payment's lock. A report that names the request, or a provider refund that an earlier report or answer tied to it, locks the payment before it is recorded: the claim sees it, or it comes after the claim. The second part of that (a reference only) is new.

## 3. What changes for staff

Before, a refund asked for before the first one was recorded as paid went out afterwards, when both fitted in the charge. Now staff ask for it again. The test in `closed-refund.integration` that held the earlier behaviour was changed with this reason.

## 4. Tests

`refund-duplicates.integration.test.ts`, on real PostgreSQL with the scripted provider: each way the first refund can end, each kind of news, a full and a partial amount, three refunds of one payment, a declined refund sent again, and both orders of each pair of steps that can meet. On the code before this change 23 of its tests failed.

## 5. Limits

- **News after the send** stops nothing. A person gets an item.
- **A report with no name Fixora knows** connects to no payment: G-COM-005-13, point 5. It blocks live keys.
- **A refund that was tried and then stopped by this rule** cannot be withdrawn and keeps counting, as before for the other stops (G-COM-002-29). It fails closed.
- What real Stripe sends is not known.
