# Worker queue backlog

**Owner:** platform (FIX-PROD-006). **Record:** `docs/implementation/FIX-PROD-006-plan.md`.
**Applies to:** every environment. **Last drilled:** never (FIX-PROD-004). **Escalation:** the
platform on-call role; person not named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

## Symptom

Things that should follow an action arrive late or not at all: a confirmation, a status change made
by a consumer, a diagnosis result. The API answers normally.

## How the work flows

A business command writes its event to `platform.outbox_events` in the same transaction. The
`fixora-worker` dispatcher publishes it as an `event.dispatch` job to one of four BullMQ queues,
`core-jobs`, `ai-media`, `notifications`, `payments` (prefix `fixora:<environment>:queue`). A
publish that keeps failing is **parked** after `OUTBOX_DISPATCH_MAX_ATTEMPTS`; a consumer that keeps
failing writes the job to `platform.job_failures` after `EVENT_CONSUMER_MAX_ATTEMPTS`. A job that ends the
process each time is written there after four ends, with the code `EVENT_JOB_STALLED` (`event-redelivery.md`). The two
diagnosis events (a case submitted, media uploaded) get a job on `core-jobs`, for the case timeline,
and one on `ai-media`, for the AI worker, which waits there while processing is off. A job that Redis
lost is sent again within about a minute, on the queue that lost it.

## Detection

| Signal | Meaning |
| --- | --- |
| `outbox.backlog.pending`, `outbox.backlog.oldest_age` (ms) | events not yet published, and how old the oldest is |
| `outbox.backlog.parked`; log `outbox dispatch parked after the maximum attempts` | publishes given up |
| `queue.jobs{queue,state}` | jobs waiting, active, delayed per queue |
| `jobs.failures.open`; `events.consumer.failures`, `events.consumer.lag` | consumers failing or behind |
| Job failures record `commerce-check-...` | not one job but a payment check that keeps failing: `payment-provider-outage.md`. It closes by itself |
| `event past the redelivery cutoff recorded for an operator check` | an event too old to redeliver |
| `fixora-worker loop stopped; the other keeps running until the signal`; `/health/live` 503 | one worker loop died |
| Alert | **none yet** (OD-W11-22 names outbox backlog and age and dead-lettered jobs; no threshold is set) |

## First five minutes

1. Which stage is stuck? Pending growing with nothing parked: the dispatcher or Redis
   (`redis-unavailable.md`). Queue `waiting` growing: consumers. `job_failures` growing: one consumer
   failing on the same events.
2. Check `fixora-worker` is running and its `/health/live` is 200; a stopped loop needs a restart of
   that service.
3. Check the database (`postgresql-unavailable.md`): every consumer writes through it.
4. Note the UTC start time and the queue names involved.

## Steps

1. **A loop stopped:** restart `fixora-worker` in Railway. Its migration gate runs first; work
   resumes from the outbox and the queues. It is a live write, recorded with its commit and UTC time. On
   Production: **[owner]**.
2. **One consumer fails on every event:** read the failure rows (`listJobFailures`, staff script on
   Development and Staging) and the logs for the error code; the fix is a code change through the
   usual review and release. Do not delete the failure rows. Once the cause is fixed, an event that
   used up its attempts is delivered again to that one consumer with `requestEventRedelivery`
   (`event-redelivery.md`).
3. **Parked outbox rows:** these events never reached the queue, so usually no consumer has seen them,
   and `requestEventRedelivery` refuses them (`EVENT_REDELIVERY_NOT_PUBLISHED`). Once the cause is
   fixed (Redis answers, the worker runs), start each one again with `restartParkedEvent`
   (`event-redelivery.md`, "Starting a parked event again"). One older than 30 days is refused:
   **[owner]** decides whether the affected records are repaired through their owning domain's commands.
4. **The worker is simply behind** (load, a large batch): let it drain. Scaling is **[owner]**
   (spend); worker concurrency is code.
5. **`ai-media` waiting by design:** diagnosis processing is off in that environment
   (`DIAGNOSIS_PROCESSING`); see `ai-provider-outage.md`.

## Verification

`outbox.backlog.pending` and `oldest_age` fall; `queue.jobs` waiting falls; no new `job_failures`
rows for the cause.

## Customers

Late follow-ups only. **[owner]** decides whether customers are told.
