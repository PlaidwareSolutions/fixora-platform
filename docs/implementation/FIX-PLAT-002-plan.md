# FIX-PLAT-002 - Implementation Record

**Requirement:** FIX-PLAT-002 - Structured logging and correlation context
**Wave / Sequence:** 0 - Platform Foundation / 08 of 41
**Branch:** `req/FIX-PLAT-002` (created from `main` commit `317d3e0`)
**Plan approved:** 2026-09-29, with the decisions S-1 to S-16 as amended and the guardrails of section 1.3
**Status:** VERIFIED AND APPROVED; requirement record DONE, commit and merge pending. Implemented
and verified on the branch on 2026-09-29 with the requirement status IN_PROGRESS. The Phase 4
completion report was reviewed and approved on 2026-09-29, including the seven documented
implementation deviations of section 2.7; per S-16 the requirement record was then transitioned to
DONE, with its eleven acceptance-criteria and Definition-of-Done boxes ticked after verifying each
against the evidence, after that approval and before the ID-first implementation commit. At the
moment this record was prepared the implementation commit was still pending, as were the pull
request and the merge to `main`. The co-founder progress report is untouched on this branch and
marks the requirement DONE only after merge.

This record exists because the Repository & Workspace Specification section 11 places implementation
plans at `docs/implementation/<requirement-id>-plan.md`. It does not override architecture
authority. The Master Requirements Catalog is not modified.

## 1. Approved Plan

### 1.1 Understanding

Give the backend deployables one structured JSON log record carrying the service identity and the
identifiers that trace a customer problem end to end, and one correlation/causation context model
that survives asynchronous boundaries inside a process and is handed across processes through the
carriers other requirements own. The package declares the mechanism: the record, four levels, a
logger with children, a sink interface with a test fake and a JSON-line writer, the ambient context
store on the Node.js runtime's `AsyncLocalStorage`, mechanical helpers for the two correlation
headers, continuation of a journey into asynchronous work, the explicit error path through
`@fixora/platform-errors`, and defence-in-depth redaction. Nothing is wired: the request handler
and HTTP boundary policy are FIX-API-001's, the worker bootstraps are the recorded unowned gap,
metrics, tracing and error tracking are FIX-OBS-002's, and no vendor, transport, environment
variable or retention, sampling or alerting value is selected.

### 1.2 Sources read

CLAUDE.md; the Architecture Constitution (sections 6, 14, 20, 21, 22, 31, 33); the Engineering
Operating Manual; the Build System Reference; the Repository & Workspace Specification; the Day-4
Target Architecture (sections 12.1, 13, 38, 40, 55, 58); the Initial Deployment Specification
(sections 7, 14, 18, 19, 29, 30, 32, 35, 45 to 51, 62, 69, 72, 73); both source-of-truth YAMLs;
the API & Contract Specification (sections 4 to 7, 29, 34); the Canonical Event Architecture
(sections 3, 9, 28, 30) and registry; the Data Architecture (sections 9, 12, 14); the Deployment
Manifest (sections 7, 9, 10, 20); the Client & Experience Architecture Standard (sections 4, 7, 8,
28, 29); the thirteen domain specifications' section 19; the Master Requirements Catalog; the
Wave 0 execution sequence, manifest and START_HERE; the consolidated references (identical to the
standalone files); the FIX-REPO-001 to FIX-REPO-005, FIX-PLAT-001 and FIX-PLAT-003 requirement
files and implementation records; the requirements that depend on this one (FIX-API-001,
FIX-OBS-002) and their neighbours (FIX-OBS-001, FIX-OBS-003, FIX-EVT-001 to 004, FIX-SEC-001,
FIX-SEC-003, FIX-PLAT-004, FIX-DATA-005, FIX-DEP-001, FIX-DEP-006); the merged sources of
`@fixora/platform-config`, `@fixora/platform-errors`, `@fixora/shared-types`,
`@fixora/test-utils`, the `packages/observability` skeleton, the architecture suite, the workspace
validator, the ESLint and tsconfig presets, the app skeletons and their templates; the co-founder
progress report.

