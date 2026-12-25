# G-PROD-005-1: Finished Queue Jobs Leave Redis Within 30 Days

**Decision:** `docs/01-business/founder-decisions/owner-decision-2026-12-24-finished-jobs-30-days.md` (a part-owner, their own answer). **Raised by:** the FIX-PROD-005 drill.

## 1. The gap

A finished job holds its whole event, the account id included. BullMQ removes old finished jobs only when another job of the same queue finishes. The settings refuse more than 30 days, but on a queue with no traffic, or with no worker, an old job stayed for good.

## 2. What is built

| Part | What it does |
|---|---|
| `createFinishedJobCleaner` (`platform/queues`) | Removes completed and failed jobs older than a given age from all four queues, in batches of 1,000. Never touches waiting, delayed or active jobs |
| `finished-job-cleanup` (`apps/worker`) | Runs it at worker start and every hour, for jobs that ended more than 29 days ago, at most 60 seconds a run |

- **Why 29 days.** The limit is 30. The day between covers runs that fail and a worker that is down for less than a day.
- **Every queue.** `fixora-worker` cleans `ai-media` too: it shares the Redis and the prefix, and the AI worker has no scheduler. The jobs of `payments` hold no event; they are cleaned all the same.
- **No new variable, migration, table or permission.** The shorter retention of the deployments (one day) still applies where there is traffic.

## 3. What stays true

- **Work that was done is not sent again.** The redispatch sweep goes by consumer markers and open failure records in PostgreSQL. An event that was applied, or that has an open failure record, is not sent again. An event with neither is sent again, so it is not lost. The test removes a finished job that one consumer applied and another failed: two sweeps send nothing.
- **Failure records stay.** `platform.job_failures` is not Redis and is not touched.
- **An operator's redelivery** reads the stored event in PostgreSQL, not the job.

## 4. Limits

- A job that has not ended (waiting, delayed or running) has no limit.
- The 30 days count from the end of the job, not from the event.
- An `ai-media` job that failed while its failure record could not be written has no row in PostgreSQL, and the redispatch sweep does not know that consumer. Its finished job is then the only trace, and it goes with the clean-up. With traffic on the queue it already goes after one day.
- While the worker or Redis is down nothing is removed. After more than a day of that, an old job can outlast the limit until the first run after the return.
- Redis backups are not part of this: Redis is never restored from one (`docs/runbooks/postgresql-restore.md`).

## 5. Proof

| Claim | Test |
|---|---|
| Quiet queues: jobs of 30 days go from all four, both states, and no key or value of the run still holds the account id | `platform/queues/src/finished-jobs.integration.test.ts` |
| The gap was real: a running worker with a one-minute retention leaves a 31-day-old job | the same |
| Jobs of 28 days, and unfinished jobs of any age, stay | the same |
| The started worker does it on a queue it has no consumer for | `apps/worker/src/bootstrap.integration.test.ts` |
| No resend; the failure record stays open | `apps/worker/src/redispatch.integration.test.ts` |
| The privacy drill finds the account id in the queue after an erasure, and not after the clean-up | `apps/worker/src/privacy-drill.integration.test.ts` |
| Batches, stop, a failed command, Redis away, Redis silent | `finished-jobs.test.ts` in both packages |
