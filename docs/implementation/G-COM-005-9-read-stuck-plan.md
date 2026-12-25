# G-COM-005-9: a stuck payout whose answers disagree, or that stays unclear (plan)

**Requirement:** FIX-COM-005, box 4 (stays IN PROGRESS). **Tier:** HIGH (payments, a migration). Test money only.
**Status:** way 1 built on this branch. Way 2 and "check again" are planned below and not built.
**Decided by:** the lead approved this plan on 2026-12-24. The answers in section 5 are recommended options taken under the part-owner's standing instruction of 2026-12-24, not separate answers from them; looked at again before live keys.

## 1. Example

Staff release a $400 payout. Stripe takes it, and its report then states $390. Fixora cannot apply that report, so the payout stays "being sent", and until now nobody could move it. With way 1 a person asks Stripe again, sees that the payout was paid with $400, and confirms it.

## 2. Way 1: read Stripe again, then confirm

`ReconcilePayout` (`READ`, then `CONFIRM`) also serves a stuck payout, with the same people, reason and sign-in as before. It sends nothing.

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| W-1 | **What is asked** | Every payout reference Fixora holds for the request: the one in the call's record, those its own answers named, and those of every report. A report without the request id counts when it is about one of them | The call's reference only: the contradiction may be about another payout |
| W-2 | **What counts** | `PAID`: exactly one is paid, with the asked amount, and every other one failed. `FAILED`: every one failed. Everything else is `NOTHING` and moves nothing, a read that Stripe did not answer included | Letting a person choose between two answers |
| W-3 | **What a confirmation rests on** | The read keeps which references it asked about, how many reports were known and which payout it found. If a reference or a report was added since, the confirmation is refused (`REPORT_SINCE_READ`) and the person reads again | Comparing times: the report's time is the server's, the read's is the database's |
| W-4 | **The items** | The confirmation closes every open item of that request, under the person | Leaving them: an open conflict would hold the retry although it was answered |
| W-5 | **Who may send again after `FAILED`** | Not the person who confirmed it (`SECOND_PERSON_NEEDED`). It applies only when an earlier request ended without moving the payout; other retries are unchanged | Relying on the later guard: on `main` one person could confirm and send again |
| W-6 | **A report after a confirmed failure** | If it does not say "failed", the failure no longer counts, also after its item is closed: the payout may have been paid, so it is not sent again (`EARLIER_ANSWER_IN_CONFLICT`) | Letting a closed item free the retry: it could pay twice |
| W-8 | **A read that ends after a confirmed failure** | "Failed", "not found" and no answer change nothing. One that shows a payout pending or paid ends the failure for good, holds the retry and opens one item | Judging by the latest read: a late "not found" hid the confirmed failure, and a paid report then held nothing |
| W-9 | **The age of a finding** | It has no limit: it can be confirmed days later, as long as no report or reference was added. If the payout has changed since, only the provider's next report shows it | An expiry time: a business number nobody set |
| W-7 | **The request's record** | Its resolution stays `RECONCILIATION`: it is written once. A later report is compared with the payout, as for an applied request | Rewriting how it ended |

**Not readable** (as before: `RESOLVED`): no reference is held; the operation id belongs to another request; the call's own answer is not in its record, because it was lost or contradicted a record that a report had already settled; or the call was sent more than once and one of those sends was never answered, so it may have made a payout nobody named.

**The own answer nobody compared (G-COM-002-13).** When the process stopped after the call's own answer was saved, the confirmation also marks that answer as compared, in the same transaction. Without this, a retry after the confirmed failure was held, and the sweep opened a second item about something the person had just decided. An answer that contradicts the call record is never marked here: the sweep still tells a person.

**Migration:** five nullable columns on `platform.payment_payout_reads`, no row changed. Numbered 0155 here; the final number is given at the merge. The database refuses a payout reference with a space or an "@", so no sentence and no e-mail address can be stored there; a later provider that uses "@" in its references needs a migration first, or a read of its payouts cannot be stored. **Order:** the migration first, then the services. The old release ignores the columns. **Way back:** the old release shows such a payout as stuck again; what was confirmed stays.

## 3. Joined with `StartPayoutAgain` (pull request #811) and the payout-retry guard (#837)

**The stored fact is `payoutFailureConfirmed(runtime, tx, release)` in `domains/commerce/src/application/commands/payout-stuck.ts`.** It is true when the release request ended as `RECONCILIATION`, a row in `platform.payment_payout_reads` has `finding = 'FAILED'` with `asked_references` set, no read that started later showed one of those payouts pending or paid, no answer of the call names a payout the read did not ask about, none of its reconciliation items is open, and no report recorded since that read says anything but "failed". `payoutFailureInDoubt` is its opposite for such a read; `earlierAnswerInConflict` asks it, so the retry, the send and the claim all refuse.