### 1.3 Approved decisions and guardrails (review of 2026-09-29, with amendments)

| ID   | Decision                                                                                                                                                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-1  | `@fixora/platform-observability` at `platform/observability`; `packages/observability` untouched                                                                                                                                                                                                                                                                                       |
| S-2  | Server-only Node.js package (`@fixora/tsconfig/node.json`); `AsyncLocalStorage` and `randomUUID` from Node built-ins; no external logging dependency                                                                                                                                                                                                                                  |
| S-3  | Runtime dependencies `@fixora/platform-config`, `@fixora/platform-errors`, `@fixora/shared-types`; their contracts reused, their sources unmodified                                                                                                                                                                                                                                  |
| S-4  | Identity keys `service_name`, `service_version`, `environment`, mapped from `RuntimeConfig` by `serviceIdentityFrom`; V1 recorded as a source naming discrepancy                                                                                                                                                                                                                     |
| S-5  | **Changed.** Levels `debug`, `info`, `warn`, `error`; the minimum is an injected construction option; no environment variable and no operational configuration policy or default through typed config                                                                                                                                                                             |
| S-6  | **Changed.** Reserved structural fields never caller-overridable; no `log_warnings` record field; reserved bindings rejected at construction and child creation; per-call overrides safely ignored; tests prove `timestamp`, `level`, `message`, `service_name`, `service_version`, `environment` cannot be overridden                                                              |
| S-7  | **Changed.** `LogFields` steers TypeScript callers to log-safe structured values, not `Record<string, unknown>`; the internal normaliser still survives unexpected runtime values; thrown values go through `describeError`                                                                                                                                                         |
| S-8  | Precedence bindings < ambient context < per-call fields, subject to immutable reserved fields                                                                                                                                                                                                                                                                                         |
| S-9  | **Changed.** `randomUUID` for generated identifiers; no trust grammar; header helpers mechanical and framework-neutral; any non-blank string identifier accepted subject only to a defensive size bound; a value refused solely by that bound is reported to the caller; the bound is not business, security or API policy; V8 stays open; FIX-API-001 owns HTTP boundary policy |
| S-10 | **Changed significantly.** The logger never serialises `Error.cause`, cause-chain messages, original unknown-exception messages or stack traces; `describeError` normalises through `toAppError` and exposes `error_code`, `code`, `category`, `status`, `retryable`, `owner`, the fixed public message and client-visible `details` through the redaction boundary; V9 open |
| S-11 | **Changed.** Defence-in-depth redaction for `SecretValue`, governed credential key names, `Authorization`/`Bearer`/`Basic` values, URL user-info, circular and unserialisable values, structural resource bounds; documentation states callers must not place sensitive content in logs and that redaction is not permission; bounds are implementation safety constants, not policy |
| S-12 | **Dropped.** No `observabilitySection`, `ObservabilityConfig`, `LOG_LEVEL` or `OBSERVABILITY_LOG_LEVEL`; no `.env.example` change                                                                                                                                                                                                                                                  |
| S-13 | Structured JSON/NDJSON only; no development pretty-printer                                                                                                                                                                                                                                                                                                                           |
| S-14 | **Changed.** A sink failure never fails the business operation; a throwing `onSinkError` hook is contained too; construction and programming errors may fail fast                                                                                                                                                                                                                  |
| S-15 | No bootstrap, middleware, endpoint, start script or application wiring                                                                                                                                                                                                                                                                                                              |
| S-16 | Lifecycle: IN_PROGRESS through Phases 2, 3 and 4; DONE and ticked boxes only after Phase 4 approval, inside the ID-first commit `FIX-PLAT-002 implement structured logging and correlation context`; progress report untouched on the branch                                                                                                                                       |

Additional API guidance applied: `runWithContext`, `extendContext`, `getContext` kept; explicit
cross-boundary continuation kept; header constants and pure read/write helpers kept narrowly
mechanical; `serviceIdentityFrom(RuntimeConfig)` and `describeError(unknown)` kept; normalisation
and redaction kept internal (not exported for a later requirement); no speculative public API; the
AC-01 flow preserved.

