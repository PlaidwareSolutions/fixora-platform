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
| `provider_composed: false` | No payment provider: nothing was looked at |

## When a person gets an item

| Item | What to do |
| --- | --- |
| `HOLD_NOT_RELEASED` | Look at the job and at the payment at the provider. The job was cancelled after work was started, or nobody can tell: the hold stays on the card until its bank drops it, and Fixora can neither charge a part of it nor free it by a button. Do not charge or free it at the provider yourself; ask the commerce lead what the company is owed. The work was completed first: the payment page shows the hold again, so charge as usual, then close the item. **The item cannot be closed while the hold is on the card**, only once the payment moved or the hold is older than seven days; the hold is then presumed to have expired, Fixora did not free it. If the page still says that the hold is being freed, a release was tried before: tell the commerce lead, because Fixora cannot charge that payment. A charge may have been made: settle that first. Nobody can tell how the job ended: ask the commerce lead |
| `PROVIDER_CALL_NOT_SENT` on a release | Nothing was sent yet. The check sends it as soon as it may |
| `PROVIDER_OUTCOME_UNKNOWN` | Never ask for the release again. Ask the provider on the payment page, then confirm what it shows |
| `PROVIDER_NOT_APPLIED` | The provider was not reached: "ask the provider" sends it again. If it refused, the money is still on the card: cancel the hold at the provider, or wait until it lapses. Then press "Check with the provider", and once that shows the hold as gone, confirm it; that closes the item. When the provider reports by itself that the hold is gone, Fixora records it; then close the item. Never confirm when the provider shows the hold as charged: tell the commerce lead |
| `PROVIDER_DECLINED` | The provider says the hold was charged. Compare with the payment's charge |

A freed hold is final. For a new job the homeowner's card is asked again.
