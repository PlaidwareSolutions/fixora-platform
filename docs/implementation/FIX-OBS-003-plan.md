# FIX-OBS-003 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-OBS-003.md` (business workflow health metrics foundation; Wave 0, sequence 33 of 41, P0; owner `observability`; dependencies FIX-OBS-002 and FIX-EVT-003, both DONE).
**Branch and PR:** `req/FIX-OBS-003-workflow-health`, from `main` after the FIX-OBS-002 reconciliation.
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3). The recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted by the engineering lead; implementation follows at once on this branch. The owner may object or redirect on this pull request at any time. Section 1.6 lists what is raised with the owner; none of it blocks the work.

## 1. Phase 1 plan (2026-11-01)

### 1.1 Understanding

Telemetry must answer "is there a queue/backlog?" and "is human intervention required?", and "logs alone are not sufficient for critical asynchronous backlog detection" (Constitution section 22). AC-01 asks that "Outbox/queue lag and failures are observable". The canonical event catalog section 29 names the metrics: outbox unpublished count, oldest unpublished age, dispatch latency, consumer lag, consumer retry and failure, duplicate count, unknown version count, dead-letter count. The Initial Deployment Specification section 47 adds worker queue depth and oldest-job age, the Deployment Manifest uses "queue depth/oldest age" as worker scaling signals, and section 48 lists the business health metrics of later domains with "Thresholds are operational decisions and should be configurable". The Operations domain asks every domain for "state-machine backlog, command failures, event/outbox lag and business exceptions".

What exists: `readOutboxBacklog` (unpublished count and oldest), the dispatcher's tick results and its parking into `platform.job_failures`, the BullMQ queues of `@fixora/platform-queues`, and FIX-OBS-002's telemetry with counters and histograms. What is missing: an instrument for a level that goes down (a gauge), a sampler of the backlog, the dead-letter count, dispatch latency and the queue depth, and the convention the later domains follow. What cannot exist yet: consumer lag, consumer retries, duplicates and unknown versions, because no consumer runner exists (FIX-EVT-003 deferred it to the first registered consumer).

Not decided anywhere and not invented here: every alert and "stuck" threshold (section 48), alert routing, the observability vendor, the retention of metrics and of resolved failure rows, and what makes a failure "operationally material" for an OpsCase. These stay with the owner.

Sources read: Constitution sections 3, 6, 13, 22 and 33; the Initial Deployment Specification sections 18, 19, 47, 48 and 63; the Deployment Manifest section 13; the canonical event catalog section 29; the Data Architecture; the Operations domain specification and the Operations app specification; the requirement and its prompt; the FIX-EVT-002, FIX-EVT-003, FIX-EVT-004 and FIX-OBS-002 records; `platform/outbox`, `platform/queues`, `platform/observability`, `platform/policy`, `apps/worker`.

### 1.2 Decisions

| ID | Decision | Option |
| --- | --- | --- |
| D1 | Gauge | `defineGauge` and `Gauge.set(value, labels)` join FIX-OBS-002's instruments in `@fixora/platform-observability` (`instrument: 'gauge'` in the record), for a level that goes up and down: a backlog, an age, a count of open failures. Same name, unit and label rules. Adopted |
| D2 | Outbox health read | `readOutboxHealth(tx)` in `@fixora/platform-outbox`: in one statement, the rows still due or retrying, the rows parked, the oldest of the former, and the open `platform.job_failures` rows, each served by an existing index. Parked rows are counted apart so a parked row does not inflate the age of the live backlog. Adopted |
| D3 | Dispatch latency | The dispatcher's tick result gains each published row's latency (recorded to published, in milliseconds), so the worker records `outbox.dispatch.latency` as a histogram. Adopted |
| D4 | Queue depth | `readQueueDepth(connection, environment)` in `@fixora/platform-queues`: BullMQ's own job counts (waiting, active, delayed, failed) for each approved queue, through the adapter that already owns BullMQ. Adopted |
| D5 | Sampler | The worker samples after each dispatch tick, which already runs at the configured poll interval, so no new interval is chosen: `outbox.backlog.pending`, `outbox.backlog.parked`, `outbox.backlog.oldest_age` (ms), `jobs.failures.open`, and `queue.jobs` labelled by `queue` and `state`. A failed sample is logged and never stops dispatch. With several worker replicas each reports the same shared level, which a backend deduplicates by the identity it carries. Adopted |
| D6 | Conventions for later domains | The README of `@fixora/platform-observability` sets the convention each domain follows for its workflow health (Operations domain specification): a gauge per backlog state, `<domain>.<aggregate>.<state>` with `count` and `oldest_age` metrics, sampled by the owning domain from its own tables, labels bounded by state names, and every threshold a governed policy value (`@fixora/platform-policy`), never a code constant. Adopted |
| D7 | Not available yet | Consumer lag, consumer retries, duplicates and unknown versions wait for the consumer runner; the convention names them (`events.consumer.lag`, `events.consumer.failures`, `events.consumer.duplicates`, `events.consumer.unknown_versions`) so it records them when it arrives. Adopted |
| D8 | Tests | Unit: the gauge and its refusals; the sampler recording every metric with the worker identity, and a failed read not stopping the tick; the latency in tick results. Integration against PostgreSQL and Redis: `readOutboxHealth` on seeded due, retrying and parked rows and open failures (a parked row raising the parked and open-failure counts, not the pending age: the deliberate failure of AC-03); `readQueueDepth` on a real queue. Adopted |