| ID | Guardrail                                                                                                                                                                                  |
| -- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G1 | No vendor, APM, telemetry backend, DSN, retention, sampling or alerting value                                                                                                              |
| G2 | No HTTP framework, endpoint, event, job, table or migration                                                                                                                                |
| G3 | No architecture-test exception, allowlist entry or weakened rule                                                                                                                           |
| G4 | No change to the source of `@fixora/platform-config` or `@fixora/platform-errors`                                                                                                          |
| G5 | R1, R2, R9, the worker bootstrap gap, the catalog mismatch and the specification ambiguities stay unresolved; no ADR; the progress report untouched                                        |
| G6 | Nothing from the log path can reach a client body                                                                                                                                          |
| G7 | Templates untouched; no secret or realistic credential anywhere                                                                                                                            |

### 1.4 Architecture gate

| Gate item               | Answer                                                                                                                                                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | one workspace package under `platform/observability`; seven READMEs; validator snapshot; lockfile importer; the requirement record; this record                                                                                                                  |
| Owner/boundary          | `platform/observability`; no domain, aggregate or business entity; no ownership change; `packages/observability` stays FIX-OBS-002's                                                                                                                             |
| Data/migrations         | none; the outbox, audit and job-failure columns that carry the identifiers are FIX-EVT-002's, FIX-SEC-003's and FIX-EVT-003's                                                                                                                                    |
| HTTP/OpenAPI            | no endpoint; header names of API & Contract Specification section 4 as constants plus pure read/write helpers; the handler, request log line and boundary policy are FIX-API-001's                                                                              |
| Events/jobs             | none; `continueCorrelation` yields exactly the `correlation_id`/`causation_id` pair the envelope, outbox row and job contract already define                                                                                                                      |
| Auth/authz/policy       | none                                                                                                                                                                                                                                                            |
| Idempotency/concurrency | pure functions and frozen results; the ambient store is the runtime's; two concurrent units are isolated by construction and by test                                                                                                                             |
| Audit/observability     | this is the logs pillar; `error_code` and the `error` block follow FIX-PLAT-003's taxonomy; metrics, tracing and error tracking are FIX-OBS-002's                                                                                                                 |
| Failure behaviour       | fail fast at construction and binding; a log call never throws; sink and hook failures contained; refused identifiers and cut values are observable                                                                                                              |
| Tests                   | 69 unit, type-level, propagation, isolation and negative tests; one live probe against the built output (section 2.6)                                                                                                                                             |
| Environment/deployment  | none; no environment variable, template, `turbo.json`, start script or Railway change; JSON lines on stdout need no transport configuration                                                                                                                       |
| ADR/open decisions      | no ADR required (Constitution section 31 not triggered: no vendor, technology, service or ownership change); findings in section 2.8                                                                                                                              |

## 2. Completion Record (2026-09-29)

Verification ran on macOS with system Node v26.4.0 and pnpm 12.6.0; `pnpm run` scripts executed
with the pinned Node v24.21.0.

### 2.1 Files created

