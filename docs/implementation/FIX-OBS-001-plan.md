# FIX-OBS-001 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-OBS-001.md` (health, liveness and readiness endpoints; Wave 0, sequence 31 of 41, P0; owner `observability`; dependencies FIX-API-001, FIX-DATA-001 and FIX-DATA-005, all DONE).
**Branch and PR:** `req/FIX-OBS-001-health`, from `main` after the FIX-DATA-004 reconciliation (pull request #105).
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3). The recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted by the engineering lead; implementation follows at once on this branch. The owner may object or redirect on this pull request at any time. Section 1.6 lists what is raised with the owner; none of it blocks the work.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Every deployable must answer "is it healthy, is it ready" (Constitution section 20). The Initial Deployment Specification section 49 fixes `/health/live` (the process is running) and `/health/ready` (the critical dependencies required for serving traffic are usable) for each deployable, with "equivalent health signals" for workers; the Deployment Manifest section 6 adds `/health` for the web clients, keeps worker health private, and says liveness performs no expensive dependency check. The API's router already reserves `/health` (FIX-API-001), and the earlier records hand this requirement its inputs: the database's `ping()` and `assertSchemas()` with the readiness timeout left to it (FIX-DATA-001 D11), Redis's `ping()` with its bound left to it (FIX-DATA-005), and the worker's dispatcher tick hook (FIX-EVT-003).

What is not decided anywhere: probe timeouts (delegated engineering values, stated per environment here); whether `/health/*` is reachable from the internet through Cloudflare and what an anonymous caller may learn (raised with the owner; the endpoints disclose nothing but check names and outcomes meanwhile); Railway's health-check settings (FIX-DEP-001); the AI worker's process, which no requirement owns yet. Business health (backlogs, outbox lag) is FIX-OBS-003's, not readiness.

Sources read: Constitution sections 3, 20 and 23; the Initial Deployment Specification sections 26, 45 to 49 and 54; the Deployment Manifest sections 3, 6 and 11; the API & Contract Specification sections 5 to 7; the requirement and its prompt; the Build System Reference; the FIX-API-001, FIX-DATA-001, FIX-DATA-002, FIX-DATA-005 and FIX-EVT-003 records; `apps/api`, `apps/worker`, `apps/ai-worker`, the five web clients, `platform/database`, `platform/queues`, `platform/observability`, `platform/api-contract`.

The requirement's boilerplate says an HTTP contract stays under `/api/v1`; the Initial Deployment Specification section 49 (authority 5) puts health at `/health`, as the router already does. `/health` is followed; the envelope and OpenAPI duties still apply.

### 1.2 Decisions

| ID | Decision | Option |
| --- | --- | --- |
| D1 | Readiness evaluation | `evaluateReadiness(checks, { timeoutMs })` in `@fixora/platform-observability` (`src/health.ts`): every check runs concurrently under one bound and an abort signal; each reports `pass`, `fail` (with the stable error code when there is one, never a message) or `timeout`; ready only when every check passes. Pure, no I/O of its own, shared by the API and the worker. Adopted |
| D2 | API endpoints | `GET /health/live`: `200 { data: { status: 'alive' } }`, no dependency touched. `GET /health/ready`: the database (`ping()`; its approved schemas are asserted at start-up, as FIX-DATA-001 requires, and cannot vanish without a migration); `200 { data: { status: 'ready', checks } }`, or `API_NOT_READY` (INTERNAL 503, retryable, `details.checks`) through the standard envelope. Anonymous, `security: []`, `Cache-Control: no-store`; they disclose no version, environment, host or driver message. Redis is not an API readiness input: the API does not compose Redis yet, and adding it only for a probe would be a new dependency (prompt rule). Adopted |
| D3 | Shutdown | Once shutdown begins, readiness answers `API_NOT_READY` with the check `shutdown` failing on any connection still open, and liveness stays alive until the process exits. No drain delay before the listener closes is chosen here: how long the platform keeps routing after a stop signal is FIX-DEP-001's setting. Adopted |
| D4 | Timeout | `API_HEALTH_CHECK_TIMEOUT_MS`, required, no default, each environment states it, and shorter than `API_REQUEST_TIMEOUT_MS` (refused at startup otherwise), so a stalled dependency answers not-ready before the request deadline. Adopted |
| D5 | Probe logging | Health routes are declared `probe: true`: their request line is logged at `debug` while they succeed, so a probe every few seconds does not flood the log; a failure keeps its normal level. Adopted |
| D6 | Worker | `fixora-worker` gets the same two endpoints on a private HTTP listener, composed only when `WORKER_HEALTH_PORT` is set (with `WORKER_HEALTH_CHECK_TIMEOUT_MS`, set together): live while the dispatch loop runs, ready when the database and Redis answer `ping`. No port is public (Manifest section 11); whether Railway needs it is FIX-DEP-001's. Adopted |
| D7 | Web clients | Each of the five Next.js clients answers `GET /health` with `200 { status: 'ok' }`, `no-store`, rendered dynamically: the process serves requests. No dependency check: the clients hold none. Adopted |
| D8 | Contract | `getHealthLive` and `getHealthReady` enter `contracts/api/openapi.yaml` with `security: []`, the `{ data, meta }` envelope and the 503 error response; the API's contract test keeps them equal to the routes. Adopted |
| D9 | Out of scope | The AI worker (no process exists; its bootstrap owner is a recorded gap), business health metrics (FIX-OBS-003), metrics and tracing (FIX-OBS-002), edge rules for `/health` (FIX-SEC-002), Railway configuration (FIX-DEP-001). Adopted |
| D10 | Tests | Unit: `evaluateReadiness` (all pass, a failure with its code, a timeout, the abort, concurrency); the API endpoints over `node:http` (alive without touching the database; ready; a failing database not ready with its code; a stalled check answering before the request deadline; shutdown; no disclosure; probe logging); the settings refusal; the worker's listener. The web clients' handlers have no test runner of their own; the Next.js build compiles them. Integration: readiness against the real PostgreSQL in the API's bootstrap smoke. Adopted |

