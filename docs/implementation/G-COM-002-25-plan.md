# G-COM-002-25: a refund that took nothing does not block its own repeat

**Register:** `docs/execution/wave-6/founder-decisions-needed.md`, G-COM-002-25. **Review tier:** HIGH (money). **Test money only.** No migration, route, event, permission, state or wording changes.

## 1. The problem

Example: staff refund Maria $120 and the provider refuses the request. Then its report says the same: declined. No money moved, but the $120 could never be refunded again, because any report about a refund made it count for good.

## 2. The rule

A closed refund does not count against what may still be refunded when all of this holds:

1. it was never sent, or its **only** try was refused by the provider (`PROVIDER_REJECTED`);
2. no report about it says anything other than "declined" (`wasRefundReported`);
3. the provider's own record never showed it paid (G-COM-005-13, unchanged).

It is asked when staff ask for a refund, and again just before the send, under the payment's lock. A "paid" report in between still stops the second refund.

**Two things are stricter than before,** both because a "declined" report no longer closes the amount by itself:

- **"Could not be reached" is not a refusal.** A refund with one such try counts, also once its request is closed. Before, it did not count, so the same money could have been refunded twice.
- **A reference is remembered.** A report can say "declined" with Fixora's id and the provider's reference, and a later one "paid" with the reference only. The two are now connected (`hasReportedRefund`): it counts.

A declined refund (answered "declined", not refused) still counts and is sent again by `RetryDeclinedRefund`, as before.

## 3. Orders of the reports

| Order | Result |
| --- | --- |
| Refused, then "declined" | Can be asked for again |
| "Declined" while the provider is still refusing it | Can be asked for again |
| Asked again, then "declined" about the first | The second is sent |
| Asked again, then "paid" about the first | The second is not sent, a person gets the item |
| "Paid" and "declined", in either order | Counts for good |
| Two tries, or an unclear one, then "declined" | Counts for good |

## 4. Tests

`refund-always-sent.integration.test.ts`, "G-COM-002-25", on real PostgreSQL with the scripted provider; the report and the second send at the same moment for 12 rounds.

**Broken by hand, one at a time, all caught and restored:** any report counts (as before); reports ignored; a declined refund not counted; a refund that could not be reached, or was tried twice, not counted. The connection by reference was seen failing before it was built.

## 5. Limits

- **A refund that could not be reached and is closed goes on counting.** Since 2026-12-29 two people can free it with the provider's record (G-COM-002-29); what follows is the state before that. Since the review of #905 a dispute that was only reported no longer closes it (`G-COM-002-26-plan.md`, section 2). Two cases are left, the first two of G-COM-002-29, which blocks live keys. Two tests show them as they are. A read that shows such a refund as not paid does not free it either: it may show only the second try. For a hold, such a read does count (G-COM-005-15).
- **When the item of the first refund was closed before the "declined" report came,** the report opens a new item (`PROVIDER_ANSWER_CONFLICT`). The next refund waits until a person closes it.
- **A "paid" report without any name Fixora knows** still connects to nothing: G-COM-005-13, point 5 (checklist Z-63). It blocks live keys.
- What real Stripe sends for a refused refund is not known.
