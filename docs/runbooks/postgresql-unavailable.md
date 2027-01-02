# PostgreSQL unavailable

**Owner:** platform (FIX-PROD-006). **Record:** `docs/implementation/FIX-PROD-006-plan.md`.
**Applies to:** every environment; in Production once FIX-DEP-003 exists. **Last drilled:** never
(FIX-PROD-004 drills it on Staging, OD-W11-16). **Rehearsed:** locally and in CI,
`apps/api/src/outage-drills.integration.test.ts` (FIX-PROD-004 Part 1; not a Staging drill). **Escalation:** the platform on-call role; person not
named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).
This runbook is for an outage; a lost or corrupted database is `postgresql-restore.md`.

## Symptom

Every API call that touches data answers 503 `DATABASE_UNAVAILABLE` (retryable). Pages that read data
show their error state. Nothing is lost while it lasts: no request commits, so no half-written record
or event exists (the outbox is written in the same transaction as the business row).

## Detection

| Signal | Where |
| --- | --- |
| `GET /health/ready` on the API answers 503 `API_NOT_READY` with `details.checks` naming `database` | the API host, asked by hand: Railway asks only while a deployment starts |
| The worker's `/health/ready` (private port) answers 503 with `database` at `fail` (or `timeout` when PostgreSQL does not answer at all); log `worker not ready` with `checks` `database:fail` | `fixora-worker` logs |
| Log lines `database ping failed`, `database idle connection failed`, `database connection lost while in use`; on a start, `fixora-api failed to start`, `fixora-worker failed to start` or `fixora-ai-worker failed to start` and a restart loop (Railway restarts up to 10 times) | service logs |
| `orchestrator job failed` with `DATABASE_UNAVAILABLE`; `ai provider call may not be recorded` when the AI provider had just answered: that call is made, and paid, again | `fixora-ai-worker` logs |
| `outbox dispatch tick failed; the loop continues` and `workflow health sample failed` in the worker | `fixora-worker` logs |
| Alert | **none yet**: the minimum alerts of OD-W11-22 (readiness failure first) wait for a telemetry sink |

## First five minutes

1. Confirm it is the database and not the network edge: `GET /health/live` on the API answers 200
   while `/health/ready` answers 503 naming `database`.
2. Open the `postgres` service of the environment in Railway: is it running, restarting, out of disk
   or out of memory? Check the Railway status page for a platform incident (`railway-service-outage.md`).
3. Note the UTC start time and post it where the incident is tracked.
4. Do not redeploy the API or the workers to "fix" it: they reconnect by themselves, and a redeploy
   runs the migration pre-deploy against a database that is not there.

## Steps

1. **Database restarting or briefly unreachable:** wait for Railway to bring it back; the API answers
   again on its own, and so do the worker's loops.
2. **Out of disk:** **[owner]** resize the volume in Railway (spend). Never delete rows or tables to
   free space.
3. **Connections exhausted:** read the services' logs for a loop opening connections; restart only
   the service that is misbehaving. Pool sizes are code (`platform/database/src/pools.ts`), changed
   only by a reviewed pull request.
4. **The service will not start or the data is damaged:** **[owner]** follow `postgresql-restore.md`.
   No step edits a table by hand.
5. **Production, an outage longer than a few minutes:** **[owner]** decide what customers are told
   (below).

## Verification

- `/health/ready` on the API answers 200 and the worker's readiness reports `database` at `pass`.
- The worker logs `outbox dispatch` progress again; `outbox.backlog.pending` falls back (see
  `worker-queue-backlog.md`).
- On Staging or Production, `node scripts/railway/smoke.mjs --environment <env>` passes.

## Customers

During a Production outage nothing can be booked or changed. **[owner]** decides whether and how
customers are told; any statement about lost or delayed service is worded with counsel where it is a
legal statement (OD-W11-14). No wording is fixed here.
