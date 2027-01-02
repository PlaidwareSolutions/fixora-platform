# @fixora/platform-observability

Structured JSON logging and correlation/causation context for the Fixora backend deployables.
Created by **FIX-PLAT-002**; the third package under `platform/`. Server-only and
framework-neutral: it defines the log record, propagates context across asynchronous boundaries
and wires nothing.

| Item         | Value                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Directory    | `platform/observability` (Repository & Workspace Specification section 2)                                                                                                                                                |
| Entry point  | `@fixora/platform-observability`                                                                                                                                                                                         |
| Preset       | `@fixora/tsconfig/node.json`: the ambient context is `node:async_hooks` and identifiers come from `node:crypto`; never imported by a browser bundle                                                                      |
| Dependencies | `@fixora/platform-config` (runtime identity, `SecretValue`, `ConfigSummary`), `@fixora/platform-errors` (`toAppError`), `@fixora/shared-types`; no external dependency; tooling in `devDependencies` only                |
| Authority    | Architecture Constitution sections 6.11, 20.7 and 22; Day-4 section 38; Initial Deployment Specification sections 45 and 46; API & Contract Specification sections 4 to 6 and 29; Canonical Event Architecture section 9 |

## What it does

- **Writes** one JSON object per log line with the process identity (`service_name`,
  `service_version`, `environment`), the context of the current unit of work and the call's
  structured fields, through a sink the bootstrap chooses.
- **Carries** the context of a unit of work across `await`, timers, promises and microtasks with
  the Node.js runtime's `AsyncLocalStorage`, so every line written while a request or job runs
  carries its identifiers without them being passed down.
- **Continues** a journey into asynchronous work: the same `correlation_id`, and as
  `causation_id` whatever directly caused the new unit.
- **Reads and writes** the two standard correlation headers mechanically, without an HTTP
  framework.
- **Describes** a thrown value for the log through `@fixora/platform-errors`, exposing the
  stable facts of the error and nothing of its cause.
- **Redacts**, as defence in depth, secrets that reach it anyway.

It does not select a vendor or transport, read configuration or the environment, start a
process, install middleware, or emit metrics or traces.

## Bootstrap usage

```ts
import { loadServerConfig } from '@fixora/platform-config';
import {
  configSummaryFields,
  createLogger,
  createStdoutSink,
  serviceIdentityFrom,
} from '@fixora/platform-observability';

const { config, summary } = loadServerConfig({ source: process.env });
const logger = createLogger({
  identity: serviceIdentityFrom(config.runtime), // SERVICE_NAME, SERVICE_VERSION, APP_ENV
  sink: createStdoutSink(), // JSON lines; the platform captures stdout
  level: 'info', // an injected option; how an operator sets it is the bootstrap's decision
});
logger.info('configuration loaded', configSummaryFields(summary)); // key statuses, never a value
```

The bootstrap that owns the process writes this: FIX-API-001 for `fixora-api`; FIX-DEP-001 for the
`fixora-ai-worker` placeholder (`apps/ai-worker/src/bootstrap.ts`), whose AI and media processing
has no owner yet; the worker bootstrap remains the gap recorded by FIX-REPO-002. Nothing else here
is wired.

## A unit of work

```ts
import {
  continueCorrelation,
  createRequestContext,
  correlationHeaders,
  extendContext,
  readCorrelationHeaders,
  runWithContext,
} from '@fixora/platform-observability';

// At the HTTP edge (the handler of FIX-API-001):
const { context, generated, rejected } = createRequestContext(
  readCorrelationHeaders((name) => request.headers[name]),
);
await runWithContext(context, async () => {
  logger.info('request received'); // carries request_id and correlation_id
  await extendContext({ work_order_id }, () => approveScope()); // nested unit adds its identifier
  // ... toErrorResponse(thrown, context) on failure; context is structurally an ErrorMeta
});
response.setHeaders(correlationHeaders(context));

// Handing work to the outbox / a job (the dispatcher of FIX-EVT-003, the queue of FIX-DATA-005):
const carrier = continueCorrelation(context, { causation_id: context.request_id });
// store carrier.correlation_id and carrier.causation_id on the row or payload

// In the worker (its bootstrap or consumer loop):
await runWithContext({ ...carrier, job_id, job_type, attempt }, () => handle(job));
```

