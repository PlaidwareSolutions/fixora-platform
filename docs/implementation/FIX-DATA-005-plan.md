# FIX-DATA-005 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-DATA-005.md` (Redis namespace/cache/lock foundation; Wave 0, sequence 22 of 41, P0; owner `redis`; dependency FIX-PLAT-001, DONE).
**Branch and PR:** `req/FIX-DATA-005-redis-foundation`, from `main` `7c94b44bc130966ba813d630f6b6ec5dbb99f6ff` (after the FIX-EVT-004 reconciliation, PR #76).
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3, PR #74). The recommended option of every decision in section 1.2 is adopted by the engineering lead and implementation follows at once on this branch; the owner may object or redirect on this pull request at any time.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Redis is Fixora's ephemeral coordination store: BullMQ queues, short-lived caches, locks, rate limits, temporary presence and fan-out assistance, and nothing authoritative (Constitution section 7 item 3 "Redis MUST NOT become authoritative business storage"; Data Architecture sections 19 to 21; Initial Deployment Specification section 15; Day-4 "Redis MUST NOT be the only copy of authoritative state"). The requirement asks for the conventions that keep it that way, before any code touches Redis: one key namespace (`fixora:{environment}:{purpose}:{entity}:{id}:{version?}`, Data Architecture section 20), an explicit TTL or invalidation rule for every entry, a named owner for every purpose, and the statement that loss of Redis is recoverable from PostgreSQL, R2 and provider state. "BullMQ over Redis" is the fixed baseline (Repository & Workspace Specification section 9), Redis is a Railway data service (Deployment Manifest section 2) and `REDIS_URL` is a declared secret category (Initial Deployment Specification section 29). The workspace specification reserves `platform/queues/` for this layer, and `platform/README.md` reserves that row for FIX-DATA-005. Nothing here defines a queue, a job or a worker (the BullMQ topology of Initial Deployment Specification section 16 arrives with the dispatcher and worker requirements), caches no business data and takes no lock for any business operation.

Sources read: Constitution sections 7, 10, 14, 20, 22, 23, 30 and 31; Data Architecture sections 2, 19, 20, 21, 29 and 32; Initial Deployment Specification sections 4, 15, 16, 19, 29, 34 and 62; Day-4 sections on recovery and infrastructure; Repository & Workspace Specification sections 2, 6 and 9; Deployment Manifest sections 2, 7 and 8; the FIX-PLAT-001, FIX-PLAT-008, FIX-DATA-001 and FIX-DATA-003 implementation records; `platform/config`, `platform/adapters` and `platform/database` as merged; the FIX-DATA-005 Claude prompt. No historical branch or snapshot exists for this requirement.

### 1.2 Decisions

| ID | Decision | Recommended option, adopted 2026-10-31 under the delegated rule |
| --- | --- | --- |
| D1 | Placement | New Node-only package `platform/queues` (`@fixora/platform-queues`): the directory the Repository & Workspace Specification and the Initial Deployment Specification give the Redis and BullMQ layer, reserved for FIX-DATA-005 in `platform/README.md`; it is the Redis foundation (namespaces, cache, locks) and will later hold the BullMQ topology. Entries `.` and `./testing` (an in-memory store with a controllable clock). Runtime dependencies `@fixora/platform-config`, `@fixora/platform-errors`, `@fixora/shared-types` and `ioredis`; the Redis client is imported by one adapter module only |
| D2 | Configuration | `redisSection` with one field, `REDIS_URL` (required, secret, a `redis://` or `rediss://` URL with an authority; the value is kept verbatim for the client and never appears in a reason, a log or an error), declared in this package on the `ConfigField` contract as the database package declares `DATABASE_URL`; composed by the three backend bootstraps only. The root and the `api`, `worker` and `ai-worker` environment templates gain a `redis` block with names and comments only; no pool, timeout, TLS or database-index variable exists (no source defines one) |
| D3 | Namespace and ownership | `redisKey(environment, { purpose, entity, id, version? })` builds `fixora:{environment}:{purpose}:{entity}:{id}[:{version}]` exactly as Data Architecture section 20 prescribes; `environment` is the runtime `APP_ENV`; `purpose` is one of a closed set with a named owner and a TTL rule in `REDIS_PURPOSES`: `queue` (BullMQ's own keys under the prefix `fixora:{environment}:queue`, lifetime managed by BullMQ; owner the dispatcher and worker requirements), `cache`, `lock`, `rate-limit`, `presence` and `fanout` (the approved uses of Initial Deployment Specification section 15 and Data Architecture section 19; each requires an explicit finite TTL on every write); `entity`, `id` and `version` are lower-case segments of letters, digits, `_`, `-` and `.`, never containing `:`; every purpose is marked non-authoritative. A key outside the grammar or a purpose outside the set is a `TypeError`; no TTL default is invented anywhere |
| D4 | Store port and primitives | A `RedisStore` port in the FIX-PLAT-008 style with capability-named methods: `get(key)`, `setWithTtl(key, value, ttlMs, { onlyIfAbsent? })`, `delete(key)`, `deleteIfValue(key, value)` (atomic compare-and-delete) and `ping()`. Over it, `createCache(store, { environment, entity, ttlMs })` (`get`, `set`, `invalidate`; string values, serialisation is the caller's) and `createLock(store, { environment, entity, leaseMs })` (`acquire(id)` returns the lease with a `release()` that deletes only the holder's own token, or `{ acquired: false }`). The lock is a single-instance lease for coordination only, never a correctness mechanism (Constitution section 10 item 6; the requirement forbids inventing a stronger protocol): its documentation says so and its tests prove the lease expires and a foreign release is a no-op. No rate-limit, presence or fan-out primitive yet: the key namespace is ready for them, the requirement that first needs one builds it |
| D5 | Client adapter | `createRedisStore({ config })` over `ioredis` (catalog `5.11.1`, the 5.x line BullMQ is built on; pinned exactly; private to the adapter module), lazy connection, `rediss://` for TLS by URL; every client failure is normalised to `REDIS_UNAVAILABLE` (INTERNAL, 503, retryable: connection refused, timeout, closed) or `REDIS_COMMAND_FAILED` (INTERNAL, 500, not retryable), mirroring the database package's codes, with the URL, keys and values never in a message. The client of the fixed BullMQ baseline is not a new vendor selection; it is recorded here because it is the first Redis dependency in the repository |
| D6 | Tests and CI | Unit: the grammar and purposes, cache and lock over the in-memory store with a controllable clock (TTL expiry, `onlyIfAbsent`, compare-and-delete), every refusal before any command (no TTL, non-finite TTL, bad segment, unknown purpose, releasing a lease one does not hold), the adapter's error mapping over a scripted client stand-in. Integration (real Redis named by `REDIS_URL`, fails closed without it): round trips, TTL expiry, lock contention between two holders, lease expiry, compare-and-delete atomicity; the suite writes only keys under its own run-specific entity and deletes exactly those, never `FLUSHDB`. CI gains a `redis:7` service and `REDIS_URL` on the integration step, within the shape the FIX-DEP-006 checker already allows (no credential, no secret) |
| D7 | Errors and logging | Two new error definitions (D5); no log line: the adapter surfaces failures as errors and the bootstrap logs them with the correlation. A `ping()` for the health check a later requirement wires |

Boundary check: none of these selects a vendor beyond the fixed BullMQ baseline, invents a founder, legal or commercial threshold (no TTL, lease or size default exists), meets a Constitution section 31 trigger, or changes sequence, ownership, deployables, infrastructure or spend; Redis is already a Railway data service of the deployment manifest, and the CI service is test infrastructure of the same kind as the PostgreSQL service FIX-DEP-006 added. No security control is relaxed: the URL is a secret handled by the typed configuration.

### 1.3 Scope

Created: `platform/queues/` (`package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `vitest.integration.config.ts`, `README.md`, `src/config.ts`, `src/keys.ts`, `src/store.ts` (the port), `src/cache.ts`, `src/lock.ts`, `src/errors.ts`, `src/ioredis-store.ts` (the adapter), `src/index.ts`, `src/testing.ts` (the in-memory store), unit tests, `src/redis.integration.test.ts`). Modified: `pnpm-workspace.yaml` (catalog `ioredis`), `pnpm-lock.yaml`, `.github/workflows/ci.yml` (the `redis` service and `REDIS_URL`), the four environment templates, `platform/README.md`, `tests/README.md`, root `README.md`, `scripts/validate-workspace.packages.test.mjs`, the requirement record, the progress report (own rows), this record. Untouched: every domain, every deployable, every other platform package; no queue, job, worker or business cache.

### 1.4 Design: one namespace, one port

```text
fixora:{APP_ENV}:{purpose}:{entity}:{id}[:{version}]      Data Architecture section 20
purpose in { queue | cache | lock | rate-limit | presence | fanout }, each with owner + TTL rule
RedisStore port: get | setWithTtl(..., ttlMs, onlyIfAbsent?) | delete | deleteIfValue | ping
  createCache(store, { environment, entity, ttlMs })   -> get / set / invalidate (TTL on every set)
  createLock(store, { environment, entity, leaseMs })  -> acquire(id) -> lease.release() (own token only)
  createRedisStore({ config })  (ioredis; REDIS_UNAVAILABLE / REDIS_COMMAND_FAILED)
  createMemoryRedisStore({ now }) on ./testing
```

### 1.5 Tests

As D6. Contract: the configuration section's refusals (empty, wrong scheme, structurally invalid URL) are the config contract. Architecture: the package extends the Node.js preset, so the existing suite rejects any browser-bound import of it; a domain importing `ioredis` is already caught by `ARCH_DOMAIN_EXTERNAL_IMPORT` (allowlist empty), and the `/testing` entry is refused outside test files by the shared lint preset.

### 1.6 Size and risks

Target under about 1,500 lines including the adapter, the in-memory store and tests. Risks: the first external dependency since `ajv` must pass the lockfile's supply-chain policy (checked at install); the CI Redis service must be healthy before the integration step (a health check as for PostgreSQL); the lock primitive is easy to misuse as a correctness mechanism, so its name, documentation and tests say coordination only.

## 2. Phase 2 implementation record

Appended after the implementation is verified.
