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

**1. Answers from before the migration.** The migration copies the recorded own answers of money calls and flags them `carried_over`. The sweep only marks such an answer, and tells nobody, when its request was closed at or after the answer was saved, or when a conflict item about it was ever opened, closed ones included. Any other is compared as a new one would be. An old answer that contradicted a settled record was never stored, so it cannot be copied or found.

**2. How much the sweep reads.** At most ten pages of the sweep's batch for payments and ten for payouts, one transaction for each answer, on an index that holds only answers without a mark. A page starts after the last row of the one before, so a row that fails does not hide the next. It is counted (`answer_failed`), the run is `partial`, and the next run tries again.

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
| An ordinary payment: every answer is marked at once and the sweep adds nothing | `provider-webhook.integration.test.ts` |
| Kept with the completion or not at all; marked once; pages; the index; the guard; the copy in the migration | `calls.integration.test.ts` of the payments package |

"Conflicting and never told" is an answer whose request was closed before it was saved. The tests turn a kept answer back into a carried-over one; they do not run an old release.

**Broken by hand, 25 rules, all caught and restored.** Three were missed at first and got a test of their own: a mark that took any answer of the call, and, for a payment and for a payout, an answer compared again after the sweep had told a person and the item was closed. The page cursor was caught first only by a time limit; its test now fails at once. The rules: the answer not kept, or kept without its contradiction; a replay that hides it; the mark (five ways); the list (attempt, page, age); the sweep not run, not marking, stopping at a bad row, or reading one page; the four rules for old answers; the retry (four ways).

## 5. Limits

- The amount of a contradicting answer is not kept. The provider's reference is, and finds it there. Nothing in Fixora reads either; staff compare at the provider.
- Answers saved by the old release while the new one is rolled out are not kept, as before this change.
- A request that is still open, with an answer that agrees, is left to the sweep of open requests. More than ten pages of those would hide later answers until they are settled.
- Customer-record and onboarding calls move no money and are not kept here (G-COM-002-9, G-COM-002-11).
- This change does not hold back a second hold, raise or refund. That is G-COM-002-14 (pull request #803).

## 6. Border with pull request #803 (G-COM-002-14)

Whoever merges second adds, and tests with both changes together:

1. `requestInTheWay`, after the check for an open conflict: a saved answer with `conflict` that nobody compared returns `EARLIER_ANSWER_IN_CONFLICT`.
2. `handOverUnanswered`, before it opens an item: a request with an uncompared answer (`readUncomparedAnswer`) is skipped, because the step here opens the item. Without this, an answer younger than the sweep's margin could give two items for one cause.
3. The branch of #803 for a reported decline moves into `compareOnResolvedIntent`.

## 7. Migration and rollout

One new table, expand only. The number is settled at merge (0153 is set aside; the file has the next free number on this branch). **Order:** the migration first, then the services. A service of this release needs the table to complete a money call. **Way back:** the old release ignores the table.
