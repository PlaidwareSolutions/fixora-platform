# G-COM-002-26, what stayed open (readiness checklist Z-78)

**Status, 2027-01-01. Review tier HIGH (money). Plan approved by an independent review; section 1 is built.** Test money only. Continues `G-COM-002-26-plan.md`, section 5.

## 1. A dispute report that is being saved: the refund waits for it

Every dispute report takes one shared lock before all others (`lockDisputeReports(tx, 'REPORT')`), and the send of a payout takes the same lock alone. The send of a refund takes it as well.

- **Result:** a report that is being saved is waited for. By then its charge is recorded, and the existing question (`hasReportedDispute`, which also looks by the charge) finds it. A report that starts later finds the refund already claimed.
- **Place of the lock:** the first statement of the refund's check in the claim (`beforeSend`), before `stillOpen` and before every check that can lock a request or a payment, as payouts do. Inside or after the dispute check, the refund would hold the payment while a dispute report holds this lock and waits for the payment: a deadlock. The rule in the repository's contract ("before every other lock, by both") stays true. Only the claim's own record of the call is locked earlier, and no report locks that.
- **Who waits:** claims of refunds and payouts, and new dispute reports, go one after the other.
- **When the wait ends without the lock,** the claim is undone: nothing was sent, no attempt is counted, and the request stays open. The sweep finds it ten minutes later and opens the item `PROVIDER_CALL_NOT_SENT`, and a person moves it on from there. A dispute report whose wait ends like that is not saved and is refused, so the provider sends it again.
- **Only refunds take it.** A charge, a hold and the freeing of a hold do not.
- **Cost:** the wait lasts for the moment of the claim, never during a call to the provider. G-COM-004-9 covers refunds now too.
- No migration, route, state or wording changes.

**Tests:** the report's transaction is held open, the charge is recorded, a refund is asked for and sent: it waits and is not sent. A report that starts after the claim waits, and the refund goes out once. A charge sent at the same time does not wait. A wait that is cut off sends nothing, leaves the request open, and the sweep gives it to a person. Many reports and refunds at once on PostgreSQL: none is refused and none waits for ever. Broken once each and caught: no lock; the lock after the payment's.

## 2. Open: refunds while a dispute is unclear

Blocks live keys (Z-78). Which rule holds for real money is an open decision of the owners, together with the same question for payouts (Z-53, G-COM-005-7). Real Stripe was not tested (Z-63).
