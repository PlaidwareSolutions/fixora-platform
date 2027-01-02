# Redelivering one event to one consumer, and starting a parked event again

**Owner:** platform (outbox and worker; G-PLAT-EVT-REDELIVER-1). **Implementation record:** `docs/implementation/G-PLAT-EVT-REDELIVER-1-plan.md`. **Register:** `docs/execution/wave-8/founder-decisions-needed.md`, G-PLAT-EVT-REDELIVER-1.

## When to use it

A published event that one consumer did not apply is never delivered to it again by the redispatch sweep once that consumer has an open failure record (it exhausted its retries, or the worker did not read the event's version), or once the row passed the sweep's cutoff (`event-redispatch`, `EVENT_REDISPATCH_EXPIRED`). This command delivers the stored event again to **one named consumer only**, under `consumeOnce`, so an event that consumer already applied stays applied. The other consumers of the event are not called.

Use it after the cause is fixed (the database is back, the worker that reads the version is deployed). Do not edit any table by hand.

**`last_error_code` `EVENT_JOB_STALLED`: the worker lost this event four times while it was being processed.** Its process ended, was paused for long, or could not reach Redis for long. Often the event itself is the cause. It can also be a healthy event that was processed at the same time, so look for other records with the same code and time. Find the line `fixora-worker ended by ...` in the log of that time first, and deploy the fix. No such line: look at the host for an end by memory or a new version, and at Redis for that time. Ask for the redelivery only after that. A record whose `job_type` begins with `ai-media:` cannot be delivered again with this command; the photo or video is marked failed, and the case goes to a reviewer as it is. When the worker's log of that time holds `a job that had ended without its record was recorded`, the sweep wrote the record and not the AI worker: open the case and see whether it still waits.

## Who and what you need

- **Who:** a staff member holding `event.redeliver` (`platform_admin` only), signed in with two factor kinds within the last 15 minutes (a staff power action). Reading the outcome needs `job-failure.read` (`platform_admin` only).
- **The event id and the consumer name.** Both are in the consumer's failure record: `listJobFailures` (`GET /api/v1/manage/job-failures?status=open`) shows `job_type` `event-consumer:<consumer>` and `job_id` the event id. The consumer name is the `job_type` without `event-consumer:` (for example `commerce.claim-closed`). For an expired row the record is `job_type` `event-redispatch` with the event id; name each consumer that still needs it, one request each.
- **An event the worker did not know at all.** A worker whose build lacks the event's contract, or that version of it, refuses the event before it looks at any consumer. The record is `job_type` `event-router`, `last_error_code` `EVENT_CONTRACT_VIOLATION`, `job_id` the event id. It names no consumer, so the search for `event-consumer:<consumer>` finds nothing. Use step 1b below, and ask once for each consumer that reads the event.
- **A reason** for the audit row (at most 500 characters, no personal data: it is kept in the audit row and, by the staff script, as an unsalted hash).

## Steps

1. Find the record and note the event id and the consumer:

   ```sh
   node scripts/staff/staff-call.mjs call listJobFailures --environment <env> \
     --query status=open --query job_type=event-consumer:<consumer>
   ```

   **1b.** When the running worker did not know the event or its version (for example a new publisher went live before the new worker):

   ```sh
   node scripts/staff/staff-call.mjs call listJobFailures --environment <env> \
     --query status=open --query job_type=event-router
   ```

   Deploy a worker that knows the event first. **This record stays open after a successful redelivery**, because a delivery resolves only the consumer's own record, and no command closes it (G-PLAT-EVT-ROUTER-1). Go by the status of the redelivery, not by this record. A job that is not a real event, or that has no stored event, leaves the same kind of record: its redelivery is answered `EVENT_REDELIVERY_EVENT_NOT_FOUND`, and nothing needs repair.

2. Ask for the redelivery (answered **202** with the request, status `REQUESTED`):

   ```sh
   node scripts/staff/staff-call.mjs call requestEventRedelivery --environment <env> \
     --body '{"event_id": "<event_id>", "consumer": "<consumer>", "reason": "<why>"}'
   ```

   Keep the `redelivery_id`. If no answer came, repeat with the same `--idempotency-key` from the audit file: the API replays the first answer.

3. Within about 15 seconds (longer when the consumer job timeout is long: the job runs every max(15 s, twice that timeout + 5 s)) the worker's `event-redelivery` job runs it. Read the outcome:

   ```sh
   node scripts/staff/staff-call.mjs call getEventRedelivery --environment <env> \
     --param redeliveryId=<redelivery_id>
   ```

## Refusals when asking

| Answer | Meaning | What to do |
| --- | --- | --- |
| 404 `EVENT_REDELIVERY_EVENT_NOT_FOUND` | No outbox row has this id (a delivered row is deleted 30 days after delivery) | Check the id. If the row is gone, see "Past the window" |
| 409 `EVENT_REDELIVERY_NOT_PUBLISHED` | The dispatcher has not published the row yet; it owns it | Wait, or for a parked event use "Starting a parked event again" below |
| 409 `EVENT_REDELIVERY_EXPIRED` | Recorded (or published, if earlier) at or before 30 days less one hour ago. The age counts from when the event was recorded: the consumer's marker may date from a delivery before the row was marked published | See "Past the window" |
| 409 `EVENT_REDELIVERY_PENDING` | A request for this event and consumer is still `REQUESTED` | Read that request's outcome first |
| 400 `EVENT_REDELIVERY_REQUEST_INVALID` | The body is not exactly `event_id`, `consumer`, `reason`, each well formed | Fix the field named in `details.fields` |
| 401 `AUTH_RECENT_SIGN_IN_REQUIRED` | Your sign-in is older than 15 minutes | Sign in again |

## Outcomes

| Status | Meaning | Follow-up |
| --- | --- | --- |
| `REQUESTED` | Not run yet | Read again in a few seconds; if it stays, check that `fixora-worker` is running |
| `DELIVERED` | The consumer applied the event now; its failure record is resolved | None |
| `ALREADY_APPLIED` | The consumer had already applied it (`consumeOnce` found its marker); nothing was applied again; its record is resolved | None |
| `FAILED` + code | The consumer failed again with that code (`EVENT_CONSUMER_TIMEOUT` when it ran longer than the consumer job timeout), or the worker hit a database error that would repeat (such as `DATABASE_STATEMENT_FAILED`; a transient one, `DATABASE_UNAVAILABLE`, `DATABASE_SERIALIZATION_FAILURE` or `DATABASE_COMMIT_UNKNOWN`, leaves the request `REQUESTED` for the next run instead); its failure record is open again (attempt 1) | Fix the cause, then ask again. The worker never retries a request on its own. An open consumer record also means the redispatch sweep no longer counts that consumer as owed the event, so nothing else will deliver it: asking again is the only way |
| `REFUSED` `EVENT_REDELIVERY_CONSUMER_UNKNOWN` | The running worker has no consumer of that name for the event's type | Check the name; nothing was delivered |
| `REFUSED` `EVENT_REDELIVERY_UNREADABLE` | The stored outbox row (or the request) could not be read: a programming or data error that would fail the same way on every run. Nothing was delivered | Escalate to engineering with the request id |
| `REFUSED` `EVENT_CONTRACT_VIOLATION` | The stored event fails its contract, or the running worker's consumer does not read the event's version (its record stays open, unless the consumer already applied the event: then the request reads `ALREADY_APPLIED`; a record with `EVENT_CONSUMER_FOLLOW_UP_FAILED` stays open) | For a version: deploy a worker that reads it, then ask again. For a contract failure: escalate to engineering |
| `REFUSED` `EVENT_REDELIVERY_EXPIRED` | The event aged past the window before the worker ran it | See "Past the window" |
| `REFUSED` `EVENT_REDELIVERY_EVENT_NOT_FOUND` | The outbox row was gone when the worker ran it | See "Past the window" |

**`EVENT_CONSUMER_FOLLOW_UP_FAILED`.** The consumer applied the event, but the work after it failed: today only the removal of a privacy-export file that is no longer wanted (`*.privacy-export`). Check that file storage answers, then ask for the redelivery: it repeats the removal, reads `ALREADY_APPLIED` and closes the record. The export cleanup job removes the same file on its own; the record stays open until a redelivery ends well. A redelivery that fails, for whatever reason, leaves it open with this same code; the reason is in the request's outcome. **Past the 30-day window** the redelivery is refused, so no command can close the record any more. Nothing is missing then: the consumer had applied the event, and the cleanup job asked for the file's removal again and again for 30 days. Check that the worker's log has no recent `export object cleanup retained a request`; if it has, the file may still be there: escalate to engineering.

When every consumer that reads the event's version has applied it, the worker also resolves an open `event-redispatch` expiry record of that event. "Every consumer" means the consumers **this worker deployment registers**: some readers are composed only when configured (for example the privacy-export consumers), so on a deployment without them the record can resolve although such a reader never applied the event, and on one with them it stays open until each has. Check the worker's start-up line (`routes`) before relying on the resolution.

**The two diagnosis events** (`diagnostic_case_submitted`, `media_uploaded`) also have a half that the AI worker finishes (G-OPS-004-7). This command cannot deliver that half: `diagnosis.ai-case-finished` and `diagnosis.ai-media-finished` are not consumers of `fixora-worker`, and a request for one is `REFUSED`. The expiry record of such an event stays open until the AI half is finished too.

**How often the job runs.** The run bound is the larger of 10 s and twice `EVENT_CONSUMER_JOB_TIMEOUT_MS`, and the interval the larger of 15 s and the bound plus 5 s, so the wait for an outcome grows with that timeout: 65 s at a 30 s timeout, about 20 minutes (1 205 s) at the 600 s maximum.

**A handler that hangs on something other than SQL.** The request reads `FAILED` / `EVENT_CONSUMER_TIMEOUT` after the timeout, but the abandoned handler keeps its database connection idle in its transaction until it finishes (the statement timeout ends only a running statement). This is the same as on the queue path. It cannot apply the event twice: the marker row of `consumeOnce` is held by that transaction, so a second delivery of the event to that consumer waits on it: it fails at the lock timeout (`FAILED`, nothing applied), or reads `ALREADY_APPLIED` once the first commits. If the connection stays busy, restart the worker.

If the worker stopped between the delivery and writing the outcome, the next run delivers again and the request reads `ALREADY_APPLIED`: the effect happened once; only the label is imprecise.

## Starting a parked event again

(G-PROD-006-2; owner decision of 2026-12-25.) An event the dispatcher could not put on its queue after every attempt is **parked**: `outbox.backlog.parked` counts it, and nothing starts it by itself. `restartParkedEvent` makes it due again. It then goes to **every** consumer, not one; each applies it at most once, also when an attempt that timed out had arrived after all. The event itself is never changed.

**It arrives late, and behind newer events.** When several parked events belong to one record (`entity_type`, `entity_id`), start the oldest first (`first_failed_at` is when it was parked, so this is usually, not always, the oldest event) and check that it is not parked again before the next. A homeowner may get an in-app notice about something up to 30 days old: consider that before you start it, and say in the reason why it is still wanted.

**Who:** the same administrators as above: `event.redeliver` (`platform_admin` only), two factor kinds, a sign-in within the last 15 minutes. Each restart writes an audit row `event.parked.restart` with the operator, the event, how it had failed and the reason.

1. Fix the cause first: Redis answers and `fixora-worker` runs. Otherwise the event is only parked again.
2. Find the event. The `job_id` is the event id:

   ```sh
   node scripts/staff/staff-call.mjs call listJobFailures --environment <env> \
     --query status=open --query job_type=outbox-dispatch
   ```

3. Start it again (one event for each call; no personal data in the reason):

   ```sh
   node scripts/staff/staff-call.mjs call restartParkedEvent --environment <env> \
     --body '{"event_id": "<event_id>", "reason": "<why>"}'
   ```

4. Run step 2 again after a minute. The restart closes the record; if the event is parked again, the record is open again with the new code.

| Answer | Meaning | What to do |
| --- | --- | --- |
| 200 | Started again; the dispatcher publishes it on its next run | Step 4 |
| 404 `EVENT_RESTART_EVENT_NOT_FOUND` | No event has this id | Check the id |
| 409 `EVENT_RESTART_NOT_PARKED` | It waits for the dispatcher, someone else started it already, or it was published | Nothing. If one consumer failed it, use `requestEventRedelivery` |
| 409 `EVENT_RESTART_EXPIRED` | Recorded 30 days less one hour ago, or earlier | See "Past the window" |
| 400 `EVENT_RESTART_REQUEST_INVALID` | The body is not exactly `event_id` and `reason`, each well formed | Fix the field named in `details.fields` |

**The record is open with `EVENT_RESTART_EXPIRED`:** the event was started again in time, but passed the 30 days before the dispatcher could publish it (the worker was not running). It was not published. See "Past the window".

## A completed job is missing from the home's service history

(FIX-VS-008 H-2; FIX-HOME-008 D-8; FIX-SVC-008 H-3.) After a job, `fixora-worker` runs six Home Intelligence consumers. One that fails never changes the job: the work order stays completed, and only the home's record is behind. No Operations case is opened (`ops_case_id` is null), so the open failure record is the only trace: look for it when a homeowner reports a missing visit, finding or part, or an old model or serial number, and after any database incident.

**What a person must decide leaves no failure record.** For example, when a second technician reports another model or serial number than the one a technician already confirmed, nothing failed: the home keeps the confirmed number and the audit trail gets the entry `home.equipment-fact.needs-person` for a person to decide. So when a number looks old and step 1 finds nothing, look for that audit entry (resource type `installed_part`, the part's id). Do not redeliver: it would change nothing.

1. Read the open failures of the consumer that fits what is missing:

   | Missing for the homeowner | Consumer |
   | --- | --- |
   | The whole visit | `home-intelligence.work-completed`, or `home-intelligence.service-requested` (without it the visit has no home) |
   | A finding | `home-intelligence.technician-finding-recorded` |
   | A part | `home-intelligence.part-installed` |
   | The technician's model or serial number on the equipment | `home-intelligence.part-installed-equipment-facts` |
   | An outcome | `home-intelligence.service-outcome-recorded` |

   ```sh
   node scripts/staff/staff-call.mjs call listJobFailures --environment <env> \
     --query status=open --query job_type=event-consumer:<consumer>
   ```

   The record names the event (`job_id`) and the work order or part it is about (`entity_type`, `entity_id`).

2. Fix the cause first. A request made while the cause remains reads `FAILED`, and the record stays open.
3. Ask for the redelivery of that one event to that one consumer, with a reason, and read the outcome (steps 2 and 3 above). `DELIVERED` or `ALREADY_APPLIED` closes the record.
4. Check with the homeowner's own view that the visit now shows. When several records are open for one job, repeat for each, `home-intelligence.service-requested` first: the others need the home it links.

**A corrected part.** When a technician corrects a part, the correction waits for the part it corrects. If that part arrived later than the retries allow, the correction is the open record of `home-intelligence.part-installed-equipment-facts`: check that the first part has no open record of its own (redeliver it first if it has), then redeliver the correction.

**Never add or edit a row of the `home` schema by hand.** The rows carry who recorded them and from which event; a row made by hand has neither, and the redelivery would then find it and change nothing.

## Past the window (the remaining gap)

An event recorded (or published, if earlier) at or before the 30-day consumer marker window less one hour ago cannot be redelivered safely by this command: the consumer's marker may have expired, so an earlier application could no longer be recognised and the effect could happen twice. The delivered outbox row is itself deleted 30 days after delivery. Record the event id, the consumer and what is missing, and ask engineering and the owner of the consumer's domain: a person decides, case by case, how the missed effect is made good. No supported command does it.

## Record

Every request writes an audit row `event.redelivery.request` (the operator, the request, the event, the consumer and the reason) and every read `event.redelivery.read`; `listAuditEvents` shows them. The request rows (`platform.event_redeliveries`) hold identifiers, codes and instants only and are kept (retention class `event-redelivery-request`, deferred: no period decided).