- `correlation_id` connects the end-to-end business journey and is copied unchanged across every
  boundary; `causation_id` names the request, command or event that directly caused the current
  unit, where known (Canonical Event Architecture section 9). `request_id` identifies one HTTP
  request; jobs carry `job_id` and `attempt` from the queue contract instead.
- A missing inbound identifier is generated with `randomUUID`, which API & Contract Specification
  section 4 permits; `generated` names which. A supplied non-blank identifier is accepted as it
  is: no grammar is imposed, and whether an inbound value should be trusted, normalised or
  replaced is HTTP boundary policy owned by FIX-API-001.
- An identifier longer than `MAX_IDENTIFIER_LENGTH` (256 characters) is refused by an
  implementation safety bound that protects the logger and header boundary, not by policy;
  `createRequestContext` replaces it and names it in `rejected`, and a context that carries one
  is refused with a `TypeError`.
- A context is validated when it is established (`runWithContext`, `extendContext`) and frozen;
  a unit with no inbound journey, such as a scheduled job, establishes a fresh `correlation_id` of
  its own.

## Writing a line

```ts
const commerce = logger.child({ domain: 'commerce' });
commerce.info('payment authorized', { payment_id, amount_minor: 12500, currency: 'USD' });
commerce.error('payment authorization failed', { ...describeError(caught), duration_ms });
```

- Four levels: `debug`, `info`, `warn`, `error`. The minimum is a construction option; `info` by
  default. A disabled level touches neither the sink nor the fields.
- Fields are **log-safe structured data** (`LogFields`): strings, numbers, booleans, `null`,
  arrays and plain objects of them. A `Date` becomes an ISO string in the caller's hands; a thrown
  value goes through `describeError`, never into a field. The type steers TypeScript callers; the
  normaliser beneath survives whatever a JavaScript caller or an unsafe cast hands it.
- A child adds bindings, scalars such as `domain`, `aggregate_type` or `work_order_id`, and shares
  sink, level, identity and clock. Precedence, lowest to highest: bindings, the ambient context,
  the call's fields.
- **Reserved structural fields** `timestamp`, `level`, `message`, `service_name`,
  `service_version` and `environment` are the logger's. A binding or a context that names one is
  refused with a `TypeError`; a per-call field that names one is ignored.

## The record

```json
{
  "timestamp": "2026-09-29T12:00:00.000Z",
  "level": "error",
  "message": "job failed",
  "service_name": "fixora-worker",
  "service_version": "build-123",
  "environment": "staging",
  "correlation_id": "journey-abc",
  "causation_id": "req-1",
  "job_id": "job-42",
  "error_code": "OUTBOX_DISPATCH_FAILED",
  "error": {
    "code": "OUTBOX_DISPATCH_FAILED",
    "category": "QUEUE",
    "status": 503,
    "retryable": true,
    "owner": "FIX-EVT-003",
    "message": "The event could not be dispatched.",
    "details": { "event_id": "evt-9" }
  },
  "duration_ms": 12
}
```

Structural fields first, in that order, then everything merged from bindings, context and
fields. The identity key names follow Initial Deployment Specification section 45; Day-4 section
38 names the same three `environment`, `service` and `version`, a discrepancy recorded, not
resolved, by FIX-PLAT-002. The context vocabulary is Day-4 section 38, Initial Deployment
Specification sections 18 and 46, API & Contract Specification section 29 and the domain
specifications' section 19: `request_id`, `correlation_id`, `causation_id`, `actor_id`,
`market_id`, `property_id`, `diagnostic_case_id`, `service_request_id`, `work_order_id`,
`technician_id`, `payment_id`, `domain`, `aggregate_type`, `aggregate_id`, `job_id`, `job_type`,
`attempt`, `operation`, `result`, `duration_ms`, `error_code`. Any further scalar identifier is
added by the code that knows it.

## Errors in the log

`describeError(value)` normalises any thrown value through `toAppError` of
`@fixora/platform-errors`: an `AppError` logs its own definition, anything else logs as
`INTERNAL_UNEXPECTED`. The result is `error_code` at the top level and an `error` block with
`code`, `category` (the declared property, never inferred from the code text), `status`,
`retryable`, `owner`, the definition's fixed message and, when present, the occurrence's
client-visible `details` after the same normalisation and redaction as any field. A field name the
caller made up (`unknownFields` of the `AppError`) is not repeated: it is taken out of
`details.fields` and counted in `details.unknown_fields`. The answer to the caller still names it.

