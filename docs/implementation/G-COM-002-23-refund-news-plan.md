# G-COM-002-23, addition: a refund asked for before the news is not sent after it

**Register:** `docs/execution/wave-6/founder-decisions-needed.md`, G-COM-002-23. **Review tier:** HIGH (money). **Test money only.** No migration, route, event, permission, state or wording changes. Recommended option taken under the part-owner's standing instruction (duplicate-refund prevention, 2026-12-28).

## 1. The rule

Staff ask for a second refund on the word that the first one took nothing. When something later says that the first may have been paid, that word is in doubt.

1. **While the news is open, the second refund waits.** As before. New: a report counts from the moment it is recorded, also before the scheduled check has joined it to a request and told a person. Until then no further refund of the payment is asked for either (`EARLIER_REQUEST_UNDECIDED`).
2. **Once a person has dealt with the news, the second refund is not sent.** New. Its request is closed (`PROVIDER_CALL_NOT_SENT`) and a person gets the item. Closing an alert says that somebody looked; it does not say that both refunds are meant.
3. **A refund asked for after the news was dealt with is sent.** Staff knew the news then.

News is an item about another ended refund of the payment that does not say "it took nothing", or a report that says anything but "declined" about it. That includes a refund recorded as paid that is later reported for another amount. The rule is the same for the full amount and for a part, whatever ended the first refund, and whether a report, an answer or the provider's own record brought the news.

| ID | Decision | Rejected |
| --- | --- | --- |
| RN-1 | Compare the time the news was dealt with against the time the second refund was asked for. Both are the start of a transaction by the database's clock | A mark on the second refund: a migration, and a person would still have to clear it |
| RN-2 | The second refund ends; staff ask again | It waits for a second press: no command or page for that exists, and a waiting refund stops every other refund |
| RN-3 | A read that proves nothing tells a person (section 1.1) | Keeping it as "nothing found", as before: nobody was told |
| RN-4 | Closing a refund instead of sending it writes an audit record (`payment.refund.not-sent`) in the same transaction: a fixed reason code, its own operation id and that of the refund the news was about | Only the item: it says what, not why |

### 1.1 A read of the provider's record that proves nothing

A declined refund that was sent again no longer counts against what can be refunded. Money owed must always have a way out, and a refund that may still take money must never be doubled.

| The read shows | Does the old refund count again? | Item | Way out |
| --- | --- | --- | --- |
| Paid, exactly as asked | Yes | `CONFIRMATION_REQUIRED` | Confirm it |
| Paid for another amount, or under another reference | Yes: money went back | `PROVIDER_ANSWER_CONFLICT` | A person closes it after a look at the provider |
| Still pending | No, but the item cannot be closed (`CONFIRMATION_WAITING`), and nothing else is refunded while it is open | `CONFIRMATION_REQUIRED` | Read again: "paid" is confirmed, "not paid" lets the item be closed |
| An answer that cannot be read ("paid" without an amount included), or about something else | No: it says nothing about the refund | `PROVIDER_ANSWER_CONFLICT` | A person closes it |
| Not found, or the provider did not answer | No | None new | |
| Not paid | A refund that counted again because of an earlier read fails again, unless a report says it was paid, or this read is about another refund of the provider's than the one shown as paid | None new | |

The audit record of each read says which of these was shown (`provider_showed`). When a read makes the old refund count or fail again, a second record says so (`payment.refund.changed-by-read`).

"Pending" keeps its item open because the old refund can still be paid after staff have looked. Closing the item would let a second one out.

RN-1 holds because an item can be closed only by somebody who saw it, so by a transaction that began after the one that opened it. News that the asking did not see was therefore closed later than the asking began. When the two overlap in the other direction, the refund is not sent although staff saw the item closed: they ask again.

**Open item G-COM-002-34 (low).** That last case stops a refund without need, and staff must ask for it again. No money goes out wrongly and nothing stays stuck. The moment of closing kept since G-COM-005-23 (`closed_at`) does not cure it: it is later than the start of the closing, so it would stop more refunds. The cure is to keep the moment at which the second refund was asked for as well, and to compare the two moments.

### 1.2 Which newer answer ends a doubt (G-COM-002-33)

Every read that proves nothing is kept with what it showed and which refund of the provider's it was about (`closedCallDoubts`). A newer read ends it as follows:

| Shown before | Ended by |
| --- | --- |
| Paid for another amount, or under another reference | "Not paid" of the same refund, or of the one the call itself named |
| Still pending | The same; or "paid", for whatever amount, of the same refund |
| An answer nobody could read | Any "not paid" |

