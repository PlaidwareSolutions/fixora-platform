# FIX-PROD-004 - Plan and Implementation Record (Failure drills)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-004.md` (Wave 11, sequence 07 of 9, P0; owner
platform; OD-W11-16 adopted at the recommended option in founder round 28: drills run on Staging).
**Branch:** `req/FIX-PROD-004-outage-drills`, stacked on `fix/database-connection-loss-crash` (#786).
**Review tier:** HIGH (the requirement's own tier).
**Decision rule:** no founder, legal or commercial value is set: no alert threshold, no accepted
outage length, no escalation person, no customer wording. Nothing is spent, keyed or deployed.

## 1. Parts

| Part | What | Needs |
| --- | --- | --- |
| **1 (this branch)** | PostgreSQL and Redis outages, rehearsed against the real API pipeline and the real worker process, automated in CI | Nothing outside the repository |
| 2 | R2, AI and messaging failures, rehearsed at the adapter boundary, after listing what the existing suites already prove | Nothing outside the repository |
| 3 | Payment | FIX-COM-006 and its runbook (FIX-PROD-006 Part 2) |
| 4 | The drills on Staging, following each runbook; alerts | Staging access; a telemetry sink (OD-W11-06, OD-W11-22); escalation persons (FD-15, OD-W11-09) |

**The requirement stays IN PROGRESS after Part 1.** A local rehearsal is not the Staging drill, so
no acceptance box is ticked and each runbook keeps "last drilled: never" for Staging.

## 2. What already existed

Failing databases were mostly a stand-in that throws (`apps/api/src/*-failures.integration.test.ts`).
Redis cut during consumption is proved in `apps/worker/src/consumers.integration.test.ts` (review F),
and the redispatch sweep in `redispatch.integration.test.ts`, both with parts of the worker composed
by the suite. Missing: a real PostgreSQL outage, and either outage through the real worker process.

## 3. Decisions

| ID | Topic | Decision |
| --- | --- | --- |
| P-1 | The fault | A TCP proxy of the suite in front of PostgreSQL and of Redis: `cut` drops every connection and refuses new ones, `restore` listens again on the same port. The servers are not stopped, so no other suite on the machine or in CI is disturbed |
| P-2 | What runs | The API pipeline of the integration harness over the proxied database, and the real `fixora-worker` process (`apps/worker/dist/main.js`) over both proxies |
| P-3 | Redis rebuilt empty | The worker's queue keys are deleted through a direct connection while the worker is cut off. No `FLUSHDB`: a local Redis can be shared |
| P-4 | The moment of the cut | Made certain with a table lock held by the suite, never with a sleep |
| P-5 | Redispatch interval | The production constant (60 s) is not changed for the drill, so that drill takes about a minute |
| P-6 | Durations | The suite asserts that recovery happens, inside a generous bound. Times taken on a shared machine or in CI are not published as detection or recovery times; those come from Staging (Part 4) |
| P-7 | Rate limits | Not drilled: no route binds a rate limit, so the API composes no limiter and uses no Redis. The limiter's fail-closed answer is proved in its own package |

## 4. Drill records (rehearsal, local; not Staging)

Environment: a developer machine with PostgreSQL 16 and Redis 7, synthetic people only. Suite:
`apps/api/src/outage-drills.integration.test.ts`. No time to detect or recover is given (P-6).

| Drill | Fault | Expected | Observed |
| --- | --- | --- | --- |
| 1. PostgreSQL, a request | Cut while the request's last write is in progress | A retryable 503, nothing stored, both programs up and reporting not ready, the same request then succeeds once | As expected with the fix of #786; without it a lost connection in use ends the API process. `DATABASE_UNAVAILABLE`; property, audit row, event and request record all absent; after recovery the same key gives one property |
| 2. PostgreSQL, worker jobs | Cut while two jobs write and a third waits, until the retries run out | The worker stays up; no job lost or applied twice; nothing marked done that is not | As expected with the fix of #786. Before it the worker process ended. The final failure cannot be recorded while PostgreSQL is away, so the job is kept and delivered again |
| 3. Redis, lost | Cut, then two properties created | The API works; events wait in PostgreSQL without using attempts; delivered once afterwards | As expected |
| 4. Redis, lost and rebuilt empty | Cut with two jobs running and three only in Redis; the queue's keys deleted | The worker reports Redis as lost (`timeout`); the lost jobs are sent again from PostgreSQL and applied once | As expected; the redispatch sweep sent them within its next run |

No drill ended with an ambiguous outcome recorded as success. A cut `COMMIT` is proved in
`platform/database/src/connection-loss.integration.test.ts`: always "unknown", never success.

## 5. Findings

| Finding | Result |
| --- | --- |
| A lost connection in use ended the API or worker process | Fixed with tests in #786 |
| Both outage runbooks named health words that never appear (`failed`, `ok`). The real ones are `pass`, `fail` and `timeout`, and a lost Redis reads `timeout` | Runbooks corrected |
| `redis-unavailable.md` and `postgresql-restore.md` said no tool sends lost jobs again; FIX-EVT-003B does | Runbooks corrected |

Not covered here: `fixora-ai-worker` in either outage (no drill runs it), a database that answers
slowly instead of not at all, and an alert (none exists).

## 6. Acceptance criteria

| Criterion | After Part 1 |
| --- | --- |
| Six drill records | Open: two dependencies rehearsed locally, none drilled on Staging |
| No ambiguous outcome recorded as success | Open for the other four; held in these two |
| Findings fixed or recorded; runbooks carry "last drilled" | Open: findings above are fixed; "last drilled" stays "never" until Staging |
