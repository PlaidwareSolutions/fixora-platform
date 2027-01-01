# G-COM-005-9, question A: a second person sends a stuck payout again (plan)

**Status:** built, for test money. **Review tier:** HIGH (payments, a migration, a new published operation).
**Decided by:** a part-owner, 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`); ADR-0019, amendment 2026-12-24, part A.
**Follows:** `G-COM-005-9-plan.md` (what "stuck" is), sections 5 and 6.
**Needs first:** #778 (the item of a stuck payout), #769, and #787 (when "refused" and "not sent" are certain).

## 1. Example

Ana releases a $400 payout. Stripe is too busy, so the payout is stuck with an item. Within 23 hours Ben, not Ana, presses "send again" and gives a reason. The same request goes out under the same id. If the first one had arrived after all, Stripe recognises the id and answers with that payout instead of making another.

## 2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| R-1 | **Where a repeat is recorded** | A row of its own (`commerce.payout_release_repeats`), written before the call. While one exists, its result is the request's result; the request's own row never changes | Reopening the ended request: it would erase how it ended |
| R-2 | **The second person** | The server refuses the releaser. The database refuses too: a repeat names both people, tied to the request by a key, and they must differ | The server alone |
| R-3 | **The window** | 23 hours from the first claim of the id, on the database clock. The missing hour is engineering's choice, not the owner's | The full 24 hours: a slow request could arrive too late |
| R-4 | **Which results may be repeated** | Only "not taken" (`PROVIDER_UNAVAILABLE`). A refusal, another amount or a lost answer stays with a person | |
| R-5 | **A report recorded for any request of the payout** | The repeat is refused | Only reports about the last request: an earlier one may have paid |
| R-6 | **The last check** | The window, reports, conflicts, the item and both people are read again inside the claim, under the request's lock. The eligibility rule, claims and risk are read just before it | |
| R-7 | **A repeat that did not go out** | It ends, and a person asks again. It never waits and goes out later | |
| R-8 | **A repeat that is refused, or declined with no payout made** | Decided by the number of attempts on the call record, so it holds for any second attempt. The payout stays `RELEASE_PENDING` with its item; the request stays open. No repeat, retry or release is possible. A later report of the payout is applied once, and the item is left for a person to close | `FAILED`: a retry would send a new id while the first request may still pay |
| R-8a | **The same, and then the provider reports the payout failed** | The payout is `FAILED`. `RetryFailedPayout` is allowed when every attempt has its own kept answer, every payout that a report or an own answer names was reported failed last, none was ever reported paid, and no attempt is left unexplained (G-COM-005-19, built 2026-12-25, stricter since 2026-12-27). Otherwise it is refused (`EARLIER_REQUEST_UNDECIDED`, the guard of G-COM-002-19) | Judging by the last answer alone: it speaks of the repeat, not of the first request |
| R-8b | **Who closed a conflict about the payout** (OD-COM-002-04) | Neither the releaser nor the repeater. Asked at the button, before the send and in the claim, in one function (`repeatRefusal`), also when the payout has no earlier request | The check of a retry alone: it asks about one person, and only when there is an earlier request |
| R-8c | **The releaser judged something** (G-COM-005-23, 2026-12-29; replaces R-8b for the releaser) | A third person who judged nothing may repeat, if they ask after the releaser's last judgement. A later one stops the send. The time of the act on the database clock is compared with the start of the repeat's transaction | Refusing everybody: the payout then had no way out. Not asking about the releaser at all: news after the press would not stop the send |
| R-8d | **A refund that two people settled** (2026-12-29; the records of G-COM-005-17, G-COM-005-37 and "took nothing") | Whoever confirmed it has judged; whoever only asked the provider has not. The confirmation keeps its own moment, so R-8c applies to it before and after the press | Counting the reader too: the read decides nothing until somebody else confirms it, and one more person would be needed for no reason. Counting only the item it closed: somebody else may have closed that before |
| R-8e | **The releaser closed an item before closings kept their moment** (2026-12-29) | Refused to everybody at the button (`JUDGED_AT_UNKNOWN_TIME`), and the page says what to do instead | Taking the press and then sending nothing: the person learns nothing. Counting the item as older: nobody can show that it is |
| R-9 | **The item** | Found by its request, because the sweep may have opened it again | The link stored on the request |
| R-10 | **An answer "not taken" that is out of date** (review of #814, HIGH) | Before it is applied, the call record is read again under the request's lock, which every send's claim takes too. If the call was sent again since, nothing changes | Trusting the answer an advance read earlier: it closed a repeat already on its way, and the "paid" answer was dropped |
| R-11 | **A repeat that was not sent yet** | Only the sweep ends it, after its margin. The repeat keeps the number of attempts made before it (`after_attempt`), so "sent" is a fact and not a guess; the claim sends it only as the next attempt, so once | Ending it from a repeated key or a `READ`: either could cancel it just before the send |

**Why the report in R-8 is applied and not held as a conflict.** ADR-0019 PC-9 holds a report that contradicts the call's own answer. Here that answer is the repeat's. It is no statement about the first request, so nothing contradicts. Without a repeat the older rule stands.

## 3. What changes for others

- **Published contract:** one new operation, `POST /manage/payouts/{payoutId}/repeat`. Nothing existing changes shape.
- **Migration:** one new table and one new key. Its number may change when this is merged.
- **Deployment order:** migration, then worker, then API. An older worker does not know repeats: if one is asked while it runs, it still sees the request as ended and leaves it alone.
- **While an old API instance still runs,** it does not know repeats either: if the provider's "paid" report reaches it, it sees the request as ended and only keeps the report, and the payout stays `RELEASE_PENDING`. So staff repeat a payout only after every API instance runs this version. Nothing is live today (`PAYMENT_PROVIDER=unselected`).
- `getPayoutAsStaff` does not show whether a payout can be repeated. A staff screen needs that. The button's confirmation must also show the warning about a dispute that matches no payment (#824).

## 4. Limits

- **After the window, or after a repeat that was unclear, refused or declined,** no command moves the payout. The path "Stripe confirmed that the first one never went out" is not built.
- **A report about a payout that was "not taken" and not turned down by a repeat** is kept with its item and not applied, as before this change. No command applies it.
- A report that carries neither Fixora's id nor a reference Fixora knows is not seen by R-5. Only the same id protects there.
- **After a repeat was refused or declined and the provider then reports the payout failed** (R-8a), some payouts still have no command; the register lists each and what frees it (G-COM-005-19).
- One person with two logins cannot be detected.
- **For question C:** a request with a repeat is never "clearly refused", whatever its last answer says.
- Nothing was run against Stripe. That Stripe answers a repeated id with the first result is its documentation, not our proof.
- **Before this is switched on anywhere,** the sandbox list in ADR-0019 (amendment 2026-12-24) must be run. Today every environment has `PAYMENT_PROVIDER=unselected`.

## 5. Acceptance mapped to tests

`payouts.integration.test.ts`, "a second person sends a release again": the full path to `PAID`; each refusal; the window just inside, just after, and between the button and the send; a report, a closed dispute item and the window's end landing between the last check and the claim; two people at once, five rounds; each answer of the repeat; an old "not taken" from a repeated key, a person's `READ` or the first request's own advance, before the send, during it and after the answer; one send for each repeat; and the sequence of R-8, for a refusal and for a decline, with the late "paid" and the late "failed" report. `calls.integration.test.ts` (payments): the window. `commerce-matrix.integration.test.ts` (API): the route. `schema.integration.test.ts`: the table.
