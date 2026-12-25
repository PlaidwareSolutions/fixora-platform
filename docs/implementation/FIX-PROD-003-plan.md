# FIX-PROD-003 - Plan and Implementation Record (Load and performance baseline for critical journeys)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-003.md` (Wave 11, sequence 06 of 9, P0; owner
platform). It is not changed by Part 1: no box is ticked and its status stays as it is.
**Review tier:** HIGH for Part 1. It changes the shared rule that says which database a test run may
create, drop or write to (D-2). No product code, contract, migration, configuration or dependency
changes.
**No value is invented.** OD-W11-10 (the pilot volume) is open: every record is labelled "engineering
test load, not the pilot volume". OD-W11-16 (where it runs) and OD-W11-17 (a measurement, no
thresholds, providers replaced by doubles) stand at the options the lead adopted.

**Delivery in parts.**

| Part | What | State |
| --- | --- | --- |
| 1 | The journeys as load scenarios over provider doubles, run locally and in CI at a tiny volume | this change; payment and payout follow as Part 1b |
| 2 | The baseline record per journey, measured on Staging | blocked (section 6) |
| 3 | Findings: a bottleneck that would fail the stated volume, with an owner | blocked by Part 2 and OD-W11-10 |

**DONE needs all three**; the first acceptance box alone completes nothing.

## 1. Decisions

- **D-1, no load tool.** The scenarios are TypeScript over the test composition the FIX-VS suites
  use: the real API pipeline and authoriser, a real PostgreSQL, the real `fixora-worker` process over
  a real Redis. A tool such as k6 or Artillery would be a new dependency (outline G-10), would repeat
  the sign-in, version and idempotency handling the harness has, and could not reach the doubles. A
  tool may still be the better choice for Part 2; that is decided there.
- **D-2, this machine only.** `assertLocalLoadRun` refuses a database, Redis or API address that is
  not on this machine, `NODE_ENV=production` and any `APP_ENV` but `development`. No variable widens
  it. The refusal does not repeat the address. It runs before the runner clears a queue, starts the API
  or the worker, or writes a row. The shared test setup runs earlier still and has by then created the
  suite's own empty database, under the same address rule.
- **D-2a, one address rule** (2026-12-24, review of Part 1). `isLocalAddress` in
  `platform/database/src/testing-isolation.ts` serves the shared setup, the E2E composition and this
  runner. An address must name `localhost`, `127.0.0.1` or `[::1]`. One without a host is refused,
  because the driver would then take `PGHOST`. So is one with `host` or `hostaddr` in its query, because
  the driver connects to that host instead. A database address must also be a PostgreSQL URL. **A
  tunnel from this machine to another looks local, and no address check can see that.**
- **D-3, a measurement.** Time per step (p50, p95, largest), errors per step, the outbox's largest
  backlog and oldest age, delivery time and rate, open job failures, database connections. No limit
  is asserted, so a slow CI runner should not fail it; each wait gives up after 30 or 60 seconds. The
  suite asserts only that every step was answered, nothing was parked, no job failed and the worker
  finished.
- **D-3a, finished means the queues too** (2026-12-24, review of Part 1). An empty outbox only means
  the events were handed to the queue. The suite counts failures once every event is published and no
  queue has a waiting, active or delayed job, with no new event recorded in between. The queue
  `ai-media` is left out: only the AI worker reads it, and this run replaces that worker with a double.
- **D-4, the volume.** CI runs 2 jobs, 2 at once. `LOAD_ITERATIONS` (at most 20) and
  `LOAD_CONCURRENCY` (at most 5) raise it for a local run. The bounds are the fixture calendar's (one
  visit block per job) and the test identity pool's; they are not capacity statements.
- **D-5, synthetic people without power.** The homeowner, technicians and company are fixtures. Staff
  matching and the watched case use the seeded `ops_agent` role, which holds no power action. The one
  exception is the diagnostic reviewer: the only seeded role that may write a result is
  `platform_admin`. On Staging that needs a narrow role first (section 6).
- **D-6, as the pilot has it.** With no active safety policy a case is held and a person writes the
  result, so `diagnose` measures that path; the AI path runs beside it over a scripted analysis. Staff
  match, because Production refuses the worker's own matching (FIX-FUL-009 D-2).

## 2. What runs, and what is a double

