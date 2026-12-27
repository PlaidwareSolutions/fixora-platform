# G-COM-002-13: a contradiction between two answers is never lost (plan)

**Status:** built on its branch, not merged.
**Register:** G-COM-002-13 (blocks live keys). **Follows:** ADR-0019 PC-4 and PC-9, OD-W6-25 option A (a person resolves every mismatch).
**Review tier:** HIGH (payments). Test money only. No deployed service composes a payment provider.

## 1. The gap in one example

A report says a contractor's $400 payout failed. Stripe's own answer to the same request then says it was made. Fixora compared the two once, in a step after the answer was saved. If the process stopped in between, or the database failed while the item was opened, nobody was told and staff could send a second $400. Holds, raises, charges and refunds had the same gap. When the report had already settled the call record, the contradicting answer was stored nowhere.

## 2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| D-1 | **What is kept** | The provider's own answer to each attempt of a money call, with whether it contradicts the record, in the transaction that completes the call | Only the conflict: a report applied by Commerce that did not settle the call record would still be missed (case (a)) |
| D-2 | **When it counts as dealt with** | A mark, `compared_at`, set once in the Commerce transaction that dealt with the answer, under the lock of its request | A mark after the item: a stop in between opens a second item |
| D-3 | **Where the mark is** | On the new table | On the call record: a claim locks the call record and then the request, the mark is written under the request's lock, and the two could wait for each other |
| D-4 | **Who finds what was missed** | `ReconcilePayments` (every five minutes), as its first step | A new job: one more thing to watch |
| D-5 | **A payout retry before anyone was told** | Refused when the saved answer contradicts; never delayed by one that agrees | Waiting for the sweep: a wait without an end when the sweep is down |

## 3. The four points of the approval

**1. Answers from before the migration.** The migration copies the recorded own answers of money calls and flags them `carried_over`. The sweep only marks such an answer, and tells nobody, when its request was closed at or after the answer was saved (both by the database's clock, never the server's), or when a conflict item about it was ever opened, closed ones included. Any other is compared as a new one would be. An old answer that contradicted a settled record was never stored, so it cannot be copied or found.

**2. How much the sweep reads.** At most ten pages of the sweep's batch for payments and ten for payouts, one transaction for each answer, on an index that holds only answers without a mark. A page starts after the last row of the one before, so a row that fails does not hide the next. It is counted (`answer_failed`), the run is `partial`, and the next run tries again. **An answer that still cannot be compared one hour after it was saved goes to a person** as a `PROVIDER_ANSWER_CONFLICT` item, once, and is marked. An answer nobody could compare is treated as a contradiction: nothing new is sent until the item is closed. The hour counts from the moment the answer was saved. For a new answer that is about twelve runs, so a short database problem tells nobody. An answer that is already older than an hour goes to a person after its first failure: one from before the migration, or one that waited while the worker was down. Two cases get no such item: a request that is still open, because the sweep of open requests hands it to a person; and a call that no request in Commerce asked for, because there is no payment to name. That one is a defect in Fixora, and the run stays `partial` until it is repaired.

**3. When the sweep does not run.** **No alert fires today.** The age of the job's last success is measured (`scheduler.last_success.age`), but its limit is not set (OD-DATA-007-01). Staff see the retry refused with `EARLIER_ANSWER_IN_CONFLICT` and no open item. The refusal lasts until the sweep has run and a person has closed the item. That errs on the side of not paying. A limit for this job is owed before live keys. Only a real contradiction waits; see D-5.

**4. The call and the sweep at the same moment.** Both take the lock of the request, then set the mark. The second finds the mark and does nothing: one item, one mark.

## 4. Acceptance mapped to tests

