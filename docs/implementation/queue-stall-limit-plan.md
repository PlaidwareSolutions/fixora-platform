# A stall limit of its own for the event jobs - Plan and Implementation Record

**Scope:** `createEventJobWorker` (`platform/queues/src/event-worker.ts`), so `fixora-worker` (queues `core-jobs` and
`payments`) and `fixora-ai-worker` (queue `ai-media`). **Owner:** platform. **Review tier: HIGH** (it decides when work
stops). **Branch:** `fix/queue-stall-limit`. No route, migration, setting or dependency.

## 1. The rule

A job whose process ended while the job was in hand is delivered again **three times**. The fourth time it is set aside
without another run and recorded for a person. An ordinary failure, an error or a time-out, is not counted here and keeps
all its attempts (8 for events, 10 for media). Before, there was one number for both.

## 2. What counts

BullMQ (6.3.16) counts a **stall**: the lock of a job in hand is gone when a worker looks, which it does every 30 seconds.
The lock lasts twice the time limit of the job and is renewed while the process lives. The count belongs to the job and is
never set back. A stall also uses one ordinary attempt, as before.

| What happens | Counted | Shown by |
| --- | --- | --- |
| A slow job | **Never.** An attempt ends at its time limit, which is half the lock | `event-worker.integration.test.ts`; the media worker with a job of four fifths of its limit |
| A new version or a restart, and the host waits | **No.** The worker takes no new job and finishes the one in hand | the same file; the real `fixora-worker` with SIGTERM |
| A new version, and the host does not wait | **Once** for the job in hand, each time | the real `fixora-worker`, ended hard three times in a row with the same job in hand: the job is then done, no record |
| The process stands still longer than the lock | **At most once** | the real `fixora-worker` with SIGSTOP and SIGCONT |
| Redis is away for less than the lock, or restarts | **No** | `event-worker.integration.test.ts`; by hand, a real restart under the real worker |
| Redis is away for longer than the lock | **Once** for the job in hand, for the whole time it is away | the same; by hand, the same |
| Redis comes back without the job | **No.** The run in hand goes on and its result counts; if there is none, the sweep of `fixora-worker` sends the event again as a new job | `redispatch.integration.test.ts` |
| The process ends for another reason | **Once** for a job in hand | the real `fixora-worker`; section 5 |

`deploy/railway/*.json` names no time that the host waits after SIGTERM, so this plan counts every new version as an end
that does not wait.

## 3. Where a job goes that is set aside

It is not run at its next pickup and goes to `onExhausted` with the code **`EVENT_JOB_STALLED`**
(new; before, the record said `UNKNOWN`). That writes an open row in `platform.job_failures`. The open row also keeps the
redispatch sweep from sending the event again. Section 7 says how the record is made
certain.

| | `fixora-worker`, events | `fixora-ai-worker`, a photo or video | `fixora-ai-worker`, a submitted case | `payments` |
| --- | --- | --- | --- | --- |
| The record | One row for each consumer that has not applied the event: `event-consumer:<name>` | `ai-media:ValidateMedia`. The step is the first one, not a finding: the process that knew it is gone | `ai-media:RunOrchestrator` | One log line; no event is lost |
| What else happens | The other consumers are done | The asset is `FAILED`, and a person reviews the case without what the worker would have prepared | The case goes to a person for review | The next slot is a new job |
| Who sees it | `platform_admin`: `listJobFailures`, the list "Job failures" in Operations, the metric `jobs.failures.open` | the same | the same, and the reviewers' queue | the log |
| How it is delivered again | `requestEventRedelivery` for one consumer (`docs/runbooks/event-redelivery.md`) | **Not at all:** that command reaches the consumers of `fixora-worker` only | Not needed: a person decides the case | By itself |

**Deliver such an event again only when its cause is fixed.** The runbook says how to find the cause.

## 4. Why 3

- **Not higher:** the job has to be given up well before the host's own limit of new starts.
- **Not lower:** a healthy job may meet an end that is not its fault once for each new version, and several new versions in a
  day are normal here. A media job that is set aside by mistake cannot be delivered again, so the price is the customer's.
  With 3, four such events must meet the same job. For media the lock is 30 minutes, so the first and the fourth lie at least
  an hour and a half apart, each in the minutes in which that job runs.
- With fewer attempts than 3 the limit is the number of attempts, as before.

Time until the record: four locks. That is about 4 to 8 minutes for an event, and a little over two hours for media. Other jobs
go on meanwhile, because the process works between the ends.

## 5. Limits

- Jobs in hand at the same time can be counted too; each has its record.
- The count belongs to one job. A redelivery that a person asks for, and the next slot of a repeating job, start a new one.
- An end by the host for too much memory is counted like any other end, which is wanted.
- The count is exact for a job whose process ends: a worker takes a job and sets its lock in one step, and the job can be taken
  again only after the look that counts the end. Ends that have nothing to do with a job, such as a start that the process
  refuses itself, are not counted here.

## 6. Tests

- `platform/queues`: the number for each number of attempts; `EVENT_JOB_STALLED` for a stall and the real error otherwise; the table of
  section 2 against a real Redis behind a proxy; six ordinary failures stay six attempts.
- `apps/api/src/crashing-job.integration.test.ts` (the real `fixora-worker`) and
  `apps/ai-worker/src/media/crashing-job.integration.test.ts` (the real `fixora-ai-worker`, media on): a process of the built entry
  point, started again as the host does. A job ends it each time: four ends, the record, other jobs done
  before and after, the process still running; for the event also the redelivery.
- `createTestHostedProcess` plants the crash by a preload in the module as it is loaded, and shortens the 30 seconds between two looks. For
  the AI worker it also gives the check of the media tools at start 60 seconds, because the one second of the test settings is too
  short on a busy computer. The rest is the product.

## 7. The record is certain

**Branch:** `fix/set-aside-job-record`, on top of this one. **Review tier: HIGH.**

- **The record comes before the end of the job.** Our own worker applies the limit of three when it takes a job
  (`stalledCounter`), calls `onExhausted`, and lets the job end only when that has succeeded. This is the way a last failed
  attempt already goes: a record that cannot be written is tried again after the longest delay. If the process ends
  meanwhile, the job is delivered again, still is not run, and is recorded then. For a photo or video, and for a submitted case, the
  same step also ends the asset or sends the case to a person.
- BullMQ's own limit ends a job first and tells us afterwards. It is set two higher, and is only
  reached when recording is itself interrupted. It is no higher, because recording can be what ends the process. The sweep
  then writes the record. In this case the worker has not ended the asset or the case: a person looks at it.
- **The sweep as the second net** (`apps/worker/src/redispatch.ts`, each minute). A job that ended as failed in Redis, is still
  owed and has no open record is recorded by the sweep one minute after its end: one row for each consumer or AI delivery that is
  owed, under the key its own worker uses, so two sweeps or a late worker change the same row. The code is `EVENT_JOB_STALLED`
  for a job past the limit and `UNKNOWN` for any other. The sweep sends nothing and does not end an asset or a case:
  that belongs to the AI worker, so a person who finds such a record looks at the case.
- Jobs of the `payments` queue carry no event; the next slot does their work.
- Repeating is safe: the row is one per job type and event, and the commands of Diagnosis & AI answer a repeat with the same
  result.

Tests: `event-worker.processor.test.ts` (the limit, a record that fails at first), `redispatch.test.ts` and
`redispatch.integration.test.ts` (the sweep; two at once; a late writer), and both `crashing-job.integration.test.ts` (the real
workers, ended while the record is being written; in the one of `apps/api` also ended by the recording itself, each time).
