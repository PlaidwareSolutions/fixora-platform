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

Appended after the implementation is verified.