**Not serialised, by decision**: `Error.cause`, a cause chain, an original exception's message,
class name or stack. PLAT-003 keeps the cause on the error for a diagnostic path no requirement
owns yet; richer exception reporting is a later, explicitly owned observability decision, and
this logger does not emit it. An `Error` that reaches a field by mistake yields `{ "name": ... }`
only.

## Data safety

Logs are a server-internal sink and still must not hold sensitive content: **callers must not
place secrets, credentials, tokens, RESTRICTED data, raw provider payloads, media, documents or
other sensitive content in a log line** (Architecture Constitution section 20.7; Initial
Deployment Specification section 46; Data Architecture section 9, where classification drives
logging). What a line carries is decided with the code that writes it.

The redaction below is **defence in depth, not permission to log sensitive data**, and it does
not make an arbitrary sensitive string safe to log:

- a `SecretValue` of `@fixora/platform-config` prints as `[REDACTED]` at any depth; `reveal()` is
  never called;
- a key that names a credential is redacted at any depth, compared case-insensitively with `-`
  read as `_`: `password`, `passwd`, `secret`, `client_secret`, `token`, `access_token`,
  `refresh_token`, `id_token`, `jwt`, `api_key`, `apikey`, `authorization`,
  `proxy_authorization`, `cookie`, `set_cookie`, `private_key`, `credential`, `credentials`,
  `dsn`, and any key ending in `_secret`, `_token`, `_password`, `_passwd`, `_private_key`,
  `_secret_key`, `_access_key`, `_api_key`, `_credential`, `_credentials` or `_dsn`; `_key`
  alone is not a suffix, so `object_key` and `idempotency_key` stay; a boolean or `null` under
  such a key passes, because one bit cannot carry a credential and the startup summary's
  `secret: true` flag is exactly that;
- inside any string, including the message, `scheme://user:password@host` loses its user-info and
  `Bearer <value>` and `Basic <value>` lose the value.

## Implementation safety bounds

To bound resource consumption, and for no other reason, the normaliser cuts and marks: a
container nested deeper than 8 levels becomes `"[truncated]"`; a string keeps 4096 characters
and ends in `[truncated]`; an array or object keeps 200 entries and carries one `[truncated]`
marker; a circular reference becomes `"[circular]"`; a property whose getter throws, a value
whose keys cannot be listed and a `toJSON` that throws or returns its owner become
`"[unserializable]"`. These are implementation constants of this package, not business, security
or product policy, and nothing cut is silently dropped.

## Failure behaviour

- `createLogger`, `child`, `runWithContext`, `extendContext`, `createRequestContext` with a bad
  generator and `continueCorrelation` fail fast with a `TypeError` on a programming error.
- A log call never throws, whatever it is handed: hostile proxies, throwing getters, circular
  structures, a non-string message or a broken clock.
- A sink that throws never fails the operation that logged: the error goes to the optional
  `onSinkError` hook, and a hook that throws is contained as well.
- The stdout sink writes best effort; nothing is buffered or retried here.

## An error nobody caught

`installUncaughtHandler({ service, source })` of `@fixora/platform-observability/uncaught` is the first
import of every backend `main.ts` (through its own `uncaught.ts`). It writes one safe line, tells the
error reporter and ends the process with code 1, at once: see
`docs/implementation/uncaught-error-output-plan.md`. To find the cause, take `positions` and
`service_version` of the line: the file and line of the built code of that commit. Never add a listener
for `uncaughtException` or `unhandledRejection` elsewhere.

The web applications install `@fixora/platform-observability/web-server-errors` in
`src/instrumentation.ts` instead: the same closed lists, and the process goes on
(`docs/implementation/web-uncaught-output-plan.md`).

## Readiness (FIX-OBS-001)

`evaluateReadiness(checks, { timeoutMs })` runs a deployable's readiness checks concurrently under one
bound: each `HealthCheck` is a name (lower-case letters, digits, `_`) and a `run(signal)` that resolves
when the dependency is usable. Each reports `pass`, `fail` (with the rejection's stable `code` when it
carried one, never its message) or `timeout` (its signal aborts at the bound); the report is ready only
when every check passes. It never rejects for a failing check, and does no I/O of its own: the API
supplies the database checks, the worker the database and Redis checks.

