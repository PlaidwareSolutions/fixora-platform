# G-COM-005-28: a refund that took nothing no longer stops the payout

**Register:** `docs/execution/wave-6/founder-decisions-needed.md`, G-COM-005-28. **Review tier:** HIGH (money). **Test money only.** No migration, route, event, permission, state or wording changes. Recommended option taken under the part-owner's standing instruction (the outstanding payout defect, 2026-12-28).

## 1. The problem

Example: staff refund Maria $50, and the provider says no. No money went back. The contractor's payout was refused for good (`REFUND_RECORDED`), because the release rule counted every refund that was ever recorded.

## 2. The rule

Only a refund that took money, or may still take it, counts against the payout. One is left out when all of this holds (`refundsThatMayTakeMoney`):

1. its request is closed, and **a person closed every item about it**;
2. it was never sent; or its only try was declined or refused in the provider's own answer; or the provider accepted it, named it, and later showed that very refund as failed, in a report or when a person asked for its record;
3. no report says anything but "declined" about it, and the provider's record did not last show it as paid, for whatever amount, or as still pending. After an answer in conflict, only a newer read of the refund the call itself named counts;
4. unless it was never sent: no report of a paid refund is waiting that Fixora cannot join to any request. It may be this one.

Everything else counts: one that was paid in part or in full (what the share then is stays undecided, OD-W6-06), that waits, is unclear, could not be reached, or was sent more than once.

**The refund stays recorded as it is. Nothing is withdrawn.** The owner decision of 2026-12-24 (declined refunds) says that a refund that was sent can never be withdrawn, and `WithdrawUnsentRefund` keeps refusing one (`REFUND_SENT`).

| ID | Decision | Rejected |
| --- | --- | --- |
| PR-1 | The closed item is the sign that nobody is still busy with the refund | Leaving it out at once: the payout could go while staff are about to send the refund again. Withdrawing it: the owner decision forbids it |
| PR-2 | One place, `eligibilityFactsOf`, which the evaluation, the release, the retry, "send again", "start again" and the check before the send all read | A filter at each of them |
| PR-3 | The same question once more in the claim of the payout, under the payment's lock | Only the check just before it: a report between the two was not seen |
| PR-4 | "Accepted, then failed" counts as unpaid only when the report names the refund the provider had accepted | Any "declined" report: it may be about another refund |
| PR-5 | A paid report nobody can place refuses, for every payment of that provider with such a refund, until a person closed its item | Ignoring it. It is rare, and the item is on the staff list |
| PR-6 | Whoever closed an item that held the payout because of a refund does not also send it (`closedRefundItem`), asked again before the send | Trusting one person with both steps |
| PR-7 | An item about a refund that matches no payment counts for a payment only when it was closed after that payment's refund was asked for | Every such item ever closed: it never held the payout |
| PR-8 | A read of the refund the provider had accepted, showing it as not paid, proves it as a report does | Only a report: one that names no refund would then stop the payout for good |
| PR-9 | After an answer in conflict, only a newer read of the refund that the call itself named ends the doubt | Any newer read: it may be about another refund |

## 3. At the same moment

A report that names the refund, a read that shows it as paid or pending, a new refund, and a declined refund sent again all lock the payment before they are recorded. The payout's claim takes the same lock, after the locks of the payout's requests. Each is seen by the claim, or comes after it.

## 4. Tests

`payouts.integration.test.ts`, "G-COM-005-28", on real PostgreSQL with the scripted provider. Broken by hand, one condition at a time, each caught and restored: every refund counted (the old rule); the claim not asking, or asking without the lock; an open item, a report, the provider's record, a read of another amount, an unplaced report or a second try ignored; no proof asked for; an open request taken as closed; a "failed" report that does not name the refund taken as proof; the person who closed an item not asked about, at the press or before the send; an item that never held the payout counted; a read of another refund taken as proof.

## 5. Limits

- **A refund that could not be reached, is unclear, or was sent more than once** still stops the payout, and no command ends that yet (G-COM-002-29). It fails closed.
- **A refund that staff ask for, or send again, after the payout went out** is not stopped by the payout, as before.
- **A report that the refund was paid, after the payout was sent,** stops nothing. A person gets an item.
- **A report with no name Fixora knows that arrives at the very moment of the send** locks nothing and can be missed (G-COM-005-13, point 5).
- **A refund whose own answer named no reference, and that was then shown in conflict,** stops the payout for good: Fixora keeps no reference of that read, so a newer one cannot be compared with it. An end needs a new column (G-COM-002-29).
- What real Stripe sends is not known.
