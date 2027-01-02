# G-COM-002-31: staff are told when a payment check keeps failing (plan)

**Register:** G-COM-002-31, with G-COM-002-5 and G-COM-002-13. **Requirement:** FIX-COM-002 and FIX-COM-004 follow-up; no requirement changes its state. **Review tier:** HIGH. Test money only; no environment composes a payment provider.

## 1. The gap in one example

Ali is owed $87. Every five minutes Fixora checks his payout. One night the whole check breaks. Fixora writes a line to a log and tries again, for ever. No staff member hears of it, so nobody mends it and Ali waits.

## 2. What existed on `main` (`574e816b4`)

| What keeps failing | Told to staff before | Where |
| --- | --- | --- |
| The check of one payout | Yes, after five counted failures, but the count was lost at every restart | `payout-evaluation.ts` (#818) |
| One request, saved answer or provider report | Yes, one item each | `sweep.ts`, `payout-sweep.ts`, `saved-answers.ts`, `provider-sweep.ts` |
| An item that cannot be written | **No**, a count in a log | the same files |
| The whole payment check, or the whole provider check | **No**, a log line | `commerce-worker.ts` |
| Every question to the provider | **No**, a count; a card fee that stays unreadable gets an item after a day | `provider-sweep.ts`, `payout-creation.ts` |

G-COM-002-20 part 3 is another matter: a report that names no request at all.

## 3. Decisions

- **C-1. Three checks (four since 2026-12-30, five since 2026-12-31), one record each, on the existing "Job failures" list** of the Operations app (`platform.job_failures`). A reconciliation item does not fit: it is about one payment.

  | Job type staff see | It means |
  | --- | --- |
  | `commerce-check-payment-requests` | The check of open requests, saved answers and payouts broke, ran out of time, or found something it could neither do nor hand to a person |
  | `commerce-check-provider-reports` | The same for the provider's reports and the payouts to set up, or the queue did not take the job |
  | `commerce-check-payout-lists` (since 2026-12-30, FIX-COM-005 box 4) | No whole list of a company's payouts was read for three days (`PAYOUTS_NOT_COMPARED`) |
  | `commerce-check-card-holds` (since 2026-12-31, G-COM-006-1) | A card hold that stands was not shown by the provider for two days (`CARD_HOLDS_NOT_SHOWN`) |
  | `commerce-check-provider-answers` | The provider answered no question at all (`PROVIDER_NOT_ANSWERING`), or refused every one (`PROVIDER_REFUSED`): a wrong key, or one payment it refuses |

- **C-2. Five counted failures in a row, 30 minutes apart, so two hours at the earliest.** These are `disputeAttempts` and `disputeAttemptSpacingMs`, which already decide it for one dispute and one payout. No new number. Recommended option, taken under the part-owner's standing instruction. It is not one of the alert limits OD-W11-22 leaves open, and it sends no message to anybody.
- **C-3. The count is in the database** (`commerce.check_failures`, migration `0162`, provisional number). A restart loses nothing and replicas share it. The count of one payout's check moves there too.
- **C-4. A fault a person already has does not count.** One request or report with its item is not a broken check. A card charge the provider refuses to show counts until it has its own item, after a day; from then on its refusal says nothing. Silence of the provider counts always: it is not about that charge.
- **C-5. The first run that works closes the record.** A run that the worker's stop cut short, or that had nothing to ask the provider, counts neither way. A run ended by its own time bound counts as a failure (`CHECK_OUT_OF_TIME`): when that happens every time, the rest of its work is never reached. The payout half looks at 100 payouts per run, so it counts as working only at the end of a walk over all of them in which every failure reached a person. The queue taking the job again does not close it: the check has to run.
- **C-6. It counts and tells, nothing else.** It sends nothing, asks the provider nothing and changes no payment, payout or request. A count that cannot be written never fails the run it is about, and never stops the evaluation of a payout: the evaluation is committed first, the count is set back after it, on its own.

## 4. What stays open

- **A worker that does not run at all tells nobody.** Nothing is left to count. The age of the last success is measured; its limit is not set (OD-DATA-007-01). The same holds when the database is away: then nothing can be written.
- **A payment check that hangs tells nobody.** The scheduler gives a job no timeout, so a run that waits for ever on the database never ends and is never counted. It stands beside line Z-54 of the readiness checklist. The provider job is covered: its queue ends it after 3 minutes, and that counts.
- **A count that could not be set back** stays until the next good look, so a person may hear of that payout too early. A log line and the count `evaluation_count_not_cleared` say so.
- **A fault of Fixora's own while it reads one unknown call or sets up one payout** (`read_failed`, `failed`) counts for no check. The charge without a payout reaches a person after a day.
- **A large backlog closes a record later:** with more than 100 waiting payouts it closes when all of them were looked at, not at the first good run. A restart in the middle starts that walk again, so a worker that restarts often closes the record later still (L-3).
- **One line has no test of its own** (L-2; older than this change): that a run the worker's stop cut short does not end the walk, in `payout-evaluation.ts`. The worker does not call such a run a good one either way.
- **A check that works now and then** (one run in six) starts the count again each time.
- **The provider's silence is seen only when a check asks it something.** A failed card, charge or `READ` is not counted. When nothing is left to ask, or only a refused charge that a person has, an open record stays until the next answer. The same holds while the provider answers but cannot name its fee yet for a charge older than a day (second review, L-1): that answer counts as nothing, so the record can stand although the provider works again. Staff cannot close it. It errs to the safe side; to correct it, such an answer must count as one.
- **The record shows as "First failed" the moment staff were told,** not the first failure at least two hours earlier. The runbook says so to staff; the page does not.
- **The list is read by staff; no e-mail or call goes out** (OD-W11-22).

## 5. Tests

`check-alerts.test.ts` (what counts), `commerce-worker.integration.test.ts` "G-COM-002-31" (a restart before every run, one record, closing, spacing, the queue, the provider), `payouts.integration.test.ts` (the count survives a restart; a count that cannot be written stops no payout; a whole walk), `records-repository.integration.test.ts` (two replicas, a clock that ran ahead), `payout-creation.integration.test.ts` and `provider-sweep.integration.test.ts` (a refusal is not silence), and `dispute-facts.integration.test.ts`. The rules broken by hand are listed in the pull request.