## Telemetry (FIX-OBS-002)

Vendor-neutral metrics, spans and error reports. `createTelemetry({ identity, exporter })` stamps
every record with the deployable's `service_name`, `service_version` and `environment` and the ambient
`correlation_id`, `request_id` and `causation_id`.

- **Metrics.** Declare each instrument once: `defineCounter`, `defineHistogram` or `defineGauge` (a
  level that goes up and down, set with `gauge(def).set(value, labels)`; FIX-OBS-003) with a dotted
  lower-case name (`http.server.requests`), a unit (`1`, `ms`, `By`), a description and the closed set
  of label keys. A label key naming an identifier (`*_id`, `id`) is refused at definition, and a
  recording with an undeclared key or a value outside the label grammar (letters, digits, `.`, `_`,
  `-`, at most 64) is refused, so a request, user or entity id never becomes a metric series:
  identifiers belong to spans and logs.
- **Spans.** `telemetry.span(name, fn)` times the work, nests under the current span through the async
  context, and records `ok` or `error` with the stable code. Correlation is the platform's
  `X-Request-Id`/`X-Correlation-Id`; no `traceparent` header is adopted (an owner decision).
- **Error reports.** `telemetry.reportError(error, { operation })` records the taxonomy facts only:
  code, category, status, retryable, owner. Never a message, a cause or a stack (finding V9 stays
  open).
- **Exporters.** `TelemetryExporter.export(record)` must not block; one that throws is isolated, so
  telemetry never fails the operation it observes. `NOOP_EXPORTER`; `createLogExporter(logger)`, the
  Day-1 sink, one `debug` line per record; `createMemoryExporter()` on
  `@fixora/platform-observability/testing` (test files only). A vendor exporter is an adapter added
  when the owner selects the vendor (Constitution section 33).

## Workflow health (FIX-OBS-003)

Telemetry must answer "is there a backlog?" and "does a human need to act?" from metrics, not logs
alone (Constitution section 22). The platform's own workflow health, recorded by `fixora-worker`
(counters and the histogram from each dispatch tick, gauges sampled at the dispatch poll interval;
since FIX-DATA-007 also the scheduler's and the retention expiry job's instruments, recorded per run.
`data_class` is the retention class id and `job` the scheduled job name, both closed sets fixed in
source):

