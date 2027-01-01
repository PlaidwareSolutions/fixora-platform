# G-COM-002-26: no refund while the bank may take the same money back

**Register:** `docs/execution/wave-6/founder-decisions-needed.md`, G-COM-002-26. **Review tier:** HIGH (money). **Test money only.** No migration, route, event, permission, state or wording changes.

## 1. The problem

Example: staff refund Maria $120. Before the refund is sent, her bank reports that she disputes the charge. The refund was sent anyway, so she could get the $120 from Fixora and from her bank.

`RefundPayment` refuses a disputed payment. Nobody asked again just before the send, which can be days after the request (a replayed request, or a staff `READ`).

## 2. The rule

A refund is not sent when, just before the send and under the payment's lock,

- the payment is `DISPUTED`, also after the dispute has ended; or
- the provider reported a dispute of its charge that nobody has dealt with: it still waits to be joined to the payment, or a person has an open item about it (`hasReportedDispute`, the same question a payout asks).

Nothing is sent, and a person has an item. What becomes of the request:

| The refund | The payment is `DISPUTED` | A dispute is only reported |
| --- | --- | --- |
| Never sent | Closed, `PROVIDER_CALL_NOT_SENT` | The same. It no longer counts (G-COM-002-23), so staff can ask again if there was no dispute after all |
| Tried, and the provider did not take it | Closed; it keeps its item (`PROVIDER_NOT_APPLIED`). No refund leaves a disputed payment | **It stays open**, with its item, which cannot be closed meanwhile. Once the dispute's item is closed, a staff `READ` sends the same request again |

**Why a tried refund stays open (review of #905).** Example: Maria's refund of $120 could not reach the provider, and then a dispute was reported by mistake. The first version closed the request. Staff closed every item, and Maria could never get her money: a tried refund cannot be withdrawn (`REFUND_SENT`) or sent again once closed, and it goes on counting when it was tried twice, or always with G-COM-002-25. Nothing was open to show it.

**The request asks the same.** `RefundPayment` and `RetryDeclinedRefund` asked only about a dispute that waited to be joined. They now also refuse (`DISPUTE_REPORTED`) while a person has an open item about a dispute the rules refused. Otherwise a refund would be accepted and then stopped every time. This matters most for a partly refunded payment: it can never read `DISPUTED`, so every dispute of it is such an item.

This replaces one sentence of FIX-COM-005, E-8: "refunds are allowed again from then on". It is the recommended option, taken under the part-owner's standing instruction of 2026-12-24, for test money. It refuses more than before and never less. Closing the item, after a look at the provider, frees the refund (`docs/runbooks/payment-dispute-item.md`).

## 3. Order of the two

The claim locks the request, then the payment. A report about a recorded charge locks the payment before it is recorded. So either the claim sees the report, or the report comes after the claim.

| Order | What happens |
| --- | --- |
| Report, then the send | Nothing is sent, a person gets the item |
| Report not committed yet, then the send | The send waits for it, and is stopped |
| Send, then the report | The refund went out once and cannot be stopped. A person gets the items about the dispute and about the refund, as before |

## 4. Tests

`dispute-facts.integration.test.ts`, "G-COM-002-26", on real PostgreSQL with the scripted provider. The race "G-COM-005-3: a dispute racing the answer of a refund" now also checks that a refund stopped by the dispute was not sent.

**Broken by hand, one at a time, all caught and restored:** no check before the send; a `DISPUTED` payment ignored; a reported dispute ignored; no lock on the payment; no question at the request, for a new refund and for a declined one.

**The tried refund, also broken by hand, all caught and restored:** always closed; left open for any reason and not only a dispute; left open on a `DISPUTED` payment; a refund that was never sent left open.

## 5. Limits

- **A tried refund that waits for a dispute may be sent again days later.** It goes out under the same id, but the provider promises to remember an id for only 24 hours. That is safe as long as "the provider did not take it" is true, which the adapter must prove. A `READ` could already send a refund again that late; only a payout has a time limit (G-COM-005-9). So the runbook tells staff to look at the provider first. The missing time limit is G-COM-005-25.
- **One person cannot give up a waiting refund,** also when the dispute is real. Since 2026-12-29 two people can end it with the provider's record. A partly refunded payment never reads `DISPUTED`, so only the dispute's open item holds the refund back (G-COM-002-29, blocks live keys). Before the review of #905 the request was closed here, and was then stuck when the report was a mistake.
- **Sent again and paid while a dispute is being recorded:** the item still says that the provider did not take it (G-COM-002-32, blocks live keys; older than this change).
- **Another reason to stop a tried refund still closes it:** an earlier refund was reported paid. That request may never be sent (G-COM-002-25 plan, section 5).
- **A dispute reported after the send** cannot be stopped. Since 2026-12-30 two people record such a refund from the provider's record (`FIX-COM-005-plan.md`, last part).
- **A dispute that names no charge, or a charge Fixora does not know,** stops no refund: Fixora cannot tell whose it is. Since 2026-12-30 it stops every payout (G-COM-005-7).
- **A dispute report that arrives while its charge is being recorded** locks no payment, because none has the charge yet. It is seen once it is saved. A refund asked for and sent in that moment could be missed.
- What real Stripe does is not tested.