Boundary check: no vendor, no new external dependency, no threshold, no alert, no section 31 trigger, no change to sequence, infrastructure or spend, no security control relaxed.

### 1.3 Scope

Modified: `platform/observability/src/telemetry.ts`, `index.ts`, `README.md` with tests; `platform/outbox/src/{backlog,sql,dispatcher,index}.ts`, `README.md` with tests and an integration test; `platform/queues/src/{index}.ts`, a new `src/depth.ts`, `README.md` with tests and an integration test; `apps/worker/src/{telemetry,bootstrap}.ts`, `README.md` with tests; the requirement record, the progress report (own rows), this record.

### 1.4 Design

```text
fixora-worker, after each dispatch tick (the configured poll interval):
  tick result      -> outbox.dispatch.{published,failed,parked} (counters), outbox.dispatch.latency (histogram)
  readOutboxHealth -> outbox.backlog.{pending,parked} (gauges), outbox.backlog.oldest_age (gauge, ms),
                      jobs.failures.open (gauge)
  readQueueDepth   -> queue.jobs{queue, state} (gauge)
  -> telemetry exporter (the log at debug until a vendor is chosen)
```

### 1.5 Size and risks

Target about 900 lines, half tests. Risks: until a vendor is chosen the metrics reach only the debug log, which the Constitution calls insufficient for backlog detection on its own; the instruments are ready for the vendor exporter, and the choice is the owner's (section 1.6).

### 1.6 Raised with the owner (not blocking)

- **Thresholds and alerting.** Every "stuck", backlog-age or failure threshold, where alerts go, and when a failure opens an OpsCase.
- **The metrics backend.** Without one, these metrics reach only the debug log.
- **Retention** of metrics and of resolved `platform.job_failures` rows.

## 2. Phase 2 implementation record

