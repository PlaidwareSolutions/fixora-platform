# FIX-OBS-002 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-OBS-002.md` (metrics, error tracking and tracing abstraction; Wave 0, sequence 32 of 41, P0; owner `observability`; dependency FIX-PLAT-002, DONE).
**Branch and PR:** `req/FIX-OBS-002-telemetry`, from `main` after the FIX-OBS-001 reconciliation.
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3). The recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted by the engineering lead; implementation follows at once on this branch. The owner may object or redirect on this pull request at any time. Section 1.6 lists what is raised with the owner; none of it blocks the work.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Every deployable must answer what failed, how long it took, which request or workflow caused it, whether a backlog is growing and whether an integration is degraded (Constitution section 22); "logs alone are not sufficient for critical asynchronous backlog detection". The Initial Deployment Specification section 45 asks for metrics, error tracking, request tracing and correlation, worker job tracing and provider latency and error metrics, with `service_name`, `service_version` and `environment` on everything, and says "a specific vendor can be chosen later". Section 47 lists the initial platform metrics (HTTP request count, latency, error rate and status codes; worker processing duration, retries and failures; database, Redis and media families). The requirement asks for "vendor-neutral metrics/tracing/error-reporting abstractions", "an interface and test fake" while no vendor is fixed, and AC-01: "Test exporter receives service/version/environment telemetry."

Not decided anywhere and not invented here: the observability vendor, any account, DSN or spend (Constitution section 33 lists "final observability provider"); any vendor SDK, which would be a new external dependency; W3C `traceparent`, which the API & Contract Specification does not name (it fixes `X-Request-Id` and `X-Correlation-Id` only); sampling, retention and alert thresholds (Initial Deployment Specification section 48: "Thresholds are operational decisions and should be configurable"); whether error reports may carry a cause or stack (FIX-PLAT-002 finding V9). Business workflow health metrics are FIX-OBS-003's.

Sources read: Constitution sections 6, 13, 14, 17, 20, 21, 22, 25 and 33; Day-4 section 38; the Initial Deployment Specification sections 14, 18, 19, 29, 31 and 45 to 49; the source-of-truth `observability` block; the API & Contract Specification sections 4 and 29; the canonical event catalog section 29; the Client & Experience Standard section 29 and the app specifications' telemetry lines; the requirement, its prompt and FIX-OBS-003; the FIX-PLAT-002, FIX-PLAT-004, FIX-PLAT-005, FIX-PLAT-007, FIX-DATA-003, FIX-EVT-003 and FIX-OBS-001 records; `platform/observability`, `platform/errors`, `platform/adapters`, `platform/outbox`, `apps/api`, `apps/worker`.

### 1.2 Decisions