Real: HTTP pipeline, authoriser, idempotency, PostgreSQL, outbox, dispatcher, BullMQ, every worker
consumer. Doubles: sign-in provider, file storage, the media pipeline's mark, the AI analysis.

## 3. Files

- `apps/api/src/test-support/load/`: `local-only.ts` (D-2, D-4), `measure.ts` (D-3), `world.ts`,
  `journeys.ts`; unit tests beside them.
- `apps/api/src/load-journeys.integration.test.ts`: the CI smoke run, and the local load run.

## 4. The journeys

| Journey (IDS section 67 and the requirement) | Scenario | Waits for the worker |
| --- | --- | --- |
| Diagnose | new home, questions, safety check, upload, submit, review, result | the household's access to the new home |
| Diagnose, AI double | the same intake, then the scripted analysis | - |
| Book and match | offer of visit blocks, booking, matching, offer, accept, schedule, en route, arrived | the work order |
| Technician execution | accept, finding, priced scope, start, task, part, evidence, complete | - |
| Scope change | the technician proposes, the homeowner reads and approves | - |
| Digital Twin update | the homeowner reads the service history | the completed job and its part in the home record |
| Status stream | open a case's stream, change the case, receive the notice | - |
| Outbox and worker | every event of the run above | the outbox is empty, the queues are idle, nothing parked or failed |
| Payment and payout | **not in this part** | Part 1b |

## 5. How to run it

```
pnpm --filter @fixora/worker... build
DATABASE_URL=<local test database> REDIS_URL=<local Redis> \
  LOAD_ITERATIONS=10 LOAD_CONCURRENCY=3 LOAD_RECORD=<file> pnpm --filter @fixora/api load
```

The suite drops and recreates its own isolated database. The API and the load generator share one
process, so the times include the generator's own work: a local record shows which steps are slow
against each other, never what Staging or Production will do.

## 6. What remains, and what blocks it

| What | Blocked by |
| --- | --- |
| Payment and payout scenario (Part 1b) | the open Commerce pull requests that change capture, the payout answers and the staff payment routes; it is written after they merge |
| The baseline record (second box) | a Staging run: access, synthetic Staging accounts, a narrow reviewer role instead of `platform_admin`, and an approved way past D-2 |
| Slow statements and lock waits | a database that records them (Staging); a local count of connections is all Part 1 has |
| The volume, and any finding against it (third box) | OD-W11-10, the owner's |
| A Production run | OD-W11-16, the owner's approval |
| Preconditions | FIX-VS-005, FIX-VS-006, FIX-VS-007 and FIX-VS-008 are not DONE |

## 7. Evidence

**No performance figure is recorded.** The runs below were on a shared, busy machine. They show that
the scenarios work and nothing else.

| Check | Result |
| --- | --- |
| Every scenario at the CI volume, 2 jobs, 2 at once | all passed in every run after the check below was corrected |
| A step broken by hand (the approval sent with a wrong version) | the suite fails and names it: `scope change: approveScopeChange answered 409` |
| A Redis address on another host | refused before the runner connects to it |
| The address rule (D-2a), 5 breaks: `host` ignored, `hostaddr` ignored, an empty host allowed, a key in capitals ignored, another scheme allowed | each failed a unit test; no test opens a connection to another machine |
| The queue wait (D-3a): the consumer of `AI_ANALYSIS_COMPLETED` made to fail slowly | the suite fails with 2 open job failures; with the outbox check alone it passed |
| The fixture exclusion: a fixture event refused during the run, and a failure with another code | each fails the suite |
| The runner's own rules and arithmetic | 18 unit tests in `measure.test.ts`, 8 in `e2e-guard.test.ts` |

- **Found in the first run, a test matter:** 14 open worker failures. The shared harness verifies its
  fixture people as a stand-in system actor no registry names, and the worker refuses those events, as
  it must. The check leaves out only a failure with the code `EVENT_CONTRACT_VIOLATION` of an event of
  that actor recorded before the run began; any other open failure fails it.
- **G-PROD-003-1 (small, not fixed here):** the Diagnosis command that records an AI analysis
  (`worker-commands.ts:220`) reads in parallel on one transaction. The PostgreSQL driver warns that its
  next major version drops this. It matters only before that upgrade.
- **CI cost:** one more file in the API integration suite, about half a minute.
