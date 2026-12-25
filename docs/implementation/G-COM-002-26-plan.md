# G-COM-002-26: no refund while the bank may take the same money back

**Register:** `docs/execution/wave-6/founder-decisions-needed.md`, G-COM-002-26. **Review tier:** HIGH (money). **Test money only.** No migration, route, event, permission, state or wording changes.

## 1. The problem

Example: staff refund Maria $120. Before the refund is sent, her bank reports that she disputes the charge. The refund was sent anyway, so she could get the $120 from Fixora and from her bank.

`RefundPayment` refuses a disputed payment. Nobody asked again just before the send, which can be days after the request (a replayed request, or a staff `READ`).

## 2. The rule

A refund is not sent when, just before the send and under the payment's lock,

- the payment is `DISPUTED`, also after the dispute has ended; or
- the provider reported a dispute of its charge that nobody has dealt with: it still waits to be joined to the payment, or a person has an open item about it (`hasReportedDispute`, the same question a payout asks).

Nothing is sent, the request is closed, and a person gets the item `PROVIDER_CALL_NOT_SENT`. A try the provider did not take keeps the item it has (`PROVIDER_NOT_APPLIED`). A refund that was never sent no longer counts (G-COM-002-23), so staff can ask again if there was no dispute after all.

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

## 5. Limits

- **A dispute reported after the send** cannot be stopped.
- **A dispute that names no charge, or a charge Fixora does not know,** stops nothing: Fixora cannot tell whose it is (G-COM-005-7).
- **A dispute report that arrives while its charge is being recorded** locks no payment, because none has the charge yet. It is seen once it is saved. A refund asked for and sent in that moment could be missed.
- What real Stripe does is not tested.
