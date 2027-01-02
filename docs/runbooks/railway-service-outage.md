# Railway service outage

**Owner:** platform (FIX-PROD-006). **Record:** `docs/implementation/FIX-PROD-006-plan.md`.
**Applies to:** every environment. **Last drilled:** never (FIX-PROD-004). **Escalation:** the
platform on-call role; person not named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

This runbook covers a Railway service that is down or crash-looping. A bad deployment of ours is in
`bad-deployment-rollback.md`. PostgreSQL is in `postgresql-unavailable.md`, Redis in
`redis-unavailable.md`.

## Symptom

- **`fixora-api` down:** every client shows its offline or error state; the edge answers 502 or 503.
- **`fixora-worker` down:** the API answers, background work stops (as in `redis-unavailable.md`).
- **`fixora-ai-worker` down:** diagnosis cases wait in processing; everything else works.
- **Railway platform incident:** several services, or deployments, fail at once.

## Detection

| Signal | Where |
| --- | --- |
| `/health/ready` not 200, or no answer | `fixora-api`, `fixora-worker`. Railway asks only while a deployment starts, not afterwards |
| `/health` not 200, or no answer | the five web apps. It says that the app's server runs, not that its pages work |
| Deployment state `CRASHED`, or restarts climbing (restart policy `ON_FAILURE`, at most 10) | Railway service view |
| The AI worker has no health check: a crash shows only as its deployment state and logs (`fixora-ai-worker failed to start`) | `fixora-ai-worker` |
| `<service> ended by an uncaught exception` or `<service> ended by an unhandled rejection`: a fault in our code ended the process. `positions` and `service_version` name the place; the error's text is left out on purpose | the service's logs; give both to the engineering lead |
| `<service> goes on after an uncaught exception` or `... an unhandled rejection`, `<service> failed to answer a request`, `<service> reported an error` or `... a text`: a web application met a fault and still runs. A single one needs no action: a visitor's request can cause it. The same one again and again does. `route`, if present, `error_class` and `service_version` say where; `config_findings` names a missing or wrong setting | the service's logs; give them to the engineering lead |
| `database ledger is ahead of this build; not starting` (Production) or `DATABASE_MIGRATION_DRIFT` | the service's logs: a deployment problem, see `bad-deployment-rollback.md` |
| The smoke fails | `scripts/railway/smoke.mjs`, run by hand |
| Alert | **none yet** (OD-W11-22: readiness first) |

## First five minutes

1. Check the Railway status page and note the UTC start time.
2. Which services are affected, and did a deployment start just before? A deployment of ours goes to
   `bad-deployment-rollback.md`.
3. Read the last log lines of the crashed service. A configuration error at start (a missing or
   invalid variable) names the variable; the service refuses to start rather than run without it.
4. Do not delete a service, volume or environment, and do not change variables, while diagnosing.

## Steps

1. **Railway platform incident:** wait and follow their status page. The restart policy brings
   services back once the platform recovers; check each one afterwards. One that used up its 10 restarts
   stays down: step 2.
2. **Crash-loop after restarts ran out (10):** fix the cause first. Then a restart or redeploy of the
   same deployment from the Railway view is a live write: on Development and Staging it is recorded
   with the commit and UTC time; on Production it is **[owner]**.
3. **A missing or wrong variable:** the manifest in `deploy/railway/` is the source of truth;
   `node scripts/railway/apply.mjs` (plan, then apply) restores it on Development and Staging, a live
   write recorded as above. A secret value is set only by the owner: **[owner]**.
4. **Out of memory or out of resources:** note the metrics, then raise the limit only within the cost
   guard (`deploy/railway/README.md` "Cost control", `scripts/railway/spend.mjs`). Any change to
   limits or plan: **[owner]**.
5. **Worker deployment failed at the migration gate:** `bad-deployment-rollback.md`, step 5.

## Verification

- `/health/ready` is 200 on the API and the worker, and `/health` on the web apps. The AI worker has
  neither: its deployment is `SUCCESS` and its `orchestrator step` lines resume when there is work.
- The smoke passes for the environment.
- The outbox backlog falls back (`redis-unavailable.md`, Verification).

## Customers

**[owner]** decides whether customers are told. Work held by the worker or AI worker continues once
they are back; nothing is cancelled by the outage itself.