**Joined with both here.** While the fact is true:

1. `earlierPayoutInTheWay` (every new request) counts the request as settled, and its reports and answers as dealt with. A report that fits none of the earlier requests still refuses.
2. The stricter rule of #811, `earlierRequestsRefuse`, counts it as settled too, whatever its call record says. The retry, "start again" and "send again" all ask it.
3. "Send again" (`RepeatPayoutRelease`) is stricter by its own rule: after any provider report about the payout it is refused (`PROVIDER_REPORTED`), also when that failure was confirmed. That is safe, but the new request then waits for a person.

4. Whoever confirmed the failure does not send the payout again in any of these ways (`SECOND_PERSON_NEEDED`): not as the person who asks, nor as the one who sends it again. Closing an item by starting a payout again is not such a confirmation.

A later report that says something else opens a `PROVIDER_ANSWER_CONFLICT` item and makes the fact false for good, also once that item is closed.

## 4. Way 2 (not built): Stripe confirmed that nothing went out

For a request whose answer was lost, or that was not taken, 24 hours after its first claim (database clock).

1. One person records Stripe's written reply for that exact request. This ends the old request under its lock.
2. Another person starts the payout again (`StartPayoutAgain`), under a new request id, with every release check run again.

**Refused:** before the 24 hours; when any report or payout reference exists for any request of the payout; when a fresh lookup finds a payout, **or fails**: a lookup that errors is "not shown", never "nothing there"; when the same person does both. A lookup that finds nothing is not a confirmation. The conditions are asked at the press, before the send and in the claim. A repeat under the old id (question A) must refuse once a confirmation is recorded.

It waits for question A (#814), #811, the payout-retry guard and G-COM-002-13.

## 5. Answers that bind way 2

Recommended options taken under the part-owner's standing instruction of 2026-12-24, not separate answers from them. Test money only, looked at again before live keys.

1. **"Never went out"**, as the decision record says. A payout that was made and then failed is the ordinary retry.
2. **A lost answer** is not sent again without Stripe's confirmation. With it, after 24 hours, it may be. This is the lead's reading of the record.
3. **A confirmation** is Stripe's written reply for that exact request: the case number, the date, and that the request can no longer act. One person records it and a different one starts the payout again. Neither is the payer or a member of the company being paid. The free text passes the existing refusal of card numbers and does not ask for names.

## 6. "Check again" (not built): a payout never set up because the captured amount differs

One staff member asks Fixora to read the capture once more. The payout is set up only when Stripe's amount equals Fixora's; nobody types an amount, and a person still releases it. While the amounts differ, the item cannot be closed. Built on #794.

## 7. Endings that stay open

**These keep box 4 of FIX-COM-005 open.** Registered in G-COM-005-9; each stays blocked with a person:

- Stripe paid another amount than Fixora asked for;
- two payouts of one request are both paid;
- a payout that a report names cannot be found at Stripe.

Also without a command: after a confirmed failure, a late "created" report holds the retry too, although it need not mean "paid". That is safe, but a person cannot lift it yet.

## 8. Acceptance mapped to tests

- `payouts.integration.test.ts`, "G-COM-005-9: a person asks about a stuck payout whose answers disagree": paid and failed, with the reports that follow; ten combinations of two references; a report since the read; every request that cannot be read; who may ask and confirm; an unconfirmed finding does not count; a paid report after a confirmed failure holds the retry, also with its item closed; two people, or a person and a report, at once. From the review of #823: a paid report without the request id, before and after the confirmation; a second read that ends after the confirmation, with five answers; a call sent twice; a late answer that names another payout; a retry after two payouts were confirmed failed, sent once. From the join with #811 and #814: after a confirmed failure the retry is too busy and is sent again, or is refused and started again twice by the same person; each time not by the person who confirmed, and not after a report.
- `calls.integration.test.ts` (payments): the read, what is kept, and what the table refuses.

**Broken by hand:** 20 rules, one at a time; at least one test failed for each. A first round of 17 missed four (the call's own reference, a confirmed "paid", closing every item, a report about a replaced request); tests were added for them. After the review nine more: the first round missed two (the guard's own use of the confirmation, and a report about a payout only a late answer named); both have a test now. Joined with #811, five more: the stricter rule without the confirmation, and with it for any request; the shared rule for any request; the person who confirmed; the person who sends it again. At least one test failed for each.

**What tests cannot show:** nothing was run against Stripe. That a payout read by its reference shows its present state is Stripe's documentation.