| ID | Decision | Option |
| --- | --- | --- |
| D1 | Placement | `src/telemetry.ts` in `@fixora/platform-observability` (the server observability package, beside the logger, the context and readiness): the instrument definitions, the span helper, the error reporter, the exporter port and three exporters. No new package, no vendor SDK, no external dependency, no configuration key, no endpoint. Adopted |
| D2 | Resource identity (AC-01) | `createTelemetry({ identity, exporter })` stamps every record with the deployable's `ServiceIdentity` (`service_name`, `service_version`, `environment`, Initial Deployment Specification section 45) and the ambient `correlation_id`, `request_id` and `causation_id`, so each metric point, span and error report names its service, version, environment and request. Adopted |
| D3 | Metrics | Counters and histograms are declared once with `defineCounter` and `defineHistogram`: a dotted lower-case name (`http.server.requests`), a unit (`1`, `ms`, `By`), a description and the closed set of label keys. A recording with an undeclared key, a value outside the label grammar (letters of either case, digits, `.`, `_`, `-`, at most 64) or a key naming an identifier (`*_id`) is refused, so a request, user or entity id can never become a metric label; identifiers belong to spans and logs. No series cap or threshold is chosen. Adopted |
| D4 | Tracing | `telemetry.span(name, fn)` times a unit of work and records a span with its id, its parent span (nested spans through the existing async context), its duration, `ok` or `error` with the stable code, and the request's correlation identifiers. Correlation stays the `X-Request-Id`/`X-Correlation-Id` propagation the platform already has; no `traceparent` header is adopted (section 1.6). Adopted |
| D5 | Error reporting | `telemetry.reportError(error, { operation })` records the error's code, category, status, retryable flag and owner from the taxonomy (`describeError`), never its message for an unexpected error, its cause or its stack (V9 stays open). Adopted |
| D6 | Exporters | The `TelemetryExporter` port (`export(record)`, never throws, never blocks the caller); `NOOP_EXPORTER`; `createMemoryExporter()` on `@fixora/platform-observability/testing`, the test exporter AC-01 names; `createLogExporter(logger)`, which writes each record as a `debug` line, so Day-1 telemetry is visible when an environment enables debug and costs nothing otherwise. A vendor exporter is an adapter added when the owner selects the vendor. An exporter that throws is isolated: telemetry never fails the operation it observes (FIX-PLAT-002's sink rule). Adopted |
| D7 | First emitters | The API pipeline records `http.server.requests` (counter) and `http.server.duration` (histogram, `ms`) with `operation` (the route's operation id; the label key avoids the `_id` suffix the identifier rule refuses), `method` and `status_class`, a span per request, and an error report for every unexpected failure; the worker records `outbox.dispatch.published`, `outbox.dispatch.failed` and `outbox.dispatch.parked` from each tick. Both compose the log exporter. The other hand-offs (statement latency, authentication and authorisation outcomes, provider latency, feature-flag exposure) are follow-ups for their owners, now that the instruments exist. Adopted |
| D8 | Tests | Unit: instrument definitions and every refusal; recordings carrying the identity and the correlation; spans nested, timed, failing with their code; error reports without message, cause or stack; exporter isolation; the memory and log exporters; the API pipeline's metrics, span and error report over `node:http`; the worker's tick metrics. Adopted |

Boundary check: no vendor, no new external dependency, no founder, legal or commercial threshold, no section 31 trigger, no change to sequence, infrastructure or spend, no security control relaxed.

### 1.3 Scope

Created: `platform/observability/src/telemetry.ts`, `src/testing.ts` (a new `./testing` entry), tests. Modified: `platform/observability/src/index.ts`, `package.json`, `README.md`; `apps/api/src/http/pipeline.ts` and `src/bootstrap.ts` with tests; `apps/worker/src/bootstrap.ts` with tests; the requirement record, the progress report (own rows), this record.

### 1.4 Design

```text
createTelemetry({ identity, exporter })
  counter(def).add(n, labels)      histogram(def).record(v, labels)
  span(name, fn)                   reportError(error, { operation })
    -> record { kind, name, ..., resource: { service_name, service_version, environment },
                correlation_id, request_id?, causation_id? }
    -> exporter.export(record)     NOOP | memory (tests) | log (debug lines) | vendor adapter (later)
```

### 1.5 Size and risks

Target about 1,000 lines, half tests. Risks: label discipline is enforced by key and value grammar, not by a cardinality cap, so an instrument whose label takes many distinct values would still produce many series; the declared label sets of D7 are bounded by construction (routes, methods, status classes), and the cap belongs with the vendor's limits.

### 1.6 Raised with the owner (not blocking)

- **The observability vendor and any SDK, account, DSN or spend.** Until then the log exporter is the Day-1 sink.
- **W3C Trace Context (`traceparent`).** Adopting it adds a header to the API contract; spans meanwhile correlate through the existing identifiers.
- **Error report depth (V9).** Whether reports may carry an error's cause or stack, and with what redaction.
- **Sampling and retention.**

## 2. Phase 2 implementation record (2026-11-01)

Implemented on `req/FIX-OBS-002-telemetry` from `main` `5065297`, in the same pull request (#110) as the plan, in two implementation commits: the abstraction and its first emitters, then the review fixes with this record. The section 1.2 decisions were adopted under the delegated-decision rule; D4, D5 and D7 were amended in review (section 2.7). Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0 against the local PostgreSQL 16 and Redis, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/observability/src/telemetry.ts`, `telemetry.test.ts` | D1 to D6: `createTelemetry`, `defineCounter`, `defineHistogram`, the span helper with its outcome hook, `reportError`, `TelemetryExporter`, `NOOP_EXPORTER`, `NOOP_TELEMETRY`, `createLogExporter`, `TELEMETRY_UNITS` |
| `platform/observability/src/testing.ts` | the test exporter of AC-01, `createMemoryExporter`, on a new `./testing` entry (lint-restricted to test files) |
| `apps/api/src/http/telemetry.ts`, `telemetry.test.ts` | D7: `http.server.requests`, `http.server.duration`, `requestLabels` folding labels into bounded sets |
| `apps/worker/src/telemetry.ts`, `telemetry.test.ts` | D7: the three dispatch counters and `tickRecorder` |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/observability/src/index.ts`, `index.test.ts`, `package.json`, `README.md` | the telemetry exports, the `./testing` entry, the "Telemetry" section |
| `apps/api/src/http/pipeline.ts`, `src/bootstrap.ts`, `README.md` | `deps.telemetry`; the request instruments, an `http.request` span marked `error` for a 5xx, an error report for an unexpected failure (a failed stream and the pipeline's own fallback path included), all guarded so telemetry never fails a request; a stream counted but not timed; the bootstrap composing the log exporter |
| `apps/worker/src/bootstrap.ts`, `README.md` | the tick recorder on the dispatcher's tick hook, the log exporter, one derived identity |
| `docs/requirements/wave-0/FIX-OBS-002.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, this record | status DONE with the eleven boxes ticked; this requirement's own rows only (IN PROGRESS, awaiting merge); section 2 |

No new package, vendor, SDK, external dependency, configuration key or endpoint.

### 2.3 Size

About 1,000 lines across 18 files, roughly half of them tests.

### 2.4 Tests

- `@fixora/platform-observability` unit: 7 new (82): instrument definitions and every refusal (name, unit, description, an identifier or duplicate label key); recordings stamped with service, version, environment and the request correlation (AC-01); an undeclared label, an out-of-grammar value and a negative count refused; spans nested through the async context, timed, and failing with their code; an error report carrying taxonomy facts only, never a message, cause or stack, and refusing an operation that is not a short token; an exporter that throws never failing the work; the log exporter writing debug lines only when debug is enabled.
- `@fixora/api` unit: 3 new (97): every request recording its count, duration and span with the identity and the request id, never its path; an unexpected failure reported by its code, its span marked `error`, a 4xx span `ok`, an unknown route labelled `unmatched`; label folding.
- `@fixora/worker` unit: 1 new (4): a tick recording published, failed and parked counts with the worker identity; an idle tick recording nothing.

### 2.5 Review

- `/code-review` (medium): ten findings, unverified, judged here. Applied: the request span was always `ok` (a span takes an outcome hook, and a 5xx marks it `error` with the code; D4 amended); the pipeline's fallback path emitted no telemetry (counted and reported); a telemetry fault could fail a request or a tick (every call site is guarded); a stream's lifetime skewed the latency histogram (streams are counted, not timed); the label grammar accepted either case while the plan said lower case (the plan and README now say either case, as methods and operation ids are); zero-valued tick records (skipped, counters built once); the made-up identity of the pipeline's default (a real `NOOP_TELEMETRY`); the worker derived its identity twice (once); the log exporter built every record even at info (it returns at once unless debug is enabled). Not applied, recorded: retryable 5xx failures are not error-reported, by design, since an outage shows in the `5xx` series without flooding error tracking.
- Adversarial review workflow (ultracode: four lenses, correctness, privacy and security, integration, tests and governance; nine findings, one refuter each): six confirmed, three refuted; several the same defect. Confirmed and applied: the span status and the fallback path (above); a failed stream counted as 5xx with no error report (now reported as `INTERNAL_UNEXPECTED`; D7 amended). Refuted but improved: an error report's operation was not checked against the token grammar (now refused unless a short token; D5 amended). Refuted: identifier-like label values under keys not ending in `_id` (D3's rule is by key, and every emitter's labels are bounded by construction); retryable failures not reported (by design, above).

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `vitest run` in `platform/observability`, `apps/api`, `apps/worker` | passed; 82, 97 and 4 tests |
| Root `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `contracts:validate`, `db:validate`, `events:validate`, `test:contract`, `test:integration --concurrency=1`; the CI workflow and planning-doc checkers; `pnpm progress-site:build` | all passed on the final tree |
| `node scripts/progress-metrics.mjs --check` | the branch-state findings only; they clear at the section 24 reconciliation |
| GitHub Actions `CI` on pull request #110 | the run on the final head is the merge precondition under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked; founder-facing DONE arrives at merge, followed by the section 24 reconciliation.
- ADR: none created or needed; no section 31 trigger.
- Decisions amended during review, within the delegated boundary: D4 (a span's outcome hook marks a 5xx request `error`); D5 (an error report's operation is a short token); D7 (a failed stream and the fallback path are reported; streams are counted, not timed).
- Raised with the owner, not blocking (section 1.6): the observability vendor and any SDK, account, DSN or spend; W3C `traceparent`; error report depth (V9); sampling and retention.
- Follow-ups: the earlier hand-offs now have instruments to use, each for its owner: statement latency and slow queries (FIX-DATA-003 T10), authentication and authorisation outcomes (FIX-PLAT-004, FIX-PLAT-005), provider latency and errors (each adapter), feature-flag exposure (FIX-PLAT-007, F-12); backlog, lag and business health metrics (FIX-OBS-003); a vendor exporter when the owner selects the vendor.