Until then the refund counts, or is held back, as section 1.1 says, and it also refuses the contractor's payout (G-COM-005-28). "Not found" and "no answer" say nothing and end nothing. "Paid for another amount" after "pending" opens an item of its own; then both can be closed. The refund still counts in full after that, whatever ended it first, until the same refund is shown as not paid.

### 1.3 Who asks whether a refund was paid (added 2026-12-28)

One module answers it, `refund-record.ts`: `wasRefundSaidPaid` (a report that is not "declined", or the provider's record, for whatever amount) and `readRefundRecord` (what the kept reads say together). A source test names everybody who may ask, and stops every other module from reading the record by itself. "The alert" is the item of the read.

| Who asks | Paid as asked | Paid otherwise | Still pending | Not readable | Not found, no answer | A row older than `0166` |
| --- | --- | --- | --- | --- | --- | --- |
| What already counts as refunded, when a refund is asked for or tried again, and just before any send (`refundsThatTookNothing`, `refundsFitTheCharge`) | Counts | Counts | Does not count; its alert stops every refund and stays | Does not count once its alert is closed | Changes nothing | As pending while its alert is open |
| Sending a declined refund again, at the button and just before the send (`readRefundStanding`) | Refused | Refused | Refused by its alert, which stays | Refused until its alert is closed | Changes nothing | As pending while its alert is open |
| Any other refund of the payment (`earlierRequestInTheWay`) | Refused until recorded | Refused until its alert is closed, then it counts | Refused, its alert stays | Refused until its alert is closed | Changes nothing | As pending while its alert is open |
| A failed refund counts again after a read (`advance.ts`) | Yes | Yes | No | No | No | No such read any more |
| It fails again after "not paid" (`failCountedRefundAgain`) | Only when the same refund is shown as not paid | The same | The same | After any "not paid" | Changes nothing | After any "not paid" |
| Withdrawing one that was never sent, for itself and for each failed one it replaced (`refund-withdraw.ts`) | Refused | Refused | Allowed: the alert still stops every new refund | Allowed: the same | Allowed | Allowed: the same |
| The contractor's payout (`refundsThatMayTakeMoney`) | Refused | Refused | Refused | Refused, also once its alert is closed | Changes nothing | Refused |
| Closing the alert (`isShownDoneOnly`, `mayStillBePaid`) | Not while it is the last one: confirm it | Yes | No | Yes | No alert | No |

The withdrawal row is about a failed refund that does not count. After a real look that showed it as paid, the replaced refund counts again and holds its own amount, so withdrawing the replacement that was never sent is allowed.

A newer "not paid" ends each of these as section 1.2 says. A row older than `0166` whose alert was closed before that migration holds back the payout only; such rows exist only in test environments.

## 2. At the same moment

Every check runs in the claim, just before the send, under the payment's lock. A report that names the request, or a provider refund that an earlier report or the call's own answer tied to it, locks the payment before it is recorded: the claim sees it, or it comes after the claim. The second part of that (a reference only) is new.

## 3. What changes for staff

Before, a refund asked for before the first one was recorded as paid went out afterwards, when both fitted in the charge. Now staff ask for it again. The test in `closed-refund.integration` that held the earlier behaviour was changed with this reason.

## 4. Tests

`refund-duplicates.integration.test.ts`, on real PostgreSQL with the scripted provider: each way the first refund can end, each kind of news, a full and a partial amount, three refunds of one payment, a declined refund sent again, and both orders of each pair of steps that can meet, and each read of section 1.1 with the replacement waiting and already paid. On the code before this change 23 of its tests failed.

## 5. Limits

- **News after the send** stops nothing. A person gets an item.
- **A report with no name Fixora knows** connects to no payment: G-COM-005-13, point 5. It blocks live keys.
- **A refund that was tried and then stopped by this rule** cannot be withdrawn and keeps counting, as before for the other stops. It fails closed. Since 2026-12-29 two people can end it with the provider's record (G-COM-002-29).
- **Before live keys (G-COM-002-33, checklist Z-99):** a refund shown as pending once, and after that only as not found or in answers nobody can read, keeps its item, and further refunds are refused.
- **A refund that the provider shows as pending for good** keeps its item, and nothing more of that payment is refunded in Fixora. It fails closed.
- **A read kept before migration `0166`** does not say what it showed. It is treated as a doubt that any newer "not paid" clears. Such rows exist only in test environments.
- What real Stripe sends is not known.
