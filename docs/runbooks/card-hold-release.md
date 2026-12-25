# Card holds of ended jobs

**Owner:** platform with commerce (G-COM-004-1 step 3; ADR-0023). **Test money only.** No environment uses a payment provider yet (`PAYMENT_PROVIDER=unselected`), so nothing is freed anywhere today.

When a job ends before the card is charged, Fixora frees the whole hold by itself and charges nothing. The news of a cancelled work order starts it. A regular check in `fixora-worker`, every five minutes, sends it and finds every other ended job.

## Putting it live, in this order

An older worker that reads the news of a cancelled work order marks it finished without telling anyone. So:

1. The database change, `fixora-api` and `fixora-worker` of part 3a are live everywhere. Older ones cannot read the new payment states.
2. The `fixora-worker` of part 3b is live.
3. **Every older `fixora-worker` has stopped.**
4. The regular check has looked at every payment that holds money once. Read the log lines `commerce release-holds run` from the start of the worker: one with `examined` below 100 and `interrupted` false has reached the end.

It is complete in an environment only when each payment the check found is freed or with a person. After a roll back, do 2 to 4 again.

## The log line

| Count | Meaning |
| --- | --- |
| `job_ended`, `release_applied` | Jobs that ended, holds freed |
| `release_waiting` | Another domain could not be read, or a call is on its way. The next run tries again |
| `check_failed` | The job of a payment could not be read. After five counted failures over two hours a person gets an item |
| `provider_composed: false` | No payment provider: nothing was looked at |

## When a person gets an item

| Item | What to do |
| --- | --- |
| `HOLD_NOT_RELEASED` | Look at the job and at the payment at the provider. The work was completed first: charge as usual. A charge may have been made: settle that first. Nobody can tell how the job ended: ask the commerce lead |
| `PROVIDER_CALL_NOT_SENT` on a release | Nothing was sent yet. The check sends it as soon as it may |
| `PROVIDER_OUTCOME_UNKNOWN` | Never ask for the release again. Ask the provider on the payment page, then confirm what it shows |
| `PROVIDER_NOT_APPLIED` | The provider was not reached: "ask the provider" sends it again. If it refused, tell the commerce lead |
| `PROVIDER_DECLINED` | The provider says the hold was charged. Compare with the payment's charge |

A freed hold is final. For a new job the homeowner's card is asked again.
