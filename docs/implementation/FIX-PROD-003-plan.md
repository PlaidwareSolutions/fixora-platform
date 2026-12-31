# FIX-PROD-003 - Plan and Implementation Record (Load and performance baseline for critical journeys)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-003.md` (Wave 11, sequence 06 of 9, P0; owner
platform). The first box is ticked (section 8); the other two wait for Staging. Part 1b sets its status to IN PROGRESS, because Part 1 is merged.
**Review tier:** HIGH for Part 1. It changes the shared rule that says which database a test run may
create, drop or write to (D-2). STANDARD for Part 1b: test code and this plan. No product code,
contract, migration, configuration or dependency changes in either.
**No value is invented.** OD-W11-10 (the pilot volume) is open: every record is labelled "engineering
test load, not the pilot volume". OD-W11-16 (where it runs) and OD-W11-17 (a measurement, no
thresholds, providers replaced by doubles) stand at the options the lead adopted.

**Delivery in parts.**

| Part | What | State |
| --- | --- | --- |
| 1 | The journeys as load scenarios over provider doubles, run locally and in CI at a tiny volume | merged |
| 1b | Payment, refund, payout and provider reports in the same run, and a check that no money rule was broken (D-7 to D-9) | merged (#861) |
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

**Part 1b (2026-12-24).**

- **D-5, one more exception.** Charging, refunding and paying out are power actions, so the staff
  person who does them (`cashier`) holds `platform_admin`, on this machine only. On Staging that needs
  a narrow role first, as for the reviewer (section 6).
- **D-7, a provider with a book of its own.** The scripted provider of the test suites answers what a
  test tells it. This run needs one that behaves: `provider-book.ts` knows a request by its operation
  id, moves the test money once for it, and reports what it did through the signed webhook route.
  **Each report is sent twice at the same time,** while the call that caused it is still open, and all
  of them once more after the run. It opens no connection and holds no real money.
- **D-8, the payout job runs in the API's process.** The worker process of this run takes no
  provider double. The same job code (`createCapturePayouts`, then the report sweep) runs beside the API instead.
  Staff evaluate and release each payout, because no job may release one (OD-W6-07 option A).
- **D-9, the check after the run is worth more than the times.** `moneyProblems` compares Fixora's
  records with the provider's book, two accounts written by different code: per job one hold, raised
  once to the approved price, one charge, and either one refund or one payout; the shares add up;
  every report recorded once and applied; no open item and no call without an answer. Each rule is a
  sentence, and a unit test breaks each one.
- **The amounts, the 10% fee and the release rule are test values.** None is a decided one (OD-W6-05,
  OD-W6-06, OD-W6-07 are open). No limit on time is set (D-3, OD-W11-17).

## 2. What runs, and what is a double

Real: HTTP pipeline, authoriser, idempotency, PostgreSQL, outbox, dispatcher, BullMQ, every worker
consumer, the webhook route with its signature check. Doubles: sign-in provider, file storage, the
media pipeline's mark, the AI analysis, the payment provider (D-7).

## 3. Files

- `apps/api/src/test-support/load/`: `local-only.ts` (D-2, D-4), `measure.ts` (D-3), `world.ts`,
  `journeys.ts`, `provider-book.ts` (D-7), `payments.ts` (D-8, D-9); unit tests beside them.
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
| Payment | create, card entry, hold; the hold is raised after the scope change; staff charge the finished job | - |
| Payout (every other job) | the payout is created from the charge, staff evaluate and release it, the provider reports it paid | - |
| Refund (the other jobs) | staff give a part back; no payout may follow | - |
| Provider reports | every report twice at once, then all again | - |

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
| The baseline record (second box) | a Staging run: access, synthetic Staging accounts, narrow roles for the reviewer and the cashier instead of `platform_admin`, a provider test account or a double Staging may use, and an approved way past D-2 |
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
| The runner's own rules and arithmetic | 17 unit tests in `measure.test.ts`, 9 in `e2e-guard.test.ts` |


**Part 1b (2026-12-25).** Again no performance figure, on a shared, busy machine.

| Check | Result |
| --- | --- |
| 4 jobs, 2 at once; 8 jobs, 4 at once | all passed. At 8 jobs: 36 reports, 108 deliveries, 57 of them refused at first and taken in when sent again; 36 recorded, none left unapplied, no open item, no failed job |
| The product tells the provider another platform fee | the run fails: "the shares of a charge do not add up to it" |
| Staff refund the same part twice | the run fails: "a refund is not the one that was asked, once" |
| The provider's refund report never arrives | the run fails: "a provider report was not recorded exactly once" |
| A payout sent to another company (found by the review of #861) | the run fails: "a payout went to another company" |
| 4 jobs at once, twelve runs in a row | all passed, after the first card entries of two jobs were allowed to meet (see below) |
| Again on `main` after the merge (`0903bd1d7`): 4 jobs, 2 at once | all passed: 18 reports, each delivered again, 18 recorded |
| The provider's book made to charge and pay out twice, by hand | the run fails: "the provider did not charge the approved price once", "the provider paid out other amounts than Fixora recorded" |
| Each rule of `moneyProblems`, and the provider's book | 27 cases and 1 test in `payments.test.ts` |

- **Found by this run, a real fault: G-COM-004-11.** Trust & Risk refused the worker's payout
  evaluation, so no payout could be held by the job. Fixed in its own pull request (#860).
- **Seen, and as designed:** the twin of a report still in work is refused with
  `WEBHOOK_DELIVERY_IN_PROGRESS` and must be sent again, as a real provider does. The card fee is
  recorded a moment after the charge and moves the payment's version, so a refund asked with the
  version read before it is refused as stale.
- **Two first card entries at once.** The jobs share one homeowner. While one job's entry creates the
  customer at the provider, another's is answered `COMMERCE_PAYMENT_ENTRY_UNAVAILABLE`, "try again".
  The scenario asks again on exactly that code, for at most 10 seconds, as the app would.
- **Not covered:** a provider that is slow, declines or is down; the fault suites of Commerce cover
  those one at a time. The worker's own evaluation joins this run only by chance, every five minutes.

**Part 1.**

- **Found in the first run, a test matter:** 14 open worker failures. The shared harness verifies its
  fixture people as a stand-in system actor no registry names, and the worker refuses those events, as
  it must. The check leaves out only a failure with the code `EVENT_CONTRACT_VIOLATION` of an event of
  that actor recorded before the run began; any other open failure fails it.
- **G-PROD-003-1 (small, not fixed here):** the Diagnosis command that records an AI analysis
  (`worker-commands.ts:220`) reads in parallel on one transaction. The PostgreSQL driver warns that its
  next major version drops this. It matters only before that upgrade.
- **CI cost:** one more file in the API integration suite, about half a minute.

## 8. The first acceptance box (2026-12-31)

"Each pilot journey has a load scenario that runs against provider doubles (tested in CI at a tiny volume)." Read
again on `main` at `2101c4f65`, journey by journey against the requirement's primary flow, step 1:

| Named by the requirement | Scenario (section 4) | Provider doubles |
| --- | --- | --- |
| Diagnose | "Diagnose" and "Diagnose, AI double" | sign-in, file storage, AI analysis |
| Book and match | "Book and match" | sign-in |
| Technician execution | "Technician execution" | sign-in, file storage |
| Scope change | "Scope change" | sign-in |
| Payment and payout | "Payment", "Payout", "Refund", "Provider reports" | the payment provider (D-7) |
| Digital Twin update | "Digital Twin update" | - |
| Status stream | "Status stream" | - |
| Outbox and worker path | "Outbox and worker", over every event of the run | - |

- **CI runs it on every push to `main`,** and on every pull request that changes shared code, the API or the workers
  (`scripts/ci-suites.mjs`): run 52908520623, job `integration (api-2)`, "5 tests", green.
- **Email has no double, because the run sends none:** the worker runs with `EMAIL_PROVIDER=none`, which means no
  email channel (`apps/worker/src/email-composition.ts`). When email is switched on, the run needs a double for it.
- **What this does not say:** nothing about speed or capacity. The baseline (second box) and its findings (third box)
  wait for the Staging measurement and the pilot volume (section 6). **FIX-PROD-003 stays IN PROGRESS.**