| File                                                                                                                | Content                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform/observability/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts` | the package contract: private ES module, one entry point, `node.json` preset, `node` lint preset, shared Vitest preset                                                               |
| `platform/observability/README.md`                                                                                  | usage, the record, the correlation model, errors in the log, data safety, safety bounds, failure behaviour, boundaries                                                                |
| `src/levels.ts`                                                                                                     | `LOG_LEVELS`, `LogLevel`, `isLogLevel`, `levelRank`                                                                                                                                  |
| `src/record.ts`                                                                                                     | `LogScalar`, `LogValue`, `LogObject`, `LogFields`, `RESERVED_LOG_KEYS`, `isReservedLogKey`, `LogRecord`                                                                              |
| `src/identity.ts`                                                                                                   | `ServiceIdentity`, `serviceIdentityFrom(RuntimeConfig)`, `isServiceIdentity`                                                                                                         |
| `src/context.ts`                                                                                                    | `CorrelationIds`, `LogContext`, `RequestContext`, `MAX_IDENTIFIER_LENGTH`, identifier and context validation, `createRequestContext`, `continueCorrelation`                          |
| `src/async-context.ts`                                                                                              | the `AsyncLocalStorage` store: `runWithContext`, `extendContext`, `getContext`                                                                                                       |
| `src/http.ts`                                                                                                       | `CORRELATION_HEADERS`, `readCorrelationHeaders`, `correlationHeaders`                                                                                                                |
| `src/normalize.ts` (internal)                                                                                       | JSON-safe walker with `SecretValue`, key and string-pattern redaction, circular and hostile-value handling, safety bounds, `safeEntries`                                              |
| `src/describe-error.ts`                                                                                             | `describeError(unknown)`, `ErrorLogFields`, `DescribedError`                                                                                                                         |
| `src/logger.ts`                                                                                                     | `createLogger`, `Logger`, `LoggerOptions`, `LogBindings`; construction validation, precedence merge, reserved-field immutability, containment                                          |
| `src/sinks.ts`                                                                                                      | `LogSink`, `createMemorySink`, `createJsonLineSink`, `createStdoutSink`                                                                                                              |
| `src/config-summary.ts`                                                                                             | `configSummaryFields(ConfigSummary)` for the startup line FIX-PLAT-001 designed the summary for                                                                                      |
| `src/index.ts`                                                                                                      | the entry point                                                                                                                                                                      |
| thirteen `src/*.test.ts` files                                                                                      | one beside each module, `index.test.ts` for the exact export list, `flow.test.ts` for AC-01                                                                                          |
| `docs/implementation/FIX-PLAT-002-plan.md`                                                                          | this record                                                                                                                                                                          |

### 2.2 Files modified

`docs/requirements/wave-0/FIX-PLAT-002.md` (status IN_PROGRESS, implementation record);
`platform/README.md` (table row; a "Logging through `@fixora/platform-observability`" rule);
`README.md` (platform row); `apps/api/README.md`, `apps/worker/README.md`,
`apps/ai-worker/README.md` (one entry each on the root logger and the unit-of-work context, wiring
left with the bootstrap owner); `platform/errors/README.md` (one boundary line naming
`describeError`); `scripts/validate-workspace.packages.test.mjs` (canonical snapshot 36);
`pnpm-lock.yaml` (one importer with three workspace links; no external dependency).

Not modified: `platform/config/**`, `platform/errors/src/**`, `packages/observability/**`, every
`.env.example`, `pnpm-workspace.yaml` (catalog unchanged), `turbo.json`, `tests/architecture/**`,
`contracts/**`, the domain packages, the application sources, the Master Requirements Catalog, the
co-founder progress report.

### 2.3 Public API

Runtime exports of `@fixora/platform-observability`: `LOG_LEVELS`, `isLogLevel`,
`RESERVED_LOG_KEYS`, `serviceIdentityFrom`, `MAX_IDENTIFIER_LENGTH`, `isCorrelationIds`,
`isRequestContext`, `createRequestContext`, `continueCorrelation`, `runWithContext`,
`extendContext`, `getContext`, `CORRELATION_HEADERS`, `readCorrelationHeaders`,
`correlationHeaders`, `createLogger`, `createMemorySink`, `createJsonLineSink`,
`createStdoutSink`, `REDACTED`, `describeError`, `configSummaryFields`. Types: `LogLevel`,
`LogScalar`, `LogValue`, `LogObject`, `LogFields`, `LogRecord`, `ServiceIdentity`,
`LogContextValue`, `CorrelationIds`, `LogContext`, `RequestContext`, `RequestIdKey`,
`InboundCorrelationHeaders`, `CreateRequestContextOptions`, `CreatedRequestContext`,
`LogBindings`, `Logger`, `LoggerOptions`, `LogSink`, `MemorySink`, `ErrorLogFields`,
`DescribedError`, `ConfigKeyFields`, `ConfigSummaryFields`. `index.test.ts` holds the exact
runtime export list. Normalisation and redaction are internal.

**Structured log schema.** One JSON object per line, keys in this order: `timestamp` (ISO-8601
UTC from the injected clock), `level`, `message`, `service_name`, `service_version`,
`environment`, then everything merged from bindings, the ambient context and the call's fields
after normalisation and redaction. The six structural keys are reserved. Context values are
scalars; fields are `LogValue`. Recognised context vocabulary (typed on `LogContext` for the three
identifiers, documented for the rest): `request_id`, `correlation_id`, `causation_id`,
`actor_id`, `market_id`, `property_id`, `diagnostic_case_id`, `service_request_id`,
`work_order_id`, `technician_id`, `payment_id`, `domain`, `aggregate_type`, `aggregate_id`,
`job_id`, `job_type`, `attempt`, `operation`, `result`, `duration_ms`, `error_code`.

**Correlation/causation model.** `correlation_id` identifies the journey and is copied unchanged;
`causation_id` names the request, command or event that directly caused the current unit, absent
at the HTTP edge; `request_id` identifies one HTTP request and is absent from job units, which
carry `job_id` and `attempt`. `createRequestContext(inbound, { generateId? })` returns
`{ context, generated, rejected }`: absent or blank identifiers are generated with `randomUUID`,
any supplied non-blank string is accepted verbatim, and a value longer than
`MAX_IDENTIFIER_LENGTH` (256) is replaced and named in `rejected`, disjoint from `generated`.
`continueCorrelation(parent, { causation_id })` returns the frozen pair for the carrier.
`runWithContext` validates and freezes the context; `extendContext` merges for a nested unit;
`getContext` reads it. `RequestContext` is structurally an `ErrorMeta` of
`@fixora/platform-errors`.

**Service identity mapping.** `serviceIdentityFrom(config.runtime)` reads `SERVICE_NAME`,
`SERVICE_VERSION` and `APP_ENV` from the loaded runtime section of FIX-PLAT-001 into
`service_name`, `service_version` and `environment`; `NODE_ENV` is not logged; the package reads
no environment.

**Error integration.** `describeError(value)` normalises through `toAppError` and returns
`{ error_code, error: { code, category, status, retryable, owner, message, details? } }`, with
`details` passed through the normaliser and redaction. `category` is the declared property. Never
serialised: `Error.cause`, any cause chain, an original exception's message, class name or stack;
an unknown thrown value logs as `INTERNAL_UNEXPECTED` with none of the original value. An `Error`
that reaches a field yields `{ name }` only.

**Redaction and data-safety boundary.** Callers must not place secrets, credentials, tokens,
RESTRICTED data, raw provider payloads, media or documents in a log line; the README says so and
that redaction is defence in depth, not permission. Redaction: `SecretValue` prints `[REDACTED]`
at any depth without `reveal()`; credential key names (`password`, `passwd`, `secret`,
`client_secret`, `token`, `access_token`, `refresh_token`, `id_token`, `jwt`, `api_key`, `apikey`,
`authorization`, `proxy_authorization`, `cookie`, `set_cookie`, `private_key`, `credential`,
`credentials`, `dsn` and the suffixes `_secret`, `_token`, `_password`, `_passwd`,
`_private_key`, `_secret_key`, `_access_key`, `_api_key`, `_credential`, `_credentials`, `_dsn`)
are redacted at any depth, case-insensitively with `-` read as `_`, except a boolean or `null`
value, which cannot carry a credential; URL user-info and `Bearer`/`Basic` values are redacted in
every string including the message.

**Defensive resource bounds** (implementation constants, not policy): depth 8, string 4096
characters, 200 entries per array or object; each cut is marked `[truncated]`; circular references
`[circular]`; throwing getters, unlistable keys and a throwing or self-returning `toJSON`
`[unserializable]`.

**Sink failure behaviour.** A log call never throws. A throwing sink is caught and passed to
`onSinkError`; a throwing hook is caught too; without a hook the failure is swallowed. A disabled
level touches neither the sink nor the fields. The stdout sink writes best effort.

Workspace dependency graph: `platform/observability` depends at runtime on
`@fixora/platform-config`, `@fixora/platform-errors` and `@fixora/shared-types` (`workspace:*`)
and on the Node.js built-ins `node:async_hooks` and `node:crypto`; `devDependencies` are
`@fixora/eslint-config`, `@fixora/test-utils`, `@fixora/tsconfig` (`workspace:*`) and
`@types/node`, `eslint`, `typescript`, `vitest` (`catalog:`). Nothing depends on it yet. These are
the first runtime `platform -> platform` edges in the repository (V5). The architecture scan sees
36 packages (8 apps, 13 domains, 11 packages, 3 platform, 1 test suite), 227 source files, 475
import edges, 0 failures, 0 violations.

### 2.4 Commands executed and results

| Command                                                  | Result                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                         | exit 0; lockfile gains the `platform/observability` importer, no external package                                                                                                                                                                                                                         |
| `pnpm lint`                                              | exit 0: validator OK (34 rules, 36 packages), root ESLint, 40 lint tasks                                                                                                                                                                                                                                  |
| `pnpm format:check`                                      | exit 0 (after formatting the new package's files, which the first run reported)                                                                                                                                                                                                                          |
| `pnpm typecheck`                                         | exit 0, 38 tasks                                                                                                                                                                                                                                                                                         |
| `pnpm test:architecture`                                 | exit 0, 9 suite tests, 0 violations                                                                                                                                                                                                                                                                      |
| `pnpm test`                                              | exit 0: 220 tooling tests (25 suites); 255 package tests (8 tsconfig, 5 eslint-config, 8 test-utils, 59 architecture, 52 config, 7 shared-types, 47 errors, 69 observability)                                                                                                                             |
| `pnpm test:integration`, `test:contract`, `test:e2e`     | exit 0; only the four upstream builds ran: 0 tasks executed / not yet applicable                                                                                                                                                                                                                          |
| `pnpm build`                                             | exit 0, 34 tasks                                                                                                                                                                                                                                                                                         |
| `node scripts/validate-workspace.mjs --json`             | exit 0, no findings                                                                                                                                                                                                                                                                                      |
| `node scripts/progress-metrics.mjs --check`              | `PROGRESS_REPORT_STALE` (twice; the recorded post-reconciliation condition of `main` at `317d3e0` against a report citing `fdf81db`), `PROGRESS_STATUS_MISMATCH` and `PROGRESS_NEXT_MISMATCH` (this branch's record reads IN_PROGRESS while the report is untouched). All expected under S-16 |
| `git diff --check`                                       | clean                                                                                                                                                                                                                                                                                                    |
| `pnpm db:validate`, `contracts:validate`, `events:validate` | command not found: owned by FIX-DATA-002, FIX-API-002 and FIX-EVT-001                                                                                                                                                                                                                                 |

### 2.5 Acceptance criteria evidence

See the table in the requirement file's implementation record.

### 2.6 Deliberate failure-path evidence

| Attempt                                                                                                                                                     | Outcome                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a `SecretValue` three levels deep, in an array and at the top level                                                                                          | `[REDACTED]` everywhere; `reveal()` never called; the value absent from the serialised line                                                                  |
| fields named `password`, `Authorization`, `x-api-key`, `db_password`, `refresh_token`, `client-secret`, `R2_SECRET_KEY`, `OBSERVABILITY_DSN`, nested `credentials` and `token` | all `[REDACTED]`; `object_key`, `idempotency_key`, `work_order_id` kept; `secret: true`, `has_token: false`, `api_key: null` kept; `pin_token: 1234` redacted |
| a message and a field carrying `postgres://app:<value>@db/x`, `https://user@host`, `Bearer <value>`, `Basic <value>`                                        | user-info and values `[REDACTED]`; ordinary text unchanged                                                                                                   |
| an `AppError` whose `cause` message carries a credential-like connection string, with `details` containing a `token`                                        | `error` block with code, category, status, retryable, owner, message and redacted details; no `cause`, `stack`, the message or the value in the line          |
| a `RangeError`, an `Error` with a cause, a string, an error-shaped object, `null`, `undefined`, a number and a hostile Proxy thrown                            | all log as one identical `INTERNAL_UNEXPECTED` description; none of the message, class name, stack or value in the line                                      |
| per-call fields naming `timestamp`, `level`, `message`, `service_name`, `service_version`, `environment`                                                     | ignored; the record keeps the logger's values                                                                                                                |
| a binding, a child binding or a context naming a reserved key                                                                                               | `TypeError` naming the key; nothing written                                                                                                                  |
| a sink that throws, with no hook, with a hook, and with a hook that throws                                                                                   | the log call returns normally every time; the hook receives the sink's error                                                                                 |
| a hostile Proxy as the fields, a cyclic fields object, a throwing getter, an object and a `Symbol` as the message, a clock that throws                        | the log call returns normally; the line carries `[unserializable]`, `[circular]` and a system timestamp                                                      |
| an inbound `x-request-id` of 300 characters; a blank one; a generator returning `''`                                                                         | replaced and named in `rejected`; generated and named in `generated`; `TypeError`                                                                             |
| nesting beyond depth 8, a 4106-character string, 205 array items, 205 object keys                                                                            | `[truncated]` markers; the leaf beyond the bound absent; the count of dropped keys recorded                                                                  |
| `runWithContext` and `continueCorrelation` with a blank, oversized or non-scalar context; `extendContext` outside a unit without a correlation identifier    | `TypeError` before the function runs                                                                                                                         |
| the type system: `{ error: new Error() }`, `{ at: new Date() }`, `{ fn: () => 'x' }` as `LogFields`                                                          | compile-time errors, asserted with `@ts-expect-error`                                                                                                        |

Live probe (scratchpad only, not committed): the built `dist` of the package, run with the pinned
Node against the real stdout sink through the AC-01 flow with a 300-character inbound request id, a
`password` field, a `SecretValue`, a credential-bearing URL in a field, a forged `timestamp`,
`level` and `service_name`, an `AppError` with a credential-bearing cause and a `token` in its
details, a `RangeError` in the worker, a cyclic object outside any unit, and a logger whose sink and
hook both throw. Eight NDJSON lines, each parsing and carrying the identity; the credential string
appears nowhere; `cause`, `stack`, `refused`, `RangeError`, `forged` and `evil` appear nowhere;
`rejected: ["request_id"]`; the API lines carry the generated 36-character `request_id` and the
client's `correlation_id`; the worker lines carry the same `correlation_id` and the request id as
`causation_id`; the configuration summary line reports every key's status with its boolean
`secret` flag intact; the process exited 0.

### 2.7 Deviations from the approved plan

- **Merge step hardened.** The first implementation merged bindings, context and fields with
  `Object.entries`, which runs getters and proxy traps before the normaliser's guards; a hostile
  fields object dropped the whole line. The merge now reads entries through the same guarded
  reader, so such a line is written with `[unserializable]` markers. Found by the test, fixed
  before verification.
- **Circular references marked at the first level.** Because the merge copies the caller's root
  into a fresh object, a reference back to that root was marked one level late. The normaliser
  now treats the merge sources as ancestors.
- **Booleans and `null` pass key-based redaction.** The live probe showed the startup summary's
  boolean `secret` flag redacted to `[REDACTED]` because its key matches the credential list,
  hiding which keys are secret. One bit cannot carry a credential, so a boolean or `null` under a
  credential key now passes; a test pushes the summary through the normaliser. Section 1.3 S-11
  is applied as amended; the key list itself is unchanged.
- **Reserved keys are structural at the top level only.** A nested object may carry a `message`
  or `level` of its own; the first implementation dropped them at every depth.
- **`LogBindings` is a `Readonly<Record<...>>` alias**, not an interface, at the lint preset's
  request; `LogContext` and `LogObject` remain interfaces with index signatures. `RequestContext`
  extends `LogContext` so it is accepted wherever a context is.
- **No `startCorrelation` helper.** A unit with no inbound journey, such as a scheduled job,
  generates its own `correlation_id` and calls `runWithContext`; adding a helper for it was
  judged speculative under the additional API guidance and is left to the owning worker
  requirement if it wants one.
- **`MAX_IDENTIFIER_LENGTH` is exported** so a caller can state why an identifier was refused; it
  is documented as an implementation safety bound.

### 2.8 Unresolved findings and follow-ups

- **V1, identity key names.** Day-4 section 38 says `environment`, `service`, `version`; Initial
  Deployment Specification section 45 says `service_name`, `service_version`, `environment`. The
  latter is used (S-4); the discrepancy is recorded for specification governance.
- **V3, two observability homes.** `packages/observability` (FIX-REPO-003 skeleton, owned by
  FIX-OBS-002) and `platform/observability` (this package, shared with FIX-OBS-002). Recorded.
- **V4, catalog metadata.** Owner `platform` and no dependency in the Master Requirements Catalog
  versus `platform/observability`, FIX-PLAT-001 and FIX-PLAT-003 here. Catalog untouched (G5).
- **V5, `platform -> platform` and `platform -> packages`.** Workspace Specification section 6
  lists neither; the platform README convention expects both; this package exercises the former
  at runtime for the first time. R6 of FIX-PLAT-003 extended, unresolved.
- **V6, manifest paths.** The execution manifest and START_HERE cite `requirements/08_...` and
  `prompts/08_...` forms that do not match the repository layout. Not repaired.
- **V7, per-request field names.** API & Contract Specification section 29 (`operation_id`,
  `duration`, `status`) versus Initial Deployment Specification section 46 (`operation`,
  `duration_ms`, `result`). The request log line is FIX-API-001's.
- **V8, inbound identifier trust.** No source says whether a malformed inbound identifier is
  accepted; nothing is imposed here beyond the safety bound; FIX-API-001 owns the policy.
- **V9, cause detail in the server log.** Unspecified by the sources; by decision this logger
  emits none of it; richer exception reporting is a later, explicitly owned observability or
  error-tracking decision.
- **V10, worker and AI-worker bootstrap.** Unowned; the job context pattern is documented and
  proven in a test only.
- **V11, progress checker.** Stale on `main` by design between a merge and the next
  reconciliation; not a FIX-PLAT-002 matter.
- **R1, R2, R9** of FIX-PLAT-003 stay open; `@fixora/validation` remains unowned.
- **Follow-ups for owners.** FIX-API-001: create the root logger and the request context, echo
  the headers, pass the context to `toErrorResponse`, decide the request log line and how an
  operator sets the minimum level. FIX-EVT-003 and FIX-DATA-005: store and restore the correlation
  pair on the outbox row and job payload. FIX-OBS-002: metrics, tracing, error tracking and any
  richer exception reporting; it may reuse this package's internal normaliser by exporting it then.

### 2.9 Security, privacy and observability

No secret, token, credential or environment variable exists in the change set; test and probe
fixtures use values that name themselves as not real. The log line can contain only the identity
from validated configuration, scalar identifiers, log-safe fields after normalisation and
redaction, and the public facts of an `AppError`; the cause, the stack and an unknown error's
message never reach it, and `SecretValue` never reveals. Redaction is documented as defence in
depth and the README states what callers must never place in a log. The package performs no
network access, reads no environment, exposes no HTTP surface, emits no console output and holds
no singleton other than the runtime's `AsyncLocalStorage` store. A log call never throws and a sink
failure never fails the operation that logged.

### 2.10 Git status

Branch `req/FIX-PLAT-002` at `main` commit `317d3e0`, 41 files changed in the working tree (31
created under `platform/observability`, this record, nine modified), uncommitted. No commit, push
or pull request has been made. The requirement status is DONE, transitioned after the Phase 4
approval of 2026-09-29 in a lifecycle-only step that changed this record and the requirement file
and nothing else.

Progress report: not updated on this branch (S-16); reconciled after merge.

### 2.11 Recommended next step

One ID-first implementation commit carrying this DONE record, a pull request, the merge to `main`,
and then the post-merge reconciliation of Operating Manual section 24 on a branch created from the
updated `main`. The next eligible requirement is derived mechanically from merged-`main` evidence
by `node scripts/progress-metrics.mjs` during that reconciliation; it is not asserted here.
