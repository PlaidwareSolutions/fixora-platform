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
| D3 | Metrics | Counters and histograms are declared once with `defineCounter` and `defineHistogram`: a dotted lower-case name (`http.server.requests`), a unit (`1`, `ms`, `By`), a description and the closed set of label keys. A recording with an undeclared key, a value outside the label grammar (lower-case letters, digits, `.`, `_`, `-`, at most 64) or a key naming an identifier (`*_id`) is refused, so a request, user or entity id can never become a metric label; identifiers belong to spans and logs. No series cap or threshold is chosen. Adopted |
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

## 2. Phase 2 implementation record

Appended after the implementation is verified.