Implemented on `req/FIX-OBS-003-workflow-health` from `main` `dd467c3` (with `main` `93269f2`, the CI tooling of pull request #112, merged in), in the same pull request (#113) as the plan, in two implementation commits: the foundation, then the review fixes with this record. The section 1.2 decisions were adopted under the delegated-decision rule; D2, D4 and D5 were amended in review (section 2.7). Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0 against the local PostgreSQL 16 and Redis, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/queues/src/depth.ts`, `depth.test.ts` | D4: `createQueueDepthReader`, `QUEUE_JOB_STATES` and their types |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/observability/src/telemetry.ts`, `index.ts`, tests, `README.md` | D1: `defineGauge`, `Gauge`, `telemetry.gauge` and `NOOP_TELEMETRY.gauge`; D6 and D7: the "Workflow health" section with the metric table and the convention for later domains |
| `platform/outbox/src/sql.ts`, `backlog.ts`, `index.ts`, tests, `README.md` | D2: `OUTBOX_HEALTH_SQL` and `readOutboxHealth`, the count and timestamp parsing shared with `readOutboxBacklog`; the integration test's pending, retrying, parked and retried states |
| `platform/outbox/src/dispatcher.ts`, `dispatcher.test.ts` | D3: `TickResult.latenciesMs`, `recorded_at` to publication for each published row |
| `platform/queues/src/bullmq-publisher.ts`, `index.ts`, tests, `README.md` | `observeQueueErrors`, the queue error logging the publisher and the depth reader share (internal); the depth reader's exports; a real-Redis depth test |
| `apps/worker/src/telemetry.ts`, `bootstrap.ts`, `package.json`, tests, `README.md` | D3 and D5: `outbox.dispatch.latency`, the five gauges, `workflowHealthSampler`; the bootstrap samples on its own timer at the poll interval, guards the queue read with the publisher's availability, drains before closing, and takes a `telemetryExporter` hook for the smoke test; `@fixora/platform-errors` as a dependency (for `REDIS_UNAVAILABLE`) |
| `docs/requirements/wave-0/FIX-OBS-003.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, this record | status DONE with the eleven boxes ticked; this requirement's own rows only (IN PROGRESS, awaiting merge); section 2 |

No new package, vendor, SDK, external dependency, configuration key, endpoint, migration or index.

### 2.3 Size

About 1,100 lines across 27 files, roughly half of them tests.

### 2.4 Tests

- `@fixora/platform-observability` unit: 1 new (83): a gauge set with its labels and identity, the kind checked, a non-finite value and an identifier label refused.
- `@fixora/platform-outbox` unit (39): the tick results carry exact latencies (rows recorded at 09:15:01 and 09:15:02, published at 12:00:00) and an empty list when nothing was published. Integration (11): `readOutboxHealth` on a row due, then waiting for its retry, then parked (the deliberate failure of AC-03: the parked and open-failure counts rise, the pending count and the age of the live backlog do not), then retried.
- `@fixora/platform-queues` unit: 3 new (25): every approved queue read under the environment prefix, each opened once, missing states as 0; a failed or malformed reading is `REDIS_COMMAND_FAILED`; a queue whose read failed is reopened. Integration: 1 new (7): waiting, prioritized and delayed jobs counted on a real Redis under a run-specific prefix.
- `@fixora/worker` unit: 5 new (9): the latency histogram; the gauges recorded with the worker identity; no pending row is an age of 0 and each read runs once at a time; a failed read still records the other and is logged once by its code and once on recovery, never with its message; a hung read bounded, the other still recording, drain resolving; a telemetry fault not taken for a read failure; a bad bound refused. Smoke (1): the real bootstrap records all five gauges from the real database and Redis and logs no failed sample (AC-01).

### 2.5 Review

- `/code-review` (medium, over `dd467c3..50e433b`): nine findings, unverified, judged here. Applied: a queue read during a Redis outage never settled, so shutdown hung on the drain (each read is bounded by `OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS`, and skipped as `REDIS_UNAVAILABLE` while the connection reconnects); one hung read froze both reads' gauges (each read has its own single-flight slot); a telemetry fault was logged as a read failure (recording is separated and guarded); the health statement read the unpublished rows three times (one pass with `FILTER`); duplicated parsing in `backlog.ts` and duplicated queue error logging (shared helpers); BullMQ's `prioritized` and `waiting-children` states were not counted (added; BullMQ 6 keeps paused jobs in `waiting`). Not applied, recorded: sampling at the dispatch poll interval rather than a slower cadence of its own, because no source defines a sampling interval and none is invented, the statement is one indexed pass, and the log exporter does nothing below `debug`; the reader's own BullMQ `Queue` objects beside the publisher's, which are light and share the one connection. Out of this requirement: the CI checker binds the documentation-only condition to any step with `id: scope` rather than to the `pnpm ci:prepare` step (pull request #112's code; follow-up).
- Adversarial review workflow (four lenses, concurrency and lifecycle, SQL and data, security and log safety, conformance; one verifier per lens, which ran the code against a real Redis where it settled a question): eleven findings, eight confirmed, three refuted. Confirmed and applied, beyond the two above: a BullMQ queue whose first connect failed kept failing after Redis recovered (the reader closes and reopens a queue whose read failed); the sampler ran only from a successful tick, so a database outage recorded nothing, not even the queue depth (it runs on its own timer at the poll interval; D5 amended); the smoke test's sampler assertion was vacuous at the info log level (the bootstrap takes a test exporter, and the smoke test asserts every gauge); the README claimed replicas were told apart by their identity, which has no instance field (reworded); the retrying state was not asserted (added). Refuted: missing unit tests of the health parser's refusals (the shared parser is unit-tested through `readOutboxBacklog`, and a renamed column fails the integration suite); the integration suite's clamped latencies (the unit suite asserts exact values); the depth reader's per-queue error listeners (the publisher's pattern, required by BullMQ, and log-safe).

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `vitest run` in `platform/observability`, `platform/outbox`, `platform/queues`, `apps/worker` | passed; 83, 39, 25 and 9 tests |
| Root `pnpm format:check`, `lint`, `typecheck`, `build`, `test`, `test:architecture`, `bundles:check`, `contracts:validate`, `db:validate`, `events:validate`, `test:contract`, `test:integration --concurrency=1`; the CI workflow and planning-doc checkers | all passed on the final tree; integration 23 of 23 tasks |
| `node scripts/progress-metrics.mjs --check` | the branch-state findings only (the report cites `main` before #112, and `next` moves at merge); they clear at the section 24 reconciliation |
| GitHub Actions `CI` on pull request #113 | the run on the final head is the merge precondition under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked; founder-facing DONE arrives at merge, followed by the section 24 reconciliation.
- ADR: none created or needed; no section 31 trigger.
- Decisions amended during review, within the delegated boundary: D2 (one pass over the unpublished rows); D4 (a reader object, `createQueueDepthReader`, that keeps its queues and reopens a failed one, and six states rather than four); D5 (the sampler runs on its own timer at the dispatch poll interval, each read independent and bounded by the publish timeout, the queue read skipped while Redis reconnects).
- Raised with the owner, not blocking (section 1.6): thresholds and alerting, the metrics backend, retention.
- Follow-ups: the consumer metrics of D7 with the consumer runner; each later domain's workflow health under the D6 convention; a vendor exporter when the owner selects the vendor; the CI checker's `id: scope` binding (tooling).
