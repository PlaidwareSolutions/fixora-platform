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
| D2 | API endpoints | `GET /health/live`: `200 { data: { status: 'alive' } }`, no dependency touched. `GET /health/ready`: the database (`ping()`) and its approved schemas (`assertSchemas()`); `200 { data: { status: 'ready', checks } }`, or `API_NOT_READY` (INTERNAL 503, retryable, `details.checks`) through the standard envelope. Anonymous, `security: []`, `Cache-Control: no-store`; they disclose no version, environment, host or driver message. Redis is not an API readiness input: the API does not compose Redis yet, and adding it only for a probe would be a new dependency (prompt rule). Adopted |
| D3 | Shutdown | Once shutdown begins, readiness answers `API_NOT_READY` with the check `shutdown` failing, so a load balancer stops sending traffic while in-flight requests finish; liveness stays alive until the process exits. Adopted |
| D4 | Timeout | `API_HEALTH_CHECK_TIMEOUT_MS`, required, no default, each environment states it, and shorter than `API_REQUEST_TIMEOUT_MS` (refused at startup otherwise), so a stalled dependency answers not-ready before the request deadline. Adopted |
| D5 | Probe logging | Health routes are declared `probe: true`: their request line is logged at `debug` while they succeed, so a probe every few seconds does not flood the log; a failure keeps its normal level. Adopted |
| D6 | Worker | `fixora-worker` gets the same two endpoints on a private HTTP listener, composed only when `WORKER_HEALTH_PORT` is set (with `WORKER_HEALTH_CHECK_TIMEOUT_MS`, set together): live while the dispatch loop runs, ready when the database and Redis answer `ping`. No port is public (Manifest section 11); whether Railway needs it is FIX-DEP-001's. Adopted |
| D7 | Web clients | Each of the five Next.js clients answers `GET /health` with `200 { status: 'ok' }`, `no-store`, rendered dynamically: the process serves requests. No dependency check: the clients hold none. Adopted |
| D8 | Contract | `getHealthLive` and `getHealthReady` enter `contracts/api/openapi.yaml` with `security: []`, the `{ data, meta }` envelope and the 503 error response; the API's contract test keeps them equal to the routes. Adopted |
| D9 | Out of scope | The AI worker (no process exists; its bootstrap owner is a recorded gap), business health metrics (FIX-OBS-003), metrics and tracing (FIX-OBS-002), edge rules for `/health` (FIX-SEC-002), Railway configuration (FIX-DEP-001). Adopted |
| D10 | Tests | Unit: `evaluateReadiness` (all pass, a failure with its code, a timeout, the abort, concurrency); the API endpoints over `node:http` (alive without touching the database; ready; a failing database and a missing schema not ready with their codes; a stalled check answering before the request deadline; shutdown; no disclosure; probe logging); the settings refusal; the worker's listener; the web clients' handlers. Integration: readiness against the real PostgreSQL. Adopted |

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

## 2. Phase 2 implementation record

Appended after the implementation is verified.