Boundary check: no vendor, no new external dependency, no founder, legal or commercial threshold, no section 31 trigger, no change to sequence, infrastructure or spend, no security control relaxed.

### 1.3 Scope

Created: `platform/observability/src/health.ts` with tests; `apps/api/src/routes/health.ts` with tests and an integration test; `apps/worker/src/health.ts` and `src/config.ts` with tests; `apps/<client>/src/app/health/route.ts` for the five clients. Modified: `platform/observability/src/index.ts`, `README.md`; `apps/api/src/{config,bootstrap}.ts`, `src/http/{router,pipeline,request-log,errors}.ts`, `src/routes/index.ts`, `.env.example`, `README.md`; `apps/worker/src/bootstrap.ts`, `.env.example`, `README.md`; root `.env.example`; `contracts/api/openapi.yaml` and its generated artefacts; the requirement record, the progress report (own rows), this record.

### 1.4 Design

```text
GET /health/live   -> 200 { data: { status: 'alive' }, meta }                 (no dependency)
GET /health/ready  -> evaluateReadiness([database, schemas, shutdown], API_HEALTH_CHECK_TIMEOUT_MS)
                      ready     -> 200 { data: { status: 'ready', checks: [{ name, status }] }, meta }
                      not ready -> 503 API_NOT_READY { details: { checks: [{ name, status, error_code? }] } }
worker (private, WORKER_HEALTH_PORT): /health/live (loop running), /health/ready (database, redis)
web clients: GET /health -> 200 { status: 'ok' }
```

### 1.5 Size and risks

Target about 1,000 lines, half tests. Risks: a timed-out database check leaves its pool acquisition waiting until the pool answers (the platform has no acquisition bound; FIX-DATA-001 D11), so a probe storm against a stalled database queues on the pool; the probe interval Railway uses and the pool size bound it, and FIX-DEP-001 sets the interval.

### 1.6 Raised with the owner (not blocking)

- **Exposure.** `/health/live` and `/health/ready` are anonymous on the public API host, as load balancers need; they disclose only check names and outcomes. Whether Cloudflare should restrict them is FIX-SEC-002's edge decision.
- **The AI worker.** Its process bootstrap has no owning requirement, so it has no health signal yet.

## 2. Phase 2 implementation record (2026-10-31)