| Point | Test |
| --- | --- |
| A stop between finding and telling; a database error on the item; the record settled first or not; two sweeps at once; a closed item stays closed; no retry before anyone was told | `payouts.integration.test.ts` and `provider-webhook.integration.test.ts`, "G-COM-002-13", four cases each |
| The call and two sweeps at the same moment | the same two files, eight rounds each |
| Old answers: applied; conflicting and closed; conflicting and never told | the same two files |
| The sweep told a person, who closed the item, before the call's own step went on; the call's own step told a person, who closed it, and the sweep runs | the same two files |
| A run with answers it could not compare is `partial` | `commerce-worker.integration.test.ts` |
| An agreeing answer delays no retry; a row that cannot be compared stops nothing | `payouts.integration.test.ts` |
| An answer that cannot be compared for an hour: one item, and only then | `payouts.integration.test.ts` and `provider-webhook.integration.test.ts` |
| A server clock an hour behind: an ordinary old payout that failed later is no contradiction | `payouts.integration.test.ts` |
| Section 6 | `second-request.integration.test.ts`, with every kind; the payout of point 4 in `payouts.integration.test.ts`; point 5 also in `calls.integration.test.ts` |
| An ordinary payment: every answer is marked at once and the sweep adds nothing | `provider-webhook.integration.test.ts` |
| Kept with the completion or not at all; marked once; pages; the index; the guard; the copy in the migration | `calls.integration.test.ts` of the payments package |

"Conflicting and never told" is an answer whose request was closed before it was saved. The tests turn a kept answer back into a carried-over one; they do not run an old release.

**Broken by hand, 25 rules, all caught and restored.** Three were missed at first and got a test of their own: a mark that took any answer of the call, and, for a payment and for a payout, an answer compared again after the sweep had told a person and the item was closed. The page cursor was caught first only by a time limit; its test now fails at once. The rules: the answer not kept, or kept without its contradiction; a replay that hides it; the mark (five ways); the list (attempt, page, age); the sweep not run, not marking, stopping at a bad row, or reading one page; the four rules for old answers; the retry (four ways).

## 5. Limits

- The amount of a contradicting answer is not kept. The provider's reference is, and finds it there. Nothing in Fixora reads either; staff compare at the provider.
- Answers saved by the old release while the new one is rolled out are not kept, as before this change.
- **During a rollout a person could be told twice, in one narrow case.** A new instance saves an answer and stops before comparing it. An old instance then handles that request and tells a person, but it knows no mark. If the person closes the item before the new sweep runs, the sweep opens a second one. Nothing is sent and no money moves. It ends when the last old instance stops.
- **A later report keeps its own item.** When a report disagrees with what another report applied, and the call's own answer disagrees too, a person can get one item for each. They are two statements of the provider.
- A request that is still open, with an answer that agrees, is left to the sweep of open requests. More than ten pages of those would hide later answers until they are settled.
- Customer-record and onboarding calls move no money and are not kept here (G-COM-002-9, G-COM-002-11). *Since G-COM-002-28 a second, different record or account is kept in the same table.*

## 6. Together with a held second request (G-COM-002-14, pull request #803)

Built on #803, which merges first. Both changes act on the same answers, so:

1. **A saved contradiction holds the next request at once.** `requestInTheWay` returns `EARLIER_ANSWER_IN_CONFLICT` for it, also before anyone was told.
2. **One cause, one item.** The sweep of ended requests opens nothing while the call's own answer is saved and not compared. The comparison opens the item, when there is a contradiction.
3. **A report that says "declined", then the call's own "it was made", with the call record not settled by the report.** The comparison finds this for a hold, a raise, a refund and a charge, with a stop in between or not. The request had ended without being applied, so before this the answer was marked as compared and nobody was told.
4. **The answer is saved, the process stops, then a contradicting report arrives.** The report opens the item and marks the answer in the same transaction. After a person closes that item, the sweep opens none. A payout needs no such mark: it is stuck then, and its item cannot be closed (`PAYOUT_STUCK`, G-COM-005-9), so nothing can open a second time. A test holds that.
5. **A check counts from the moment the call answered.** The kept answer proves when that was, so its time ends the wait for the call's lease. An item closed within those two minutes is a person's check, and no second item follows.

A charge has its own rule for trying again: only the call's own decline, at its only attempt, allows it. A saved contradiction never does.

## 7. Migration and rollout

One new table, expand only. The number is settled at merge; the file has the next free number on this branch. **Order:** the migration first, then the services. A service of this release needs the table to complete a money call. **Way back:** the old release ignores the table.
