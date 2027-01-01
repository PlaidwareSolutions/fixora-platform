# Card holds of ended jobs

**Owner:** platform with commerce (G-COM-004-1 step 3; ADR-0023). **Test money only.** No environment uses a payment provider yet (`PAYMENT_PROVIDER=unselected`), so nothing is freed anywhere today.

When a job ends before any work was started, Fixora frees the whole hold by itself and charges nothing. When work was started, or nobody can tell, the hold stays and a person gets an item (founder direction 3 of 2026-12-28). The news of a cancelled work order starts it. A regular check in `fixora-worker`, every five minutes, sends it and finds every other ended job.

## Putting it live, in this order

An older worker that reads the news of a cancelled work order marks it finished without telling anyone. So:

1. The database change, `fixora-api` and `fixora-worker` of part 3a are live everywhere. Older ones cannot read the new payment states.
2. The `fixora-worker` of part 3b is live.
3. **Every older `fixora-worker` has stopped.**
4. The regular check has looked at every payment that holds money once. Read the log lines `commerce release-holds run` from the start of the worker: one with `examined` below 100 and `interrupted` false has reached the end.

It is complete in an environment only when each payment the check found is freed or with a person. After a roll back of part 3b, do 2 to 4 again.

**Never roll `fixora-api` or `fixora-worker` back below part 3a once a release was asked for.** Older code does not know the states `VOID_PENDING` and `VOIDED`: it publishes them as they are, and the homeowner and staff pages cannot read such a payment. Roll back part 3b only, or fix forward. To see whether one was asked for, look for a payment in either state in the database.

## The log line

| Count | Meaning |
| --- | --- |
| `job_ended`, `release_applied` | Jobs that ended, holds freed |
| `release_waiting` | Another domain could not be read, or a call is on its way. The next run tries again |
| `check_failed` | The job of a payment could not be read. After five counted failures over two hours a person gets an item. One worker counts for itself and starts again at a restart, so watch this count when workers restart often |
| `item_charged_job_ended`, `charged_job_ended` | Charges of jobs that ended before their work was completed: items opened, jobs seen in this run |
| `charged_job_completion_overdue` | Charges of completed work whose completion has not reached Commerce after three days; each has the same item |
| `charged_check_failed` | The same as `check_failed`, for a charge |
| `provider_composed: false` | No payment provider: nothing was looked at |

## When a person gets an item

| Item | What to do |
| --- | --- |
| `HOLD_NOT_RELEASED` | Look at the job and at the payment at the provider. The job was cancelled after work was started, or nobody can tell: the hold stays until staff decide on the payment page, once. **Nothing is owed:** use "Charge nothing and free the whole hold" and write why. **Work or materials are owed:** one person proposes an amount with a photo, a part or a visit that shows it, and another person confirms it. Never more than the hold or the approved price. An open problem report about the job stops it. Do not charge or free the hold at the provider yourself. The work was completed first: the payment page shows the hold again, so charge as usual, then close the item. **The item stays until the case is decided**: until the work was charged or the hold was freed, also after the hold has run out. If the page still says that the hold is being freed, a release was tried before: press "Check with the provider". When the release certainly did nothing, the payment stands as held again. A charge may have been made: settle that first. Nobody can tell how the job ended: ask the commerce lead |
| `CHARGED_JOB_ENDED` | The card was charged, and the job was taken back or cancelled before its work was completed. Look at the job. **No work was done:** refund the whole charge on the payment page, in two refunds: a part first, then the rest. Then close the item. **The work was completed after all:** do not refund because of this item. Once its completion is on record the item can be closed, and the payout goes the usual way. Is the work order completed and the item still there after a day, the news of the completion did not arrive: have it delivered again (`docs/runbooks/event-redelivery.md`). The check opens this item too when a completed job has no completion on record after three days. **Work was started and not completed:** what the company is paid is not decided. Refund what the homeowner should have back, leave the item open and tell the commerce lead. **After a dispute:** when the bank gave back only a part, the payment stays disputed, the rest cannot be refunded on the page and the item stays open: tell the commerce lead. When a part was refunded before a dispute was lost, that dispute counts only once somebody checked it at the provider on the payment page. Never pay the company outside Fixora |
| `PROVIDER_CALL_NOT_SENT` on a release | Nothing was sent yet. The check sends it as soon as it may |
| `PROVIDER_OUTCOME_UNKNOWN` | Never ask for the release again. Ask the provider on the payment page, then confirm what it shows |
| A release that the provider answered with "pending", with no report since | Ask the provider about it on the payment page. When the hold is shown as gone, confirm it. Still held: the release may still come, so ask again later |
| `PROVIDER_NOT_APPLIED` | The provider was not reached: "ask the provider" sends it again. If it refused, the money is still on the card: cancel the hold at the provider, or wait until it lapses. Then press "Check with the provider", and once that shows the hold as gone, confirm it; that closes the item. When the provider reports by itself that the hold is gone, Fixora records it; then close the item. When the provider shows the hold as charged, confirming records that charge without a Fixora fee; then refund it if it should not have been made |
| `PROVIDER_DECLINED` | The provider says the hold was charged. Press "Check with the provider", compare, and confirm: the charge is recorded and can be refunded. Another amount than the hold is refused: tell the commerce lead |
| `PROVIDER_ANSWER_CONFLICT` on an ended payment | A report says that its hold was charged, so no new card is taken for the job. One person checks with the provider. When the hold is shown as gone, another person confirms that check. Never possible when the charge was disputed |

A freed hold is final. For a new job the homeowner's card is asked again.