Implemented on `req/FIX-OBS-001-health` from `main` `ab8efb9`, in the same pull request (#106) as the plan, in two implementation commits: the endpoints, then the review fixes with this record. The section 1.2 decisions were adopted under the delegated-decision rule; D1, D2, D3 and D6 were amended in review (section 2.7). Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0 against the local PostgreSQL 16 and Redis, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/observability/src/health.ts`, `health.test.ts` | D1: `evaluateReadiness`, `singleFlight`, `HEALTH_CHECK_STATUSES` and the check and report types |
| `apps/api/src/routes/health.ts`, `health.test.ts` | D2 to D5: `GET /health/live` and `GET /health/ready`, the shutdown check, `probe: true` |
| `apps/worker/src/config.ts`, `health.ts`, `health.test.ts` | D6: the optional `worker_health` section and the private listener |
| `apps/{homeowner,technician,contractor,operations,management}/src/app/health/route.ts` | D7: `GET /health` in each web client |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/observability/src/index.ts`, `index.test.ts`, `README.md` | the readiness exports and the "Readiness" section |
| `apps/api/src/http/{router,request-log,errors}.ts`, `router.test.ts`, `errors.test.ts` | the `probe` route option (also checked by `createRouter`'s guard), a probe's success logged at debug, `API_NOT_READY` (INTERNAL 503, retryable, owner FIX-OBS-001) |
| `apps/api/src/{config,bootstrap}.ts`, `config.test.ts`, `bootstrap.integration.test.ts`, `src/routes/index.ts`, `api.contract.test.ts`, `.env.example`, `README.md` | D4: `API_HEALTH_CHECK_TIMEOUT_MS`, required, shorter than the request deadline; the health routes composed with the database check and the shutdown flag; readiness checked against the real database in the bootstrap smoke |
| `apps/worker/src/bootstrap.ts`, `.env.example`, `README.md` | D6: the listener composed when its two settings are set, closed on every path |
| root `.env.example` | the three new variables, empty |
| `contracts/api/openapi.yaml`, `contracts/generated/api/{openapi,operations}.json` | D8: `getHealthLive` and `getHealthReady`, `HealthLiveResponse`, `HealthReadyResponse`, `HealthCheckResult` |
| `docs/requirements/wave-0/FIX-OBS-001.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, this record | status DONE with the eleven boxes ticked; this requirement's own rows only (IN PROGRESS, awaiting merge); section 2 |

### 2.3 Size

About 1,100 lines across 33 files, roughly 40 per cent of them tests.

### 2.4 Tests

- `@fixora/platform-observability` unit: 6 new (75): ready only when every check passes, in order; a failure reporting its stable code and never its message, a non-error rejection and a synchronous throw included; a stalled check a `timeout` within the bound, its signal aborted, the others still reported; concurrency; the programming errors; `singleFlight` starting no second run while one is pending.
- `@fixora/api` unit: 6 new (94): alive without touching a dependency; ready with each check; no version, environment or driver detail disclosed; a failing dependency 503 `API_NOT_READY` with its code while alive stays 200; a stalled dependency answered at the check bound, well before the request deadline; readiness failing once shutdown begins; probe success logged at debug and failure at warn; the readiness bound refused when not shorter than the request deadline; the error and route definitions.
- `@fixora/worker` unit: 2 new (3): live and ready, Redis failing with its code, nothing else served, `HEAD` answered as `GET`; the two settings set together or not at all.
- `@fixora/api` integration against PostgreSQL: the bootstrap smoke now also proves `/health/live` and `/health/ready` (the database passing) on the real process and database.
- The five web clients' handlers are compiled by the Next.js build; they have no test runner of their own.

### 2.5 Review

- `/code-review` (medium): ten findings, unverified, judged here. Applied: timed-out checks kept running and each probe queued more pool or Redis work (`singleFlight` keeps at most one run per check in flight; D1 amended); the database was probed twice per readiness call (one check); the plan promised a drain window the code does not give (D3 reworded: no drain delay is chosen, that is the platform's setting, FIX-DEP-001); worker liveness cannot detect a hung loop (documented: it needs a tick-age bound no source defines). Not applied, recorded: the new required setting matters only for environments, and none is deployed yet; the worker listener binds every interface, which private networking needs, and nothing publishes its port; the five identical web handlers (seven lines each); the worker's response shape differs from the API envelope (it is not a public API); a failing probe logs at warn (outage visibility).
- Adversarial review workflow (ultracode: four lenses, readiness semantics, exposure and security, integration and contract, tests and governance; eleven findings, one refuter each): eight confirmed, three refuted. Confirmed and applied: the drain gap (above); `assertSchemas` logs its success at info, so readiness would flood the log (readiness now pings, whose success is debug, since the schemas are asserted at start-up; D2 amended); the plan listed tests that do not exist (corrected: the web handlers are compiled, not unit-tested, and readiness no longer checks schemas); the Redis offline queue growing per probe (bounded by `singleFlight`); the worker answering `HEAD` with 404 (now as `GET`; D6 amended). Refuted: pool exhaustion through probes (the plan's accepted risk, now also bounded by `singleFlight`); the missing completion record (this section); worker liveness's unreachable 503 (documented as such).

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `vitest run` in `platform/observability`, `apps/api`, `apps/worker` | passed; 75, 94 and 3 tests |
| `apps/api` bootstrap integration against `fixora_test` | passed; 2 tests |
| Root `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `test`, `build` (the five Next.js clients included), `bundles:check`, `contracts:validate`, `db:validate`, `events:validate`, `test:contract`, `test:integration --concurrency=1`; the CI workflow and planning-doc checkers; `pnpm progress-site:build` | all passed on the final tree |
| `node scripts/progress-metrics.mjs --check` | the branch-state findings only; they clear at the section 24 reconciliation |
| GitHub Actions `CI` on pull request #106 | the run on the final head is the merge precondition under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked; founder-facing DONE arrives at merge, followed by the section 24 reconciliation.
- ADR: none created or needed; no section 31 trigger.
- Decisions amended during review, within the delegated boundary: D1 (`singleFlight`); D2 (readiness pings the database; the schemas are asserted at start-up); D3 (no drain delay chosen); D6 (`HEAD` answered; liveness cannot detect a hung loop).
- Raised with the owner, not blocking (section 1.6): whether Cloudflare restricts `/health/*`; the AI worker has no process and no owner.
- Follow-ups: FIX-DEP-001 sets Railway's probe paths and interval, a drain delay if its platform needs one, and whether the worker listener is used; a tick-age liveness bound for the worker when one is defined; the API's Redis check when the API composes Redis; business health with FIX-OBS-003.
