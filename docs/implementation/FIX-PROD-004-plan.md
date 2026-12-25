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
