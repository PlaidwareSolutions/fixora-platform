# Redis unavailable

**Owner:** platform (FIX-PROD-006; handed over by FIX-DATA-006). **Record:**
`docs/implementation/FIX-PROD-006-plan.md`. **Applies to:** every environment. **Last drilled:**
never (FIX-PROD-004). **Rehearsed:** locally and in CI,
`apps/api/src/outage-drills.integration.test.ts` (FIX-PROD-004 Part 1; not a Staging drill). **Escalation:** the platform on-call role; person not named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

## Symptom

The API keeps answering: it does not use Redis. Background work stops: events are not delivered to
consumers, emails and other follow-ups wait, diagnosis media processing waits. Nothing is lost that
was not yet published: every event stays in `platform.outbox_events` in PostgreSQL until Redis is back.

**Staff:** where the Operations and Management apps have `REDIS_URL` (Development and Staging today), their
sessions are in Redis. Staff cannot sign in or stay signed in there while it is away.

## Detection

| Signal | Where |
| --- | --- |
| The worker's `/health/ready` answers 503 with `redis` at `timeout` (the queue client keeps trying to reconnect, so the check runs out of time instead of failing); log `worker not ready` with `checks` `redis:timeout` | `fixora-worker` logs |
| `redis queue connection error` (BullMQ reconnects on its own) | `fixora-worker`, `fixora-ai-worker` logs |
| `outbox dispatch tick skipped: the queue connection is not available` | `fixora-worker` logs |
| `outbox.backlog.pending` and `outbox.backlog.oldest_age` grow | worker telemetry (log exporter until a sink exists) |
| The AI worker has no health check: its logs are the only signal | `fixora-ai-worker` logs |
| Alert | **none yet** (OD-W11-22: readiness and outbox backlog first) |

## First five minutes

1. Confirm the worker's readiness names `redis` and the API's readiness is still 200.
2. Open the `redis` service in Railway: running, restarting, out of memory? Check the Railway status
   page.
3. Note the UTC start time.
4. Do not restart the API (it does not use Redis) and do not clear the outbox.

## Steps

1. **Redis restarting or briefly unreachable:** wait. The dispatcher skips its ticks without spending
   attempts and publishes the held events once the connection is ready; consumers resume.
2. **Redis lost its data (restarted empty):** wait a few minutes. Events not yet published go out as
   usual. An event that was published but whose job is gone is sent again from PostgreSQL by the
   worker's redispatch sweep, which runs every minute (FIX-EVT-003B; it closed gap DATA6-1); a
   consumer that already applied it ignores the repeat. The worker logs `event redispatched` for
   each. Two kinds are not sent again by themselves; both are open records in the job-failures read
   (`listJobFailures`), handled with `event-redelivery.md`: an event past the sweep's cutoff
   (`event-redispatch`), and an event for a consumer that already has an open failure record for it
   (`event-consumer:<consumer>`). The AI half of the two diagnosis events has another name
   (`ai-media:...`), and that runbook's command cannot send it: look for cases that stay in `SUBMITTED`
   instead. Only events come back this way: work that existed as a Redis job and nothing else is
   outside the sweep. Never insert or edit an outbox or ledger row by hand.
3. **Redis must be recreated or flushed:** **[owner]** (`postgresql-restore.md`, "Redis: rebuilt,
   never restored"). Redis is never restored from a backup.
4. **Redis or the worker was away for more than a day:** check that `finished-job-cleanup` succeeded
   after the return (`scheduled job finished` in the worker's logs, `outcome` `succeeded`; it runs at
   start and every hour). It removes finished jobs before they are 30 days old (G-PROD-005-1), and while
   either is away nothing is removed.

**Restarting or deploying a worker during the outage** is safe: `fixora-worker` and `fixora-ai-worker`
end by themselves also when Redis does not answer (G-PROD-004-6). It does not bring Redis back, so do
not restart them as a cure. The AI worker needs Redis to start and exits when it cannot reach it;
`fixora-worker` starts and waits. A job that was finished but could not be reported to Redis runs again
later; a consumer that already applied it ignores the repeat.

## Verification

- The worker's `/health/ready` reports `redis` at `pass`; `outbox dispatch` lines resume.
- `outbox.backlog.pending` falls back and `outbox.backlog.oldest_age` drops.
- No new rows in `listJobFailures` that were caused by the outage, or each one handled.

## Customers

Follow-ups arrive late; nothing is cancelled by the outage itself. **[owner]** decides whether
customers are told.