| Metric                                            | Kind      | Unit | Labels                     | Source                                                                                                                                                                     |
| ------------------------------------------------- | --------- | ---- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outbox.dispatch.published`, `.failed`, `.parked` | counter   | `1`  | none                       | the tick result                                                                                                                                                            |
| `outbox.dispatch.latency`                         | histogram | `ms` | none                       | each published row, `recorded_at` to publication                                                                                                                           |
| `outbox.backlog.pending`                          | gauge     | `1`  | none                       | `readOutboxHealth`: rows due now or waiting for a retry                                                                                                                    |
| `outbox.backlog.parked`                           | gauge     | `1`  | none                       | `readOutboxHealth`: rows parked after their last attempt                                                                                                                   |
| `outbox.backlog.oldest_age`                       | gauge     | `ms` | none                       | `readOutboxHealth`: age of the oldest pending row, 0 when none                                                                                                             |
| `jobs.failures.open`                              | gauge     | `1`  | none                       | `readOutboxHealth`: open `platform.job_failures` rows                                                                                                                      |
| `queue.jobs`                                      | gauge     | `1`  | `queue`, `state`           | `createQueueDepthReader`: BullMQ counts per approved queue                                                                                                                 |
| `scheduler.ticks.skipped`                         | counter   | `1`  | `job`                      | `@fixora/platform-scheduler` (FIX-DATA-007): a tick that found the job's lease held by another instance                                                                    |
| `scheduler.run.duration`                          | histogram | `ms` | `job`, `outcome`           | `@fixora/platform-scheduler`: each run, from start to its recorded outcome                                                                                                 |
| `scheduler.last_success.age`                      | gauge     | `ms` | `job`                      | `@fixora/platform-scheduler`: time since the job's last `succeeded` run, read from its run-state row on every tick (skipped ones included); absent until the first success |
| `retention.rows.expired`                          | counter   | `1`  | `data_class`               | `@fixora/platform-retention` (FIX-DATA-007): rows deleted by each committed expiry batch                                                                                   |
| `retention.class.failures`                        | counter   | `1`  | `data_class`, `error_code` | `@fixora/platform-retention`: a class whose batch failed and rolled back in a run                                                                                          |
| `retention.overdue.oldest_age`                    | gauge     | `ms` | `data_class`               | `@fixora/platform-retention`: how long the oldest row still past its window has been due, 0 when none, after each class's run                                              |
| `engagement.notification.failed_final`            | gauge     | `1`  | `channel`                  | Engagement (G-ENG-005-3): notices in `FAILED_FINAL`; cumulative (see below), every channel set, zero included                                                              |
| `engagement.notification.failed_final.oldest_age` | gauge     | `ms` | `channel`                  | Engagement: age of the oldest `FAILED_FINAL` notice since its state change, 0 when none                                                                                    |
| `engagement.notification.needs_person`            | gauge     | `1`  | `channel`                  | Engagement: `SENT` notices whose latest attempt holds an answer that can never be mapped (`UNKNOWN` or outside the vocabulary)                                             |
| `engagement.notification.needs_person.oldest_age` | gauge     | `ms` | `channel`                  | Engagement: age of the oldest such answer, 0 when none                                                                                                                     |

The four `engagement.notification.*` gauges are **cumulative** today: `FAILED_FINAL` is terminal, an
unmapped answer is a dead end, no command records a resolution (G-ENG-005-1) and Engagement's
notification retention is deferred, so neither backlog can clear. Read the count's **rise** (its
rate or the delta between samples) as the signal; the level and `.oldest_age` (in effect the age of
the first such notice ever) say nothing on their own until resolved notices leave the read.

The convention every domain follows for its own workflow health (the Operations domain
specification asks each for state-machine backlog, command failures, event lag and business
exceptions):

- **Owned and sampled by the domain.** The owning domain reads its own tables in its own deployable;
  no other domain or the worker reads them for it.
- **Gauges per backlog state.** `<domain>.<aggregate>.<state>` for the count and
  `<domain>.<aggregate>.<state>.oldest_age` (`ms`) for the age of the oldest item in that state, for every state in which work can wait.
- **Failures as counters.** `<domain>.<command>.failed` labelled by the stable `error_code`, never by
  an identifier.
- **Bounded labels.** State names, queue names, error codes and similar closed sets only; the label
  rules above refuse identifiers.
- **No threshold in code.** Every "stuck", backlog-age or failure threshold is an operational
  decision (Initial Deployment Specification section 48) and, when chosen, a governed policy value in
  `@fixora/platform-policy`, never a code constant. Alert routing and the moment a failure opens an
  Operations case are owner decisions not yet taken.
- **Reserved for the consumer runner.** `events.consumer.lag`, `events.consumer.failures`,
  `events.consumer.duplicates` and `events.consumer.unknown_versions` (canonical event catalog section 29) are recorded by the consumer runner when the first registered consumer brings it.

Until the owner selects a vendor these metrics reach only the `debug` log, which the Constitution
calls insufficient on its own; the instruments are ready for the vendor exporter.

## Boundaries

- Consumed only through its entry point; the workspace validator and the architecture suite
  enforce the package contract. It imports no domain (`ARCH_FOUNDATION_DOMAIN_IMPORT`).
- No console output: `no-console` is an error repository-wide; the stdout sink writes to the
  stream directly.
- HTTP framework, middleware, request log line and response headers: FIX-API-001. Browser header
  attachment: FIX-API-002 in `@fixora/api-client`. Browser reporting and the metrics, tracing and
  error-tracking abstractions with their vendor adapters and `OBSERVABILITY_*` variables:
  FIX-OBS-002, which also owns `packages/observability`. Health: FIX-OBS-001. Outbox and job
  carriers: FIX-EVT-002, FIX-EVT-003, FIX-DATA-005. Audit: FIX-SEC-003. Browser import gate:
  FIX-SEC-001 (`ARCH_BROWSER_SERVER_IMPORT`; this package extends the Node.js preset and is
  server-only by that evidence).
